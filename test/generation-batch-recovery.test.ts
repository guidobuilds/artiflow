import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { DocApplyOutcome, DocRefusalBody } from "@artiflow/domain/doc-handlers";
import type { SceneOperation } from "@artiflow/domain/scene-operations";

import type { DocWriteTransport } from "../apps/api/src/application/doc/port.ts";
import { MAIN_TAB_ID, operationDigest, type DocumentStore } from "../apps/api/src/application/documents/service.ts";
import {
  applyDocWithGeneration,
  type DocGenerationDeliveryDeps,
  type DocGenerationDeliveryInput,
} from "../apps/api/src/application/generation/doc-delivery.ts";
import {
  deliverGenerationScene,
  type DeliverGenerationSceneInput,
  type GenerationDeliveryFailure,
  type GenerationDeliveryPorts,
  type GenerationDeliveryResult,
  type GenerationDeliveryValue,
} from "../apps/api/src/application/generation/scene-delivery.ts";
import type { GenerationSnapshot } from "../apps/api/src/application/generation/model.ts";
import { docGenerationPayloadDigest } from "../apps/api/src/application/generation/doc.ts";
import { startGeneration, updateGeneration } from "../apps/api/src/application/generation/service.ts";
import type { GenerationStore } from "../apps/api/src/application/generation/store.ts";
import { NOW, OWNER, createWorld, type World } from "./generation-fakes.ts";
import { createDocWorld } from "./helpers/doc-world.ts";

const canvasValueOf = (result: GenerationDeliveryResult, label: string): GenerationDeliveryValue => {
  assert.equal("ok" in result && result.ok, true, `${label}: ${JSON.stringify(result)}`);
  if (!("ok" in result) || !result.ok) assert.fail("unreachable");
  return result.value;
};

const canvasFailureOf = (result: GenerationDeliveryResult, label: string): GenerationDeliveryFailure => {
  assert.equal("ok" in result && result.ok, false, `${label}: expected refusal`);
  if (!("ok" in result) || result.ok || "mode" in result) assert.fail("unreachable");
  return result;
};

const canvasPorts = (world: World, documents: DocumentStore = world.ports.documents): GenerationDeliveryPorts => ({
  store: world.store,
  documents,
  artifactStore: world.ports.artifactStore,
  now: () => NOW,
});

const startCanvas = async (world: World, outline = [{ label: "A" }, { label: "B" }]) => {
  const result = await startGeneration(world.ports, {
    ownerId: OWNER,
    idempotencyKey: `start-${randomUUID()}`,
    kind: "canvas",
    title: "Canvas",
    outline,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const htmlFrameOf = (id: string, html = `<!doctype html><html><body><h1>${id}</h1></body></html>`) => ({
  id,
  name: `Frame ${id}`,
  x: 0,
  y: 0,
  w: 100,
  h: 80,
  html,
  mode: "fixed" as const,
  page: "page-1",
});

const addFrame = (id: string): SceneOperation => ({ op: "add_frame", frame: htmlFrameOf(id) });

const deliverCanvas = (
  world: World,
  snapshot: { artifactId: string },
  input: {
    key: string;
    ops: readonly SceneOperation[];
    generation?: unknown;
    baseSeq?: number;
    documents?: DocumentStore;
  },
) =>
  deliverGenerationScene(canvasPorts(world, input.documents), {
    artifactId: snapshot.artifactId,
    ownerId: OWNER,
    authorKind: "agent",
    authorId: OWNER,
    baseSeq: input.baseSeq ?? 0,
    idempotencyKey: input.key,
    ops: input.ops,
    ...(input.generation === undefined
      ? {}
      : { generation: input.generation as DeliverGenerationSceneInput["generation"] }),
  });

const canvasBatch = (world: World, sessionId: string, key: string) => world.store.readBatch({ sessionId, key });

const canvasFrameIds = async (world: World, artifactId: string): Promise<string[]> => {
  const draft = await world.ports.documents.readDraft(artifactId, MAIN_TAB_ID);
  assert.ok(draft, "draft exists");
  return (draft.state as { scene: { frames: { id: string }[] } }).scene.frames.map((frame) => frame.id);
};

const appliedOperations = (world: World, artifactId: string): number =>
  world.documents.operations.filter((row) => row.artifactId === artifactId && row.result === "applied").length;

const overrideDocumentStore = (world: World, patch: Partial<DocumentStore>): DocumentStore => ({
  ...world.ports.documents,
  ...patch,
});

const rejectedOperationStore = (world: World): DocumentStore =>
  overrideDocumentStore(world, {
    async readOperation(artifactId, idempotencyKey) {
      return {
        artifactId,
        tabId: MAIN_TAB_ID,
        seq: 0,
        baseSeq: 0,
        authorKind: "agent",
        authorId: OWNER,
        ops: [],
        result: "rejected",
        idempotencyKey,
        payloadDigest: "rejected",
        createdAt: NOW,
      };
    },
  });

const crashBeforeContentApplied = (world: World): void => {
  world.store.failRecordBatch = new Error("crash before content_applied");
};

const crashBeforeDocumentCommit = (world: World): void => {
  const documents = world.ports.documents;
  const originalCommit = documents.commitOperation.bind(documents);
  let crashed = false;
  documents.commitOperation = async (input) => {
    if (!crashed) {
      crashed = true;
      throw new Error("crash before document commit");
    }
    return originalCommit(input);
  };
  const release = world.store.releaseBatch.bind(world.store);
  let released = false;
  world.store.releaseBatch = async (input) => {
    if (released) return release(input);
    released = true;
  };
};

const overrideStoredResult = (store: GenerationStore, key: string, result: unknown): void => {
  const readBatch = store.readBatch.bind(store);
  store.readBatch = async (input) => {
    const row = await readBatch(input);
    return row === null || input.key !== key ? row : { ...row, result };
  };
};

const persisted = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

type DocWorld = ReturnType<typeof createDocWorld>;

const docWriter = { userId: OWNER, scopes: ["artifacts:read", "artifacts:write"] };

const docDeps = (world: DocWorld, transport?: DocWriteTransport): DocGenerationDeliveryDeps => ({
  store: world.ports.store,
  documents: world.ports.documents,
  transport: transport ?? (world.ports.doc.writeTransport as DocWriteTransport),
  now: () => NOW,
});

const startDoc = async (world: DocWorld, outline = [{ label: "A" }, { label: "B" }]) => {
  const result = await startGeneration(world.ports as never, {
    ownerId: OWNER,
    idempotencyKey: `start-${randomUUID()}`,
    kind: "doc",
    title: "Propuesta",
    outline,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const replaceMarkdown = (nodeId: string, markdown: string) => ({
  op: "replace_markdown",
  node: { nodeId },
  markdown,
});

const deliverDoc = (
  world: DocWorld,
  snapshot: { artifactId: string },
  input: {
    key: string;
    ops: readonly unknown[];
    generation: unknown;
    baseSeq?: number;
    transport?: DocWriteTransport;
  },
) =>
  applyDocWithGeneration(docDeps(world, input.transport), {
    artifactId: snapshot.artifactId,
    tabId: MAIN_TAB_ID,
    baseSeq: input.baseSeq ?? 0,
    idempotencyKey: input.key,
    ops: input.ops,
    generation: input.generation as DocGenerationDeliveryInput["generation"],
    caller: docWriter,
  });

const docValueOf = (outcome: DocApplyOutcome, label: string) => {
  assert.equal(outcome.ok, true, `${label}: ${JSON.stringify(outcome)}`);
  if (!outcome.ok) assert.fail("unreachable");
  return outcome.value;
};

const docRefusalOf = (outcome: DocApplyOutcome, label: string): DocRefusalBody => {
  assert.equal(outcome.ok, false, `${label}: expected refusal`);
  if (outcome.ok) assert.fail("unreachable");
  return outcome.refusal;
};

const docRefusalGeneration = (refusal: DocRefusalBody): GenerationSnapshot | undefined =>
  refusal.generation as GenerationSnapshot | undefined;

const docBatch = (world: DocWorld, sessionId: string, key: string) => world.ports.store.readBatch({ sessionId, key });

const docDraftSeq = async (world: DocWorld, artifactId: string): Promise<number> => {
  const draft = await world.ports.documents.readDraft(artifactId, MAIN_TAB_ID);
  assert.ok(draft, "draft exists");
  return draft.seq;
};

const docOccurrences = (world: DocWorld, artifactId: string, text: string): number =>
  JSON.stringify(world.draftOf(artifactId)).split(text).length - 1;

const failingWriteTransport = (
  transport: DocWriteTransport,
  failure: { reason: string; opIndex?: number; currentSeq?: number },
): DocWriteTransport => ({
  ...transport,
  write() {
    return Promise.resolve({
      ok: false,
      kind: "operation_rejected",
      reason: failure.reason,
      ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
      ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
    });
  },
});

test("canvas crash before content_applied recovers once and replays", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world, [{ label: "A" }]);
  const [a] = snapshot.reservations;
  assert.ok(a);
  const request = {
    key: "canvas-crash-record",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId, close: true },
  };
  crashBeforeContentApplied(world);
  const crashed = canvasFailureOf(await deliverCanvas(world, snapshot, request), "crashed delivery");
  assert.equal(crashed.kind, "error");
  assert.equal(crashed.reason, "batch_persistence_failed");
  assert.equal(crashed.retryable, true);
  assert.equal(crashed.replayed, undefined);
  assert.deepEqual(crashed.remaining, []);
  assert.equal(crashed.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "pending");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);

  const recovered = canvasValueOf(await deliverCanvas(world, snapshot, request), "recovered delivery");
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.seq, 1);
  assert.equal(recovered.applied, 1);
  assert.equal(recovered.frames?.[0]?.id, a.id);
  assert.equal(recovered.generation.status, "completed");
  assert.equal(recovered.generation.progressSeq, 1);
  assert.equal(recovered.generation.shareableSeq, 1);
  assert.equal(recovered.generation.contentSeq, 1);
  assert.deepEqual(recovered.generation.completedReservationIds, [a.id]);
  assert.deepEqual(recovered.generation.remaining, []);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "completed");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas pending batch without a recorded document operation stays unconfirmed", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-unconfirmed",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  crashBeforeDocumentCommit(world);
  const crashed = canvasFailureOf(await deliverCanvas(world, snapshot, request), "crashed delivery");
  assert.equal(crashed.kind, "error");
  assert.equal(crashed.reason, "generation_content_persist_failed");
  assert.equal(crashed.retryable, true);
  assert.deepEqual(crashed.remaining, [b.id]);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "pending");
  assert.equal(appliedOperations(world, snapshot.artifactId), 0);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), []);

  const retried = canvasFailureOf(await deliverCanvas(world, snapshot, request), "unconfirmed retry");
  assert.equal(retried.kind, "conflict");
  assert.equal(retried.reason, "batch_pending_unconfirmed");
  assert.equal(retried.retryable, false);
  assert.equal(retried.replayed, undefined);
  assert.deepEqual(retried.remaining, [a.id, b.id]);
  assert.equal(retried.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "pending");
  assert.equal(appliedOperations(world, snapshot.artifactId), 0);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), []);
});

test("canvas pending batch with a differently digested recorded operation is unresolved", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-unresolved",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  crashBeforeContentApplied(world);
  const crashed = canvasFailureOf(await deliverCanvas(world, snapshot, request), "crashed delivery");
  assert.equal(crashed.kind, "error");
  assert.equal(crashed.reason, "batch_persistence_failed");
  assert.equal(crashed.retryable, true);
  assert.deepEqual(crashed.remaining, [b.id]);
  const recorded = world.documents.operations[0];
  assert.ok(recorded);
  recorded.payloadDigest = "another-payload-digest";

  const retried = canvasFailureOf(await deliverCanvas(world, snapshot, request), "unresolved retry");
  assert.equal(retried.kind, "conflict");
  assert.equal(retried.reason, "batch_recovery_unresolved");
  assert.equal(retried.retryable, false);
  assert.equal(retried.replayed, undefined);
  assert.deepEqual(retried.remaining, [a.id, b.id]);
  assert.equal(retried.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "pending");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas content_applied crash completes projection once and third call only replays", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-projection-crash",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  world.store.failMutateSession = new Error("crash before session projection");
  const crashed = canvasFailureOf(await deliverCanvas(world, snapshot, request), "crashed projection");
  assert.equal(crashed.kind, "error");
  assert.equal(crashed.reason, "generation_session_persist_failed");
  assert.equal(crashed.retryable, true);
  assert.equal(crashed.replayed, undefined);
  assert.deepEqual(crashed.remaining, [a.id, b.id]);
  assert.equal(crashed.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "content_applied");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);

  const recovered = canvasValueOf(await deliverCanvas(world, snapshot, request), "recovered projection");
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.generation.progressSeq, 1);
  assert.equal(recovered.generation.shareableSeq, 1);
  assert.equal(recovered.generation.status, "active");
  assert.deepEqual(recovered.generation.remaining, [b.id]);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "completed");

  const third = canvasValueOf(await deliverCanvas(world, snapshot, request), "third replay");
  assert.equal(third.replayed, true);
  assert.equal(third.seq, 1);
  assert.equal(third.applied, 1);
  assert.equal(third.generation.progressSeq, 1);
  assert.equal(third.generation.shareableSeq, 1);
  assert.equal(third.generation.status, "active");
  assert.deepEqual(third.generation.remaining, [b.id]);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "completed");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas payload mismatch is refused on completed and rejected batches", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const generation = { sessionId: snapshot.sessionId };
  canvasValueOf(
    await deliverCanvas(world, snapshot, { key: "canvas-completed", ops: [addFrame(a.id)], generation }),
    "completed delivery",
  );
  const completedMismatch = canvasFailureOf(
    await deliverCanvas(world, snapshot, {
      key: "canvas-completed",
      ops: [{ op: "add_frame", frame: htmlFrameOf(a.id, "<h1>otro</h1>") }],
      generation,
    }),
    "completed batch mismatch",
  );
  assert.equal(completedMismatch.kind, "operation_rejected");
  assert.equal(completedMismatch.reason, "request_payload_mismatch");
  assert.equal(completedMismatch.retryable, undefined);
  assert.equal(completedMismatch.replayed, undefined);
  assert.equal(completedMismatch.currentSeq, 1);
  assert.deepEqual(completedMismatch.remaining, [b.id]);
  assert.equal(completedMismatch.generation?.progressSeq, 1);
  assert.equal((await canvasBatch(world, snapshot.sessionId, "canvas-completed"))?.status, "completed");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);

  const rejectedWorld = createWorld();
  const rejectedSnapshot = await startCanvas(rejectedWorld);
  const [ra, rb] = rejectedSnapshot.reservations;
  assert.ok(ra && rb);
  const rejectedGeneration = { sessionId: rejectedSnapshot.sessionId };
  const rejected = canvasFailureOf(
    await deliverCanvas(rejectedWorld, rejectedSnapshot, {
      key: "canvas-rejected",
      ops: [addFrame(ra.id)],
      generation: rejectedGeneration,
      documents: rejectedOperationStore(rejectedWorld),
    }),
    "rejected delivery",
  );
  assert.equal(rejected.kind, "operation_rejected");
  assert.equal(rejected.reason, "replayed_rejection");
  assert.equal((await canvasBatch(rejectedWorld, rejectedSnapshot.sessionId, "canvas-rejected"))?.status, "rejected");
  assert.equal(appliedOperations(rejectedWorld, rejectedSnapshot.artifactId), 0);
  const rejectedMismatch = canvasFailureOf(
    await deliverCanvas(rejectedWorld, rejectedSnapshot, {
      key: "canvas-rejected",
      ops: [addFrame(rb.id)],
      generation: rejectedGeneration,
    }),
    "rejected batch mismatch",
  );
  assert.equal(rejectedMismatch.kind, "operation_rejected");
  assert.equal(rejectedMismatch.reason, "request_payload_mismatch");
  assert.equal(rejectedMismatch.retryable, undefined);
  assert.equal(rejectedMismatch.replayed, undefined);
  assert.equal(rejectedMismatch.currentSeq, 0);
  assert.deepEqual(rejectedMismatch.remaining, [ra.id, rb.id]);
  assert.equal(rejectedMismatch.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(rejectedWorld, rejectedSnapshot.sessionId, "canvas-rejected"))?.status, "rejected");
  assert.equal(appliedOperations(rejectedWorld, rejectedSnapshot.artifactId), 0);
  assert.deepEqual(await canvasFrameIds(rejectedWorld, rejectedSnapshot.artifactId), []);
});

test("canvas rejected batch replays the stored refusal with replayed true", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-rejected-replay",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  const rejected = canvasFailureOf(
    await deliverCanvas(world, snapshot, { ...request, documents: rejectedOperationStore(world) }),
    "rejected delivery",
  );
  assert.equal(rejected.kind, "operation_rejected");
  assert.equal(rejected.reason, "replayed_rejection");
  assert.equal(rejected.replayed, undefined);

  const replay = canvasFailureOf(await deliverCanvas(world, snapshot, request), "rejected replay");
  assert.equal(replay.kind, "operation_rejected");
  assert.equal(replay.reason, "replayed_rejection");
  assert.equal(replay.retryable, undefined);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.remaining, [a.id, b.id]);
  assert.equal(replay.generation?.progressSeq, 0);
  assert.equal(replay.generation?.status, "active");
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "rejected");
  assert.equal(appliedOperations(world, snapshot.artifactId), 0);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), []);
});

test("canvas close replays the same key and refuses a new key after close", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world, [{ label: "A" }]);
  const [a] = snapshot.reservations;
  assert.ok(a);
  const request = {
    key: "canvas-close",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId, close: true },
  };
  const closed = canvasValueOf(await deliverCanvas(world, snapshot, request), "close delivery");
  assert.equal(closed.replayed, false);
  assert.equal(closed.generation.status, "completed");
  assert.equal(closed.generation.progressSeq, 1);
  assert.equal(closed.generation.shareableSeq, 1);
  assert.deepEqual(closed.generation.remaining, []);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "completed");

  const replay = canvasValueOf(await deliverCanvas(world, snapshot, request), "close replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(replay.applied, 1);
  assert.equal(replay.generation.status, "completed");
  assert.equal(replay.generation.progressSeq, 1);
  assert.equal(replay.generation.shareableSeq, 1);
  assert.deepEqual(replay.generation.remaining, []);

  const freshKey = {
    key: "canvas-after-close",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  const refused = canvasFailureOf(await deliverCanvas(world, snapshot, freshKey), "new key after close");
  assert.equal(refused.kind, "generation_not_active");
  assert.equal(refused.reason, "generation_not_active");
  assert.equal(refused.retryable, undefined);
  assert.equal(refused.replayed, undefined);
  assert.equal(refused.status, "completed");
  assert.equal(refused.generation?.status, "completed");
  assert.equal(refused.generation?.progressSeq, 1);
  assert.deepEqual(refused.remaining, []);
  assert.equal(await canvasBatch(world, snapshot.sessionId, freshKey.key), null);
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas concurrent deliveries with the same key apply content once", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-concurrent",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  const [first, second] = await Promise.all([
    deliverCanvas(world, snapshot, request),
    deliverCanvas(world, snapshot, request),
  ]);
  const winner = canvasValueOf(first, "first concurrent delivery");
  assert.equal(winner.replayed, false);
  assert.equal(winner.seq, 1);
  assert.equal(winner.applied, 1);
  assert.equal(winner.generation.progressSeq, 1);
  assert.equal(winner.generation.shareableSeq, 1);
  assert.deepEqual(winner.generation.completedReservationIds, [a.id]);
  assert.deepEqual(winner.generation.remaining, [b.id]);
  const loser = canvasFailureOf(second, "second concurrent delivery");
  assert.equal(loser.kind, "conflict");
  assert.equal(loser.reason, "batch_pending_unconfirmed");
  assert.equal(loser.retryable, false);
  assert.equal(loser.replayed, undefined);
  assert.deepEqual(loser.remaining, [a.id, b.id]);
  assert.equal(loser.generation?.progressSeq, 0);
  assert.equal((await canvasBatch(world, snapshot.sessionId, request.key))?.status, "completed");
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas stored result written as a plain object still replays", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-literal",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  canvasValueOf(await deliverCanvas(world, snapshot, request), "literal delivery");
  overrideStoredResult(
    world.store,
    request.key,
    persisted({
      content: {
        seq: 1,
        applied: 1,
        boxes: [],
        violations: [],
        frames: [{ id: a.id, htmlSha256: "literal-html-digest" }],
      },
      plan: {
        kind: "canvas",
        reservationIds: [a.id],
        ops: [addFrame(a.id)],
        draft: { frames: [] },
      },
      delivery: {
        completedReservationIds: [a.id],
        nextIntent: { present: false, value: null },
        close: false,
      },
    }),
  );
  const replay = canvasValueOf(await deliverCanvas(world, snapshot, request), "literal replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(replay.applied, 1);
  assert.equal(replay.kind, "canvas");
  assert.deepEqual(replay.frames, [{ id: a.id, htmlSha256: "literal-html-digest" }]);
  assert.deepEqual(replay.boxes, []);
  assert.deepEqual(replay.violations, []);
  assert.equal(replay.generation.status, "active");
  assert.equal(replay.generation.progressSeq, 1);
  assert.equal(replay.generation.shareableSeq, 1);
  assert.equal(replay.generation.contentSeq, 1);
  assert.deepEqual(replay.generation.remaining, [b.id]);
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas stored result missing its plan answers batch_result_missing", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "canvas-missing-plan",
    ops: [addFrame(a.id)],
    generation: { sessionId: snapshot.sessionId },
  };
  canvasValueOf(await deliverCanvas(world, snapshot, request), "delivery");
  overrideStoredResult(
    world.store,
    request.key,
    persisted({
      content: { seq: 1, applied: 1, boxes: [], violations: [] },
      delivery: {
        completedReservationIds: [a.id],
        nextIntent: { present: false, value: null },
        close: false,
      },
    }),
  );
  const failed = canvasFailureOf(await deliverCanvas(world, snapshot, request), "missing plan");
  assert.equal(failed.kind, "error");
  assert.equal(failed.reason, "batch_result_missing");
  assert.equal(failed.retryable, undefined);
  assert.equal(failed.replayed, undefined);
  assert.equal(failed.generation?.progressSeq, 1);
  assert.equal(failed.generation?.status, "active");
  assert.deepEqual(failed.remaining, [b.id]);
  assert.equal(appliedOperations(world, snapshot.artifactId), 1);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), [a.id]);
});

test("canvas malformed generation blocks report validation refusals", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world, [{ label: "A" }]);
  const [a] = snapshot.reservations;
  assert.ok(a);
  const ops = [addFrame(a.id)];
  const missingSession = canvasFailureOf(
    await deliverCanvas(world, snapshot, { key: "canvas-missing-session", ops, generation: {} }),
    "missing session id",
  );
  assert.equal(missingSession.kind, "generation_session_required");
  assert.equal(missingSession.reason, "generation_session_required");
  assert.equal(missingSession.retryable, undefined);
  assert.equal(missingSession.replayed, undefined);
  assert.deepEqual(missingSession.remaining, [a.id]);
  assert.equal(missingSession.generation?.progressSeq, 0);
  assert.equal(await canvasBatch(world, snapshot.sessionId, "canvas-missing-session"), null);

  const invalidClose = canvasFailureOf(
    await deliverCanvas(world, snapshot, {
      key: "canvas-invalid-close",
      ops,
      generation: { sessionId: snapshot.sessionId, close: "yes" },
    }),
    "close not boolean",
  );
  assert.equal(invalidClose.kind, "validation");
  assert.equal(invalidClose.reason, "close_invalid");
  assert.equal(invalidClose.retryable, undefined);
  assert.deepEqual(invalidClose.remaining, [a.id]);
  assert.equal(invalidClose.generation?.progressSeq, 0);
  assert.equal(await canvasBatch(world, snapshot.sessionId, "canvas-invalid-close"), null);

  const conflicting = canvasFailureOf(
    await deliverCanvas(world, snapshot, {
      key: "canvas-close-intent",
      ops,
      generation: { sessionId: snapshot.sessionId, close: true, nextIntent: { label: "Siguiente" } },
    }),
    "close with intent",
  );
  assert.equal(conflicting.kind, "validation");
  assert.equal(conflicting.reason, "close_conflicts_with_intent");
  assert.equal(conflicting.retryable, undefined);
  assert.deepEqual(conflicting.remaining, [a.id]);
  assert.equal(conflicting.generation?.progressSeq, 0);
  assert.equal(await canvasBatch(world, snapshot.sessionId, "canvas-close-intent"), null);
  assert.equal(appliedOperations(world, snapshot.artifactId), 0);
  assert.deepEqual(await canvasFrameIds(world, snapshot.artifactId), []);
});

test("doc rejected batch replays the stored refusal with replayed true", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const ops = [replaceMarkdown(a.id, "Contenido A.\n")];
  const generation = { sessionId: snapshot.sessionId };
  const transport = world.ports.doc.writeTransport as DocWriteTransport;
  const rejected = docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-rejected",
      ops,
      generation,
      transport: failingWriteTransport(transport, { reason: "node_not_found", opIndex: 1, currentSeq: 2 }),
    }),
    "rejected doc delivery",
  );
  assert.equal(rejected.error, "invalid_operation");
  assert.equal(rejected.message, "node_not_found");
  assert.deepEqual(rejected.remaining, [b.id]);
  assert.equal(rejected.replayed, undefined);
  assert.equal((await docBatch(world, snapshot.sessionId, "doc-rejected"))?.status, "rejected");
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 0);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 0);

  const replay = docRefusalOf(
    await deliverDoc(world, snapshot, { key: "doc-rejected", ops, generation }),
    "replayed rejection",
  );
  assert.equal(replay.error, "invalid_operation");
  assert.equal(replay.message, "node_not_found");
  assert.equal(replay.currentSeq, 2);
  assert.equal(replay.opIndex, 1);
  assert.equal(replay.tabId, MAIN_TAB_ID);
  assert.equal(replay.replayed, true);
  assert.equal(replay.retryable, undefined);
  assert.deepEqual(replay.remaining, [b.id]);
  assert.equal(docRefusalGeneration(replay)?.progressSeq, 0);
  assert.equal((await docBatch(world, snapshot.sessionId, "doc-rejected"))?.status, "rejected");
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 0);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 0);
});

test("doc payload mismatch is refused on a rejected batch", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const generation = { sessionId: snapshot.sessionId };
  const transport = world.ports.doc.writeTransport as DocWriteTransport;
  docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-rejected-mismatch",
      ops: [replaceMarkdown(a.id, "Contenido A.\n")],
      generation,
      transport: failingWriteTransport(transport, { reason: "node_not_found" }),
    }),
    "rejected doc delivery",
  );
  const mismatch = docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-rejected-mismatch",
      ops: [replaceMarkdown(b.id, "Contenido B.\n")],
      generation,
    }),
    "rejected batch mismatch",
  );
  assert.equal(mismatch.error, "invalid_operation");
  assert.equal(mismatch.message, "request_payload_mismatch");
  assert.equal(mismatch.replayed, undefined);
  assert.equal(mismatch.retryable, undefined);
  assert.deepEqual(mismatch.remaining, [b.id]);
  assert.equal(docRefusalGeneration(mismatch)?.progressSeq, 0);
  assert.equal((await docBatch(world, snapshot.sessionId, "doc-rejected-mismatch"))?.status, "rejected");
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 0);
});

test("doc close replays the same key and refuses a new key after close", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const ops = [replaceMarkdown(a.id, "Contenido A.\n")];
  const request = { key: "doc-close", ops, generation: { sessionId: snapshot.sessionId, close: true } };
  const closed = docValueOf(await deliverDoc(world, snapshot, request), "doc close delivery");
  assert.equal(closed.replayed, false);
  assert.equal(closed.seq, 1);
  assert.equal(closed.appliedOps, 2);
  assert.equal(closed.generation?.status, "completed");
  assert.equal(closed.generation?.progressSeq, 1);
  assert.equal(closed.generation?.shareableSeq, 1);
  assert.deepEqual(closed.generation?.remaining, []);
  assert.deepEqual(closed.generation?.completedReservationIds, [a.id]);
  assert.equal(closed.generation?.reservations.find((row) => row.id === a.id)?.state, "completed");
  assert.equal(closed.generation?.reservations.find((row) => row.id === b.id)?.state, "withdrawn");
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 1);
  assert.equal((await docBatch(world, snapshot.sessionId, request.key))?.status, "completed");

  const replay = docValueOf(await deliverDoc(world, snapshot, request), "doc close replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(replay.appliedOps, 2);
  assert.equal(replay.generation?.status, "completed");
  assert.equal(replay.generation?.progressSeq, 1);
  assert.equal(replay.generation?.shareableSeq, 1);
  assert.deepEqual(replay.generation?.remaining, []);
  assert.deepEqual(replay.generation?.completedReservationIds, [a.id]);
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 1);

  const refused = docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-after-close",
      ops,
      generation: { sessionId: snapshot.sessionId },
    }),
    "doc new key after close",
  );
  assert.equal(refused.error, "generation_not_active");
  assert.equal(refused.message, "generation_not_active");
  assert.equal(refused.status, "completed");
  assert.equal(refused.remaining, undefined);
  assert.equal(refused.replayed, undefined);
  assert.equal(docRefusalGeneration(refused)?.status, "completed");
  assert.equal(docRefusalGeneration(refused)?.progressSeq, 1);
  assert.equal(await docBatch(world, snapshot.sessionId, "doc-after-close"), null);
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
});

test("doc concurrent deliveries with the same key apply content once", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "doc-concurrent",
    ops: [replaceMarkdown(a.id, "Contenido A.\n")],
    generation: { sessionId: snapshot.sessionId },
  };
  const [first, second] = await Promise.all([
    deliverDoc(world, snapshot, request),
    deliverDoc(world, snapshot, request),
  ]);
  const firstValue = docValueOf(first, "first concurrent delivery");
  const secondValue = docValueOf(second, "second concurrent delivery");
  assert.equal(firstValue.replayed, false);
  assert.equal(secondValue.replayed, true);
  assert.equal(firstValue.seq, 1);
  assert.equal(secondValue.seq, 1);
  assert.equal(firstValue.generation?.progressSeq, 1);
  assert.equal(secondValue.generation?.progressSeq, 1);
  assert.equal(firstValue.generation?.shareableSeq, 1);
  assert.equal(secondValue.generation?.shareableSeq, 1);
  assert.deepEqual(firstValue.generation?.remaining, [b.id]);
  assert.deepEqual(secondValue.generation?.remaining, [b.id]);
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 1);
  assert.equal((await docBatch(world, snapshot.sessionId, request.key))?.status, "completed");
});

test("doc stored result written as a plain object still replays", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "doc-literal",
    ops: [replaceMarkdown(a.id, "Contenido A.\n")],
    generation: { sessionId: snapshot.sessionId },
  };
  docValueOf(await deliverDoc(world, snapshot, request), "doc delivery");
  overrideStoredResult(
    world.ports.store,
    request.key,
    persisted({
      content: {
        baseSeq: 0,
        seq: 1,
        appliedOps: 1,
        tabs: [{ tabId: MAIN_TAB_ID, seq: 1, digest: "literal-tab-digest" }],
        affectedTabIds: [MAIN_TAB_ID],
        documentDigest: "literal-document-digest",
        losses: [],
      },
      plan: {
        kind: "doc",
        reservationIds: [a.id],
        baseSeq: 0,
        toolInputDigest: "literal-tool-input-digest",
        operations: [],
        losses: [],
        documentOperations: [],
        delivery: {
          completedReservationIds: [a.id],
          withdrawnReservationIds: [],
          nextIntent: { present: false, value: null },
          close: false,
        },
      },
      delivery: {
        completedReservationIds: [a.id],
        withdrawnReservationIds: [],
        nextIntent: { present: false, value: null },
        close: false,
      },
      shareable: { formatVersion: 2, doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [] } },
    }),
  );
  const replay = docValueOf(await deliverDoc(world, snapshot, request), "doc literal replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, 1);
  assert.equal(replay.appliedOps, 1);
  assert.deepEqual(replay.tabs, [{ tabId: MAIN_TAB_ID, seq: 1, digest: "literal-tab-digest" }]);
  assert.deepEqual(replay.affectedTabIds, [MAIN_TAB_ID]);
  assert.equal(replay.documentDigest, "literal-document-digest");
  assert.deepEqual(replay.losses, []);
  assert.equal(replay.stored, true);
  assert.equal(replay.generation?.status, "active");
  assert.equal(replay.generation?.progressSeq, 1);
  assert.equal(replay.generation?.shareableSeq, 1);
  assert.deepEqual(replay.generation?.remaining, [b.id]);
  assert.deepEqual(replay.generation?.completedReservationIds, [a.id]);
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 1);
});

test("doc stored result missing its plan answers batch_result_missing", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const request = {
    key: "doc-missing-plan",
    ops: [replaceMarkdown(a.id, "Contenido A.\n")],
    generation: { sessionId: snapshot.sessionId },
  };
  docValueOf(await deliverDoc(world, snapshot, request), "doc delivery");
  overrideStoredResult(
    world.ports.store,
    request.key,
    persisted({
      content: { baseSeq: 0, seq: 1, appliedOps: 1 },
      delivery: {
        completedReservationIds: [a.id],
        withdrawnReservationIds: [],
        nextIntent: { present: false, value: null },
        close: false,
      },
      shareable: { formatVersion: 2, doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [] } },
    }),
  );
  const failed = docRefusalOf(await deliverDoc(world, snapshot, request), "doc missing plan");
  assert.equal(failed.error, "error");
  assert.equal(failed.message, "batch_result_missing");
  assert.equal(failed.replayed, undefined);
  assert.equal(failed.retryable, undefined);
  assert.deepEqual(failed.remaining, [b.id]);
  assert.equal(docRefusalGeneration(failed)?.progressSeq, 1);
  assert.equal(docRefusalGeneration(failed)?.status, "active");
  assert.equal((await docBatch(world, snapshot.sessionId, request.key))?.status, "completed");
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 1);
});

test("doc malformed generation blocks report validation refusals", async () => {
  const world = createDocWorld();
  const snapshot = await startDoc(world, [{ label: "A" }]);
  const [a] = snapshot.reservations;
  assert.ok(a);
  const ops = [replaceMarkdown(a.id, "Contenido A.\n")];
  const missingSession = docRefusalOf(
    await deliverDoc(world, snapshot, { key: "doc-missing-session", ops, generation: {} }),
    "doc missing session id",
  );
  assert.equal(missingSession.artifactId, snapshot.artifactId);
  assert.equal(missingSession.tabId, MAIN_TAB_ID);
  assert.equal(missingSession.error, "validation");
  assert.equal(missingSession.message, "generation_session_required");
  assert.equal(missingSession.remaining, undefined);
  assert.equal(missingSession.replayed, undefined);
  assert.equal(docRefusalGeneration(missingSession)?.progressSeq, 0);
  assert.equal(await docBatch(world, snapshot.sessionId, "doc-missing-session"), null);

  const invalidClose = docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-invalid-close",
      ops,
      generation: { sessionId: snapshot.sessionId, close: "yes" },
    }),
    "doc close not boolean",
  );
  assert.equal(invalidClose.error, "validation");
  assert.equal(invalidClose.message, "close_invalid");
  assert.equal(invalidClose.remaining, undefined);
  assert.equal(invalidClose.replayed, undefined);
  assert.equal(docRefusalGeneration(invalidClose)?.progressSeq, 0);
  assert.equal(await docBatch(world, snapshot.sessionId, "doc-invalid-close"), null);

  const conflicting = docRefusalOf(
    await deliverDoc(world, snapshot, {
      key: "doc-close-intent",
      ops,
      generation: { sessionId: snapshot.sessionId, close: true, nextIntent: { label: "Siguiente" } },
    }),
    "doc close with intent",
  );
  assert.equal(conflicting.error, "validation");
  assert.equal(conflicting.message, "close_conflicts_with_intent");
  assert.equal(conflicting.remaining, undefined);
  assert.equal(conflicting.replayed, undefined);
  assert.equal(docRefusalGeneration(conflicting)?.progressSeq, 0);
  assert.equal(await docBatch(world, snapshot.sessionId, "doc-close-intent"), null);
  assert.equal(await docDraftSeq(world, snapshot.artifactId), 0);
  assert.equal(docOccurrences(world, snapshot.artifactId, "Contenido A."), 0);
});

test("the stored digest of a batch keeps its shape in both media", async () => {
  const canvas = createWorld();
  const design = await startCanvas(canvas);
  const [frame] = design.reservations;
  assert.ok(frame);
  const ops = [addFrame(frame.id)];
  const intent = { label: "Next" };
  canvasValueOf(
    await deliverCanvas(canvas, design, {
      key: "canvas-digest",
      ops,
      generation: { sessionId: design.sessionId, nextIntent: intent },
    }),
    "canvas delivery",
  );
  assert.equal(
    (await canvasBatch(canvas, design.sessionId, "canvas-digest"))?.payloadDigest,
    operationDigest({
      scope: "generation-delivery",
      kind: "canvas",
      artifactId: design.artifactId,
      tabId: MAIN_TAB_ID,
      sessionId: design.sessionId,
      generation: { close: false, nextIntent: intent },
      ops,
    }),
  );

  const docs = createDocWorld();
  const doc = await startDoc(docs);
  const [block] = doc.reservations;
  assert.ok(block);
  const edits = [replaceMarkdown(block.id, "Done")];
  docValueOf(
    await deliverDoc(docs, doc, { key: "doc-digest", ops: edits, generation: { sessionId: doc.sessionId } }),
    "doc delivery",
  );
  assert.equal(
    (await docBatch(docs, doc.sessionId, "doc-digest"))?.payloadDigest,
    docGenerationPayloadDigest({
      scope: "generation-delivery-doc",
      artifactId: doc.artifactId,
      tabId: MAIN_TAB_ID,
      sessionId: doc.sessionId,
      generation: { close: false },
      ops: edits,
    }),
  );
});

test("a canvas delivery does not expose how a reservation was withdrawn", async () => {
  const world = createWorld();
  const snapshot = await startCanvas(world);
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const withdrawn = await updateGeneration(world.ports, {
    ownerId: OWNER,
    target: { sessionId: snapshot.sessionId },
    idempotencyKey: "withdraw-b",
    expectedProgressSeq: snapshot.progressSeq,
    mutation: { kind: "withdraw", reservationIds: [b.id] },
  });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  const value = canvasValueOf(
    await deliverCanvas(world, snapshot, {
      key: "canvas-withdrawn",
      ops: [addFrame(a.id)],
      generation: { sessionId: snapshot.sessionId },
    }),
    "delivery after a withdrawal",
  );
  assert.deepEqual(value.generation.reservations, [
    { id: a.id, label: "A", state: "completed" },
    { id: b.id, label: "B", state: "withdrawn" },
  ]);
});
