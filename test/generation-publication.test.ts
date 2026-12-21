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
