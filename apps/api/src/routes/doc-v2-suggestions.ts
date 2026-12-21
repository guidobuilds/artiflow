import { Hono, type Context } from "hono";

import { refusalGuide, refusalTopicId } from "@artiflow/mcp-server/refusal-guides";
import type { DocV2RefusalBody, DocV2SuggestionHandlers } from "@artiflow/mcp-server/doc-v2-tools";

import type { Database } from "../adapters/postgres/db/client.ts";
import type { createAuth } from "../auth.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { cookieMutationGuard, isUuid } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";

type Options = {
  database: Database;
  auth: ReturnType<typeof createAuth>;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  handlers: DocV2SuggestionHandlers;
};

const STATUS_BY_ERROR: Record<string, 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503> = {
  validation: 400,
  invalid_operation: 400,
  invalid_token: 401,
  insufficient_scope: 403,
  forbidden: 403,
  not_found: 404,
  gone: 404,
  wrong_kind: 409,
  concurrent_edit: 409,
  concurrent_commit: 409,
  request_payload_mismatch: 409,
  version_mismatch: 409,
  too_large: 413,
  unavailable: 503,
  error: 500,
};

const statusOf = (refusal: DocV2RefusalBody): number => {
  if (
    refusal.message === "suggestion_is_not_open" ||
    refusal.message === "stale_suggestion" ||
    refusal.message === "suggestion_diverged" ||
    refusal.message === "request_payload_mismatch" ||
    refusal.message === "version_mismatch"
  )
    return 409;
  return STATUS_BY_ERROR[refusal.error] ?? 500;
};

const refused = (c: Context, refusal: DocV2RefusalBody, artifactId: string): Response => {
  const guide = refusalGuide(refusal.message) ?? refusalGuide(refusal.error);
  return c.json(
    {
      ...refusal,
      artifactId,
      ...(guide === undefined ? {} : { guide: refusalTopicId(guide.code) }),
    },
    statusOf(refusal) as 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503,
  );
};

const queryValue = (c: Context, name: string): string | undefined => {
  const value = c.req.query(name);
  return value === undefined || value.length === 0 ? undefined : value;
};

export function createDocV2SuggestionsApp({ auth, publicOrigin, principal, handlers }: Options) {
  const app = new Hono();
  const guard = (c: Context): Response | null => {
    if (principal) return null;
    const rejected = cookieMutationGuard(c, publicOrigin);
    return rejected === null
      ? null
      : rejected === "origin_not_allowed"
        ? c.json({ error: rejected }, 403)
        : c.json({ error: rejected }, 415);
  };
  const authorize = async (
    c: Context,
  ): Promise<{ artifactId: string; userId: string; scopes: string[] } | Response> => {
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (principal) {
      const user = readPrincipal(c.req.raw.headers);
      if (user === null) return c.json({ error: "unauthorized" }, 401);
      return { artifactId, userId: user.userId, scopes: [...user.scopes] };
    }
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    const userId = session?.user?.id;
    if (typeof userId !== "string" || userId.length === 0) return c.json({ error: "unauthorized" }, 401);
    return { artifactId, userId, scopes: [] };
  };
  const bodyOf = async (c: Context): Promise<Record<string, unknown> | null> => {
    const parsed = (await c.req.json().catch(() => null)) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  };

  app.get("/api/artifacts/:id/doc-v2/suggestions", async (c: Context) => {
    const access = await authorize(c);
    if (access instanceof Response) return access;
    const tabId = queryValue(c, "tabId");
    const status = queryValue(c, "status");
    const groupBy = queryValue(c, "groupBy");
    if (status !== undefined && !["open", "accepted", "rejected", "withdrawn"].includes(status))
      return c.json({ error: "invalid_request", artifactId: access.artifactId }, 400);
    if (
      groupBy !== undefined &&
      !["block", "section", "category", "author", "intervention"].includes(groupBy)
    )
      return c.json({ error: "invalid_request", artifactId: access.artifactId }, 400);
    const outcome = await handlers.list({
      artifactId: access.artifactId,
      ...(tabId === undefined ? {} : { tabId }),
      ...(status === undefined ? {} : { status: status as "open" | "accepted" | "rejected" | "withdrawn" }),
      ...(groupBy === undefined
        ? {}
        : { groupBy: groupBy as "block" | "section" | "category" | "author" | "intervention" }),
      caller: { userId: access.userId, scopes: access.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, access.artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/suggestions", async (c: Context) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const access = await authorize(c);
    if (access instanceof Response) return access;
    const body = await bodyOf(c);
    if (body === null) return c.json({ error: "invalid_request", artifactId: access.artifactId }, 400);
    const outcome = await handlers.create({
      ...body,
      artifactId: access.artifactId,
      caller: { userId: access.userId, scopes: access.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, access.artifactId);
    return c.json(outcome.value, 201);
  });

  const decide = async (c: Context, suggestionId?: string) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const access = await authorize(c);
    if (access instanceof Response) return access;
    const body = await bodyOf(c);
    if (body === null) return c.json({ error: "invalid_request", artifactId: access.artifactId }, 400);
    const outcome = await handlers.decide({
      ...body,
      ...(suggestionId === undefined ? {} : { suggestionId }),
      artifactId: access.artifactId,
      caller: { userId: access.userId, scopes: access.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, access.artifactId);
    return c.json(outcome.value, 200);
  };

  app.post("/api/artifacts/:id/doc-v2/suggestions/decide", (c: Context) => decide(c));
  app.post("/api/artifacts/:id/doc-v2/suggestions/:suggestionId/decide", (c: Context) =>
    decide(c, c.req.param("suggestionId") ?? ""),
  );

  return app;
}
