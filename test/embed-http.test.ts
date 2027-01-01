import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";

import type { EmbedSessions } from "../apps/api/src/application/embed-sessions.ts";
import type { McpBearerVerifier } from "../apps/api/src/http/bearer.ts";
import { BOOTSTRAP_RATE_LIMIT, createEmbedApp, EXCHANGE_RATE_LIMIT } from "../apps/api/src/routes/embed.ts";
import { EMBED_SESSION_COOKIE } from "../apps/api/src/http/embed-session.ts";

const ORIGIN = "http://localhost";
const JSON_TYPE = { "content-type": "application/json" };
const OPAQUE = "A".repeat(43);

type Claims = { userId: string | null; scopes: string[] };
type Reply = { status: number; headers: Headers; text: string };

const CLAIMS: Record<string, Claims> = {
  "token-read": { userId: "user-one", scopes: ["artifacts:read"] },
  "token-noscope": { userId: "user-one", scopes: ["artifacts:write"] },
  "token-nouser": { userId: null, scopes: ["artifacts:read"] },
  "token-other": { userId: "user-two", scopes: ["artifacts:read"] },
};

const verifier: McpBearerVerifier = async (request, handler) => {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const claims = CLAIMS[token];
  if (claims === undefined) {
    return new Response(JSON.stringify({ error: "invalid_token" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  return handler(request, claims);
};

const fakeSessions = () => {
  const codes = new Map<string, string>();
  const tokens = new Map<string, { id: string; userId: string }>();
  let counter = 0;
  const fresh = (prefix: string): string => {
    counter += 1;
    return (prefix + counter.toString(36)).padEnd(43, "x");
  };
  const sessions: EmbedSessions = {
    async mint(userId) {
      const code = fresh("code");
      codes.set(code, userId);
      return code;
    },
    async exchange(code) {
      const userId = codes.get(code);
      if (userId === undefined) return null;
      codes.delete(code);
      const token = fresh("token");
      tokens.set(token, { id: fresh("session"), userId });
      return token;
    },
    async resolve(token) {
      return tokens.get(token) ?? null;
    },
    async resolveById(id) {
      for (const session of tokens.values()) if (session.id === id) return session;
      return null;
    },
    async revoke(userId) {
      for (const [code, owner] of codes) if (owner === userId) codes.delete(code);
      for (const [token, session] of tokens) if (session.userId === userId) tokens.delete(token);
    },
  };
  return sessions;
};

const harness = (wiring: { publicOrigin?: string; sessions?: EmbedSessions } = {}) => {
  const publicOrigin = wiring.publicOrigin ?? ORIGIN;
  const sessions = wiring.sessions ?? fakeSessions();
  const app = new Hono();
  app.route(
    "/",
    createEmbedApp({
      sessions,
      bearerVerifier: verifier,
      publicOrigin,
    }),
  );
  const read = async (path: string, init: RequestInit = {}): Promise<Reply> => {
    const response = await app.request(path, init);
    return { status: response.status, headers: response.headers, text: await response.text() };
  };
  const bootstrap = (token: string, headers: Record<string, string> = {}) =>
    read("/api/viewer/bootstrap", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, ...headers },
    });
  return { read, bootstrap, sessions, publicOrigin };
};

type Read = (path: string, init?: RequestInit) => Promise<Reply>;

const exchange = (
  read: Read,
  code: string,
  options: { origin?: string; contentType?: string; headers?: Record<string, string> } = {},
) =>
  read("/api/viewer/exchange", {
    method: "POST",
    headers: {
      origin: options.origin ?? ORIGIN,
      "content-type": options.contentType ?? "application/json",
      ...options.headers,
    },
    body: JSON.stringify({ code }),
  });

test("bootstrap returns a code for a token with artifacts:read", async () => {
  const { bootstrap } = harness();
  const reply = await bootstrap("token-read");
  assert.equal(reply.status, 200);
  const body = JSON.parse(reply.text) as { code?: unknown };
  assert.equal(typeof body.code, "string");
  assert.match(body.code as string, /^[A-Za-z0-9_-]{43}$/);
});

test("bootstrap refuses a token without scope and a verifier refusal", async () => {
  const { bootstrap } = harness();
  const scope = await bootstrap("token-noscope");
  assert.equal(scope.status, 403);
  assert.equal(scope.text, '{"error":"insufficient_scope"}');
  assert.equal(scope.headers.get("www-authenticate"), 'Bearer error="insufficient_scope", scope="artifacts:read"');

  const refused = await bootstrap("unknown-token");
  assert.equal(refused.status, 401);

  const noUser = await bootstrap("token-nouser");
  assert.equal(noUser.status, 401);
  assert.equal(noUser.headers.get("www-authenticate"), 'Bearer error="invalid_token"');
});

test("the bootstrap limit is per user and does not affect another user", async () => {
  assert.equal(BOOTSTRAP_RATE_LIMIT, 30);
  const { bootstrap } = harness();
  for (let index = 0; index < BOOTSTRAP_RATE_LIMIT; index += 1) {
    assert.equal((await bootstrap("token-read")).status, 200);
  }
  const limited = await bootstrap("token-read");
  assert.equal(limited.status, 429);
  assert.equal(limited.text, '{"error":"rate_limited"}');
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await bootstrap("token-other")).status, 200);
});

test("exchange sets a scoped session cookie that is Secure only on https origins", async () => {
  for (const [origin, secure] of [
    [ORIGIN, false],
    ["https://embed.example", true],
  ] as const) {
    const { read, sessions } = harness({ publicOrigin: origin });
    const reply = await exchange(read, await sessions.mint("user-one"), { origin });
    assert.equal(reply.status, 200);
    const cookie = reply.headers.get("set-cookie");
    assert.ok(cookie !== null);
    assert.equal(cookie.startsWith(`${EMBED_SESSION_COOKIE}=`), true);
    assert.equal(cookie.includes("HttpOnly"), true);
    assert.equal(cookie.includes("SameSite=Lax"), true);
    assert.equal(cookie.includes("Path=/artifact"), true);
    assert.equal(cookie.includes("Max-Age=43200"), true);
    assert.equal(cookie.includes("Secure"), secure);
  }
});

test("exchange never returns the token in the body", async () => {
  const { read, sessions } = harness();
  const reply = await exchange(read, await sessions.mint("user-one"));
  assert.equal(reply.status, 200);
  const cookie = reply.headers.get("set-cookie") ?? "";
  const token = cookie.slice(cookie.indexOf("=") + 1).split(";")[0] ?? "";
  assert.equal(token.length, 43);
  assert.equal(reply.text.includes(token), false);
  assert.equal(reply.text, '{"ok":true}');
});

test("exchange refuses a wrong origin, content type, code, size and unknown code", async () => {
  const { read, sessions } = harness();
  const code = await sessions.mint("user-one");

  const wrongOrigin = await exchange(read, code, { origin: "http://evil.example" });
  assert.deepEqual([wrongOrigin.status, wrongOrigin.text], [403, '{"error":"origin_not_allowed"}']);

  const wrongType = await exchange(read, code, { contentType: "text/plain" });
  assert.deepEqual([wrongType.status, wrongType.text], [415, '{"error":"json_content_type_required"}']);

  const malformed = await exchange(read, "too-short");
  assert.deepEqual([malformed.status, malformed.text], [400, '{"error":"invalid_code"}']);

  const oversized = await read("/api/viewer/exchange", {
    method: "POST",
    headers: { origin: ORIGIN, ...JSON_TYPE },
    body: JSON.stringify({ code: OPAQUE, padding: "x".repeat(5000) }),
  });
  assert.deepEqual([oversized.status, oversized.text], [413, '{"error":"too_large"}']);

  const unknown = await exchange(read, OPAQUE);
  assert.deepEqual([unknown.status, unknown.text], [401, '{"error":"invalid_code"}']);
  assert.equal(unknown.headers.get("set-cookie"), null);
});

test("a spoofed first x-forwarded-for entry does not evade the exchange limit", async () => {
  assert.equal(EXCHANGE_RATE_LIMIT, 120);
  const { read } = harness();
  const body = JSON.stringify({ code: "too-short" });
  const send = (forwarded: string) =>
    read("/api/viewer/exchange", {
      method: "POST",
      headers: { origin: ORIGIN, ...JSON_TYPE, "x-forwarded-for": forwarded },
      body,
    });
  for (let index = 0; index < EXCHANGE_RATE_LIMIT; index += 1) {
    const spoofed = `${String(index)}.0.0.1, 203.0.113.7`;
    assert.equal((await send(spoofed)).status, 400);
  }
  const limited = await send("198.51.100.200, 203.0.113.7, ");
  assert.equal(limited.status, 429);
  assert.equal(limited.text, '{"error":"rate_limited"}');
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await send("198.51.100.200, 203.0.113.8")).status, 400);
});

test("every viewer answer carries no-store and no-referrer", async () => {
  const { read, bootstrap, sessions } = harness();
  const answers = [
    await bootstrap("token-read"),
    await exchange(read, await sessions.mint("user-one")),
    await bootstrap("token-noscope"),
    await exchange(read, "too-short"),
    await read("/api/viewer/exchange"),
    await read("/api/viewer/exchange", { method: "PUT" }),
  ];
  for (const answer of answers) {
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.equal(answer.headers.get("referrer-policy"), "no-referrer");
  }
});

test("the exchange page embeds no code and forbids framing", async () => {
  const { read, sessions } = harness();
  const code = await sessions.mint("user-one");
  const page = await read("/api/viewer/exchange");
  assert.equal(page.status, 200);
  assert.equal(page.text.includes(code), false);
  assert.equal(/[A-Za-z0-9_-]{43}/.test(page.text), false);
  const csp = page.headers.get("content-security-policy");
  assert.ok(csp !== null);
  assert.equal(csp.includes("frame-ancestors 'none'"), true);
  assert.equal(page.headers.get("content-type")?.startsWith("text/html"), true);
  assert.equal(page.text.includes("window.opencode"), true);
  assert.equal(page.text.includes("This page only works inside OpenCode."), true);
});

test("unsupported methods on the viewer paths answer 405", async () => {
  const { read } = harness();
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["PUT", "/api/viewer/exchange"],
    ["DELETE", "/api/viewer/exchange"],
    ["PUT", "/api/viewer/bootstrap"],
    ["DELETE", "/api/viewer/bootstrap"],
  ];
  for (const [method, path] of cases) {
    const reply = await read(path, { method });
    assert.deepEqual([reply.status, reply.text], [405, '{"error":"method_not_allowed"}']);
  }
});
