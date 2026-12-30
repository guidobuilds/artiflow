import assert from "node:assert/strict";
import { test } from "node:test";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import {
  ARTBOARD_LOCKED_REASON,
  frameEditControlOf,
  nodesEditControlOf,
} from "../apps/dashboard/src/canvas/canvas-lock.ts";

const frame = (id: string, locked: boolean): SceneFrame =>
  ({
    id,
    name: id,
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    locked,
    nodes: [{ id: `${id}-node`, type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
  }) as SceneFrame;

const sceneOf = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [frame("locked", true), frame("open", false)],
    nodes: [{ id: "loose", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
  }) as unknown as Scene;

const ENABLED: ControlState = { kind: "enabled" };
const ABSENT: ControlState = { kind: "absent" };
const BLOCKED: ControlState = { kind: "blocked", reason: "Read only" };

test("the artboard lock reason is the user facing sentence", () => {
  assert.equal(ARTBOARD_LOCKED_REASON, "This artboard is locked");
});

test("a frame edit control is blocked only when its frame is locked", () => {
  const scene = sceneOf();
  assert.deepEqual(frameEditControlOf(ENABLED, scene.frames[0] ?? null), {
    kind: "blocked",
    reason: ARTBOARD_LOCKED_REASON,
  });
  assert.equal(frameEditControlOf(ENABLED, scene.frames[1] ?? null), ENABLED);
  assert.equal(frameEditControlOf(ENABLED, null), ENABLED);
  assert.equal(frameEditControlOf(ABSENT, scene.frames[0] ?? null), ABSENT);
  assert.equal(frameEditControlOf(BLOCKED, scene.frames[0] ?? null), BLOCKED);
});

test("a nodes edit control is blocked when any selected node sits in a locked frame", () => {
  const scene = sceneOf();
  assert.deepEqual(nodesEditControlOf(ENABLED, scene, ["locked-node"]), {
    kind: "blocked",
    reason: ARTBOARD_LOCKED_REASON,
  });
  assert.deepEqual(nodesEditControlOf(ENABLED, scene, ["open-node", "locked-node"]), {
    kind: "blocked",
    reason: ARTBOARD_LOCKED_REASON,
  });
  assert.equal(nodesEditControlOf(ENABLED, scene, ["open-node"]), ENABLED);
  assert.equal(nodesEditControlOf(ENABLED, scene, ["loose"]), ENABLED, "a loose canvas node never blocks");
  assert.equal(nodesEditControlOf(ENABLED, scene, []), ENABLED);
  assert.equal(nodesEditControlOf(ENABLED, scene, ["ghost"]), ENABLED);
  assert.equal(nodesEditControlOf(ABSENT, scene, ["locked-node"]), ABSENT);
  assert.equal(nodesEditControlOf(BLOCKED, scene, ["locked-node"]), BLOCKED);
});
