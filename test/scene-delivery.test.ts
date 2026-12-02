import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  SCENE_MAX_DELIVERY_NOTES,
  canonicalScene,
  validateScene,
  type Scene,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { applySceneOperations, diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";
import {
  approvedFrames,
  deliveryMarks,
  deliveryStartFrame,
  deliveryTally,
  exploratoryFrames,
  frameDeliveryOf,
  markFrameDelivery,
  markSceneDelivery,
  sceneDeliveryOf,
} from "@artiflow/domain/scene-delivery";

const frameOf = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toUpperCase(),
  x: 0,
  y: 0,
  w: 120,
  h: 90,
  nodes: [],
  ...extra,
});

const sceneOf = (extra: Record<string, unknown> = {}): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [frameOf("one"), frameOf("two")] as Scene["frames"],
  ...extra,
});

const checked = (input: unknown): Scene => {
  const result = validateScene(input);
  if (!result.ok) assert.fail(`${result.reason} at ${result.path}`);
  return result.value;
};

const refusalOf = (input: unknown) => {
  const result = validateScene(input);
  if (result.ok) assert.fail("expected a refusal");
  return result;
};

test("a frame carries an approved or exploratory delivery mark", () => {
  for (const status of ["approved", "exploratory"]) {
    const scene = checked(sceneOf({ frames: [frameOf("one", { delivery: status }), frameOf("two")] }));
    assert.equal(frameDeliveryOf(scene.frames[0]!), status);
    assert.equal(frameDeliveryOf(scene.frames[1]!), null);
    assert.equal(canonicalScene(scene), canonicalScene(checked(JSON.parse(canonicalScene(scene)) as unknown)));
  }
});

test("an unknown delivery mark is refused with the frame and property", () => {
  const refusal = refusalOf(sceneOf({ frames: [frameOf("one", { delivery: "shipped" })] }));
  assert.equal(refusal.reason, "invalid_delivery");
  assert.equal(refusal.path, "frames[0].delivery");
  assert.deepEqual(refusal.detail, { property: "delivery", frameId: "one" });
});

test("the scene delivery records a start frame and handoff notes", () => {
  const scene = checked(
    sceneOf({
      frames: [frameOf("one", { delivery: "approved" }), frameOf("two", { delivery: "exploratory" })],
      delivery: { startFrameId: "two", notes: "Ready for review" },
    }),
  );
  assert.deepEqual(sceneDeliveryOf(scene), { startFrameId: "two", notes: "Ready for review" });
});

test("the scene delivery only accepts the documented keys", () => {
  const refusal = refusalOf(sceneOf({ delivery: { startFrameId: "one", reviewer: "ana" } }));
  assert.equal(refusal.reason, "invalid_delivery");
  assert.equal(refusal.path, "delivery.reviewer");
  assert.deepEqual(refusal.detail, { property: "reviewer" });
});

test("the scene delivery start frame must exist in the scene", () => {
  const refusal = refusalOf(sceneOf({ delivery: { startFrameId: "missing" } }));
  assert.equal(refusal.reason, "invalid_delivery");
  assert.equal(refusal.path, "delivery.startFrameId");
  assert.deepEqual(refusal.detail, { property: "startFrameId", frameId: "missing" });
});

test("the scene delivery notes are bounded and textual", () => {
  const tooLong = refusalOf(sceneOf({ delivery: { notes: "a".repeat(SCENE_MAX_DELIVERY_NOTES + 1) } }));
  assert.equal(tooLong.reason, "invalid_delivery");
  assert.equal(tooLong.path, "delivery.notes");
  assert.deepEqual(tooLong.detail, { property: "notes", limit: SCENE_MAX_DELIVERY_NOTES });

  const notText = refusalOf(sceneOf({ delivery: { notes: 12 } }));
  assert.equal(notText.reason, "invalid_delivery");
  assert.deepEqual(notText.detail, { property: "notes" });

  assert.equal(validateScene(sceneOf({ delivery: { notes: "a".repeat(SCENE_MAX_DELIVERY_NOTES) } })).ok, true);
});

test("a delivery that is not an object is refused", () => {
  const refusal = refusalOf(sceneOf({ delivery: "approved" }));
  assert.equal(refusal.reason, "invalid_delivery");
  assert.equal(refusal.path, "delivery");
});

test("marks, tally and start frame read the delivery state", () => {
  const scene = checked(
    sceneOf({
      frames: [frameOf("one", { delivery: "approved" }), frameOf("two", { delivery: "exploratory" }), frameOf("three")],
    }),
  );
  assert.deepEqual(deliveryMarks(scene), [
    { frameId: "one", name: "ONE", status: "approved" },
    { frameId: "two", name: "TWO", status: "exploratory" },
    { frameId: "three", name: "THREE", status: null },
  ]);
  assert.deepEqual(deliveryTally(scene), { approved: 1, exploratory: 1, undecided: 1 });
  assert.deepEqual(
    approvedFrames(scene).map((frame) => frame.id),
    ["one"],
  );
  assert.deepEqual(
    exploratoryFrames(scene).map((frame) => frame.id),
    ["two"],
  );
  assert.equal(deliveryStartFrame(scene), null, "no explicit start means no start, never a substitute");
  assert.equal(
    deliveryStartFrame(
      checked(
        sceneOf({
          frames: [frameOf("one", { delivery: "approved" }), frameOf("two", { delivery: "exploratory" })],
          delivery: { startFrameId: "two" },
        }),
      ),
    )?.id,
    "two",
  );
  assert.equal(deliveryStartFrame(checked(sceneOf())), null);
});

test("a frame mark is set and cleared without touching other frames", () => {
  const scene = checked(sceneOf());
  const approved = markFrameDelivery(scene, "two", "approved");
  assert.equal(approved.frames[1]?.delivery, "approved");
  assert.equal(approved.frames[0]?.delivery, undefined);
  const cleared = markFrameDelivery(approved, "two", null);
  assert.equal(cleared.frames[1]?.delivery, undefined);
  assert.equal(canonicalScene(cleared), canonicalScene(scene));
  assert.equal(markFrameDelivery(scene, "missing", "approved"), scene);
});

test("the start frame has to be one of the marked frames", () => {
  const refusal = refusalOf(sceneOf({ delivery: { startFrameId: "two" } }));
  assert.equal(refusal.reason, "delivery_start_frame_unmarked");
  assert.equal(refusal.path, "delivery.startFrameId");
  assert.deepEqual(refusal.detail, { property: "startFrameId", frameId: "two" });
});

test("the delivery operation refuses a start frame that carries no mark", () => {
  const scene = checked(sceneOf({ frames: [frameOf("one", { delivery: "approved" }), frameOf("two")] }));
  const refused = applySceneOperations(scene, [
    { op: "set_scene_delivery", delivery: { startFrameId: "two", notes: "Ship it" } },
  ]);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.reason, "delivery_start_frame_unmarked");
  assert.equal(refused.opIndex, 0);
  assert.deepEqual(refused.detail, { property: "startFrameId", frameId: "two", path: "delivery.startFrameId" });
});

test("clearing the mark of the start frame is refused instead of leaving it dangling", () => {
  const scene = checked(
    sceneOf({
      frames: [frameOf("one", { delivery: "approved" }), frameOf("two", { delivery: "exploratory" })],
      delivery: { startFrameId: "one" },
    }),
  );
  const refused = applySceneOperations(scene, [{ op: "update_frame", id: "one", props: { delivery: null } }]);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.reason, "delivery_start_frame_unmarked");
  assert.equal(refused.opIndex, 0);
  assert.equal(refused.detail.frameId, "one");
});

test("scene delivery notes are set and cleared", () => {
  const scene = checked(sceneOf({ frames: [frameOf("one", { delivery: "approved" }), frameOf("two")] }));
  const marked = markSceneDelivery(scene, { startFrameId: "one", notes: "Handoff" });
  assert.deepEqual(sceneDeliveryOf(marked), { startFrameId: "one", notes: "Handoff" });
  assert.equal(sceneDeliveryOf(markSceneDelivery(marked, null)), null);
});

test("the scene delivery operation sets, validates and clears the handoff", () => {
  const scene = checked(
    sceneOf({ frames: [frameOf("one", { delivery: "approved" }), frameOf("two", { delivery: "exploratory" })] }),
  );
  const applied = applySceneOperations(scene, [
    { op: "set_scene_delivery", delivery: { startFrameId: "two", notes: "Ship it" } },
  ]);
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.deepEqual(applied.value.scene.delivery, { startFrameId: "two", notes: "Ship it" });

  const unknownFrame = applySceneOperations(scene, [
    { op: "set_scene_delivery", delivery: { startFrameId: "missing" } },
  ]);
  assert.equal(unknownFrame.ok, false);
  if (unknownFrame.ok) return;
  assert.equal(unknownFrame.reason, "invalid_delivery");
  assert.equal(unknownFrame.opIndex, 0);
  assert.equal(unknownFrame.detail.property, "startFrameId");

  const cleared = applySceneOperations(applied.value.scene, [{ op: "set_scene_delivery", delivery: null }]);
  assert.equal(cleared.ok, true);
  if (!cleared.ok) return;
  assert.equal(cleared.value.scene.delivery, undefined);
});

test("a frame delivery patch is validated and applies through update_frame", () => {
  const scene = checked(sceneOf());
  const marked = applySceneOperations(scene, [{ op: "update_frame", id: "one", props: { delivery: "exploratory" } }]);
  assert.equal(marked.ok, true);
  if (!marked.ok) return;
  assert.equal(marked.value.scene.frames[0]?.delivery, "exploratory");

  const invalid = applySceneOperations(scene, [
    { op: "update_frame", id: "one", props: { delivery: "done" } } as unknown as SceneOperation,
  ]);
  assert.equal(invalid.ok, false);
  if (invalid.ok) return;
  assert.equal(invalid.reason, "invalid_delivery");
  assert.deepEqual(invalid.detail, { property: "delivery", id: "one" });

  const cleared = applySceneOperations(marked.value.scene, [
    { op: "update_frame", id: "one", props: { delivery: null } },
  ]);
  assert.equal(cleared.ok, true);
  if (!cleared.ok) return;
  assert.equal(cleared.value.scene.frames[0]?.delivery, undefined);
});

test("a frame delivery change survives a diff and replay", () => {
  const before = checked(sceneOf());
  const after = markFrameDelivery(before, "two", "approved");
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(operations, [{ op: "update_frame", id: "two", props: { delivery: "approved" } }]);
  const replayed = applySceneOperations(before, operations);
  assert.equal(replayed.ok, true);
  if (!replayed.ok) return;
  assert.equal(canonicalScene(replayed.value.scene), canonicalScene(after));
});

test("removing a frame leaves no dangling start frame", () => {
  const scene = checked(
    sceneOf({ frames: [frameOf("one"), frameOf("two", { delivery: "approved" })], delivery: { startFrameId: "two" } }),
  );
  const removed = applySceneOperations(scene, [{ op: "remove_frame", id: "two" }]);
  assert.equal(removed.ok, false);
  if (removed.ok) return;
  assert.equal(removed.reason, "invalid_delivery");
  assert.deepEqual(removed.detail, { property: "startFrameId", frameId: "two", path: "delivery.startFrameId" });
});
