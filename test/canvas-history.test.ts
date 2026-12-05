import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

import {
  HISTORY_LIMIT,
  commitHistory,
  historySteps,
  redoHistory,
  undoHistory,
} from "../apps/dashboard/src/canvas/hooks/useSceneHistory.ts";

const sceneOf = (name: string): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [{ id: name, name, x: 0, y: 0, w: 320, h: 240, nodes: [] }],
});

test("history steps report both stacks as empty before any edit", () => {
  assert.deepEqual(historySteps([], []), { canUndo: false, canRedo: false });
});

test("committing an edit enables undo and clears redo", () => {
  const first = sceneOf("first");
  const committed = commitHistory([], [sceneOf("stale")], first);
  assert.deepEqual(historySteps(committed.undo, committed.redo), { canUndo: true, canRedo: false });
  assert.equal(committed.redo.length, 0);
});

test("undo moves the step to redo and keeps undo available while steps remain", () => {
  let stacks = commitHistory([], [], sceneOf("first"));
  stacks = commitHistory(stacks.undo, stacks.redo, sceneOf("second"));
  assert.deepEqual(historySteps(stacks.undo, stacks.redo), { canUndo: true, canRedo: false });

  const first = undoHistory(stacks.undo, stacks.redo, sceneOf("current"));
  assert.ok(first !== null);
  assert.deepEqual(historySteps(first.undo, first.redo), { canUndo: true, canRedo: true });

  const second = undoHistory(first.undo, first.redo, first.scene);
  assert.ok(second !== null);
  assert.deepEqual(historySteps(second.undo, second.redo), { canUndo: false, canRedo: true });
  assert.equal(second.scene.frames[0]?.id, "first");
});

test("redo returns the step to undo and empties redo at the top of the stack", () => {
  const stacks = commitHistory([], [], sceneOf("first"));
  const undone = undoHistory(stacks.undo, stacks.redo, sceneOf("current"));
  assert.ok(undone !== null);
  assert.deepEqual(historySteps(undone.undo, undone.redo), { canUndo: false, canRedo: true });

  const redone = redoHistory(undone.undo, undone.redo, undone.scene);
  assert.ok(redone !== null);
  assert.deepEqual(historySteps(redone.undo, redone.redo), { canUndo: true, canRedo: false });
  assert.equal(redone.scene.frames[0]?.id, "current");
});

test("undo and redo report nothing to do on empty stacks", () => {
  assert.equal(undoHistory([], [], sceneOf("current")), null);
  assert.equal(redoHistory([], [], sceneOf("current")), null);
});

test("the undo stack stays bounded so a long edit trail still reports steps", () => {
  let stacks: { undo: Scene[]; redo: Scene[] } = { undo: [], redo: [] };
  for (let index = 0; index < HISTORY_LIMIT + 10; index += 1) {
    stacks = commitHistory(stacks.undo, stacks.redo, sceneOf(`step-${index}`));
  }
  assert.equal(stacks.undo.length, HISTORY_LIMIT);
  assert.deepEqual(historySteps(stacks.undo, stacks.redo), { canUndo: true, canRedo: false });
});
