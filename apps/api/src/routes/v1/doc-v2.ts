import { Hono, type Context } from "hono";

import {
  docV2ApplyInput,
  docV2ApplyOf,
  docV2HistoryInput,
  docV2ReadInput,
  docV2ReadOf,
  docV2RestoreInput,
  docV2VersionCreateInput,
  type DocV2ApplyHandler,
  type DocV2HistoryHandlers,
  type DocV2ReadPorts,
  type DocV2RefusalBody,
  type DocV2WriteTransport,
} from "@artiflow/mcp-server/doc-v2-tools";
import { refusalGuide, refusalTopicId } from "@artiflow/mcp-server/refusal-guides";

import { drizzleDocumentStore } from "../../adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../../adapters/postgres/doc-v2-store.ts";
import { readPrincipal } from "../../http/principal.ts";
import { isUuid } from "../../http/index.ts";
import { createDocV2ReadPort } from "../../domain/documents/doc-v2-tool-transport.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../../domain/storage/artifact-store.ts";

type Options = {
  database: Database;
  store: ArtifactStore;
  docV2WriteTransport?: DocV2WriteTransport;
  docV2Apply?: DocV2ApplyHandler;
  docV2History?: DocV2HistoryHandlers;
};

const STATUS_BY_ERROR: Record<string, 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503> = {
  validation: 400,
  doc_invalid: 400,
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
  unsupported_document_version: 409,
  generation_session_required: 400,
  generation_session_id_mismatch: 400,
  generation_not_active: 409,
  generation_kind_mismatch: 409,
  close_conflicts_with_intent: 400,
  too_large: 413,
  unavailable: 503,
  error: 500,
};

const statusOf = (refusal: DocV2RefusalBody): number => {
  if (
    refusal.error === "validation" &&
    (refusal.message === "version_mismatch" || refusal.message === "unsupported_document_version")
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

const emptyToUndefined = (value: string | undefined): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value;

const intOf = (value: string | undefined): number | undefined | "invalid" => {
  if (value === undefined || value.length === 0) return undefined;
  if (!/^\d+$/.test(value)) return "invalid";
  return Number(value);
};

const boolOf = (value: string | undefined): boolean | undefined | "invalid" => {
  const raw = emptyToUndefined(value);
  if (raw === undefined) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return "invalid";
};

export function createDocV2V1App({ database, docV2WriteTransport, docV2Apply, docV2History }: Options): Hono {
  const readPort = createDocV2ReadPort({
    store: postgresDocV2Store(database),
    documents: drizzleDocumentStore(database),
    surface: "api",
  });
  const ports: DocV2ReadPorts = { readDraft: (call) => readPort(call) };
  const app = new Hono();

  app.get("/api/artifacts/:id/doc-v2/read", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const nodeIdsRaw = emptyToUndefined(c.req.query("nodeIds"));
    const rangeStart = intOf(c.req.query("rangeStart"));
    const rangeEnd = intOf(c.req.query("rangeEnd"));
    const offset = intOf(c.req.query("offset"));
    const limit = intOf(c.req.query("limit"));
    const includeGuards = boolOf(c.req.query("includeGuards"));
    const includeAttrs = boolOf(c.req.query("includeAttrs"));
    if (
      rangeStart === "invalid" ||
      rangeEnd === "invalid" ||
      offset === "invalid" ||
      limit === "invalid" ||
      includeGuards === "invalid" ||
      includeAttrs === "invalid"
    )
      return c.json({ error: "invalid_request", message: "invalid_query", artifactId }, 400);
    if ((rangeStart === undefined) !== (rangeEnd === undefined))
      return c.json({ error: "invalid_request", message: "range_needs_start_and_end", artifactId }, 400);
    const parsed = docV2ReadInput.omit({ artifactId: true }).safeParse({
      ...(emptyToUndefined(c.req.query("tabId")) === undefined
        ? {}
        : { tabId: emptyToUndefined(c.req.query("tabId")) }),
      ...(emptyToUndefined(c.req.query("mode")) === undefined ? {} : { mode: emptyToUndefined(c.req.query("mode")) }),
      ...(emptyToUndefined(c.req.query("section")) === undefined
        ? {}
        : { section: emptyToUndefined(c.req.query("section")) }),
      ...(nodeIdsRaw === undefined ? {} : { nodeIds: nodeIdsRaw.split(",").filter((id) => id.length > 0) }),
      ...(rangeStart === undefined || rangeEnd === undefined ? {} : { range: { start: rangeStart, end: rangeEnd } }),
      ...(offset === undefined ? {} : { offset }),
      ...(limit === undefined ? {} : { limit }),
      ...(includeGuards === undefined ? {} : { includeGuards }),
      ...(includeAttrs === undefined ? {} : { includeAttrs }),
    });
    if (!parsed.success) return c.json({ error: "invalid_request", message: "invalid_query", artifactId }, 400);
    const outcome = await docV2ReadOf(ports, {
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.get("/api/artifacts/:id/doc-v2/history", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docV2History === undefined)
      return c.json(
        {
          error: "unavailable",
          message: "doc_v2_history_unavailable",
          artifactId,
        },
        503,
      );
    const limit = intOf(c.req.query("limit"));
    if (limit === "invalid")
      return c.json({ error: "validation", message: "invalid_history_filter", artifactId, pointer: "/limit" }, 400);
    const parsed = docV2HistoryInput.omit({ artifactId: true }).safeParse({
      ...(emptyToUndefined(c.req.query("kind")) === undefined ? {} : { kind: emptyToUndefined(c.req.query("kind")) }),
      ...(emptyToUndefined(c.req.query("tabId")) === undefined
        ? {}
        : { tabId: emptyToUndefined(c.req.query("tabId")) }),
      ...(emptyToUndefined(c.req.query("surface")) === undefined
        ? {}
        : { surface: emptyToUndefined(c.req.query("surface")) }),
      ...(emptyToUndefined(c.req.query("authorKind")) === undefined
        ? {}
        : { authorKind: emptyToUndefined(c.req.query("authorKind")) }),
      ...(emptyToUndefined(c.req.query("authorId")) === undefined
        ? {}
        : { authorId: emptyToUndefined(c.req.query("authorId")) }),
      ...(emptyToUndefined(c.req.query("from")) === undefined ? {} : { from: emptyToUndefined(c.req.query("from")) }),
      ...(emptyToUndefined(c.req.query("to")) === undefined ? {} : { to: emptyToUndefined(c.req.query("to")) }),
      ...(emptyToUndefined(c.req.query("search")) === undefined
        ? {}
        : { search: emptyToUndefined(c.req.query("search")) }),
      ...(emptyToUndefined(c.req.query("versionId")) === undefined
        ? {}
        : { versionId: emptyToUndefined(c.req.query("versionId")) }),
      ...(limit === undefined ? {} : { limit }),
    });
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const outcome = await docV2History.list({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/versions", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docV2History === undefined)
      return c.json({ error: "unavailable", message: "doc_v2_history_unavailable", artifactId }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docV2VersionCreateInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const outcome = await docV2History.createVersion({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/restore", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docV2History === undefined)
      return c.json({ error: "unavailable", message: "doc_v2_history_unavailable", artifactId }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docV2RestoreInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const outcome = await docV2History.restore({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/apply", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docV2ApplyInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const applyInput = {
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    };
    const outcome =
      docV2Apply !== undefined
        ? await docV2Apply(applyInput)
        : await docV2ApplyOf(
            docV2WriteTransport === undefined ? {} : { writeTransport: docV2WriteTransport },
            applyInput,
          );
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  return app;
}
