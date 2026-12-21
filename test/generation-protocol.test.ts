import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { canonicalScene, type Scene } from "@artiflow/domain/scene";
import type { DocumentOperation } from "@artiflow/domain/document-operations";
import type { SceneOperation } from "@artiflow/domain/scene-operations";
import { ARTIFACT_TOOL_NAMES, DOCUMENT_TOOL_NAMES, SCENE_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import {
  type McpBackend,
  type McpDocumentApplied,
  type McpGenerationBatch,
  type McpGenerationSnapshot,
  type McpGenerationUpdateResult,
  type McpSceneApplied,
} from "@artiflow/mcp-server/ports";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  applyOperations,
  completeReservations,
  ensureBlocks,
  openDraft,
  type BlockRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  deliverGenerationDocument,
  deliverGenerationScene,
  type GenerationDeliveryFailure,
  type GenerationDeliveryResult,
  type GenerationDeliveryValue,
} from "../apps/api/src/domain/generation/delivery.ts";
import {
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationPorts,
  type GenerationUpdateValue,
} from "../apps/api/src/domain/generation/service.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/domain/generation/live.ts";
import type { GenerationResult, GenerationSnapshot } from "../apps/api/src/domain/generation/model.ts";
import { requiredScope } from "../apps/api/src/routes/v1/scopes.ts";
import { NOW, OWNER, OTHER, createWorld, type World } from "./generation-fakes.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};
const noopDatabase = {} as unknown as Database;

const valueOf = <T>(result: GenerationResult<T>, label: string): T => {
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : `${result.kind}/${result.reason}`}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const deliveryValueOf = (result: GenerationDeliveryResult, label: string): GenerationDeliveryValue => {
  assert.equal("ok" in result && result.ok, true, `${label}: ${JSON.stringify(result)}`);
  if (!("ok" in result) || !result.ok) assert.fail("unreachable");
  return result.value;
};

const deliveryFailureOf = (result: GenerationDeliveryResult, label: string): GenerationDeliveryFailure => {
  assert.equal("ok" in result && result.ok, false, `${label}: expected delivery refusal`);
  if (!("ok" in result) || result.ok || "mode" in result) assert.fail("unreachable");
  return result;
};

const deliveryPorts = (world: World) => ({
  store: world.store,
  documents: world.ports.documents,
  artifactStore: world.ports.artifactStore,
});

const startSession = async (
  world: World,
  input: Partial<Parameters<typeof startGeneration>[1]> = {},
): Promise<GenerationSnapshot> =>
  valueOf(
    await startGeneration(world.ports, {
      ownerId: OWNER,
      idempotencyKey: `start-${randomUUID()}`,
      kind: "doc",
      title: "Informe",
      ...input,
    }),
    "start generation",
  );

const updateOk = async (
  world: World,
  target: { sessionId: string } | { artifactId: string; tabId?: string },
  mutation: Parameters<typeof updateGeneration>[1]["mutation"],
  extra: { idempotencyKey?: string; ownerId?: string } = {},
): Promise<GenerationUpdateValue> =>
  valueOf(
    await updateGeneration(world.ports, {
      ownerId: extra.ownerId ?? OWNER,
      target,
      ...(extra.idempotencyKey === undefined ? {} : { idempotencyKey: extra.idempotencyKey }),
      mutation,
    }),
    "update generation",
  );

const liveLedgerOf = async (world: World, artifactId: string, tabId = "main"): Promise<BlockRecord[]> => {
  const ensured = await ensureBlocks({ store: world.ports.documents, artifactId, tabId });
  assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
  if (!ensured.ok) assert.fail("unreachable");
  return ensured.value.filter((row) => row.deletedAt === null).sort((a, b) => a.ordinal - b.ordinal);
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

const humanApply = async (
  world: World,
  artifactId: string,
  ops: DocumentOperation[],
  key: string,
  baseSeq: number,
): Promise<void> => {
  const applied = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq,
    idempotencyKey: key,
    ops,
    now: NOW,
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
};

const artifactRevisionState = (world: World, artifactId: string) => {
  const artifact = world.documents.artifacts.get(artifactId);
  assert.ok(artifact, "artifact exists");
  return {
    currentRevisionId: artifact.currentRevisionId,
    publishedSeq: artifact.publishedSeq,
    revisionCount: world.documents.revisions.filter((row) => row.artifactId === artifactId).length,
  };
};







const htmlFrameOf = (id: string, x = 0, y = 0, w = 100, h = 80, page = "page-1") => ({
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

const nodeFrameOf = (id: string, x = 0, y = 0, w = 100, h = 80) => ({
  id,
  name: `Frame ${id}`,
  x,
  y,
  w,
  h,
  nodes: [{ id: `${id}-n1`, type: "rect" as const, x: 0, y: 0, w: 20, h: 20, fill: "#eeeeee" }],
});

const draftSceneOf = async (world: World, artifactId: string): Promise<Scene> => {
  const opened = await openDraft({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId,
    now: NOW,
  });
  assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
  if (!opened.ok) assert.fail("unreachable");
  assert.ok(opened.value.scene);
  return opened.value.scene as unknown as Scene;
};

test("canvas delivery projects frames, enforces placement and privacy, and supports node frames", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-canvas",
    kind: "canvas",
    title: "Landing",
    outline: [
      { label: "Portada", placement: { pageId: "page-1", x: 10, y: 20, w: 300, h: 200 } },
      { label: "Detalle" },
      { label: "Extra" },
    ],
  });
  const [portada, detalle, extra] = snapshot.reservations;
  assert.ok(portada && detalle && extra);
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);
  const mismatch = deliveryFailureOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-bad-placement",
      ops: [
        {
          op: "add_frame",
          frame: htmlFrameOf(portada.id, 11, 20, 300, 200),
        },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "placement mismatch",
  );
  assert.equal(mismatch.kind, "operation_rejected");
  assert.equal(mismatch.reason, "reservation_placement_mismatch");
  assert.equal(mismatch.reservationId, portada.id);
  assert.deepEqual(mismatch.remaining, [portada.id, detalle.id, extra.id]);

  const first = deliveryValueOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-portada",
      ops: [{ op: "add_frame", frame: htmlFrameOf(portada.id, 10, 20, 300, 200) }],
      generation: {
        sessionId: snapshot.sessionId,
        nextIntent: { label: "Sigo con detalle", reservationId: detalle.id },
      },
    }),
    "deliver portada",
  );
  assert.equal(first.kind, "canvas");
  assert.equal(first.stored, true);
  assert.equal(first.published, false);
  assert.equal(first.generation.progressSeq, 1);
  assert.equal(first.generation.shareableSeq, 1);
  assert.equal(first.generation.draftSeq, 1);
  assert.deepEqual(first.generation.currentIntent, { label: "Sigo con detalle", reservationId: detalle.id });
  assert.equal(first.frames?.[0]?.id, portada.id);
  assert.equal((await draftSceneOf(world, snapshot.artifactId)).frames[0]?.id, portada.id);
  assert.deepEqual(await artifactRevisionState(world, snapshot.artifactId), revisionBefore);

  const humanFrame = await applyOperations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "canvas-human-private",
    ops: [{ op: "add_frame", frame: nodeFrameOf("human-private") } as SceneOperation],
    now: NOW,
  });
  assert.equal(humanFrame.ok, true, humanFrame.ok ? "" : humanFrame.reason);

  const second = deliveryValueOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 2,
      idempotencyKey: "canvas-detalle-extra",
      ops: [
        { op: "add_frame", frame: nodeFrameOf(detalle.id, 400, 20, 120, 90) },
        { op: "add_frame", frame: htmlFrameOf(extra.id, 600, 20, 140, 90) },
      ],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
    "deliver detalle and extra",
  );
  assert.equal(second.generation.progressSeq, 2);
  assert.equal(second.generation.shareableSeq, 2);
  assert.equal(second.generation.status, "completed");
  assert.deepEqual(second.generation.completedReservationIds, [detalle.id, extra.id]);
  const sceneAfter = await draftSceneOf(world, snapshot.artifactId);
  assert.deepEqual(
    sceneAfter.frames.map((frame) => frame.id),
    [portada.id, "human-private", detalle.id, extra.id],
  );
  const sessionAfter = world.store.sessions.get(snapshot.sessionId);
  assert.ok(sessionAfter && "scene" in sessionAfter.shareable);
  const shareableIds = sessionAfter.shareable.scene.frames.map((frame: { id: string }) => frame.id);
  assert.deepEqual(shareableIds, [portada.id, detalle.id, extra.id]);
  assert.equal(
    sessionAfter.shareable.frames.some((frame) => frame.frameId === "human-private"),
    false,
  );
  assert.deepEqual(await artifactRevisionState(world, snapshot.artifactId), revisionBefore);
});

test("canvas generation delivery accepts HTML5 screens with optional final end tags", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-canvas-optional-html",
    kind: "canvas",
    title: "Canvas opcional",
    outline: [{ label: "Portada", placement: { pageId: "page-1", x: 0, y: 0, w: 100, h: 80 } }],
  });
  const a = snapshot.reservations[0];
  assert.ok(a);
  const html = "<h1>Hola</h1><p>Texto";
  const delivered = deliveryValueOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-optional-html",
      ops: [{ op: "add_frame", frame: { ...htmlFrameOf(a.id), html } }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
    "optional end tags",
  );
  assert.equal(delivered.generation.status, "completed");
  assert.equal(delivered.frames?.[0]?.id, a.id);
  const draft = await draftSceneOf(world, snapshot.artifactId);
  assert.equal((draft.frames.find((frame) => frame.id === a.id) as { html?: string } | undefined)?.html, html);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session && "scene" in session.shareable);
  assert.equal((session.shareable.scene.frames[0] as { html?: string }).html, html);
});

test("canvas generation delivery rejects truncated artboard html without consuming the reservation", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-canvas-truncated-html",
    kind: "canvas",
    title: "Canvas truncado",
    outline: [{ label: "Portada", placement: { pageId: "page-1", x: 0, y: 0, w: 100, h: 80 } }],
  });
  const a = snapshot.reservations[0];
  assert.ok(a);
  const sessionBefore = structuredClone(world.store.sessions.get(snapshot.sessionId));
  const draftBefore = await draftSceneOf(world, snapshot.artifactId);
  const failed = deliveryFailureOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-truncated-html",
      ops: [
        {
          op: "add_frame",
          frame: {
            ...htmlFrameOf(a.id),
            html: "<!doctype html><html><head><style>body{",
          },
        },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "truncated artboard html",
  );
  assert.equal(failed.kind, "operation_rejected");
  assert.equal(failed.reason, "invalid_artboard_html");
  assert.equal(failed.opIndex, 0);
  assert.deepEqual(world.store.sessions.get(snapshot.sessionId), sessionBefore);
  assert.deepEqual(await draftSceneOf(world, snapshot.artifactId), draftBefore);
  assert.equal(failed.generation?.reservations.find((reservation) => reservation.id === a.id)?.state, "pending");
});

test("canvas delivery rejects prior withdrawal atomically, replays idempotently and validates placement page", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-canvas-reject",
    kind: "canvas",
    title: "Canvas",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  await updateOk(world, { sessionId: snapshot.sessionId }, { kind: "withdraw", reservationIds: [b.id] });
  const draftBefore = await draftSceneOf(world, snapshot.artifactId);
  const sessionBefore = structuredClone(world.store.sessions.get(snapshot.sessionId));
  const rejected = deliveryFailureOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-batch",
      ops: [
        { op: "add_frame", frame: htmlFrameOf(a.id) },
        { op: "add_frame", frame: htmlFrameOf(b.id) },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "canvas batch with withdrawn",
  );
  assert.equal(rejected.kind, "operation_rejected");
  assert.deepEqual(rejected.unavailable, [{ reservationId: b.id, reason: "withdrawn" }]);
  assert.deepEqual(rejected.remaining, [a.id]);
  assert.deepEqual(await draftSceneOf(world, snapshot.artifactId), draftBefore);
  assert.deepEqual(world.store.sessions.get(snapshot.sessionId), sessionBefore);

  const batch = {
    artifactId: snapshot.artifactId,
    ownerId: OWNER,
    authorKind: "agent" as const,
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "canvas-live",
    ops: [{ op: "add_frame" as const, frame: htmlFrameOf(a.id) }],
    generation: { sessionId: snapshot.sessionId, nextIntent: null },
  };
  const first = deliveryValueOf(await deliverGenerationScene(deliveryPorts(world), batch), "canvas live");
  assert.equal(first.generation.progressSeq, 2);
  assert.equal(first.generation.shareableSeq, 1);
  assert.equal(first.generation.currentIntent, null);
  const replay = deliveryValueOf(await deliverGenerationScene(deliveryPorts(world), batch), "canvas replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.generation.progressSeq, 2);
  const hash = deliveryValueOf(await deliverGenerationScene(deliveryPorts(world), batch), "canvas replay again");
  assert.equal(hash.replayed, true);
  assert.equal((await draftSceneOf(world, snapshot.artifactId)).frames.length, 1);
  assert.deepEqual(await artifactRevisionState(world, snapshot.artifactId), {
    currentRevisionId: world.documents.artifacts.get(snapshot.artifactId)?.currentRevisionId,
    publishedSeq: 0,
    revisionCount: 1,
  });
  const canonical = canonicalScene(await draftSceneOf(world, snapshot.artifactId));
  assert.equal(canonical.includes(a.id), true);
});

const connectTools = async (
  backend: McpBackend,
  scopes: string[] = ["artifacts:write", "artifacts:read"],
  publicOrigin?: string,
) => {
  const server = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(publicOrigin === undefined ? {} : { publicOrigin }),
  })({ userId: OWNER, scopes });
  const client = new Client({ name: "generation-protocol-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const tools = (await client.listTools()).tools as unknown as {
    name: string;
    description?: string;
    annotations?: { readOnlyHint?: boolean };
    _meta?: Record<string, unknown>;
  }[];
  return {
    call: async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: unknown;
        structuredContent?: unknown;
        _meta?: Record<string, unknown>;
      };
      return result;
    },
    names: tools.map((tool) => tool.name),
    tools,
  };
};

const generationSnapshotFixture = (overrides: Partial<McpGenerationSnapshot> = {}): McpGenerationSnapshot => ({
  sessionId: "session-1",
  artifactId: "artifact-1",
  tabId: "main",
  kind: "doc",
  title: "Informe",
  status: "active",
  activity: "working",
  currentIntent: null,
  progressSeq: 0,
  shareableSeq: 0,
  reservations: [{ id: "b_12345678", label: "Intro", state: "pending" }],
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  lastActivityAt: NOW.toISOString(),
  closedAt: null,
  draftSeq: 0,
  publishedSeq: 0,
  ...overrides,
});




test("v1 scope rules cover the new generation and document apply routes", () => {
  const artifactId = "22222222-2222-4222-8222-222222222222";
  assert.equal(requiredScope("POST", "/api/artifacts/generation"), "artifacts:write");
  assert.equal(requiredScope("GET", `/api/artifacts/${artifactId}/generation`), "artifacts:read");
  assert.equal(requiredScope("POST", `/api/artifacts/${artifactId}/generation/update`), "artifacts:write");
  assert.equal(requiredScope("POST", `/api/artifacts/${artifactId}/document/apply`), "artifacts:write");
  assert.equal(requiredScope("DELETE", `/api/artifacts/${artifactId}/generation`), null);
  assert.equal(requiredScope("PUT", `/api/artifacts/${artifactId}/document/apply`), null);
});




test("concurrent canvas deliveries on distinct reservations keep both frames in shareable", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "concurrent-canvas",
    kind: "canvas",
    title: "Canvas concurrente",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);
  const originalRecord = world.store.recordBatch.bind(world.store);
  let signalRecorded!: () => void;
  const recorded = new Promise<void>((resolve) => {
    signalRecorded = resolve;
  });
  let releaseRecord!: () => void;
  const recordGate = new Promise<void>((resolve) => {
    releaseRecord = resolve;
  });
  let paused = false;
  world.store.recordBatch = async (input) => {
    const result = await originalRecord(input);
    if (!paused && input.status === "content_applied") {
      paused = true;
      signalRecorded();
      await recordGate;
    }
    return result;
  };
  const pendingA = deliverGenerationScene(deliveryPorts(world), {
    artifactId: snapshot.artifactId,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "canvas-concurrent-a",
    ops: [{ op: "add_frame", frame: htmlFrameOf(a.id) }],
    generation: { sessionId: snapshot.sessionId },
  });
  await recorded;
  const resultB = deliveryValueOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "canvas-concurrent-b",
      ops: [{ op: "add_frame", frame: nodeFrameOf(b.id) }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "canvas concurrent B",
  );
  assert.equal(resultB.generation.progressSeq, 1);
  releaseRecord();
  const resultA = deliveryValueOf(await pendingA, "canvas concurrent A");
  assert.equal(resultA.generation.progressSeq, 2);
  const session = await world.ports.store.readSession({
    lookup: { sessionId: snapshot.sessionId },
    ownerId: OWNER,
  });
  assert.ok(session);
  if (!("scene" in session.shareable)) assert.fail("expected canvas shareable");
  const shareableFrameIds = session.shareable.scene.frames.map((frame) => frame.id);
  assert.equal(shareableFrameIds.includes(a.id), true);
  assert.equal(shareableFrameIds.includes(b.id), true);
  assert.deepEqual(session.shareable.frames.map((frame) => frame.frameId).sort(), [a.id, b.id].sort());
  assert.equal(
    session.reservations.every((reservation) => reservation.state === "completed"),
    true,
  );
  assert.equal(session.progressSeq, 2);
  assert.equal(session.shareableSeq, 2);
  const draftScene = await draftSceneOf(world, snapshot.artifactId);
  assert.deepEqual(draftScene.frames.map((frame) => frame.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(artifactRevisionState(world, snapshot.artifactId), revisionBefore);
});







test("canvas append reservation is deliverable even though the shareable has no frame yet", async () => {
  const world = createWorld();
  const started = await startSession(world, {
    idempotencyKey: "canvas-append-delivery",
    kind: "canvas",
    title: "Canvas append",
  });
  const revisionBefore = artifactRevisionState(world, started.artifactId);
  const appended = await updateOk(
    world,
    { sessionId: started.sessionId },
    {
      kind: "append",
      reservations: [{ label: "Portada", placement: { pageId: "page-1", x: 5, y: 6, w: 120, h: 80 } }],
    },
    { idempotencyKey: "canvas-append-delivery-add" },
  );
  assert.equal(appended.snapshot.progressSeq, 1);
  assert.equal(appended.snapshot.shareableSeq, 0);
  const added = appended.reservationsAdded[0];
  assert.ok(added);
  const sessionBeforeDelivery = world.store.sessions.get(started.sessionId);
  assert.ok(sessionBeforeDelivery && "scene" in sessionBeforeDelivery.shareable);
  assert.deepEqual(sessionBeforeDelivery.shareable.frames, []);
  const delivered = deliveryValueOf(
    await deliverGenerationScene(deliveryPorts(world), {
      artifactId: started.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "canvas-append-delivery-frame",
      ops: [{ op: "add_frame", frame: htmlFrameOf(added.id, 5, 6, 120, 80) }],
      generation: { sessionId: started.sessionId },
    }),
    "deliver appended canvas reservation",
  );
  assert.equal(delivered.generation.progressSeq, 2);
  assert.equal(delivered.generation.shareableSeq, 1);
  assert.deepEqual(delivered.generation.completedReservationIds, [added.id]);
  const sessionAfter = world.store.sessions.get(started.sessionId);
  assert.ok(sessionAfter && "scene" in sessionAfter.shareable);
  assert.equal(
    sessionAfter.shareable.scene.frames.some((frame) => frame.id === added.id),
    true,
  );
  assert.equal(sessionAfter.reservations.find((row) => row.id === added.id)?.state, "completed");
  const draftScene = await draftSceneOf(world, started.artifactId);
  assert.equal(
    draftScene.frames.some((frame) => frame.id === added.id),
    true,
  );
  assert.deepEqual(artifactRevisionState(world, started.artifactId), revisionBefore);
});
