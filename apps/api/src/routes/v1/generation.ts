import { Hono, type Context } from "hono";

import {
  documentApplyRequestSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
} from "@artiflow/mcp-server/generation-tools";
import type { DocumentOperation } from "@artiflow/domain/document-operations";

import { createMcpBackend } from "../../mcp/backend.ts";
import { drizzleGenerationStore } from "../../adapters/postgres/generation-store.ts";
import type { GenerationDocV2Support } from "../../domain/generation/service.ts";
import { readPrincipal } from "../../http/principal.ts";
import { isUuid } from "../../http/index.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import type { ArtifactStore } from "../../domain/storage/artifact-store.ts";

type Options = {
  database: Database;
  store: ArtifactStore;
  publicOrigin?: string;
  docV2Generation?: GenerationDocV2Support;
};

const STATUS_BY_ERROR: Record<string, 400 | 401 | 403 | 404 | 409 | 413 | 500> = {
  validation: 400,
  forbidden: 403,
  invalid_request: 400,
  invalid_operation: 400,
  invalid_scene: 400,
  unreadable_scene: 500,
  generation_session_required: 400,
  generation_session_id_mismatch: 400,
  generation_not_active: 409,
  wrong_kind: 409,
  conflict: 409,
  concurrent_edit: 409,
  concurrent_commit: 409,
  request_payload_mismatch: 409,
  invalid_artifact_id: 400,
  not_found: 404,
  gone: 404,
  unknown_frame: 404,
  unknown_node: 404,
  too_large: 413,
  error: 500,
  storage: 500,
};

const failureDetails = (failure: {
  reason: string;
  currentSeq?: number;
  currentProgressSeq?: number;
  opIndex?: number;
  blockId?: string;
  currentHash?: string;
  currentRev?: number;
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  remaining?: readonly string[];
  generation?: unknown;
  replayed?: boolean;
  retryable?: boolean;
  status?: string;
  projection?: unknown;
  nearest?: readonly unknown[];
  artifactKind?: string;
  maxBytes?: number;
}): Record<string, unknown> => {
  const detail: Record<string, unknown> = {};
  if (failure.currentSeq !== undefined) detail.currentSeq = failure.currentSeq;
  if (failure.currentProgressSeq !== undefined) detail.currentProgressSeq = failure.currentProgressSeq;
  if (failure.opIndex !== undefined) detail.opIndex = failure.opIndex;
  if (failure.blockId !== undefined) detail.blockId = failure.blockId;
  if (failure.currentHash !== undefined) detail.currentHash = failure.currentHash;
  if (failure.currentRev !== undefined) detail.currentRev = failure.currentRev;
  if (failure.reservationId !== undefined) detail.reservationId = failure.reservationId;
  if (failure.unavailable !== undefined) detail.unavailable = failure.unavailable;
  if (failure.remaining !== undefined) detail.remaining = failure.remaining;
  if (failure.generation !== undefined) detail.generation = failure.generation;
  if (failure.replayed !== undefined) detail.replayed = failure.replayed;
  if (failure.retryable !== undefined) detail.retryable = failure.retryable;
  if (failure.status !== undefined) detail.status = failure.status;
  if (failure.projection !== undefined) detail.projection = failure.projection;
  if (failure.nearest !== undefined) detail.nearest = failure.nearest;
  if (failure.artifactKind !== undefined) detail.kind = failure.artifactKind;
  if (failure.maxBytes !== undefined) detail.maxBytes = failure.maxBytes;
  return detail;
};

const generationFailureResponse = (
  c: Context,
  failure: Parameters<typeof failureDetails>[0] & { kind: string },
): Response => {
  const body = { error: failure.kind, message: failure.reason, ...failureDetails(failure) };
  return c.json(body, STATUS_BY_ERROR[failure.kind] ?? 500);
};

const documentFailureResponse = (
  c: Context,
  failure: Parameters<typeof failureDetails>[0] & { kind: string },
  artifactId: string,
): Response => {
  const error = failure.kind === "operation_rejected" ? "invalid_operation" : failure.kind;
  const body = { error, message: failure.reason, artifactId, ...failureDetails(failure) };
  return c.json(body, STATUS_BY_ERROR[error] ?? 500);
};

const generationUnavailable = (c: Context, artifactId?: string): Response =>
  c.json(
    {
      error: "unavailable",
      message: "generation_backend_unavailable",
      ...(artifactId === undefined ? {} : { artifactId }),
    },
    500,
  );

export function createGenerationV1App({ database, store, publicOrigin, docV2Generation }: Options): Hono {
  const backend = createMcpBackend(
    database,
    store,
    undefined,
    docV2Generation === undefined ? {} : { docV2Generation },
  );
  const generationStore = drizzleGenerationStore(database);
  const viewerUrl =
    publicOrigin === undefined
      ? undefined
      : (artifactId: string) => `${publicOrigin}/artifact/${encodeURIComponent(artifactId)}`;
  const withUrl = (artifactId: string): { url?: string } => {
    const url = viewerUrl?.(artifactId);
    return url === undefined ? {} : { url };
  };
  const app = new Hono();

  app.post("/api/artifacts/generation", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = generationStartInputSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    if (backend.generationStart === undefined) return generationUnavailable(c);
    const started = await backend.generationStart({
      ownerId: principal.userId,
      title: parsed.data.title,
      ...(parsed.data.kind === undefined ? {} : { kind: parsed.data.kind }),
      ...(parsed.data.outline === undefined ? {} : { outline: parsed.data.outline }),
      idempotencyKey: parsed.data.idempotencyKey,
    });
    if (!started.ok) return generationFailureResponse(c, started);
    return c.json({ ...started.value, ...withUrl(started.value.artifactId) }, 201);
  });

  app.get("/api/artifacts/:id/generation", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:read")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    if (backend.generationGet === undefined) return generationUnavailable(c, artifactId);
    const tab = c.req.query("tab") ?? c.req.query("tabId");
    const read = await backend.generationGet({
      ownerId: principal.userId,
      artifactId,
      ...(tab === undefined || tab.length === 0 ? {} : { tabId: tab }),
    });
    if (!read.ok) return generationFailureResponse(c, read);
    return c.json({ ...read.value, ...withUrl(read.value.artifactId) }, 200);
  });

  app.post("/api/artifacts/:id/generation/update", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = generationUpdateInputSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    if (parsed.data.artifactId !== undefined && parsed.data.artifactId !== artifactId)
      return c.json({ error: "validation", message: "generation_artifact_mismatch" }, 400);
    if (backend.generationUpdate === undefined) return generationUnavailable(c, artifactId);
    const session = await generationStore.readSession({
      lookup: { artifactId, tabId: parsed.data.tabId ?? "main" },
      ownerId: principal.userId,
    });
    if (session === null) return c.json({ error: "not_found", message: "generation_not_found" }, 404);
    if (parsed.data.sessionId !== undefined && parsed.data.sessionId !== session.id)
      return c.json({ error: "validation", message: "generation_session_id_mismatch" }, 400);
    const updated = await backend.generationUpdate({
      ownerId: principal.userId,
      sessionId: session.id,
      idempotencyKey: parsed.data.idempotencyKey,
      scopes: principal.scopes,
      ...(parsed.data.expectedProgressSeq === undefined
        ? {}
        : { expectedProgressSeq: parsed.data.expectedProgressSeq }),
      mutation: parsed.data.mutation,
    });
    if (!updated.ok) return generationFailureResponse(c, updated);
    return c.json({ ...updated.value, ...withUrl(updated.value.artifactId) }, 200);
  });

  app.post("/api/artifacts/:id/document/apply", async (c: Context) => {
    const principal = readPrincipal(c.req.raw.headers);
    if (principal === null || !principal.scopes.includes("artifacts:write")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = documentApplyRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const applied = await backend.documentApply({
      artifactId,
      ownerId: principal.userId,
      authorKind: "agent",
      authorId: principal.userId,
      baseSeq: parsed.data.baseSeq,
      idempotencyKey: parsed.data.idempotencyKey,
      ops: parsed.data.ops as DocumentOperation[],
      ...(parsed.data.tabId === undefined ? {} : { tabId: parsed.data.tabId }),
      ...(parsed.data.generation === undefined ? {} : { generation: parsed.data.generation }),
    });
    if (!applied.ok) return documentFailureResponse(c, applied, artifactId);
    const value = applied.value;
    return c.json(
      {
        artifactId,
        tabId: parsed.data.tabId ?? "main",
        baseSeq: parsed.data.baseSeq,
        seq: value.seq,
        applied: value.applied,
        replayed: value.replayed,
        published: value.published,
        revisionId: value.revisionId,
        publishedSeq: value.publishedSeq,
        publish: value.publish,
        publishFailure: value.publishFailure,
        blocks: value.blocks,
        deletedBlocks: value.deletedBlocks,
        notices: value.notices,
        ...(value.stored === undefined ? {} : { stored: value.stored }),
        ...(value.generation === undefined ? {} : { generation: value.generation }),
      },
      200,
    );
  });

  return app;
}
