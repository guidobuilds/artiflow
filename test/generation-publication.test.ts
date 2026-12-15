import assert from "node:assert/strict";
import { test } from "node:test";

import { canonicalScene, type Scene } from "@artiflow/domain/scene";
import {
  AGENT_ID,
  HUMAN_ID,
  NOW,
  SEED_TEXT,
  createGenerationWorld,
  decodeUtf8,
  scenePortsOf,
  sceneTextsOf,
  seedSceneOf,
} from "./generation-harness.ts";
import { createSceneUseCase } from "../apps/api/src/domain/scene/use-case.ts";
import {
  FREEZE_INTERVAL_MS,
  FREEZE_OPERATION_THRESHOLD,
  applyOperationsAndFreeze,
  freezeIfDue,
  openDraft,
  type ApplyOperationsAndFreezeInput,
} from "../apps/api/src/domain/documents/service.ts";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";

const HUMAN_TEXT = "# Plan\n\nA-edicion-humana.\n";
const HUMAN_MARKER = "A-edicion-humana.";
const AGENT_MARKER = "B-lote-agente.";
const INTERVAL_COMBINED_TEXT = "# Plan\n\nA-edicion-humana.\n\nRelleno 1.\n\nB-lote-agente.";

const humanApply = async (world: ReturnType<typeof createGenerationWorld>) =>
  applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    authorKind: "person",
    authorId: HUMAN_ID,
    baseSeq: 0,
    idempotencyKey: "human-draft",
    ops: [{ op: "replace_document", text: HUMAN_TEXT }],
    now: NOW,
  });

const agentBatch = async (
  world: ReturnType<typeof createGenerationWorld>,
  input: { baseSeq: number; idempotencyKey: string; ops: ApplyOperationsAndFreezeInput["ops"]; now?: Date },
) =>
  applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    authorKind: "agent",
    authorId: AGENT_ID,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    ...(input.now === undefined ? {} : { now: input.now }),
  });

const freezeOf = async (world: ReturnType<typeof createGenerationWorld>, now?: Date) =>
  freezeIfDue({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    ...(now === undefined ? {} : { now }),
  });

test("the document agent path stays pending under the freeze threshold with a pending human draft", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await humanApply(world);
  assert.equal(human.ok, true, JSON.stringify(human));
  if (human.ok) {
    assert.equal(human.value.published, false, "the human draft alone never publishes");
    assert.equal(human.value.publish, "pending");
  }
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT, "the reader still sees the seeded revision");
  let seq = 1;
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD - 3; index += 1) {
    const batch = await agentBatch(world, {
      baseSeq: seq,
      idempotencyKey: `agent-filler-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
      now: NOW,
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  assert.equal(seq, FREEZE_OPERATION_THRESHOLD - 2, "the fillers left room for one batch below the threshold");
  const agent = await agentBatch(world, {
    baseSeq: seq,
    idempotencyKey: "agent-batch-b",
    ops: [{ op: "append_blocks", text: "B-lote-agente." }],
    now: NOW,
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.seq, FREEZE_OPERATION_THRESHOLD - 1, "the agent batch stays one batch below the threshold");
  assert.equal(agent.value.published, false, "the document agent path does not freeze below the threshold");
  assert.equal(agent.value.publish, "pending");
  assert.equal(world.artifact.publishedSeq, 0, "nothing was published");
  assert.equal(world.revisions.length, 1, "no snapshot was frozen");
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT);
  const due = await freezeOf(world, NOW);
  assert.equal(due.ok, true, JSON.stringify(due.ok ? "" : due.reason));
  if (!due.ok) return;
  assert.equal(due.value.frozen, false, "freezeIfDue keeps waiting below the threshold");
  assert.equal(due.value.publishedSeq, 0);
  assert.equal(due.value.publish, "pending");
});

test("crossing the operation threshold publishes the pending human draft with the agent batch", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await humanApply(world);
  assert.equal(human.ok, true, JSON.stringify(human));
  let seq = 1;
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD - 2; index += 1) {
    const batch = await agentBatch(world, {
      baseSeq: seq,
      idempotencyKey: `agent-filler-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
      now: NOW,
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  assert.equal(seq, FREEZE_OPERATION_THRESHOLD - 1, "the fillers left the crossing to the agent batch");
  assert.equal(world.artifact.publishedSeq, 0, "threshold minus one batches still publish nothing");
  assert.equal(
    decodeUtf8(world.publishedBytes()),
    SEED_TEXT,
    "the reader keeps the seeded revision before the crossing",
  );
  const agent = await agentBatch(world, {
    baseSeq: seq,
    idempotencyKey: "agent-batch-b",
    ops: [{ op: "append_blocks", text: "B-lote-agente." }],
    now: NOW,
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true, "the batch that crosses the threshold freezes the draft");
  assert.equal(agent.value.publish, "published");
  assert.equal(agent.value.publishedSeq, FREEZE_OPERATION_THRESHOLD);
  assert.equal(world.artifact.publishedSeq, FREEZE_OPERATION_THRESHOLD);
  assert.equal(world.revisions.length, 2, "exactly one snapshot was frozen");
  const snapshot = world.revisions[1];
  assert.ok(snapshot);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo], [1, FREEZE_OPERATION_THRESHOLD]);
  const frozen = decodeUtf8(world.bytesOf(snapshot.storageKey));
  assert.ok(frozen.includes(HUMAN_MARKER), "the frozen bytes carry the human's pending edit");
  assert.ok(frozen.includes(AGENT_MARKER), "the frozen bytes carry the agent batch");
  assert.equal(await world.readerText(0), SEED_TEXT, "the previous revision stays addressable and distinct");
  assert.equal((await world.readerText(FREEZE_OPERATION_THRESHOLD)).includes(AGENT_MARKER), true);
  assert.equal(decodeUtf8(world.publishedBytes()), frozen);
});

test("a new write after the freeze interval elapses publishes the pending draft with the agent batch", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await humanApply(world);
  assert.equal(human.ok, true, JSON.stringify(human));
  const inside = await agentBatch(world, {
    baseSeq: 1,
    idempotencyKey: "agent-batch-inside-interval",
    ops: [{ op: "append_blocks", text: "Relleno 1." }],
    now: new Date(NOW.getTime() + 1),
  });
  assert.equal(inside.ok, true, JSON.stringify(inside));
  if (!inside.ok) return;
  assert.equal(inside.value.published, false, "a write inside the interval does not freeze");
  assert.equal(world.artifact.publishedSeq, 0);
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT);
  const agent = await agentBatch(world, {
    baseSeq: inside.value.seq,
    idempotencyKey: "agent-batch-b",
    ops: [{ op: "append_blocks", text: "B-lote-agente." }],
    now: new Date(NOW.getTime() + FREEZE_INTERVAL_MS + 60_000),
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true, "the new write after the interval freezes the pending draft");
  assert.equal(agent.value.publish, "published");
  assert.equal(agent.value.publishedSeq, 3);
  assert.equal(world.revisions.length, 2);
  const snapshot = world.revisions[1];
  assert.ok(snapshot);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo], [1, 3]);
  const frozen = decodeUtf8(world.bytesOf(snapshot.storageKey));
  assert.ok(frozen.includes(HUMAN_MARKER), "the frozen bytes carry the human's pending edit");
  assert.ok(frozen.includes(AGENT_MARKER), "the frozen bytes carry the agent batch");
  assert.equal(await world.readerText(0), SEED_TEXT, "the previous revision stays addressable and distinct");
  assert.equal(await world.readerText(3), INTERVAL_COMBINED_TEXT);
  assert.equal(decodeUtf8(world.publishedBytes()), INTERVAL_COMBINED_TEXT);
});

test("an agent batch alone crossing the threshold publishes only the agent content", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT, "the reader starts on the seeded revision");
  let seq = 0;
  for (let index = 1; index < FREEZE_OPERATION_THRESHOLD; index += 1) {
    const batch = await agentBatch(world, {
      baseSeq: seq,
      idempotencyKey: `agent-only-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
      now: NOW,
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  assert.equal(world.artifact.publishedSeq, 0, "agent fillers alone publish nothing before the threshold");
  const agent = await agentBatch(world, {
    baseSeq: seq,
    idempotencyKey: "agent-only-b",
    ops: [{ op: "append_blocks", text: "B-lote-agente." }],
    now: NOW,
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true, "the threshold crossing publishes");
  assert.equal(agent.value.publishedSeq, FREEZE_OPERATION_THRESHOLD);
  const snapshot = world.revisions[1];
  assert.ok(snapshot);
  assert.deepEqual([snapshot.seqFrom, snapshot.seqTo], [1, FREEZE_OPERATION_THRESHOLD]);
  const frozen = decodeUtf8(world.bytesOf(snapshot.storageKey));
  assert.ok(frozen.includes(AGENT_MARKER), "the control carries the agent marker");
  assert.ok(frozen.includes("Relleno 1."), "the control carries the agent fillers");
  assert.ok(!frozen.includes(HUMAN_MARKER), "the control carries no human marker");
  assert.equal(await world.readerText(0), SEED_TEXT);
  assert.ok((await world.readerText(FREEZE_OPERATION_THRESHOLD)).includes(AGENT_MARKER));
});

test("a replayed agent batch answers without re-publishing and a later crossing batch publishes", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await humanApply(world);
  assert.equal(human.ok, true, JSON.stringify(human));
  const first = await agentBatch(world, {
    baseSeq: 1,
    idempotencyKey: "agent-batch",
    ops: [{ op: "append_blocks", text: "Relleno 1." }],
    now: NOW,
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  if (!first.ok) return;
  assert.equal(first.value.replayed, false);
  assert.equal(first.value.published, false);
  assert.equal(world.revisions.length, 1);
  const replay = await agentBatch(world, {
    baseSeq: 1,
    idempotencyKey: "agent-batch",
    ops: [{ op: "append_blocks", text: "Relleno 1." }],
    now: NOW,
  });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (!replay.ok) return;
  assert.equal(replay.value.replayed, true, "the same idempotency key replays");
  assert.equal(replay.value.seq, first.value.seq);
  assert.equal(replay.value.published, false, "a replay does not publish");
  assert.equal(world.revisions.length, 1, "no snapshot is frozen by a replay");
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT);
  let seq = replay.value.seq;
  for (let index = 2; index <= FREEZE_OPERATION_THRESHOLD - 2; index += 1) {
    const batch = await agentBatch(world, {
      baseSeq: seq,
      idempotencyKey: `agent-filler-${index}`,
      ops: [{ op: "append_blocks", text: `Relleno ${index}.` }],
      now: NOW,
    });
    assert.equal(batch.ok, true, JSON.stringify(batch));
    if (!batch.ok) return;
    seq = batch.value.seq;
  }
  const crossing = await agentBatch(world, {
    baseSeq: seq,
    idempotencyKey: "agent-batch-crossing",
    ops: [{ op: "append_blocks", text: "B-lote-agente." }],
    now: NOW,
  });
  assert.equal(crossing.ok, true, JSON.stringify(crossing));
  if (!crossing.ok) return;
  assert.equal(crossing.value.published, true, "the later crossing batch publishes once");
  assert.equal(world.revisions.length, 2);
  const frozenKey = world.revisions[1]?.storageKey;
  assert.ok(typeof frozenKey === "string");
  const frozen = decodeUtf8(world.bytesOf(frozenKey));
  assert.ok(frozen.includes(HUMAN_MARKER), "the frozen bytes carry the human's pending edit");
  assert.ok(frozen.includes(AGENT_MARKER), "the frozen bytes carry the agent batch");
  assert.equal(decodeUtf8(world.publishedBytes()), decodeUtf8(world.bytesOf(frozenKey)));
});

test("an agent batch with a stale base refuses and publishes nothing on the document path", async () => {
  const world = createGenerationWorld({ kind: "markdown" });
  const human = await humanApply(world);
  assert.equal(human.ok, true, JSON.stringify(human));
  const stale = await agentBatch(world, {
    baseSeq: 0,
    idempotencyKey: "agent-batch-stale",
    ops: [{ op: "replace_document", text: "# Overwritten\n" }],
    now: NOW,
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.reason, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 1, "the refusal carries the draft sequence the agent must adopt");
  assert.equal(world.artifact.publishedSeq, 0, "nothing was published");
  assert.equal(world.revisions.length, 1, "no snapshot was frozen");
  assert.equal(decodeUtf8(world.publishedBytes()), SEED_TEXT, "the reader keeps the seeded revision");
  const draft = world.drafts.get(`${world.artifactId}\u0000main`);
  assert.equal(draft === undefined ? null : (draft.state as { text?: string }).text, HUMAN_TEXT);
});

test("a canvas generation publishes the combined scene: the human's pending drag and the agent's node", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const opened = await openDraft({ store: world.documents, artifactStore: world.store, artifactId: world.artifactId });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  if (!opened.ok) return;
  assert.equal(opened.value.seq, 0, "a settled canvas opens at the published sequence");
  assert.equal(opened.value.publishedSeq, 0);
  const seeded = opened.value.scene as Scene;
  assert.deepEqual(sceneTextsOf(seeded), sceneTextsOf(seedSceneOf()), "the settled draft is the seeded scene");
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    authorKind: "person",
    authorId: HUMAN_ID,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true, JSON.stringify(human));
  if (human.ok) assert.equal(human.value.published, false, "the human drag stays unpublished");
  const agentOps: SceneOperation[] = [
    { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
  ];
  const expected = applySceneOperations(seeded, [{ op: "move_node", id: "n1", x: 77, y: 88 }, ...agentOps]);
  assert.equal(expected.ok, true, JSON.stringify(expected.ok ? "" : expected.reason));
  if (!expected.ok) return;
  const useCase = createSceneUseCase(scenePortsOf(world));
  const agent = await useCase.sceneApply({
    artifactId: world.artifactId,
    ownerId: world.ownerId,
    authorKind: "agent",
    authorId: AGENT_ID,
    baseSeq: 1,
    idempotencyKey: "agent-canvas-generation",
    ops: [...agentOps],
  });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  if (!agent.ok) return;
  assert.equal(agent.value.published, true, "the agent's canvas generation publishes");
  assert.equal(agent.value.publish, "published");
  assert.equal(agent.value.publishedSeq, 2);
  assert.equal(agent.value.seq, 2);
  const snapshot = world.revisions[1];
  assert.ok(snapshot);
  const frozen = JSON.parse(decodeUtf8(world.bytesOf(snapshot.storageKey))) as Scene;
  assert.equal(canonicalScene(frozen), canonicalScene(expected.value.scene), "the frozen scene is the applied result");
  const moved = frozen.frames[0]?.nodes.find((node) => node.id === "n1");
  assert.deepEqual([moved?.x, moved?.y], [77, 88], "the frozen scene carries the human's pending drag");
  assert.ok(
    frozen.frames[0]?.nodes.some((node) => node.id === "n3"),
    "the frozen scene carries the agent's node",
  );
  assert.equal(world.artifact.publishedSeq, 2);
  assert.equal(decodeUtf8(world.publishedBytes()), canonicalScene(expected.value.scene));
});

test("a canvas generation that refuses to publish leaves the reader on the published scene", async () => {
  const world = createGenerationWorld({ kind: "canvas" });
  const human = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    authorKind: "person",
    authorId: HUMAN_ID,
    baseSeq: 0,
    idempotencyKey: "human-drag",
    ops: [{ op: "move_node", id: "n1", x: 77, y: 88 }],
    now: NOW,
  });
  assert.equal(human.ok, true);
  const stale = await applyOperationsAndFreeze({
    store: world.documents,
    artifactStore: world.store,
    artifactId: world.artifactId,
    authorKind: "agent",
    authorId: AGENT_ID,
    baseSeq: 0,
    idempotencyKey: "agent-canvas-generation",
    ops: [{ op: "update_node", id: "n2", props: { text: "replaced" } }],
    now: NOW,
  });
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.kind, "concurrent_edit");
  assert.equal(stale.reason, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 1, "the refusal carries the draft sequence the agent must adopt");
  assert.equal(world.artifact.publishedSeq, 0, "the generation published nothing");
  assert.equal(world.revisions.length, 1, "no snapshot was frozen");
  const frozen = JSON.parse(decodeUtf8(world.publishedBytes())) as Scene;
  assert.equal(frozen.frames[0]?.nodes.find((node) => node.id === "n1")?.x, 10, "the reader keeps the seeded scene");
  assert.equal(frozen.frames[0]?.nodes.find((node) => node.id === "n2")?.text, "original body");
});

test("diffSceneOperations and the applied ledger agree on what a canvas generation publishes", async () => {
  const seeded = seedSceneOf();
  const applied = applySceneOperations(seeded, [
    { op: "add_node", frameId: "f1", node: { id: "n3", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: "#101010" } },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.ok ? "" : applied.reason));
  if (!applied.ok) return;
  const diff = diffSceneOperations(seeded, applied.value.scene);
  assert.deepEqual(
    diff.map((operation) => operation.op),
    ["add_node"],
    "the only published delta is the agent's node",
  );
  const humanScene = applySceneOperations(applied.value.scene, [{ op: "move_node", id: "n1", x: 77, y: 88 }]);
  assert.equal(humanScene.ok, true);
  if (!humanScene.ok) return;
  const humanDiff = diffSceneOperations(applied.value.scene, humanScene.value.scene);
  assert.deepEqual(
    humanDiff.map((operation) => operation.op),
    ["move_node"],
    "the only pending delta is the human's drag",
  );
});
