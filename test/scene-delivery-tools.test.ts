import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { sceneOp } from "@artiflow/contracts/scene-operations";
import type { SceneReadPorts } from "../apps/api/src/application/scene/port.ts";
import { sceneOutlineOf, sceneReadOf } from "../apps/api/src/application/scene/read.ts";

const ARTIFACT_ID = "artifact-delivery";
const REVISION_ID = "revision-delivery";
const OWNER = "user-1";

const sceneOf = (extra: Record<string, unknown> = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [
      { id: "home", name: "Home", x: 0, y: 0, w: 100, h: 100, nodes: [], delivery: "approved" },
      { id: "promo", name: "Promo", x: 120, y: 0, w: 100, h: 100, nodes: [], delivery: "exploratory" },
      { id: "spec", name: "Spec", x: 240, y: 0, w: 100, h: 100, nodes: [] },
    ],
    ...extra,
  }) as Scene;

const portsOf = (scene: Scene, seq = 7): SceneReadPorts =>
  ({
    selectReadRevision: async () => ({ id: REVISION_ID, kind: "canvas", deletedAt: null }),
    readDraft: async () => ({ ok: true, value: { text: canonicalScene(scene), seq } }),
    artboardStates: async () => [],
  }) as unknown as SceneReadPorts;

test("the outline answers each frame mark, the handoff and the tally", async () => {
  const outcome = await sceneOutlineOf(portsOf(sceneOf({ delivery: { startFrameId: "promo", notes: "Two ways" } })), {
    artifactId: ARTIFACT_ID,
    ownerId: OWNER,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.deepEqual(outcome.value.frames, [
    { id: "home", name: "Home", nodeCount: 0, bbox: { x: 0, y: 0, w: 100, h: 100 }, delivery: "approved" },
    { id: "promo", name: "Promo", nodeCount: 0, bbox: { x: 120, y: 0, w: 100, h: 100 }, delivery: "exploratory" },
    { id: "spec", name: "Spec", nodeCount: 0, bbox: { x: 240, y: 0, w: 100, h: 100 } },
  ]);
  assert.deepEqual(
    { ...outcome.value.delivery, summary: undefined },
    {
      startFrameId: "promo",
      notes: "Two ways",
      tally: { approved: 1, exploratory: 1, undecided: 1 },
      summary: undefined,
    },
  );
  assert.equal(outcome.value.delivery?.summary.startsWith("# Delivery: Home"), true);
});

test("the outline carries the portable summary once the design marks a delivery", async () => {
  const outcome = await sceneOutlineOf(portsOf(sceneOf({ delivery: { startFrameId: "promo", notes: "Two ways" } })), {
    artifactId: ARTIFACT_ID,
    ownerId: OWNER,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  const delivery = outcome.value.delivery;
  assert.notEqual(delivery, undefined);
  assert.equal(delivery?.startFrameId, "promo");
  assert.equal(delivery?.notes, "Two ways");
  assert.deepEqual(delivery?.tally, { approved: 1, exploratory: 1, undecided: 1 });
  assert.equal(
    delivery?.summary,
    [
      "# Delivery: Home",
      "",
      "Approved 1, exploratory 1, undecided 1.",
      "Start frame: promo.",
      "",
      "Two ways",
      "",
      "## Decisions",
      "",
      "- Home (home): approved",
      "- Promo (promo): exploratory",
      "- Spec (spec): undecided",
      "",
      "## Pinned revisions",
      "",
      "- none",
      "",
    ].join("\n"),
  );
});

test("marks alone are a delivery even with no handoff notes", async () => {
  const withMarks = sceneOf();
  const marksOnly = { ...withMarks, frames: withMarks.frames.slice(0, 2) } as typeof withMarks;
  const outcome = await sceneOutlineOf(portsOf(marksOnly), { artifactId: ARTIFACT_ID, ownerId: OWNER });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.value.delivery?.startFrameId, null, "marks alone name no start frame");
  assert.equal(outcome.value.delivery?.notes, null);
  assert.equal(outcome.value.delivery?.summary.includes("- Home (home): approved"), true);
});

test("a scene without delivery keeps the reply shape it answered before", async () => {
  const scene = sceneOf();
  const bare: Scene = {
    ...scene,
    frames: scene.frames.map(({ delivery: _mark, ...frame }) => frame) as Scene["frames"],
  };
  const outcome = await sceneOutlineOf(portsOf(bare), { artifactId: ARTIFACT_ID, ownerId: OWNER });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal("delivery" in outcome.value, false);
  assert.equal(
    outcome.value.frames.some((frame) => "delivery" in frame),
    false,
  );
});

test("reading one frame repeats its delivery mark", async () => {
  const outcome = await sceneReadOf(portsOf(sceneOf()), {
    artifactId: ARTIFACT_ID,
    ownerId: OWNER,
    frameId: "promo",
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok || !("frame" in outcome.value)) return;
  assert.equal(outcome.value.frame.delivery, "exploratory");
  const plain = await sceneReadOf(portsOf(sceneOf()), {
    artifactId: ARTIFACT_ID,
    ownerId: OWNER,
    frameId: "spec",
  });
  assert.equal(plain.ok, true);
  if (!plain.ok || !("frame" in plain.value)) return;
  assert.equal("delivery" in plain.value.frame, false);
});

test("the apply schema accepts the delivery operations and refuses another status", () => {
  const marked = sceneOp.safeParse({ op: "update_frame", id: "home", props: { delivery: "approved" } });
  assert.equal(marked.success, true);
  const handoff = sceneOp.safeParse({
    op: "set_scene_delivery",
    delivery: { startFrameId: "home", notes: "Ready" },
  });
  assert.equal(handoff.success, true);
  const cleared = sceneOp.safeParse({ op: "set_scene_delivery", delivery: null });
  assert.equal(cleared.success, true);
  assert.equal(sceneOp.safeParse({ op: "update_frame", id: "home", props: { delivery: "shipped" } }).success, false);
  assert.equal(sceneOp.safeParse({ op: "set_scene_delivery", delivery: { notes: "x".repeat(2001) } }).success, false);
});
