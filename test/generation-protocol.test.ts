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
      kind: "markdown",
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

test("markdown delivery batches 1+2+1, preserves human edits and projects shareable without publishing", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-md",
    outline: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }],
  });
  const [a, b, c, d] = snapshot.reservations;
  assert.ok(a && b && c && d);
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);
  const first = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "batch-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A entregado." }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "deliver A",
  );
  assert.equal(first.kind, "markdown");
  assert.equal(first.replayed, false);
  assert.equal(first.stored, true);
  assert.equal(first.published, false);
  assert.equal(first.revisionId, null);
  assert.equal(first.seq, 1);
  assert.equal(first.generation.progressSeq, 1);
  assert.equal(first.generation.shareableSeq, 1);
  assert.deepEqual(first.generation.completedReservationIds, [a.id]);
  assert.equal(first.generation.draftSeq, 1);

  await humanApply(
    world,
    snapshot.artifactId,
    [{ op: "append_blocks", text: "Nota humana privada." }],
    "human-note",
    1,
  );
  const humanRevision = await draftTextOf(world, snapshot.artifactId);
  assert.equal(humanRevision.includes("Nota humana privada."), true);

  const second = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "batch-bc",
      ops: [
        { op: "replace_block", blockId: b.id, markdown: "Sección B uno.\n\nSección B dos." },
        { op: "replace_block", blockId: c.id, markdown: "Sección C entregada." },
      ],
      generation: { sessionId: snapshot.sessionId, nextIntent: { label: "Preparando D", reservationId: d.id } },
    }),
    "deliver B and C",
  );
  assert.equal(second.generation.progressSeq, 2);
  assert.equal(second.generation.shareableSeq, 2);
  assert.deepEqual(second.generation.completedReservationIds, [b.id, c.id]);
  assert.deepEqual(second.generation.currentIntent, { label: "Preparando D", reservationId: d.id });
  const draftAfterSecond = await draftTextOf(world, snapshot.artifactId);
  assert.equal(draftAfterSecond.includes("Nota humana privada."), true);
  assert.equal(draftAfterSecond.includes("Sección B uno."), true);
  assert.equal(draftAfterSecond.includes("Sección B dos."), true);
  assert.equal(draftAfterSecond.includes("Sección C entregada."), true);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const sessionAfterSecond = world.store.sessions.get(snapshot.sessionId);
  assert.ok(sessionAfterSecond);
  assert.ok("text" in sessionAfterSecond.shareable);
  assert.equal(sessionAfterSecond.shareable.text.includes("Nota humana privada."), false);
  assert.equal(sessionAfterSecond.shareable.text.includes("Contenido A entregado."), true);
  assert.equal(sessionAfterSecond.shareable.text.includes("Sección B uno."), true);
  assert.equal(sessionAfterSecond.shareable.text.includes("Sección C entregada."), true);
  const shareableIds = sessionAfterSecond.shareable.blocks.map((row) => row.blockId);
  const ledgerIds = new Set(ledger.map((row) => row.blockId));
  for (const id of shareableIds) assert.equal(ledgerIds.has(id), true, `shareable block ${id} is a real ledger id`);
  assert.equal(new Set(shareableIds).size, shareableIds.length);
  assert.deepEqual(await artifactRevisionState(world, snapshot.artifactId), revisionBefore);

  const last = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 2,
      idempotencyKey: "batch-d",
      ops: [{ op: "replace_block", blockId: d.id, markdown: "Sección D final." }],
      generation: { sessionId: snapshot.sessionId, close: true },
    }),
    "deliver D and close",
  );
  assert.equal(last.generation.status, "completed");
  assert.equal(last.generation.activity, "idle");
  assert.equal(last.generation.currentIntent, null);
  assert.notEqual(last.generation.closedAt, null);
  assert.equal(last.generation.progressSeq, 3);
  assert.equal(last.generation.shareableSeq, 3);
  assert.equal(last.generation.remaining.length, 0);
  assert.equal(draftTextOf !== undefined, true);
  assert.equal((await draftTextOf(world, snapshot.artifactId)).includes("Nota humana privada."), true);
  assert.deepEqual(await artifactRevisionState(world, snapshot.artifactId), revisionBefore);
  const afterClose = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 3,
      idempotencyKey: "batch-after-close",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Otra vez." }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "delivery on completed session",
  );
  assert.equal(afterClose.kind, "generation_not_active");
  assert.equal(afterClose.reason, "generation_not_active");
});

test("closed document and canvas sessions fall through to historical edits without a generation block", async () => {
  for (const kind of ["complete", "cancel", "fail"] as const) {
    const markdownWorld = createWorld();
    const markdown = await startSession(markdownWorld, {
      idempotencyKey: `historical-md-${kind}`,
      outline: [{ label: "A" }],
    });
    await updateOk(markdownWorld, { sessionId: markdown.sessionId }, { kind });
    const historicalDoc = await deliverGenerationDocument(deliveryPorts(markdownWorld), {
      artifactId: markdown.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: `historical-doc-${kind}`,
      ops: [{ op: "append_blocks", text: "Edición histórica documental." }],
    });
    assert.deepEqual(historicalDoc, { mode: "historical" });
    const appliedDoc = await applyOperations({
      store: markdownWorld.ports.documents,
      artifactStore: markdownWorld.ports.artifactStore,
      artifactId: markdown.artifactId,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: `historical-doc-apply-${kind}`,
      ops: [{ op: "append_blocks", text: "Edición histórica documental." }],
      now: NOW,
    });
    assert.equal(appliedDoc.ok, true, appliedDoc.ok ? "" : appliedDoc.reason);
    assert.equal(
      (await draftTextOf(markdownWorld, markdown.artifactId)).includes("Edición histórica documental."),
      true,
    );
    const closedDocBlock = deliveryFailureOf(
      await deliverGenerationDocument(deliveryPorts(markdownWorld), {
        artifactId: markdown.artifactId,
        tabId: "main",
        ownerId: OWNER,
        authorKind: "agent",
        authorId: OWNER,
        baseSeq: 1,
        idempotencyKey: `historical-doc-generation-${kind}`,
        ops: [{ op: "replace_block", blockId: markdown.reservations[0]?.id ?? "", markdown: "Tarde." }],
        generation: { sessionId: markdown.sessionId },
      }),
      "generation block on closed document session",
    );
    assert.equal(closedDocBlock.kind, "generation_not_active");
    assert.equal(closedDocBlock.reason, "generation_not_active");

    const canvasWorld = createWorld();
    const canvas = await startSession(canvasWorld, {
      idempotencyKey: `historical-canvas-${kind}`,
      kind: "canvas",
      title: "Canvas histórico",
      outline: [{ label: "A" }],
    });
    await updateOk(canvasWorld, { sessionId: canvas.sessionId }, { kind });
    const historicalScene = await deliverGenerationScene(deliveryPorts(canvasWorld), {
      artifactId: canvas.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: `historical-scene-${kind}`,
      ops: [{ op: "add_frame", frame: nodeFrameOf("historical-frame") }],
    });
    assert.deepEqual(historicalScene, { mode: "historical" });
    const appliedScene = await applyOperations({
      store: canvasWorld.ports.documents,
      artifactStore: canvasWorld.ports.artifactStore,
      artifactId: canvas.artifactId,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: `historical-scene-apply-${kind}`,
      ops: [{ op: "add_frame", frame: nodeFrameOf("historical-frame") }],
      now: NOW,
    });
    assert.equal(appliedScene.ok, true, appliedScene.ok ? "" : appliedScene.reason);
    assert.equal(
      (await draftSceneOf(canvasWorld, canvas.artifactId)).frames.some((frame) => frame.id === "historical-frame"),
      true,
    );
    const closedSceneBlock = deliveryFailureOf(
      await deliverGenerationScene(deliveryPorts(canvasWorld), {
        artifactId: canvas.artifactId,
        ownerId: OWNER,
        authorKind: "agent",
        authorId: OWNER,
        baseSeq: 1,
        idempotencyKey: `historical-scene-generation-${kind}`,
        ops: [{ op: "add_frame", frame: nodeFrameOf(canvas.reservations[0]?.id ?? "late-frame") }],
        generation: { sessionId: canvas.sessionId },
      }),
      "generation block on closed canvas session",
    );
    assert.equal(closedSceneBlock.kind, "generation_not_active");
    assert.equal(closedSceneBlock.reason, "generation_not_active");
  }

  const activeWorld = createWorld();
  const activeMarkdown = await startSession(activeWorld, {
    idempotencyKey: "historical-active-md",
    outline: [{ label: "A" }],
  });
  const activeDoc = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(activeWorld), {
      artifactId: activeMarkdown.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "historical-active-doc",
      ops: [{ op: "append_blocks", text: "No debe aplicarse." }],
    }),
    "active markdown without generation block",
  );
  assert.equal(activeDoc.kind, "generation_session_required");
  const activeCanvas = await startSession(activeWorld, {
    idempotencyKey: "historical-active-canvas",
    kind: "canvas",
    title: "Canvas activo",
    outline: [{ label: "A" }],
  });
  const activeScene = deliveryFailureOf(
    await deliverGenerationScene(deliveryPorts(activeWorld), {
      artifactId: activeCanvas.artifactId,
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "historical-active-scene",
      ops: [{ op: "add_frame", frame: nodeFrameOf("not-applied") }],
    }),
    "active canvas without generation block",
  );
  assert.equal(activeScene.kind, "generation_session_required");
});

test("markdown delivery rejects atomically on prior withdrawal, unavailable destinations and invalid intent", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-reject",
    outline: [{ label: "A" }, { label: "B" }, { label: "C" }],
  });
  const [a, b, c] = snapshot.reservations;
  assert.ok(a && b && c);
  await updateOk(world, { sessionId: snapshot.sessionId }, { kind: "withdraw", reservationIds: [b.id] });
  const sessionBefore = structuredClone(world.store.sessions.get(snapshot.sessionId));
  const draftBefore = await draftTextOf(world, snapshot.artifactId);
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);

  const priorWithdrawal = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "batch-withdrawn",
      ops: [
        { op: "replace_block", blockId: a.id, markdown: "A ok." },
        { op: "replace_block", blockId: b.id, markdown: "B tarde." },
      ],
      generation: { sessionId: snapshot.sessionId, nextIntent: { label: "Hacia C", reservationId: c.id } },
    }),
    "batch with withdrawn target",
  );
  assert.equal(priorWithdrawal.kind, "operation_rejected");
  assert.equal(priorWithdrawal.reason, "reservation_withdrawn");
  assert.deepEqual(priorWithdrawal.unavailable, [{ reservationId: b.id, reason: "withdrawn" }]);
  assert.deepEqual(priorWithdrawal.remaining, [a.id, c.id]);
  assert.ok(priorWithdrawal.generation);
  assert.deepEqual(world.store.sessions.get(snapshot.sessionId), sessionBefore);
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftBefore);
  assert.deepEqual(artifactRevisionState(world, snapshot.artifactId), revisionBefore);

  const invalidIntent = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "batch-invalid-intent",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "A ok." }],
      generation: { sessionId: snapshot.sessionId, nextIntent: { label: "Tarde", reservationId: b.id } },
    }),
    "invalid nextIntent",
  );
  assert.equal(invalidIntent.kind, "operation_rejected");
  assert.deepEqual(invalidIntent.unavailable, [{ reservationId: b.id, reason: "withdrawn" }]);
  assert.deepEqual(world.store.sessions.get(snapshot.sessionId), sessionBefore);
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftBefore);

  const retry = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "batch-only-live",
      ops: [
        { op: "replace_block", blockId: a.id, markdown: "A retomada." },
        { op: "replace_block", blockId: c.id, markdown: "C retomada." },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "retry with only pending",
  );
  assert.equal(retry.generation.completedReservationIds.length, 2);
  assert.equal(retry.generation.progressSeq, 2);
  assert.equal(retry.generation.shareableSeq, 2);
});

test("markdown delivery guards, idempotent replay, payload mismatch and historical key isolation", async () => {
  const world = createWorld();
  const historical = await startSession(world, {
    idempotencyKey: "historical-artifact",
    outline: [{ label: "Hist" }],
  });
  const histBlock = historical.reservations[0];
  assert.ok(histBlock);
  const historicalSide = await startSession(world, { idempotencyKey: "historical-plain", title: "Histórico" });
  await updateOk(world, { sessionId: historicalSide.sessionId }, { kind: "complete" });
  const plainArtifact = await startSession(world, { idempotencyKey: "plain-artifact", title: "Normal" });
  assert.ok(plainArtifact.artifactId.length > 0);
  const plainStore = world.ports.documents;
  const plainOp = await applyOperations({
    store: plainStore,
    artifactStore: world.ports.artifactStore,
    artifactId: plainArtifact.artifactId,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "shared-collision-key",
    ops: [{ op: "append_blocks", text: "Texto histórico." }],
    now: NOW,
  });
  assert.equal(plainOp.ok, true, plainOp.ok ? "" : plainOp.reason);
  const delivered = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: historical.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "shared-collision-key",
      ops: [{ op: "replace_block", blockId: histBlock.id, markdown: "Entrega con clave histórica." }],
      generation: { sessionId: historical.sessionId },
    }),
    "generation delivery with historical key collision",
  );
  assert.equal(delivered.seq, 1);
  assert.equal(delivered.generation.completedReservationIds.includes(histBlock.id), true);

  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-guards",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const rowA = ledger.find((row) => row.blockId === a.id);
  assert.ok(rowA);
  const staleHash = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "guard-batch",
      ops: [
        { op: "replace_block", blockId: a.id, markdown: "A.", ifHash: "0000000000000000" },
        { op: "replace_block", blockId: b.id, markdown: "B." },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "stale guard",
  );
  assert.equal(staleHash.kind, "operation_rejected");
  assert.equal(staleHash.reason, "stale_block");
  assert.equal(staleHash.blockId, a.id);
  assert.equal(staleHash.currentHash, rowA.hash);
  assert.equal(staleHash.currentRev, rowA.rev);
  const draftBefore = await draftTextOf(world, snapshot.artifactId);
  const validBatch = {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent" as const,
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "guard-batch-2",
    ops: [
      { op: "replace_block" as const, blockId: a.id, markdown: "A entregada.", ifHash: rowA.hash },
      { op: "replace_block" as const, blockId: b.id, markdown: "B entregada." },
    ],
    generation: { sessionId: snapshot.sessionId },
  };
  const first = deliveryValueOf(await deliverGenerationDocument(deliveryPorts(world), validBatch), "valid delivery");
  assert.equal(first.replayed, false);
  assert.equal(first.generation.progressSeq, 1);
  const draftAfter = await draftTextOf(world, snapshot.artifactId);
  assert.notEqual(draftAfter, draftBefore);
  const operationCount = world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length;
  const replay = deliveryValueOf(await deliverGenerationDocument(deliveryPorts(world), validBatch), "replay delivery");
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, first.seq);
  assert.equal(replay.generation.progressSeq, 1);
  assert.equal(replay.generation.shareableSeq, 1);
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftAfter);
  assert.equal(
    world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length,
    operationCount,
  );
  const mismatched = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      ...validBatch,
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Carga distinta." }],
    }),
    "payload mismatch on replay",
  );
  assert.equal(mismatched.kind, "operation_rejected");
  assert.equal(mismatched.reason, "request_payload_mismatch");

  const notReplace = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      ...validBatch,
      idempotencyKey: "wrong-op",
      ops: [{ op: "insert_blocks", afterBlockId: a.id, markdown: "Insertar." }],
    }),
    "non replace op",
  );
  assert.equal(notReplace.reason, "generation_replace_block_required");
  const duplicate = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      ...validBatch,
      idempotencyKey: "duplicate-target",
      ops: [
        { op: "replace_block", blockId: a.id, markdown: "A1." },
        { op: "replace_block", blockId: a.id, markdown: "A2." },
      ],
      generation: { sessionId: snapshot.sessionId },
    }),
    "duplicate target",
  );
  assert.equal(duplicate.reason, "duplicate_reservation");
  const foreign = await deliverGenerationDocument(deliveryPorts(world), {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OTHER,
    authorKind: "agent",
    authorId: OTHER,
    baseSeq: 0,
    idempotencyKey: "foreign",
    ops: [{ op: "replace_block", blockId: a.id, markdown: "A." }],
    generation: { sessionId: snapshot.sessionId },
  });
  assert.equal("mode" in foreign, true, "a foreign owner never reaches another owner's session");
});

test("markdown delivery refuses without generation block or with a stopped session, and recovers after persistence failure", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-recovery",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const missingBlock = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "no-block",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "A." }],
    }),
    "missing generation block",
  );
  assert.equal(missingBlock.kind, "generation_session_required");
  const mismatchBlock = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "wrong-session",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "A." }],
      generation: { sessionId: randomUUID() },
    }),
    "wrong session id",
  );
  assert.equal(mismatchBlock.reason, "generation_session_id_mismatch");

  const originalMutate = world.store.mutateSession.bind(world.store);
  let failuresLeft = 1;
  world.store.mutateSession = async (input) => {
    if (failuresLeft > 0 && input.batch !== undefined) {
      failuresLeft -= 1;
      throw new Error("injected session persistence failure");
    }
    return originalMutate(input);
  };
  const batch = {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent" as const,
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "recovery-batch",
    ops: [
      { op: "replace_block" as const, blockId: a.id, markdown: "A persistida." },
      { op: "replace_block" as const, blockId: b.id, markdown: "B persistida." },
    ],
    generation: { sessionId: snapshot.sessionId, close: true },
  };
  const failed = deliveryFailureOf(await deliverGenerationDocument(deliveryPorts(world), batch), "session failure");
  assert.equal(failed.kind, "error");
  assert.equal(failed.retryable, true);
  const batchRow = world.store.batches.get(`${snapshot.sessionId}\u0000recovery-batch`);
  assert.ok(batchRow);
  assert.equal(batchRow.status, "content_applied");
  const draftAfterFailure = await draftTextOf(world, snapshot.artifactId);
  assert.equal(draftAfterFailure.includes("A persistida."), true);
  assert.equal(draftAfterFailure.includes("B persistida."), true);
  const sessionAfterFailure = world.store.sessions.get(snapshot.sessionId);
  assert.ok(sessionAfterFailure);
  assert.equal(sessionAfterFailure.status, "active");
  assert.equal(sessionAfterFailure.progressSeq, 0);
  assert.equal(sessionAfterFailure.shareableSeq, 0);
  assert.equal(
    sessionAfterFailure.reservations.every((reservation) => reservation.state === "pending"),
    true,
  );
  const opsAfterFailure = world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length;

  const recovered = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), batch),
    "recover after persistence failure",
  );
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.seq, 1);
  assert.equal(recovered.generation.status, "completed");
  assert.equal(recovered.generation.progressSeq, 1);
  assert.equal(recovered.generation.shareableSeq, 1);
  assert.equal(recovered.generation.completedReservationIds.length, 2);
  assert.equal(
    world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length,
    opsAfterFailure,
  );
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftAfterFailure);
  assert.equal(world.store.batches.get(`${snapshot.sessionId}\u0000recovery-batch`)?.status, "completed");
  const revisionCount = world.documents.revisions.filter((row) => row.artifactId === snapshot.artifactId).length;
  assert.equal(revisionCount, 1);
});

test("markdown delivery rejects projection changes on the target placeholder without writing", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-human-target",
    outline: [{ label: "A" }],
  });
  const a = snapshot.reservations[0];
  assert.ok(a);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const row = ledger.find((entry) => entry.blockId === a.id);
  assert.ok(row);
  await humanApply(
    world,
    snapshot.artifactId,
    [{ op: "replace_block", blockId: a.id, markdown: "> [!pending] Editado por humano", ifHash: row.hash }],
    "human-edit-placeholder",
    0,
  );
  const draftBefore = await draftTextOf(world, snapshot.artifactId);
  const sessionBefore = structuredClone(world.store.sessions.get(snapshot.sessionId));
  const failed = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "human-changed-target",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Entrega del agente." }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "human changed target placeholder",
  );
  assert.equal(failed.kind, "operation_rejected");
  assert.equal(failed.reason.startsWith("projection_"), true);
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftBefore);
  assert.deepEqual(world.store.sessions.get(snapshot.sessionId), sessionBefore);
});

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
  kind: "markdown",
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

test("MCP generation tools publish their contracts, URLs, no viewer metadata and scope checks", async () => {
  const calls: Record<string, unknown[]> = { start: [], get: [], update: [], documentApply: [], sceneApply: [] };
  const snapshot = generationSnapshotFixture();
  const batch: McpGenerationBatch = {
    ...snapshot,
    progressSeq: 1,
    shareableSeq: 1,
    contentSeq: 1,
    completedReservationIds: ["b_12345678"],
    remaining: [],
  };
  const backend: McpBackend = {
    ...createMcpBackend(noopDatabase, {} as never, CAPS),
    generationStart: async (input) => {
      calls.start?.push(input);
      return { ok: true, value: snapshot };
    },
    generationGet: async (input) => {
      calls.get?.push(input);
      return { ok: true, value: snapshot };
    },
    generationUpdate: async (input) => {
      calls.update?.push(input);
      return {
        ok: true,
        value: {
          ...snapshot,
          progressSeq: 1,
          replayed: false,
          reservationsAdded: [],
          reservationsWithdrawn: [],
        } satisfies McpGenerationUpdateResult,
      };
    },
    documentApply: async (input) => {
      calls.documentApply?.push(input);
      return {
        ok: true,
        value: {
          artifactId: "artifact-1",
          tabId: "main",
          seq: 1,
          applied: 1,
          replayed: false,
          published: false,
          revisionId: null,
          publishedSeq: 0,
          publish: "pending",
          publishFailure: null,
          blocks: [],
          deletedBlocks: [],
          notices: [],
          stored: true,
          generation: batch,
        } satisfies McpDocumentApplied,
      };
    },
    sceneApply: async (input) => {
      calls.sceneApply?.push(input);
      return {
        ok: true,
        value: {
          artifactId: "artifact-1",
          seq: 1,
          applied: 1,
          replayed: false,
          published: false,
          revisionId: null,
          publishedSeq: 0,
          publish: "pending",
          publishFailure: null,
          boxes: [],
          violations: [],
          stored: true,
          generation: batch,
        } satisfies McpSceneApplied,
      };
    },
  };
  const tools = await connectTools(backend, ["artifacts:write", "artifacts:read"], "http://127.0.0.1:5173");
  assert.deepEqual(tools.names.slice().sort(), [...ARTIFACT_TOOL_NAMES].sort());
  const startTool = tools.tools.find((tool) => tool.name === "artifact_generation_start");
  assert.ok(startTool);
  assert.equal(startTool._meta?.ui, undefined, "artifact_generation_start no longer advertises the MCP Apps viewer");
  assert.equal(
    startTool._meta?.["ui/resourceUri"],
    undefined,
    "the legacy flat UI key is absent from the start tool as well",
  );
  assert.equal(
    JSON.stringify(startTool).includes("ui://artiflow/artifact-viewer"),
    false,
    "no viewer resource URI reaches the tools/list entry",
  );
  const getTool = tools.tools.find((tool) => tool.name === "artifact_generation_get");
  assert.equal(getTool?.annotations?.readOnlyHint, true);

  const started = await tools.call("artifact_generation_start", {
    title: "Informe",
    kind: "markdown",
    outline: [{ label: "Intro" }],
    idempotencyKey: "key-1",
  });
  assert.equal(started.isError ?? false, false);
  const startPayload = jsonPayloadOf(started);
  assert.equal(startPayload.artifactId, "artifact-1", "the structured identity survives without the viewer binding");
  assert.equal(startPayload.sessionId, "session-1");
  assert.equal(startPayload.url, "http://127.0.0.1:5173/artifact/artifact-1");
  assert.equal(startPayload.draftSeq, 0);
  assert.deepEqual(startPayload.reservations, snapshot.reservations, "the planned reservations stay in the result");
  assert.deepEqual(started.structuredContent, startPayload, "the structured copy matches the text payload");
  assert.equal(started._meta?.ui, undefined, "the successful start result binds no MCP Apps resource");
  assert.equal(
    JSON.stringify(started).includes("ui://artiflow/artifact-viewer"),
    false,
    "no viewer resource URI rides the start result",
  );
  assert.equal(calls.start?.length, 1);
  assert.deepEqual(calls.start?.[0], {
    ownerId: OWNER,
    title: "Informe",
    kind: "markdown",
    outline: [{ label: "Intro" }],
    idempotencyKey: "key-1",
  });

  const got = await tools.call("artifact_generation_get", { artifactId: "artifact-1", tabId: "main" });
  assert.equal(got.isError ?? false, false);
  assert.equal(jsonPayloadOf(got).sessionId, "session-1");
  assert.equal(calls.get?.[0] && (calls.get[0] as { artifactId?: string }).artifactId, "artifact-1");
  const bothTargets = await tools.call("artifact_generation_get", { artifactId: "a", sessionId: "s" });
  assert.equal(bothTargets.isError, true);
  assert.equal(jsonPayloadOf(bothTargets).message, "generation_target_ambiguous");
  const neitherTarget = await tools.call("artifact_generation_get", {});
  assert.equal(neitherTarget.isError, true);
  assert.equal(jsonPayloadOf(neitherTarget).message, "generation_target_required");

  const updated = await tools.call("artifact_generation_update", {
    sessionId: "session-1",
    idempotencyKey: "upd-1",
    mutation: { kind: "activity", activity: "idle" },
  });
  assert.equal(updated.isError ?? false, false);
  assert.equal(jsonPayloadOf(updated).progressSeq, 1);
  assert.equal(jsonPayloadOf(updated).replayed, false);

  const applied = await tools.call("document_apply", {
    artifactId: "artifact-1",
    baseSeq: 0,
    idempotencyKey: "apply-1",
    ops: [{ op: "replace_block", blockId: "b_12345678", markdown: "Contenido." }],
    generation: { sessionId: "session-1" },
  });
  assert.equal(applied.isError ?? false, false);
  const appliedPayload = jsonPayloadOf(applied);
  assert.equal(appliedPayload.stored, true);
  assert.equal((appliedPayload.generation as { completedReservationIds: string[] }).completedReservationIds.length, 1);
  assert.equal(calls.documentApply?.length, 1);
  const sceneApplied = await tools.call("scene_apply", {
    artifactId: "artifact-1",
    baseSeq: 0,
    idempotencyKey: "scene-1",
    ops: [{ op: "add_frame", frame: htmlFrameOf("frame-1") }],
    generation: { sessionId: "session-1", close: true },
  });
  assert.equal(sceneApplied.isError ?? false, false);
  assert.equal(jsonPayloadOf(sceneApplied).stored, true);
  assert.equal(calls.sceneApply?.length, 1);

  const scopedOut = await connectTools(backend, ["artifacts:read"]);
  const refusedStart = await scopedOut.call("artifact_generation_start", {
    title: "Informe",
    idempotencyKey: "key-2",
  });
  assert.equal(refusedStart.isError, true);
  assert.equal(jsonPayloadOf(refusedStart).error, "insufficient_scope");
  const refusedUpdate = await scopedOut.call("artifact_generation_update", {
    sessionId: "session-1",
    idempotencyKey: "upd-2",
    mutation: { kind: "complete" },
  });
  assert.equal(refusedUpdate.isError, true);
  assert.equal(jsonPayloadOf(refusedUpdate).error, "insufficient_scope");
  const allowedGet = await scopedOut.call("artifact_generation_get", { artifactId: "artifact-1" });
  assert.equal(allowedGet.isError ?? false, false);
  const writeOnly = await connectTools(backend, ["artifacts:write"]);
  const deniedGet = await writeOnly.call("artifact_generation_get", { artifactId: "artifact-1" });
  assert.equal(deniedGet.isError, true);
  assert.equal(jsonPayloadOf(deniedGet).error, "insufficient_scope");
  assert.equal(tools.names.includes("document_apply"), true);
  assert.equal(tools.names.includes("scene_apply"), true);
  assert.equal(SCENE_TOOL_NAMES.includes("scene_apply"), true);
  assert.equal(DOCUMENT_TOOL_NAMES.includes("document_apply"), true);
});

test("MCP descriptions route new Docs and canvas to artifact_generation_start instead of write or document_create", async () => {
  const tools = await connectTools(createMcpBackend(noopDatabase, {} as never, CAPS), [
    "artifacts:write",
    "artifacts:read",
  ]);
  const descriptionOf = (name: string): string => tools.tools.find((tool) => tool.name === name)?.description ?? "";
  const start = descriptionOf("artifact_generation_start");
  assert.ok(start.startsWith("FIRST call for a NEW markdown document or canvas, BEFORE drafting or research"));
  assert.ok(
    start.includes("omit outline if unknown, append later"),
    "the start omits an unknown outline and appends later",
  );
  assert.ok(start.includes("Open the canonical url once"), "the start carries the open-once url rule");
  for (const name of ["artifact_write", "artifact_commit", "document_create"]) {
    const description = descriptionOf(name);
    assert.ok(description.includes("use artifact_generation_start instead"), `${name} routes new work instead`);
    assert.equal(description.includes("Open the canonical url once"), false, `${name} keeps the open-once rule off`);
  }
  assert.equal(/open/i.test(descriptionOf("artifact_generation_get")), false, "generation_get instructs no opening");
});

test("MCP document_apply and scene_apply relay generation failures with unavailable, remaining and snapshot", async () => {
  const failure = {
    ok: false as const,
    kind: "operation_rejected",
    reason: "reservation_withdrawn",
    reservationId: "b_12345678",
    unavailable: [{ reservationId: "b_12345678", reason: "withdrawn" }],
    remaining: ["b_23456789"],
    generation: generationSnapshotFixture(),
  };
  const backend: McpBackend = {
    ...createMcpBackend(noopDatabase, {} as never, CAPS),
    documentApply: async () => failure,
    sceneApply: async () => failure,
  };
  const tools = await connectTools(backend);
  const doc = await tools.call("document_apply", {
    artifactId: "artifact-1",
    baseSeq: 0,
    idempotencyKey: "apply-reject",
    ops: [{ op: "replace_block", blockId: "b_12345678", markdown: "Contenido." }],
    generation: { sessionId: "session-1" },
  });
  assert.equal(doc.isError, true);
  const docPayload = jsonPayloadOf(doc);
  assert.equal(docPayload.error, "invalid_operation");
  assert.equal(docPayload.message, "reservation_withdrawn");
  assert.deepEqual(docPayload.unavailable, [{ reservationId: "b_12345678", reason: "withdrawn" }]);
  assert.deepEqual(docPayload.remaining, ["b_23456789"]);
  assert.equal((docPayload.generation as { sessionId: string }).sessionId, "session-1");
  const scene = await tools.call("scene_apply", {
    artifactId: "artifact-1",
    baseSeq: 0,
    idempotencyKey: "scene-reject",
    ops: [{ op: "add_frame", frame: htmlFrameOf("frame-1") }],
    generation: { sessionId: "session-1" },
  });
  assert.equal(scene.isError, true);
  const scenePayload = jsonPayloadOf(scene);
  assert.equal(scenePayload.error, "invalid_operation");
  assert.deepEqual(scenePayload.unavailable, [{ reservationId: "b_12345678", reason: "withdrawn" }]);
  assert.deepEqual(scenePayload.remaining, ["b_23456789"]);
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

test("readGeneration reconciles a pending block deleted by a person and clears its intent", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "reconcile-protocol",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  await updateOk(
    world,
    { sessionId: snapshot.sessionId },
    {
      kind: "intent",
      intent: { label: "Escribiendo B", reservationId: b.id },
    },
  );
  const deleted = await completeReservations({
    store: world.ports.documents,
    artifactStore: world.ports.artifactStore,
    artifactId: snapshot.artifactId,
    authorKind: "person",
    authorId: OWNER,
    idempotencyKey: "human-delete-b",
    plan: [a.id, b.id],
    requests: [{ op: "withdraw", reservationId: b.id }],
    now: NOW,
  });
  assert.equal(deleted.ok, true, deleted.ok ? "" : deleted.reason);
  const read = valueOf(
    await readGeneration(world.ports as GenerationPorts, {
      ownerId: OWNER,
      target: { sessionId: snapshot.sessionId },
    }),
    "reconciled read",
  );
  assert.equal(read.reservations.find((reservation) => reservation.id === b.id)?.state, "withdrawn");
  assert.equal(read.currentIntent, null);
  assert.equal(read.progressSeq, 2);
  assert.equal(read.shareableSeq, 1);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session && "text" in session.shareable);
  assert.equal(session.shareable.text.includes("> [!pending] B"), false);
  assert.equal(session.shareable.text.includes("> [!pending] A"), true);
});

test("delivered reservations are rejected as already delivered and withdraw keeps delivered content in shareable", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "deliver-completed-and-withdraw",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const delivered = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 0,
      idempotencyKey: "deliver-a-again",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A firme." }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "deliver A",
  );
  assert.equal(delivered.generation.progressSeq, 1);
  const again = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "redeliver-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Intento de consumo doble." }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "redeliver completed",
  );
  assert.equal(again.kind, "operation_rejected");
  assert.equal(again.reason, "reservation_already_delivered");
  assert.deepEqual(again.unavailable, [{ reservationId: a.id, reason: "already_delivered" }]);
  assert.deepEqual(again.remaining, [b.id]);
  const withdrawn = await updateOk(
    world,
    { sessionId: snapshot.sessionId },
    { kind: "withdraw", reservationIds: [b.id] },
  );
  assert.equal(withdrawn.snapshot.shareableSeq, 2);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session && "text" in session.shareable);
  assert.equal(session.shareable.text.includes("Contenido A firme."), true);
  assert.equal(session.shareable.text.includes("> [!pending] A"), false);
  assert.equal(session.shareable.text.includes("> [!pending] B"), false);
  assert.equal((await draftTextOf(world, snapshot.artifactId)).includes("Contenido A firme."), true);
});

test("concurrent markdown deliveries on distinct reservations keep both contents in shareable", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "concurrent-md",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  await humanApply(
    world,
    snapshot.artifactId,
    [{ op: "append_blocks", text: "Nota privada concurrente." }],
    "human-concurrent-note",
    0,
  );
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);
  const originalClaim = world.store.claimBatch.bind(world.store);
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let paused = false;
  world.store.claimBatch = async (input) => {
    if (!paused && input.key === "concurrent-b") {
      paused = true;
      signalEntered();
      await gate;
    }
    return originalClaim(input);
  };
  const pendingB = deliverGenerationDocument(deliveryPorts(world), {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "concurrent-b",
    ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B\n\nBloque extra B" }],
    generation: { sessionId: snapshot.sessionId },
  });
  await entered;
  const resultA = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: snapshot.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "concurrent-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A" }],
      generation: { sessionId: snapshot.sessionId },
    }),
    "concurrent A",
  );
  assert.equal(resultA.generation.progressSeq, 1);
  releaseGate();
  const resultB = deliveryValueOf(await pendingB, "concurrent B");
  assert.equal(resultB.generation.progressSeq, 2);
  const session = await world.ports.store.readSession({
    lookup: { sessionId: snapshot.sessionId },
    ownerId: OWNER,
  });
  assert.ok(session);
  if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
  assert.equal(session.shareable.text.includes("Contenido A"), true);
  assert.equal(session.shareable.text.includes("Contenido B"), true);
  assert.equal(session.shareable.text.includes("Bloque extra B"), true);
  assert.equal(session.shareable.text.includes("Nota privada concurrente."), false);
  assert.equal(
    session.reservations.every((reservation) => reservation.state === "completed"),
    true,
  );
  assert.equal(session.progressSeq, 2);
  assert.equal(session.shareableSeq, 2);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const ledgerIds = new Set(ledger.map((row) => row.blockId));
  const shareableIds = session.shareable.blocks.map((row) => row.blockId);
  assert.equal(new Set(shareableIds).size, shareableIds.length);
  for (const id of shareableIds) assert.equal(ledgerIds.has(id), true, `shareable block ${id} is live`);
  const draft = await draftTextOf(world, snapshot.artifactId);
  assert.equal(draft.includes("Nota privada concurrente."), true);
  assert.equal(draft.includes("Contenido A"), true);
  assert.equal(draft.includes("Contenido B"), true);
  assert.deepEqual(artifactRevisionState(world, snapshot.artifactId), revisionBefore);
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

test("delivery concurrent with withdrawing another reservation keeps shareable coherent", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "delivery-withdraw-race",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  const originalClaim = world.store.claimBatch.bind(world.store);
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let paused = false;
  world.store.claimBatch = async (input) => {
    if (!paused && input.key === "race-b") {
      paused = true;
      signalEntered();
      await gate;
    }
    return originalClaim(input);
  };
  const pendingB = deliverGenerationDocument(deliveryPorts(world), {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "race-b",
    ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B" }],
    generation: { sessionId: snapshot.sessionId },
  });
  await entered;
  const withdrawal = await updateOk(
    world,
    { sessionId: snapshot.sessionId },
    {
      kind: "withdraw",
      reservationIds: [a.id],
    },
  );
  assert.equal(withdrawal.snapshot.reservations.find((reservation) => reservation.id === a.id)?.state, "withdrawn");
  releaseGate();
  const deliveredB = deliveryValueOf(await pendingB, "delivery after withdraw");
  assert.equal(deliveredB.generation.progressSeq, 2);
  assert.equal(deliveredB.generation.shareableSeq, 2);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session);
  if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
  assert.equal(session.shareable.text.includes("Contenido B"), true);
  assert.equal(session.shareable.text.includes("> [!pending] A"), false);
  assert.equal(session.shareable.text.includes("> [!pending] B"), false);
  assert.deepEqual(
    session.reservations.map((reservation) => [reservation.id, reservation.state]),
    [
      [a.id, "withdrawn"],
      [b.id, "completed"],
    ],
  );
  const draft = await draftTextOf(world, snapshot.artifactId);
  assert.equal(draft.includes("> [!pending] A"), false);
  assert.equal(draft.includes("Contenido B"), true);
});

test("readGeneration during an in-flight delivery keeps the delivered reservation completed", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "read-in-flight",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a] = snapshot.reservations;
  assert.ok(a);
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
  const pendingDelivery = deliverGenerationDocument(deliveryPorts(world), {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent",
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "read-in-flight-batch",
    ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A" }],
    generation: { sessionId: snapshot.sessionId },
  });
  await recorded;
  const duringRead = valueOf(
    await readGeneration(world.ports as GenerationPorts, {
      ownerId: OWNER,
      target: { sessionId: snapshot.sessionId },
    }),
    "read during in-flight delivery",
  );
  assert.equal(duringRead.reservations.find((reservation) => reservation.id === a.id)?.state, "pending");
  assert.equal(duringRead.progressSeq, 0);
  assert.equal(duringRead.shareableSeq, 0);
  releaseRecord();
  const delivered = deliveryValueOf(await pendingDelivery, "in-flight delivery");
  assert.equal(delivered.generation.progressSeq, 1);
  assert.equal(delivered.generation.shareableSeq, 1);
  assert.deepEqual(delivered.generation.completedReservationIds, [a.id]);
  const finalSession = await world.ports.store.readSession({
    lookup: { sessionId: snapshot.sessionId },
    ownerId: OWNER,
  });
  assert.ok(finalSession);
  assert.equal(finalSession.reservations.find((reservation) => reservation.id === a.id)?.state, "completed");
  if (!("text" in finalSession.shareable)) assert.fail("expected markdown shareable");
  assert.equal(finalSession.shareable.text.includes("Contenido A"), true);
  assert.equal(finalSession.shareable.text.includes("> [!pending] A"), false);
  const ledger = await liveLedgerOf(world, snapshot.artifactId);
  const rowA = ledger.find((row) => row.blockId === a.id);
  assert.ok(rowA);
  await humanApply(
    world,
    snapshot.artifactId,
    [{ op: "delete_block", blockId: a.id, ifHash: rowA.hash }],
    "human-delete-delivered",
    1,
  );
  const afterHumanDelete = valueOf(
    await readGeneration(world.ports as GenerationPorts, {
      ownerId: OWNER,
      target: { sessionId: snapshot.sessionId },
    }),
    "read after human delete",
  );
  assert.equal(afterHumanDelete.reservations.find((reservation) => reservation.id === a.id)?.state, "completed");
  const closed = await updateOk(world, { sessionId: snapshot.sessionId }, { kind: "complete" });
  assert.equal(closed.snapshot.status, "completed");
  const closedRead = valueOf(
    await readGeneration(world.ports as GenerationPorts, {
      ownerId: OWNER,
      target: { sessionId: snapshot.sessionId },
    }),
    "closed read",
  );
  assert.equal(closedRead.status, "completed");
  assert.equal(closedRead.reservations.find((reservation) => reservation.id === a.id)?.state, "completed");
  const sessionAfter = world.store.sessions.get(snapshot.sessionId);
  assert.ok(sessionAfter && "text" in sessionAfter.shareable);
  assert.equal(sessionAfter.shareable.text.includes("Contenido A"), true);
});

test("recordContentApplied failure leaves a pending batch that the retry recovers without rewriting content", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "record-fail",
    outline: [{ label: "A" }, { label: "B" }],
  });
  const [a, b] = snapshot.reservations;
  assert.ok(a && b);
  await humanApply(
    world,
    snapshot.artifactId,
    [{ op: "append_blocks", text: "Nota privada previa." }],
    "human-before-record-fail",
    0,
  );
  const revisionBefore = artifactRevisionState(world, snapshot.artifactId);
  const originalRecord = world.store.recordBatch.bind(world.store);
  let failOnce = true;
  world.store.recordBatch = async (input) => {
    if (failOnce && input.status === "content_applied") {
      failOnce = false;
      throw new Error("injected recordBatch failure");
    }
    return originalRecord(input);
  };
  const batch = {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent" as const,
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "record-fail-batch",
    ops: [{ op: "replace_block" as const, blockId: a.id, markdown: "Contenido A recuperado" }],
    generation: { sessionId: snapshot.sessionId },
  };
  const failed = deliveryFailureOf(await deliverGenerationDocument(deliveryPorts(world), batch), "recordBatch failure");
  assert.equal(failed.kind, "error");
  assert.equal(failed.reason, "batch_persistence_failed");
  assert.equal(failed.retryable, true);
  const pendingRow = world.store.batches.get(`${snapshot.sessionId}\u0000record-fail-batch`);
  assert.ok(pendingRow);
  assert.equal(pendingRow.status, "pending");
  const draftAfterFailure = await draftTextOf(world, snapshot.artifactId);
  assert.equal(draftAfterFailure.includes("Contenido A recuperado"), true);
  assert.equal(draftAfterFailure.includes("Nota privada previa."), true);
  const operationsAfterFailure = world.documents.operations.filter(
    (row) => row.artifactId === snapshot.artifactId,
  ).length;
  const sessionAfterFailure = world.store.sessions.get(snapshot.sessionId);
  assert.ok(sessionAfterFailure);
  assert.equal(sessionAfterFailure.progressSeq, 0);
  assert.equal(sessionAfterFailure.shareableSeq, 0);

  const recovered = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), batch),
    "retry after recordBatch failure",
  );
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.generation.progressSeq, 1);
  assert.equal(recovered.generation.shareableSeq, 1);
  assert.deepEqual(recovered.generation.completedReservationIds, [a.id]);
  assert.equal(world.store.batches.get(`${snapshot.sessionId}\u0000record-fail-batch`)?.status, "completed");
  assert.equal(
    world.documents.operations.filter((row) => row.artifactId === snapshot.artifactId).length,
    operationsAfterFailure,
  );
  assert.equal(await draftTextOf(world, snapshot.artifactId), draftAfterFailure);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session);
  assert.equal(session.reservations.find((reservation) => reservation.id === a.id)?.state, "completed");
  assert.equal(session.reservations.find((reservation) => reservation.id === b.id)?.state, "pending");
  if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
  assert.equal(session.shareable.text.includes("Contenido A recuperado"), true);
  assert.equal(session.shareable.text.includes("Nota privada previa."), false);
  assert.equal(session.shareable.text.includes("> [!pending] A"), false);
  assert.equal(session.shareable.text.includes("> [!pending] B"), true);
  assert.equal(session.progressSeq, 1);
  assert.equal(session.shareableSeq, 1);
  assert.deepEqual(artifactRevisionState(world, snapshot.artifactId), revisionBefore);
  const replay = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), batch),
    "completed replay after recovery",
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.generation.progressSeq, 1);
  assert.equal(replay.generation.shareableSeq, 1);
});

test("a pending batch without an applied content operation returns a non-retryable typed conflict", async () => {
  const world = createWorld();
  const snapshot = await startSession(world, {
    idempotencyKey: "pending-unconfirmed",
    outline: [{ label: "A" }],
  });
  const a = snapshot.reservations[0];
  assert.ok(a);
  const originalClaim = world.store.claimBatch.bind(world.store);
  let threw = false;
  world.store.claimBatch = async (input) => {
    const result = await originalClaim(input);
    if (!threw && result.outcome === "claimed") {
      threw = true;
      throw new Error("injected post-claim crash");
    }
    return result;
  };
  const batch = {
    artifactId: snapshot.artifactId,
    tabId: "main",
    ownerId: OWNER,
    authorKind: "agent" as const,
    authorId: OWNER,
    baseSeq: 0,
    idempotencyKey: "pending-unconfirmed-batch",
    ops: [{ op: "replace_block" as const, blockId: a.id, markdown: "Nunca aplicado" }],
    generation: { sessionId: snapshot.sessionId },
  };
  await assert.rejects(deliverGenerationDocument(deliveryPorts(world), batch));
  const retry = deliveryFailureOf(
    await deliverGenerationDocument(deliveryPorts(world), batch),
    "retry unconfirmed pending batch",
  );
  assert.equal(retry.kind, "conflict");
  assert.equal(retry.reason, "batch_pending_unconfirmed");
  assert.notEqual(retry.retryable, true);
  assert.equal((await draftTextOf(world, snapshot.artifactId)).includes("Nunca aplicado"), false);
  const session = world.store.sessions.get(snapshot.sessionId);
  assert.ok(session);
  assert.equal(session.progressSeq, 0);
  assert.equal(session.shareableSeq, 0);
});

test("markdown append projects the new placeholder into the confirmed shareable and delivery succeeds", async () => {
  const world = createWorld();
  const started = await startSession(world, {
    idempotencyKey: "append-shareable",
    outline: [{ label: "A" }],
  });
  const a = started.reservations[0];
  assert.ok(a);
  const revisionBefore = artifactRevisionState(world, started.artifactId);
  await humanApply(
    world,
    started.artifactId,
    [{ op: "append_blocks", text: "PRIVADO APPEND" }],
    "human-private-append",
    0,
  );
  const deliveredA = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: started.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "append-shareable-deliver-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A" }],
      generation: { sessionId: started.sessionId },
    }),
    "deliver A",
  );
  assert.equal(deliveredA.generation.progressSeq, 1);
  assert.equal(deliveredA.generation.shareableSeq, 1);
  const appended = await updateOk(
    world,
    { sessionId: started.sessionId },
    { kind: "append", reservations: [{ label: "B" }] },
    { idempotencyKey: "append-shareable-b" },
  );
  assert.equal(appended.snapshot.progressSeq, 2);
  assert.equal(appended.snapshot.shareableSeq, 2);
  const b = appended.reservationsAdded[0];
  assert.ok(b);
  assert.equal(b.state, "pending");
  const session = world.store.sessions.get(started.sessionId);
  assert.ok(session);
  if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
  assert.equal(session.shareable.text.includes("> [!pending] B"), true);
  assert.equal(session.shareable.text.includes("Contenido A"), true);
  assert.equal(session.shareable.text.includes("PRIVADO APPEND"), false);
  assert.equal(session.shareable.text.includes("> [!pending] A"), false);
  const shareableB = session.shareable.blocks.find((row) => row.blockId === b.id);
  assert.ok(shareableB);
  assert.equal(shareableB.kind, "pending");
  const ledgerAfterAppend = await liveLedgerOf(world, started.artifactId);
  const ledgerB = ledgerAfterAppend.find((row) => row.blockId === b.id);
  assert.ok(ledgerB);
  assert.equal(shareableB.hash, ledgerB.hash);
  const live = valueOf(
    await readGenerationLiveSnapshot(world.ports as GenerationPorts, {
      artifactOwnerId: OWNER,
      artifactId: started.artifactId,
      tabId: "main",
    }),
    "live snapshot after append",
  );
  assert.equal(live.shareable?.kind, "markdown");
  if (live.shareable !== null && live.shareable.kind === "markdown") {
    assert.equal(live.shareable.text, session.shareable.text);
    assert.equal(JSON.stringify(live.shareable).includes("PRIVADO APPEND"), false);
  }
  const deliveredB = deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: started.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 3,
      idempotencyKey: "append-shareable-deliver-b",
      ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B" }],
      generation: { sessionId: started.sessionId },
    }),
    "deliver appended B",
  );
  assert.equal(deliveredB.generation.progressSeq, 3);
  assert.equal(deliveredB.generation.shareableSeq, 3);
  assert.equal(deliveredB.generation.completedReservationIds.includes(b.id), true);
  const finalSession = world.store.sessions.get(started.sessionId);
  assert.ok(finalSession);
  if (!("text" in finalSession.shareable)) assert.fail("expected markdown shareable");
  assert.equal(finalSession.shareable.text.includes("Contenido A"), true);
  assert.equal(finalSession.shareable.text.includes("Contenido B"), true);
  assert.equal(finalSession.shareable.text.includes("[!pending]"), false);
  assert.equal(finalSession.shareable.text.includes("PRIVADO APPEND"), false);
  const finalLedger = await liveLedgerOf(world, started.artifactId);
  for (const row of finalSession.shareable.blocks) {
    const ledgerRow = finalLedger.find((entry) => entry.blockId === row.blockId);
    assert.ok(ledgerRow, `shareable block ${row.blockId} exists in the live ledger`);
    assert.equal(ledgerRow.hash, row.hash);
  }
  assert.deepEqual(artifactRevisionState(world, started.artifactId), revisionBefore);
  const draft = await draftTextOf(world, started.artifactId);
  assert.equal(draft.includes("PRIVADO APPEND"), true);
});

test("withdrawing an appended markdown reservation removes only its placeholder from shareable", async () => {
  const world = createWorld();
  const started = await startSession(world, {
    idempotencyKey: "append-withdraw-shareable",
    outline: [{ label: "A" }],
  });
  const a = started.reservations[0];
  assert.ok(a);
  await humanApply(
    world,
    started.artifactId,
    [{ op: "append_blocks", text: "PRIVADO RETIRO" }],
    "human-private-withdraw",
    0,
  );
  await deliveryValueOf(
    await deliverGenerationDocument(deliveryPorts(world), {
      artifactId: started.artifactId,
      tabId: "main",
      ownerId: OWNER,
      authorKind: "agent",
      authorId: OWNER,
      baseSeq: 1,
      idempotencyKey: "append-withdraw-deliver-a",
      ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A firme" }],
      generation: { sessionId: started.sessionId },
    }),
    "deliver A",
  );
  const appended = await updateOk(
    world,
    { sessionId: started.sessionId },
    { kind: "append", reservations: [{ label: "B" }] },
    { idempotencyKey: "append-withdraw-b" },
  );
  const b = appended.reservationsAdded[0];
  assert.ok(b);
  const withdrawn = await updateOk(
    world,
    { sessionId: started.sessionId },
    { kind: "withdraw", reservationIds: [b.id] },
    { idempotencyKey: "append-withdraw-remove-b" },
  );
  assert.equal(withdrawn.snapshot.progressSeq, 3);
  assert.equal(withdrawn.snapshot.shareableSeq, 3);
  assert.equal(withdrawn.snapshot.reservations.find((row) => row.id === b.id)?.state, "withdrawn");
  const session = world.store.sessions.get(started.sessionId);
  assert.ok(session);
  if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
  assert.equal(session.shareable.text.includes("Contenido A firme"), true);
  assert.equal(session.shareable.text.includes("> [!pending] B"), false);
  assert.equal(session.shareable.text.includes("PRIVADO RETIRO"), false);
  assert.equal(
    session.shareable.blocks.some((row) => row.blockId === b.id),
    false,
  );
  const draft = await draftTextOf(world, started.artifactId);
  assert.equal(draft.includes("> [!pending] B"), false);
  assert.equal(draft.includes("PRIVADO RETIRO"), true);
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
