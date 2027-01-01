import { Hono, type Context } from "hono";
import { setCookie } from "hono/cookie";

import { EMBED_SESSION_TTL_MS, type EmbedSessions } from "../application/embed-sessions.ts";
import type { McpBearerVerifier } from "../http/bearer.ts";
import { EMBED_SESSION_COOKIE } from "../http/embed-session.ts";
import { cookieMutationGuard } from "../http/index.ts";
import { embedPageTitle } from "../viewer/embed-bridge.ts";

export const EMBED_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
export const EMBED_BODY_LIMIT = 4 * 1024;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_KEYS = 1_000;
export const BOOTSTRAP_RATE_LIMIT = 30;
export const EXCHANGE_RATE_LIMIT = 120;

export type EmbedAppOptions = {
  sessions: EmbedSessions;
  bearerVerifier: McpBearerVerifier;
  publicOrigin: string;
};

const createRateLimiter = (options: { limit: number; windowMs: number; maxKeys?: number }) => {
  const maxKeys = options.maxKeys ?? RATE_LIMIT_MAX_KEYS;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const current = buckets.get(key);
    if (current === undefined || current.resetAt <= now) {
      if (current === undefined && buckets.size >= maxKeys) {
        let oldestKey: string | null = null;
        let oldestResetAt = Number.POSITIVE_INFINITY;
        for (const [candidate, bucket] of buckets) {
          if (bucket.resetAt < oldestResetAt) {
            oldestResetAt = bucket.resetAt;
            oldestKey = candidate;
          }
        }
        if (oldestKey !== null) buckets.delete(oldestKey);
      }
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return true;
    }
    current.count += 1;
    return current.count <= options.limit;
  };
};

const clientKey = (c: Context): string => {
  const forwarded = c.req.header("x-forwarded-for");
  if (forwarded !== undefined) {
    const entries = forwarded
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    const last = entries.at(-1);
    if (last !== undefined) return last;
  }
  return "direct";
};

const EXCHANGE_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const EXCHANGE_PAGE = `<!doctype html>
<html data-embed-state="pending"><head><meta charset="utf-8"><title>Artiflow viewer</title></head><body><script>
(function () {
  function fail() {
    document.documentElement.setAttribute("data-embed-state", "login");
    document.title = ${JSON.stringify(embedPageTitle("login"))};
  }
  function deny() {
    document.documentElement.setAttribute("data-embed-state", "denied");
    document.title = ${JSON.stringify(embedPageTitle("denied"))};
    document.body.textContent = "This page only works inside OpenCode.";
  }
  function whenEmbedded(next, tries) {
    if (window.opencode !== null && typeof window.opencode === "object") next();
    else if (tries === 0) deny();
    else setTimeout(function () { whenEmbedded(next, tries - 1); }, 50);
  }
  function run() {
    document.documentElement.setAttribute("data-embed-state", "pending");
    document.title = "Artiflow viewer";
    var params = new URLSearchParams(location.hash.slice(1));
    var code = params.get("code");
    var artifactId = params.get("artifactId");
    history.replaceState(null, "", location.pathname + location.search);
    if (!code || !artifactId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(artifactId)) {
      fail();
      return;
    }
    whenEmbedded(function () {
      fetch("/api/viewer/exchange", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code })
      }).then(function (response) {
        if (!response.ok) throw new Error("exchange-failed");
        window.location.replace("/artifact/" + encodeURIComponent(artifactId) + "?embed=1");
      }).catch(fail);
    }, 100);
  }
  window.addEventListener("hashchange", function () {
    if (new URLSearchParams(location.hash.slice(1)).get("code")) run();
  });
  run();
})();
</script></body></html>`;

export function createEmbedApp(options: EmbedAppOptions): Hono {
  const { sessions, bearerVerifier, publicOrigin } = options;
  const bootstrapLimiter = createRateLimiter({ limit: BOOTSTRAP_RATE_LIMIT, windowMs: RATE_LIMIT_WINDOW_MS });
  const exchangeLimiter = createRateLimiter({ limit: EXCHANGE_RATE_LIMIT, windowMs: RATE_LIMIT_WINDOW_MS });
  const secureCookie = publicOrigin.startsWith("https://");
  const app = new Hono();

  const rateLimited = (c: Context): Response => {
    c.header("retry-after", "60");
    return c.json({ error: "rate_limited" }, 429);
  };

  app.use("/api/viewer/*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    c.header("x-content-type-options", "nosniff");
  });

  app.post("/api/viewer/bootstrap", (c) => {
    return bearerVerifier(c.req.raw, async (_request, claims) => {
      if (!claims.userId) {
        c.header("www-authenticate", 'Bearer error="invalid_token"');
        return c.json({ error: "unauthorized" }, 401);
      }
      if (!claims.scopes.includes("artifacts:read")) {
        c.header("www-authenticate", 'Bearer error="insufficient_scope", scope="artifacts:read"');
        return c.json({ error: "insufficient_scope" }, 403);
      }
      if (!bootstrapLimiter(claims.userId)) return rateLimited(c);
      const code = await sessions.mint(claims.userId);
      return c.json({ code });
    });
  });

  app.get("/api/viewer/exchange", (c) => {
    c.header("content-security-policy", EXCHANGE_PAGE_CSP);
    return c.html(EXCHANGE_PAGE, 200);
  });

  app.post("/api/viewer/exchange", async (c) => {
    if (!exchangeLimiter(clientKey(c))) return rateLimited(c);
    const refusal = cookieMutationGuard(c, publicOrigin);
    if (refusal === "origin_not_allowed") return c.json({ error: refusal }, 403);
    if (refusal === "json_content_type_required") return c.json({ error: refusal }, 415);
    const declared = c.req.header("content-length");
    if (declared !== undefined && Number.isFinite(Number(declared)) && Number(declared) > EMBED_BODY_LIMIT)
      return c.json({ error: "too_large" }, 413);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw, "utf8") > EMBED_BODY_LIMIT) return c.json({ error: "too_large" }, 413);
    let body: { code?: unknown } | null = null;
    try {
      body = JSON.parse(raw) as { code?: unknown } | null;
    } catch {
      body = null;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body))
      return c.json({ error: "invalid_request" }, 400);
    const code = body.code;
    if (typeof code !== "string" || !EMBED_CODE_RE.test(code)) return c.json({ error: "invalid_code" }, 400);
    const token = await sessions.exchange(code);
    if (token === null) return c.json({ error: "invalid_code" }, 401);
    setCookie(c, EMBED_SESSION_COOKIE, token, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: "Lax",
      path: "/artifact",
      maxAge: EMBED_SESSION_TTL_MS / 1000,
    });
    return c.json({ ok: true });
  });

  app.all("/api/viewer/*", (c) => c.json({ error: "method_not_allowed" }, 405));

  return app;
}
