import { Hono, type Context } from "hono";

import {
  docApplyInput,
  docApplyOf,
  docHistoryInput,
  docReadInput,
  docReadOf,
  docRestoreInput,
  docVersionCreateInput,
  type DocApplyHandler,
  type DocHistoryHandlers,
  type DocReadPorts,
  type DocRefusalBody,
  type DocWriteTransport,
} from "@artiflow/mcp-server/doc-tools";
import { refusalGuide, refusalTopicId } from "@artiflow/mcp-server/refusal-guides";

import { drizzleDocumentStore } from "../../adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../../adapters/postgres/doc-store.ts";
import { readPrincipal } from "../../http/principal.ts";
import { isUuid } from "../../http/index.ts";
import { createDocReadPort } from "../../domain/documents/doc-tool-transport.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../../domain/storage/artifact-store.ts";

type Options = {
  database: Database;
  store: ArtifactStore;
  docWriteTransport?: DocWriteTransport;
  docApply?: DocApplyHandler;
  docHistory?: DocHistoryHandlers;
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

const statusOf = (refusal: DocRefusalBody): number => {
  if (
    refusal.error === "validation" &&
    (refusal.message === "version_mismatch" || refusal.message === "unsupported_document_version")
  )
    return 409;
  return STATUS_BY_ERROR[refusal.error] ?? 500;
};

const refused = (c: Context, refusal: DocRefusalBody, artifactId: string): Response => {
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

export function createDocV1App({ database, docWriteTransport, docApply, docHistory }: Options): Hono {
  const readPort = createDocReadPort({
    store: postgresDocStore(database),
    documents: drizzleDocumentStore(database),
    surface: "api",
  });
  const ports: DocReadPorts = { readDraft: (call) => readPort(call) };
  const app = new Hono();

  app.get("/api/artifacts/:id/document/read", async (c: Context) => {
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
    const parsed = docReadInput.omit({ artifactId: true }).safeParse({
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
    const outcome = await docReadOf(ports, {
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.get("/api/artifacts/:id/document/history", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docHistory === undefined)
      return c.json(
        {
          error: "unavailable",
          message: "doc__history_unavailable",
          artifactId,
        },
        503,
      );
    const limit = intOf(c.req.query("limit"));
    if (limit === "invalid")
      return c.json({ error: "validation", message: "invalid_history_filter", artifactId, pointer: "/limit" }, 400);
    const parsed = docHistoryInput.omit({ artifactId: true }).safeParse({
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
    const outcome = await docHistory.list({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/document/versions", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docHistory === undefined)
      return c.json({ error: "unavailable", message: "doc__history_unavailable", artifactId }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docVersionCreateInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const outcome = await docHistory.createVersion({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/document/restore", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (docHistory === undefined)
      return c.json({ error: "unavailable", message: "doc__history_unavailable", artifactId }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docRestoreInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const outcome = await docHistory.restore({
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    });
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/document/apply", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docApplyInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId }, 400);
    const applyInput = {
      ...parsed.data,
      artifactId,
      caller: { userId: principal.userId, scopes: principal.scopes },
    };
    const outcome =
      docApply !== undefined
        ? await docApply(applyInput)
        : await docApplyOf(
            docWriteTransport === undefined ? {} : { writeTransport: docWriteTransport },
            applyInput,
          );
    if (!outcome.ok) return refused(c, outcome.refusal, artifactId);
    return c.json(outcome.value, 200);
  });

  return app;
}
