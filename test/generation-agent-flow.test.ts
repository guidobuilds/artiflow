import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type {
  McpBackend,
  McpDocumentApplyInput,
  McpGenerationBatch,
  McpGenerationGetInput,
  McpGenerationMutation,
  McpGenerationSnapshot,
  McpGenerationStartInput,
  McpGenerationUpdateCommand,
  McpResult,
  McpSceneApplyInput,
} from "@artiflow/mcp-server/ports";
import { Associations, type AssociationEvent } from "@artiflow/plugin-core/associations";
import { createArtifactApi, type ArtifactApi } from "@artiflow/plugin-core/core";
import { executeArtifactTool } from "@artiflow/plugin-core/tools";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { openDraft } from "../apps/api/src/domain/documents/service.ts";
import {
  deliverGenerationDocument,
  deliverGenerationScene,
  type GenerationDeliveryFailure,
} from "../apps/api/src/domain/generation/delivery.ts";
import {
  generationSessionView,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationPorts,
  type GenerationSessionView,
} from "../apps/api/src/domain/generation/service.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { NOW, OWNER, createWorld, type World } from "./generation-fakes.ts";

const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};
const noopDatabase = {} as unknown as Database;
const PUBLIC_ORIGIN = "https://artifacts.example";

type FailureLike = {
  kind: string;
  reason: string;
  retryable?: boolean;
  currentSeq?: number;
  currentProgressSeq?: number;
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  status?: string;
  opIndex?: number;
  projection?: unknown;
  generation?: unknown;
  remaining?: readonly string[];
  replayed?: boolean;
};

const failureResult = <T>(failure: FailureLike): McpResult<T> => ({
  ok: false,
  kind: failure.kind,
  reason: failure.reason,
  ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
  ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  ...(failure.currentProgressSeq === undefined ? {} : { currentProgressSeq: failure.currentProgressSeq }),
  ...(failure.reservationId === undefined ? {} : { reservationId: failure.reservationId }),
  ...(failure.unavailable === undefined ? {} : { unavailable: failure.unavailable }),
  ...(failure.status === undefined ? {} : { status: failure.status }),
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.projection === undefined ? {} : { projection: failure.projection }),
  ...(failure.generation === undefined ? {} : { generation: failure.generation }),
  ...(failure.remaining === undefined ? {} : { remaining: failure.remaining }),
  ...(failure.replayed === undefined ? {} : { replayed: failure.replayed }),
});

const generationFailureOf = (failure: GenerationDeliveryFailure): McpResult<never> =>
  failureResult(failure as FailureLike);

const mcpGenerationView = (view: GenerationSessionView): McpGenerationSnapshot => ({
  ...view,
  currentIntent:
    view.currentIntent === null
      ? null
      : {
          label: view.currentIntent.label,
          ...(view.currentIntent.reservationId === undefined
            ? {}
            : { reservationId: view.currentIntent.reservationId }),
        },
  reservations: view.reservations.map((reservation) => ({
    id: reservation.id,
    label: reservation.label,
    state: reservation.state,
    ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
  })),
});

const mcpGenerationBatch = (generation: McpGenerationBatch): McpGenerationBatch => ({
  ...mcpGenerationView(generation),
  contentSeq: generation.contentSeq,
  completedReservationIds: [...generation.completedReservationIds],
  remaining: [...generation.remaining],
});

const flowBackend = (world: World): McpBackend => {
  const ports = world.ports as GenerationPorts;
  return {
    ...createMcpBackend(noopDatabase, {} as never, CAPS),
    generationStart: async (input: McpGenerationStartInput) => {
      const started = await startGeneration(ports, {
        ownerId: input.ownerId,
        idempotencyKey: input.idempotencyKey,
        kind: input.kind ?? "markdown",
        title: input.title,
        ...(input.outline === undefined ? {} : { outline: [...input.outline] }),
      });
      if (!started.ok) return failureResult(started);
      return { ok: true, value: mcpGenerationView(await generationSessionView(ports.documents, started.value)) };
    },
    generationGet: async (input: McpGenerationGetInput) => {
      const read = await readGeneration(ports, {
        ownerId: input.ownerId,
        target:
          input.sessionId !== undefined
            ? { sessionId: input.sessionId }
            : { artifactId: input.artifactId as string, ...(input.tabId === undefined ? {} : { tabId: input.tabId }) },
      });
      if (!read.ok) return failureResult(read);
      return { ok: true, value: mcpGenerationView(await generationSessionView(ports.documents, read.value)) };
    },
    generationUpdate: async (input: McpGenerationUpdateCommand) => {
      const updated = await updateGeneration(ports, {
        ownerId: input.ownerId,
        target:
          input.sessionId !== undefined
            ? { sessionId: input.sessionId }
            : { artifactId: input.artifactId as string, ...(input.tabId === undefined ? {} : { tabId: input.tabId }) },
        idempotencyKey: input.idempotencyKey,
        ...(input.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: input.expectedProgressSeq }),
        mutation: input.mutation as McpGenerationMutation,
      });
      if (!updated.ok) return failureResult(updated);
      const view = await generationSessionView(ports.documents, updated.value.snapshot);
      return {
        ok: true,
        value: {
          ...mcpGenerationView(view),
          replayed: updated.value.replayed,
          reservationsAdded: updated.value.reservationsAdded.map((reservation) => ({
            id: reservation.id,
            label: reservation.label,
            state: reservation.state,
            ...(reservation.placement === undefined ? {} : { placement: { ...reservation.placement } }),
          })),
          reservationsWithdrawn: [...updated.value.reservationsWithdrawn],
        },
      };
    },
    documentApply: async (input: McpDocumentApplyInput) => {
      const tabId = input.tabId ?? "main";
      const session = await ports.store.readSession({
        lookup: { artifactId: input.artifactId, tabId },
        ownerId: input.ownerId,
      });
      if (session === null) return { ok: false, kind: "not_found", reason: "generation_not_found" };
      const delivered = await deliverGenerationDocument(
        { store: ports.store, documents: ports.documents, artifactStore: ports.artifactStore, now: () => NOW },
        {
          artifactId: input.artifactId,
          tabId,
          ownerId: input.ownerId,
          authorKind: input.authorKind,
          authorId: input.authorId,
          baseSeq: input.baseSeq,
          idempotencyKey: input.idempotencyKey,
          ops: input.ops,
          ...(input.generation === undefined ? {} : { generation: input.generation }),
        },
      );
      if ("mode" in delivered) return { ok: false, kind: "error", reason: "generation_session_missing" };
      if (!delivered.ok) return generationFailureOf(delivered);
      const value = delivered.value;
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          tabId: value.tabId,
          seq: value.seq,
          applied: value.applied,
          replayed: value.replayed,
          published: value.published,
          revisionId: value.revisionId,
          publishedSeq: value.publishedSeq,
          publish: value.publish,
          publishFailure: value.publishFailure,
          blocks: value.blocks === undefined ? [] : [...value.blocks],
          deletedBlocks: value.deletedBlocks === undefined ? [] : [...value.deletedBlocks],
          notices: value.notices === undefined ? [] : [...value.notices],
          stored: true,
          generation: mcpGenerationBatch(value.generation),
        },
      };
    },
    sceneApply: async (input: McpSceneApplyInput) => {
      const session = await ports.store.readSession({
        lookup: { artifactId: input.artifactId, tabId: "main" },
        ownerId: input.ownerId,
      });
      if (session === null) return { ok: false, kind: "not_found", reason: "generation_not_found" };
      const delivered = await deliverGenerationScene(
        { store: ports.store, documents: ports.documents, artifactStore: ports.artifactStore, now: () => NOW },
        {
          artifactId: input.artifactId,
          ownerId: input.ownerId,
          authorKind: input.authorKind,
          authorId: input.authorId,
          baseSeq: input.baseSeq,
          idempotencyKey: input.idempotencyKey,
          ops: input.ops,
          ...(input.generation === undefined ? {} : { generation: input.generation }),
        },
      );
      if ("mode" in delivered) return { ok: false, kind: "error", reason: "generation_session_missing" };
      if (!delivered.ok) return generationFailureOf(delivered);
      const value = delivered.value;
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          seq: value.seq,
          applied: value.applied,
          replayed: value.replayed,
          published: value.published,
          revisionId: value.revisionId,
          publishedSeq: value.publishedSeq,
          publish: value.publish,
          publishFailure: value.publishFailure,
          boxes: value.boxes === undefined ? [] : [...value.boxes],
          violations: value.violations === undefined ? [] : [...value.violations],
          ...(value.frames === undefined || value.frames.length === 0 ? {} : { frames: [...value.frames] }),
          stored: true,
          generation: mcpGenerationBatch(value.generation),
        },
      };
    },
  };
};

type LogicalTool = "generation_start" | "generation_get" | "generation_update" | "document_apply" | "scene_apply";

type CallOutcome = {
  refused: boolean;
  payload: Record<string, unknown>;
};

type AgentAdapter = {
  name: "mcp" | "opencode";
  call(tool: LogicalTool, input: Record<string, unknown>): Promise<CallOutcome>;
  trace(): string[];
  transportTrace(): string[];
  world: World;
};

const MCP_TOOL_NAME: Record<LogicalTool, string> = {
  generation_start: "artifact_generation_start",
  generation_get: "artifact_generation_get",
  generation_update: "artifact_generation_update",
  document_apply: "document_apply",
  scene_apply: "scene_apply",
};

const connectMcp = async (world: World): Promise<AgentAdapter> => {
  const backend = flowBackend(world);
  const server = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    publicOrigin: PUBLIC_ORIGIN,
  })({ userId: OWNER, scopes: ["artifacts:write", "artifacts:read"] });
  const client = new Client({ name: "generation-agent-flow-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const trace: LogicalTool[] = [];
  return {
    name: "mcp",
    world,
    async call(tool, input) {
      trace.push(tool);
      const result = (await client.callTool({
        name: MCP_TOOL_NAME[tool],
        arguments: input,
      })) as { isError?: boolean; content?: unknown };
      return { refused: result.isError === true, payload: jsonPayloadOf(result) };
    },
    trace: () => [...trace],
    transportTrace: () => trace.map((tool) => `tool:${MCP_TOOL_NAME[tool]}`),
  };
};

const createOpencode = (world: World): AgentAdapter => {
  const backend = flowBackend(world);
  const transportCalls: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
    transportCalls.push(`${method} ${url.pathname.replace(/\/artifacts\/[^/]+\//, "/artifacts/:id/")}`);
    const authorization = new Headers(init?.headers).get("authorization");
    assert.equal(authorization, "Bearer test-token");
    const rewritePath = url.pathname.replace(/^\/api\/v1/, "/api");
    const artifactMatch = /^\/api\/artifacts\/([^/]+)\//.exec(rewritePath);

    const failure = (result: FailureLike): Response => {
      const statusByKind: Record<string, number> = {
        validation: 400,
        invalid_request: 400,
        invalid_operation: 400,
        generation_session_required: 400,
        generation_session_id_mismatch: 400,
        generation_kind_mismatch: 400,
        generation_not_active: 409,
        conflict: 409,
        not_found: 404,
      };
      const error = result.kind === "operation_rejected" ? "invalid_operation" : result.kind;
      return Response.json(
        {
          error,
          message: result.reason,
          ...(result.currentSeq === undefined ? {} : { currentSeq: result.currentSeq }),
          ...(result.opIndex === undefined ? {} : { opIndex: result.opIndex }),
          ...(result.reservationId === undefined ? {} : { reservationId: result.reservationId }),
          ...(result.unavailable === undefined ? {} : { unavailable: result.unavailable }),
          ...(result.remaining === undefined ? {} : { remaining: result.remaining }),
          ...(result.generation === undefined ? {} : { generation: result.generation }),
          ...(result.replayed === undefined ? {} : { replayed: result.replayed }),
          ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
          ...(result.currentProgressSeq === undefined ? {} : { currentProgressSeq: result.currentProgressSeq }),
          ...(result.status === undefined ? {} : { status: result.status }),
        },
        { status: statusByKind[error] ?? 500 },
      );
    };

    if (method === "POST" && rewritePath === "/api/artifacts/generation") {
      assert.ok(body);
      const started = await backend.generationStart!({
        ownerId: OWNER,
        title: String(body.title),
        ...(body.kind === undefined ? {} : { kind: body.kind as "markdown" | "canvas" }),
        ...(body.outline === undefined
          ? {}
          : {
              outline: body.outline as {
                label: string;
                placement?: { pageId?: string; x: number; y: number; w: number; h: number };
              }[],
            }),
        idempotencyKey: String(body.idempotencyKey),
      });
      if (!started.ok) return failure(started as FailureLike);
      return Response.json(
        { ...started.value, url: `${PUBLIC_ORIGIN}/artifact/${started.value.artifactId}` },
        { status: 201 },
      );
    }
    if (method === "GET" && artifactMatch !== null && rewritePath.endsWith("/generation")) {
      const tab = url.searchParams.get("tab") ?? undefined;
      const read = await backend.generationGet!({
        ownerId: OWNER,
        artifactId: artifactMatch[1] as string,
        ...(tab === undefined ? {} : { tabId: tab }),
      });
      if (!read.ok) return failure(read as FailureLike);
      return Response.json({ ...read.value, url: `${PUBLIC_ORIGIN}/artifact/${read.value.artifactId}` });
    }
    if (method === "POST" && artifactMatch !== null && rewritePath.endsWith("/generation/update")) {
      assert.ok(body);
      const tabId = typeof body.tabId === "string" ? body.tabId : "main";
      const session = await world.ports.store.readSession({
        lookup: { artifactId: artifactMatch[1] as string, tabId },
        ownerId: OWNER,
      });
      if (session === null)
        return Response.json({ error: "not_found", message: "generation_not_found" }, { status: 404 });
      if (typeof body.sessionId === "string" && body.sessionId !== session.id)
        return Response.json({ error: "validation", message: "generation_session_id_mismatch" }, { status: 400 });
      const updated = await backend.generationUpdate!({
        ownerId: OWNER,
        sessionId: session.id,
        idempotencyKey: String(body.idempotencyKey),
        ...(body.expectedProgressSeq === undefined ? {} : { expectedProgressSeq: body.expectedProgressSeq as number }),
        mutation: body.mutation as McpGenerationMutation,
      });
      if (!updated.ok) return failure(updated as FailureLike);
      return Response.json({ ...updated.value, url: `${PUBLIC_ORIGIN}/artifact/${updated.value.artifactId}` });
    }
    if (method === "POST" && artifactMatch !== null && rewritePath.endsWith("/document/apply")) {
      assert.ok(body);
      const applied = await backend.documentApply({
        artifactId: artifactMatch[1] as string,
        ownerId: OWNER,
        authorKind: "agent",
        authorId: OWNER,
        baseSeq: Number(body.baseSeq),
        idempotencyKey: String(body.idempotencyKey),
        ops: body.ops as McpDocumentApplyInput["ops"],
        ...(body.tabId === undefined ? {} : { tabId: body.tabId as string }),
        ...(body.generation === undefined
          ? {}
          : { generation: body.generation as McpDocumentApplyInput["generation"] }),
      });
      if (!applied.ok) return failure(applied as FailureLike);
      const value = applied.value;
      return Response.json({
        artifactId: artifactMatch[1] as string,
        tabId: typeof body.tabId === "string" ? body.tabId : "main",
        baseSeq: Number(body.baseSeq),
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
      });
    }
    if (method === "POST" && artifactMatch !== null && rewritePath.endsWith("/scene/apply")) {
      assert.ok(body);
      const applied = await backend.sceneApply({
        artifactId: artifactMatch[1] as string,
        ownerId: OWNER,
        authorKind: "agent",
        authorId: OWNER,
        baseSeq: Number(body.baseSeq),
        idempotencyKey: String(body.idempotencyKey),
        ops: body.ops as McpSceneApplyInput["ops"],
        ...(body.generation === undefined ? {} : { generation: body.generation as McpSceneApplyInput["generation"] }),
      });
      if (!applied.ok) return failure(applied as FailureLike);
      const value = applied.value;
      return Response.json({
        artifactId: artifactMatch[1] as string,
        baseSeq: Number(body.baseSeq),
        seq: value.seq,
        applied: value.applied,
        replayed: value.replayed,
        published: value.published,
        revisionId: value.revisionId,
        publishedSeq: value.publishedSeq,
        publish: value.publish,
        publishFailure: value.publishFailure,
        boxes: value.boxes,
        violations: value.violations,
        ...(value.frames === undefined ? {} : { frames: value.frames }),
        ...(value.stored === undefined ? {} : { stored: value.stored }),
        ...(value.generation === undefined ? {} : { generation: value.generation }),
      });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };

  const api = createArtifactApi({ base: PUBLIC_ORIGIN, token: "test-token", request });
  const auth = {
    api: async <T>(
      operation: (client: ArtifactApi) => Promise<T>,
      _signal?: AbortSignal,
      _scope?: string,
    ): Promise<T> => operation(api),
  };
  const stored = new Map<string, unknown>();
  const events: AssociationEvent[] = [];
  const associations = new Associations(
    {
      get: async (key) => stored.get(key),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    async (event) => {
      events.push(event);
    },
  );
  const context = { sessionID: "s", signal: new AbortController().signal };
  const trace: LogicalTool[] = [];
  return {
    name: "opencode",
    world,
    async call(tool, input) {
      trace.push(tool);
      const result = await executeArtifactTool(tool, input, context, auth, associations);
      const payload = JSON.parse(result.content) as Record<string, unknown>;
      return { refused: typeof payload.error === "string", payload };
    },
    trace: () => [...trace],
    transportTrace: () => [...transportCalls],
  };
};

const draftTextOf = async (world: World, artifactId: string): Promise<string> => {
  const opened = await openDraft({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId,
    now: NOW,
  });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) assert.fail("unreachable");
  if ("doc" in opened.value) assert.fail("expected a text draft");
  return opened.value.text;
};

type NormalizedContext = {
  artifactId: string;
  sessionId: string;
  reservationLabels: Map<string, string>;
};

const mintedBlockPattern = /^b_[0-9a-f]{8}$/;

const normalizeString = (value: string, context: NormalizedContext, minted: Map<string, string>): string => {
  if (context.reservationLabels.has(value)) return `@${context.reservationLabels.get(value)}`;
  if (!mintedBlockPattern.test(value)) return value;
  const placeholder = minted.get(value) ?? `@block#${minted.size + 1}`;
  minted.set(value, placeholder);
  return placeholder;
};

const normalizeValue = (value: unknown, context: NormalizedContext, minted: Map<string, string>): unknown => {
  if (typeof value === "string") return normalizeString(value, context, minted);
  if (Array.isArray(value)) return value.map((entry) => normalizeValue(entry, context, minted));
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (key === "guide" || key === "recovery" || key === "htmlSha256") continue;
      if (key === "artifactId" && entry === context.artifactId) out[key] = "<artifact>";
      else if (key === "sessionId" && entry === context.sessionId) out[key] = "<session>";
      else if (typeof entry === "string" && (context.reservationLabels.has(entry) || mintedBlockPattern.test(entry)))
        out[key] = normalizeString(entry, context, minted);
      else if (key === "url" && typeof entry === "string") out[key] = entry.replace(context.artifactId, "<artifact>");
      else if (key === "shareable" || key === "draftText") continue;
      else out[key] = normalizeValue(entry, context, minted);
    }
    return out;
  }
  return value;
};

const normalizePayload = (value: unknown, context: NormalizedContext): unknown =>
  normalizeValue(value, context, new Map());

type FlowResult = {
  start: Record<string, unknown>;
  deliveries: CallOutcome[];
  trace: string[];
  transportTrace: string[];
  artifactId: string;
  sessionId: string;
  reservations: { id: string; label: string }[];
  draftText: string;
  revisionCount: number;
  publishedSeq: number;
};

const runMarkdownFlow = async (adapter: AgentAdapter, mode: "batches" | "single"): Promise<FlowResult> => {
  const start = await adapter.call("generation_start", {
    title: "Informe",
    kind: "markdown",
    outline: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }],
    idempotencyKey: `start-${mode}`,
  });
  assert.equal(start.refused, false, JSON.stringify(start.payload));
  const artifactId = String(start.payload.artifactId);
  const sessionId = String(start.payload.sessionId);
  assert.equal(start.payload.url, `${PUBLIC_ORIGIN}/artifact/${artifactId}`);
  assert.equal(start.payload.draftSeq, 0);
  const reservations = start.payload.reservations as { id: string; label: string; state: string }[];
  assert.deepEqual(
    reservations.map((reservation) => [reservation.label, reservation.state]),
    [
      ["A", "pending"],
      ["B", "pending"],
      ["C", "pending"],
      ["D", "pending"],
    ],
  );
  const [a, b, c, d] = reservations;
  assert.ok(a && b && c && d);
  const deliveries: CallOutcome[] = [];
  if (mode === "single") {
    const single = await adapter.call("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "batch-all",
      ops: [
        { op: "replace_block", blockId: a.id, markdown: "Sección A entregada." },
        { op: "replace_block", blockId: b.id, markdown: "Sección B uno.\n\nSección B dos." },
        { op: "replace_block", blockId: c.id, markdown: "Sección C entregada." },
        { op: "replace_block", blockId: d.id, markdown: "Sección D final." },
      ],
      generation: { sessionId, close: true },
    });
    deliveries.push(single);
    assert.equal(single.refused, false, JSON.stringify(single.payload));
    const generation = single.payload.generation as Record<string, unknown>;
    assert.equal(generation.status, "completed");
    assert.equal(generation.progressSeq, 1);
    assert.equal(generation.shareableSeq, 1);
    assert.deepEqual([...(generation.completedReservationIds as string[])].sort(), [a.id, b.id, c.id, d.id].sort());
    assert.deepEqual(generation.remaining, []);
  } else {
    const first = await adapter.call("document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "batch-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Sección A entregada." }],
      generation: { sessionId, nextIntent: { label: "B y C", reservationId: b.id } },
    });
    deliveries.push(first);
    assert.equal(first.refused, false, JSON.stringify(first.payload));
    const second = await adapter.call("document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: "batch-bc",
      ops: [
        { op: "replace_block", blockId: b.id, markdown: "Sección B uno.\n\nSección B dos." },
        { op: "replace_block", blockId: c.id, markdown: "Sección C entregada." },
      ],
      generation: { sessionId, nextIntent: { label: "Preparando D", reservationId: d.id } },
    });
    deliveries.push(second);
    assert.equal(second.refused, false, JSON.stringify(second.payload));
    const third = await adapter.call("document_apply", {
      artifactId,
      baseSeq: 2,
      idempotencyKey: "batch-d",
      ops: [{ op: "replace_block", blockId: d.id, markdown: "Sección D final." }],
      generation: { sessionId, close: true },
    });
    deliveries.push(third);
    assert.equal(third.refused, false, JSON.stringify(third.payload));
    assert.equal((first.payload.generation as Record<string, unknown>).progressSeq, 1);
    assert.equal((second.payload.generation as Record<string, unknown>).progressSeq, 2);
    assert.deepEqual((second.payload.generation as Record<string, unknown>).completedReservationIds, [b.id, c.id]);
    const finalGeneration = third.payload.generation as Record<string, unknown>;
    assert.equal(finalGeneration.status, "completed");
    assert.equal(finalGeneration.activity, "idle");
    assert.equal(finalGeneration.currentIntent, null);
    assert.equal(finalGeneration.progressSeq, 3);
    assert.equal(finalGeneration.shareableSeq, 3);
    assert.deepEqual(finalGeneration.remaining, []);
  }
  for (const delivery of deliveries) {
    assert.equal(delivery.payload.published, false);
    assert.equal(delivery.payload.publishedSeq, 0);
    assert.equal(delivery.payload.stored, true);
  }
  const draftText = await draftTextOf(adapter.world, artifactId);
  for (const section of [
    "Sección A entregada.",
    "Sección B uno.",
    "Sección B dos.",
    "Sección C entregada.",
    "Sección D final.",
  ])
    assert.ok(draftText.includes(section), `the draft holds ${section}`);
  assert.equal(draftText.split("Sección A entregada.").length - 1, 1, "a reservation is delivered once");
  const revisionCount = adapter.world.documents.revisions.filter((row) => row.artifactId === artifactId).length;
  const publishedSeq = adapter.world.documents.artifacts.get(artifactId)?.publishedSeq;
  return {
    start: start.payload,
    deliveries,
    trace: adapter.trace(),
    transportTrace: adapter.transportTrace(),
    artifactId,
    sessionId,
    reservations: reservations.map((reservation) => ({ id: reservation.id, label: reservation.label })),
    draftText,
    revisionCount,
    publishedSeq: publishedSeq ?? 0,
  };
};

test("MCP and the OpenCode plugin deliver four markdown reservations as 1+2+1 with four agent calls and parity", async () => {
  const mcp = await connectMcp(createWorld());
  const opencode = createOpencode(createWorld());
  const fromMcp = await runMarkdownFlow(mcp, "batches");
  const fromOpencode = await runMarkdownFlow(opencode, "batches");

  assert.deepEqual(fromMcp.trace, ["generation_start", "document_apply", "document_apply", "document_apply"]);
  assert.deepEqual(fromOpencode.trace, fromMcp.trace);
  assert.equal(fromMcp.revisionCount, 1);
  assert.equal(fromMcp.publishedSeq, 0);
  assert.equal(fromOpencode.revisionCount, 1);
  assert.equal(fromOpencode.publishedSeq, 0);
  assert.equal(fromMcp.draftText, fromOpencode.draftText, "both transports deliver the same draft text");

  assert.deepEqual(
    fromOpencode.transportTrace,
    [
      "POST /api/v1/artifacts/generation",
      "POST /api/v1/artifacts/:id/document/apply",
      "POST /api/v1/artifacts/:id/document/apply",
      "POST /api/v1/artifacts/:id/document/apply",
    ],
    "one HTTP call per agent call and no control call per section",
  );
  assert.equal(fromOpencode.transportTrace.length, fromOpencode.trace.length);

  const context = (flow: FlowResult): NormalizedContext => ({
    artifactId: flow.artifactId,
    sessionId: flow.sessionId,
    reservationLabels: new Map(flow.reservations.map((reservation) => [reservation.id, reservation.label])),
  });
  assert.deepEqual(
    normalizePayload(fromOpencode.start, context(fromOpencode)),
    normalizePayload(fromMcp.start, context(fromMcp)),
  );
  assert.equal(fromMcp.deliveries.length, 3);
  for (let index = 0; index < fromMcp.deliveries.length; index += 1) {
    assert.deepEqual(
      normalizePayload(fromOpencode.deliveries[index]?.payload, context(fromOpencode)),
      normalizePayload(fromMcp.deliveries[index]?.payload, context(fromMcp)),
      `batch ${index + 1} answers the same payload through both transports`,
    );
  }
});

test("MCP and the OpenCode plugin deliver four reservations in one batch in two agent calls", async () => {
  const mcp = await connectMcp(createWorld());
  const opencode = createOpencode(createWorld());
  const fromMcp = await runMarkdownFlow(mcp, "single");
  const fromOpencode = await runMarkdownFlow(opencode, "single");
  assert.deepEqual(fromMcp.trace, ["generation_start", "document_apply"]);
  assert.deepEqual(fromOpencode.trace, fromMcp.trace);
  assert.deepEqual(fromOpencode.transportTrace, [
    "POST /api/v1/artifacts/generation",
    "POST /api/v1/artifacts/:id/document/apply",
  ]);
  assert.equal(fromMcp.draftText, fromOpencode.draftText);
  const context = (flow: FlowResult): NormalizedContext => ({
    artifactId: flow.artifactId,
    sessionId: flow.sessionId,
    reservationLabels: new Map(flow.reservations.map((reservation) => [reservation.id, reservation.label])),
  });
  assert.deepEqual(
    normalizePayload(fromOpencode.deliveries[0]?.payload, context(fromOpencode)),
    normalizePayload(fromMcp.deliveries[0]?.payload, context(fromMcp)),
  );
});

const runWithdrawalFlow = async (
  adapter: AgentAdapter,
): Promise<{
  trace: string[];
  transportTrace: string[];
  artifactId: string;
  sessionId: string;
  reservations: { id: string; label: string }[];
  draftText: string;
  outcomes: CallOutcome[];
}> => {
  const start = await adapter.call("generation_start", {
    title: "Informe",
    kind: "markdown",
    outline: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }],
    idempotencyKey: "start-withdraw",
  });
  assert.equal(start.refused, false, JSON.stringify(start.payload));
  const artifactId = String(start.payload.artifactId);
  const sessionId = String(start.payload.sessionId);
  const [a, b, c, d] = start.payload.reservations as { id: string; label: string }[];
  assert.ok(a && b && c && d);
  const outcomes: CallOutcome[] = [];

  const firstPayload = {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "batch-a",
    ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A firme." }],
    generation: { sessionId },
  };
  const first = await adapter.call("document_apply", firstPayload);
  outcomes.push(first);
  assert.equal(first.refused, false, JSON.stringify(first.payload));
  const firstGeneration = first.payload.generation as Record<string, unknown>;
  assert.equal(firstGeneration.progressSeq, 1);
  assert.deepEqual(firstGeneration.completedReservationIds, [a.id]);

  const retry = await adapter.call("document_apply", firstPayload);
  outcomes.push(retry);
  assert.equal(retry.refused, false, JSON.stringify(retry.payload));
  assert.equal(retry.payload.replayed, true);
  assert.equal(retry.payload.seq, first.payload.seq);
  assert.equal((retry.payload.generation as Record<string, unknown>).progressSeq, 1);
  assert.equal((retry.payload.generation as Record<string, unknown>).shareableSeq, 1);
  const draftAfterRetry = await draftTextOf(adapter.world, artifactId);
  assert.equal(draftAfterRetry.split("Contenido A firme.").length - 1, 1, "a replay never writes twice");

  const mismatch = await adapter.call("document_apply", {
    artifactId,
    baseSeq: 1,
    idempotencyKey: "batch-a",
    ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B tarde." }],
    generation: { sessionId },
  });
  outcomes.push(mismatch);
  assert.equal(mismatch.refused, true);
  assert.equal(mismatch.payload.error, "invalid_operation");
  assert.equal(mismatch.payload.message, "request_payload_mismatch");

  const withdraw = await adapter.call("generation_update", {
    artifactId,
    tabId: "main",
    idempotencyKey: "withdraw-c",
    mutation: { kind: "withdraw", reservationIds: [c.id] },
  });
  outcomes.push(withdraw);
  assert.equal(withdraw.refused, false, JSON.stringify(withdraw.payload));
  assert.deepEqual(withdraw.payload.reservationsWithdrawn, [c.id]);
  const withdrawnSnapshot = withdraw.payload as unknown as McpGenerationSnapshot;
  assert.equal(withdrawnSnapshot.reservations.find((reservation) => reservation.id === c.id)?.state, "withdrawn");

  const beforeRejected = await draftTextOf(adapter.world, artifactId);
  const rejected = await adapter.call("document_apply", {
    artifactId,
    baseSeq: 1,
    idempotencyKey: "batch-bc",
    ops: [
      { op: "replace_block", blockId: b.id, markdown: "Contenido B." },
      { op: "replace_block", blockId: c.id, markdown: "Contenido C tarde." },
    ],
    generation: { sessionId },
  });
  outcomes.push(rejected);
  assert.equal(rejected.refused, true);
  assert.equal(rejected.payload.error, "invalid_operation");
  assert.equal(rejected.payload.message, "reservation_withdrawn");
  assert.deepEqual(rejected.payload.unavailable, [{ reservationId: c.id, reason: "withdrawn" }]);
  assert.deepEqual(rejected.payload.remaining, [b.id, d.id]);
  const rejectedGeneration = rejected.payload.generation as Record<string, unknown>;
  assert.equal(rejectedGeneration.progressSeq, withdrawnSnapshot.progressSeq, "a refused batch changes nothing");
  assert.deepEqual(await draftTextOf(adapter.world, artifactId), beforeRejected);

  const retryPending = await adapter.call("document_apply", {
    artifactId,
    baseSeq: 1,
    idempotencyKey: "batch-bd",
    ops: [
      { op: "replace_block", blockId: b.id, markdown: "Contenido B." },
      { op: "replace_block", blockId: d.id, markdown: "Contenido D." },
    ],
    generation: { sessionId, close: true },
  });
  outcomes.push(retryPending);
  assert.equal(retryPending.refused, false, JSON.stringify(retryPending.payload));
  const finalGeneration = retryPending.payload.generation as Record<string, unknown>;
  assert.equal(finalGeneration.status, "completed");
  assert.deepEqual(finalGeneration.remaining, []);
  assert.deepEqual([...(finalGeneration.completedReservationIds as string[])].sort(), [b.id, d.id].sort());

  const draftText = await draftTextOf(adapter.world, artifactId);
  assert.ok(draftText.includes("Contenido A firme."));
  assert.ok(draftText.includes("Contenido B."));
  assert.ok(draftText.includes("Contenido D."));
  assert.equal(draftText.includes("Contenido C"), false, "the withdrawn reservation was never delivered");
  assert.equal(draftText.split("Contenido A firme.").length - 1, 1);
  const revisions = adapter.world.documents.revisions.filter((row) => row.artifactId === artifactId).length;
  assert.equal(revisions, 1, "delivery never publishes a historical revision");
  return {
    trace: adapter.trace(),
    transportTrace: adapter.transportTrace(),
    artifactId,
    sessionId,
    reservations: [a, b, c, d].map((reservation) => ({ id: reservation.id, label: reservation.label })),
    draftText,
    outcomes,
  };
};

test("a lost reply replays, a withdrawn reservation refuses atomically and only pending ids retry, with MCP/plugin parity", async () => {
  const mcp = await connectMcp(createWorld());
  const opencode = createOpencode(createWorld());
  const fromMcp = await runWithdrawalFlow(mcp);
  const fromOpencode = await runWithdrawalFlow(opencode);
  assert.deepEqual(fromMcp.trace, [
    "generation_start",
    "document_apply",
    "document_apply",
    "document_apply",
    "generation_update",
    "document_apply",
    "document_apply",
  ]);
  assert.deepEqual(fromOpencode.trace, fromMcp.trace);
  assert.equal(fromMcp.draftText, fromOpencode.draftText);
  assert.deepEqual(fromOpencode.transportTrace, [
    "POST /api/v1/artifacts/generation",
    "POST /api/v1/artifacts/:id/document/apply",
    "POST /api/v1/artifacts/:id/document/apply",
    "POST /api/v1/artifacts/:id/document/apply",
    "POST /api/v1/artifacts/:id/generation/update",
    "POST /api/v1/artifacts/:id/document/apply",
    "POST /api/v1/artifacts/:id/document/apply",
  ]);
  const contextOf = (flow: typeof fromMcp): NormalizedContext => ({
    artifactId: flow.artifactId,
    sessionId: flow.sessionId,
    reservationLabels: new Map(flow.reservations.map((reservation) => [reservation.id, reservation.label])),
  });
  const mcpContext = contextOf(fromMcp);
  const opencodeContext = contextOf(fromOpencode);
  const comparable = (outcome: CallOutcome, context: NormalizedContext) => {
    const payload = normalizePayload(outcome.payload, context) as Record<string, unknown>;
    if (!outcome.refused) return { refused: false, keys: Object.keys(payload).sort() };
    return {
      refused: true,
      error: payload.error,
      message: payload.message,
      unavailable: payload.unavailable,
      remaining: payload.remaining,
    };
  };
  for (let index = 0; index < fromMcp.outcomes.length; index += 1) {
    if (fromMcp.outcomes[index]?.refused === false)
      assert.deepEqual(
        Object.keys(fromOpencode.outcomes[index]?.payload ?? {}).sort(),
        Object.keys(fromMcp.outcomes[index]?.payload ?? {}).sort(),
        `call ${index + 1} answers the same success fields through both transports`,
      );
    else
      assert.deepEqual(
        comparable(fromOpencode.outcomes[index] as CallOutcome, opencodeContext),
        comparable(fromMcp.outcomes[index] as CallOutcome, mcpContext),
        `call ${index + 1} refuses the same way through both transports`,
      );
  }
});

const htmlFrameOf = (id: string, x: number, y: number, w: number, h: number, page = "page-1") => ({
  id,
  name: `Frame ${id}`,
  x,
  y,
  w,
  h,
  html: `<!doctype html><html><body><h1>${id}</h1></body></html>`,
  mode: "fixed" as const,
  page,
});

const runCanvasFlow = async (
  adapter: AgentAdapter,
): Promise<{
  start: Record<string, unknown>;
  applied: CallOutcome;
  trace: string[];
  transportTrace: string[];
  reservations: { id: string; label: string }[];
  frames: string[];
  publishedSeq: number;
  revisionCount: number;
  artifactId: string;
  sessionId: string;
}> => {
  const start = await adapter.call("generation_start", {
    title: "Landing",
    kind: "canvas",
    outline: [
      { label: "Portada", placement: { pageId: "page-1", x: 10, y: 20, w: 300, h: 200 } },
      { label: "Detalle" },
      { label: "Precios" },
      { label: "Cierre" },
    ],
    idempotencyKey: "start-canvas",
  });
  assert.equal(start.refused, false, JSON.stringify(start.payload));
  const artifactId = String(start.payload.artifactId);
  const sessionId = String(start.payload.sessionId);
  const reservations = start.payload.reservations as {
    id: string;
    label: string;
    placement?: { x: number; y: number; w: number; h: number };
  }[];
  assert.equal(reservations.length, 4);
  assert.deepEqual(reservations[0]?.placement, { pageId: "page-1", x: 10, y: 20, w: 300, h: 200 });
  const [portada, detalle, precios, cierre] = reservations;
  assert.ok(portada && detalle && precios && cierre);
  const applied = await adapter.call("scene_apply", {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "canvas-all",
    ops: [
      {
        op: "add_frame",
        frame: htmlFrameOf(
          portada.id,
          portada.placement?.x ?? 0,
          portada.placement?.y ?? 0,
          portada.placement?.w ?? 300,
          portada.placement?.h ?? 200,
        ),
      },
      { op: "add_frame", frame: htmlFrameOf(detalle.id, 400, 20, 120, 90) },
      { op: "add_frame", frame: htmlFrameOf(precios.id, 600, 20, 140, 90) },
      { op: "add_frame", frame: htmlFrameOf(cierre.id, 800, 20, 140, 90) },
    ],
    generation: { sessionId, close: true },
  });
  assert.equal(applied.refused, false, JSON.stringify(applied.payload));
  const generation = applied.payload.generation as Record<string, unknown>;
  assert.equal(generation.status, "completed");
  assert.equal(generation.progressSeq, 1);
  assert.equal(generation.shareableSeq, 1);
  assert.equal((generation.remaining as readonly unknown[]).length, 0);
  const opened = await openDraft({
    store: adapter.world.ports.documents,
    artifactStore: adapter.world.ports.artifactStore,
    artifactId,
    now: NOW,
  });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) assert.fail("unreachable");
  const scene = opened.value.scene as { frames: { id: string }[] };
  return {
    start: start.payload,
    applied,
    trace: adapter.trace(),
    transportTrace: adapter.transportTrace(),
    reservations: reservations.map((reservation) => ({ id: reservation.id, label: reservation.label })),
    frames: scene.frames.map((frame) => frame.id),
    publishedSeq: adapter.world.documents.artifacts.get(artifactId)?.publishedSeq ?? 0,
    revisionCount: adapter.world.documents.revisions.filter((row) => row.artifactId === artifactId).length,
    artifactId,
    sessionId,
  };
};

test("MCP and the OpenCode plugin deliver four canvas reservations in one batch with parity", async () => {
  const mcp = await connectMcp(createWorld());
  const opencode = createOpencode(createWorld());
  const fromMcp = await runCanvasFlow(mcp);
  const fromOpencode = await runCanvasFlow(opencode);
  assert.deepEqual(fromMcp.trace, ["generation_start", "scene_apply"]);
  assert.deepEqual(fromOpencode.trace, fromMcp.trace);
  assert.deepEqual(fromOpencode.transportTrace, [
    "POST /api/v1/artifacts/generation",
    "POST /api/v1/artifacts/:id/scene/apply",
  ]);
  assert.equal(fromMcp.revisionCount, 1);
  assert.equal(fromMcp.publishedSeq, 0);
  assert.equal(fromOpencode.revisionCount, 1);
  assert.equal(fromOpencode.publishedSeq, 0);
  assert.deepEqual(
    [...fromMcp.frames].sort(),
    fromMcp.reservations.map((reservation) => reservation.id).sort(),
    "every planned reservation became a frame",
  );
  assert.deepEqual(
    [...fromOpencode.frames].sort(),
    fromOpencode.reservations.map((reservation) => reservation.id).sort(),
    "every planned reservation became a frame through the plugin too",
  );
  const context = (flow: typeof fromMcp): NormalizedContext => ({
    artifactId: flow.artifactId,
    sessionId: flow.sessionId,
    reservationLabels: new Map(flow.reservations.map((reservation) => [reservation.id, reservation.label])),
  });
  const withoutUrl = (payload: Record<string, unknown>) => {
    const { url: _url, ...rest } = payload;
    return rest;
  };
  assert.deepEqual(
    normalizePayload(fromOpencode.start, context(fromOpencode)),
    normalizePayload(fromMcp.start, context(fromMcp)),
  );
  assert.deepEqual(
    normalizePayload(withoutUrl(fromOpencode.applied.payload), context(fromOpencode)),
    normalizePayload(withoutUrl(fromMcp.applied.payload), context(fromMcp)),
    "the canvas delivery answers the same fields through both transports",
  );
  assert.equal(typeof fromMcp.applied.payload.url, "string", "MCP still answers the viewer link");
});

test("the plugin wrapper reads session state and recovers through generation_get without a lost session", async () => {
  const adapter = createOpencode(createWorld());
  const start = await adapter.call("generation_start", {
    title: "Informe",
    kind: "markdown",
    outline: [{ label: "A" }, { label: "B" }],
    idempotencyKey: "start-get",
  });
  assert.equal(start.refused, false, JSON.stringify(start.payload));
  const artifactId = String(start.payload.artifactId);
  const sessionId = String(start.payload.sessionId);
  const read = await adapter.call("generation_get", { artifactId, tabId: "main" });
  assert.equal(read.refused, false, JSON.stringify(read.payload));
  assert.equal(read.payload.sessionId, sessionId);
  assert.equal(read.payload.artifact_id, undefined);
  assert.equal(read.payload.artifactId, artifactId);
  assert.equal(read.payload.url, `${PUBLIC_ORIGIN}/artifact/${artifactId}`);
  assert.deepEqual(adapter.transportTrace(), [
    "POST /api/v1/artifacts/generation",
    "GET /api/v1/artifacts/:id/generation",
  ]);
  const missing = await adapter.call("generation_get", { artifactId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(missing.refused, true);
  assert.equal(missing.payload.error, "not_found");
});
