import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import { applySceneOperations, diffSceneOperations } from "@artiflow/domain/scene-operations";

import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { sceneSaveStepOf } from "../apps/dashboard/src/canvas/scene-save-step.ts";
import { commitHistory, undoHistory } from "../apps/dashboard/src/canvas/hooks/useSceneHistory.ts";

const frame = (id: string, locked: boolean, x = 0): SceneFrame =>
  ({
    id,
    name: id,
    x,
    y: 0,
    w: 100,
    h: 100,
    locked,
    nodes: [{ id: `${id}-node`, type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
  }) as SceneFrame;

const sceneOf = (frames: SceneFrame[]): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames,
  }) as unknown as Scene;

test("a next scene with no locked-to-edited frame is returned unchanged", () => {
  const saved = sceneOf([frame("a", true), frame("b", false)]);
  const next = sceneOf([frame("a", true, 20), frame("b", false, 30)]);
  assert.equal(sceneSaveStepOf(saved, next), next, "a frame still locked in next is left for the server");
  const unlockedOnly = sceneOf([frame("a", false), frame("b", false)]);
  assert.equal(sceneSaveStepOf(saved, unlockedOnly), unlockedOnly, "a pure unlock is sent as next");
});

test("an unlock saves at once and its request drops other edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = sceneOf([frame("a", true), frame("b", false)]);
  const server = fakeServer(saved);
  const session = sessionOf(server, saved);
  try {
    const next = sceneOf([frame("a", false, 40), frame("b", false, 50)]);
    session.change(next);
    await settle();
    assert.equal(server.writes.length, 1, "the unlock saves without waiting for the timer");
    assert.equal(server.writes[0]?.frames[0]?.locked, false);
    assert.equal(server.writes[0]?.frames[0]?.x, 0, "the unlock request carries only the unlock");
    assert.equal(server.writes[0]?.frames[1]?.x, 0, "other edits wait for the next save");
    assert.equal(session.state.dirty, true);
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 2, "the rest follows as its own save");
    assert.equal(canonicalScene(server.scene()), canonicalScene(next));
  } finally {
    session.dispose();
  }
});

test("an unlock with an edit or a removal saves only the unlock first", () => {
  const saved = sceneOf([frame("a", true), frame("b", false)]);
  const unlockedAndMoved = sceneOf([frame("a", false, 40), frame("b", false)]);
  const step = sceneSaveStepOf(saved, unlockedAndMoved);
  assert.notEqual(step, unlockedAndMoved);
  assert.equal(step.frames[0]?.locked, false, "only the lock changes in the step");
  assert.equal(step.frames[0]?.x, 0, "the unlock step keeps the saved position");
  assert.equal(step.frames[1]?.locked, false);

  const removed = sceneOf([frame("b", false)]);
  const removalStep = sceneSaveStepOf(saved, removed);
  assert.equal(removalStep.frames.length, 2, "the step keeps the frame that next removes");
  assert.equal(removalStep.frames[0]?.locked, false);
  assert.equal(removalStep.frames[0]?.id, "a");

  const unlockedAndRenamed = sceneOf([{ ...frame("a", false), name: "Renamed" } as SceneFrame, frame("b", false)]);
  assert.equal(sceneSaveStepOf(saved, unlockedAndRenamed).frames[0]?.name, "a");
});

test("only the locked frames that next edits or removes are unlocked in the step", () => {
  const saved = sceneOf([frame("a", true), frame("b", true), frame("c", false)]);
  const next = sceneOf([frame("a", false, 30), frame("b", true, 50), frame("c", false, 70)]);
  const step = sceneSaveStepOf(saved, next);
  assert.equal(step.frames[0]?.locked, false);
  assert.equal(step.frames[1]?.locked, true, "a frame still locked in next stays locked in the step");
  assert.equal(step.frames[2]?.x, 0, "other saved frames keep their saved value");
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = async () => {
  await flush();
  await flush();
};

const unlocked = (source: Scene, x = 0): Scene =>
  sceneOf(source.frames.map((entry) => ({ ...entry, locked: false, x })));

const fakeServer = (initial: Scene, reply?: (next: Scene, expectedSeq: number, attempt: number) => boolean) => {
  let scene = initial;
  let seq = 1;
  let attempt = 0;
  const writes: Scene[] = [];
  const requests: { scene: Scene; expectedSeq: number; requestId: string }[] = [];
  const savedOf = (nextSeq: number, applied: number) => ({
    ok: true as const,
    value: {
      artifactId: "a",
      seq: nextSeq,
      headSeq: nextSeq,
      publishedSeq: 0,
      frozen: false,
      applied,
      revisionId: `r${nextSeq}`,
      publish: "pending" as const,
      publishFailure: null,
    },
  });
  const save = async (next: Scene, expectedSeq: number, requestId: string) => {
    attempt += 1;
    writes.push(next);
    requests.push({ scene: next, expectedSeq, requestId });
    if (reply?.(next, expectedSeq, attempt) === false)
      return { ok: false as const, code: "network", error: "Lost", signInRequired: false };
    if (expectedSeq !== seq)
      return { ok: false as const, code: "concurrent_edit", error: "Conflict", signInRequired: false };
    const operations = diffSceneOperations(scene, next);
    if (operations.length === 0) return savedOf(seq, 0);
    const applied = applySceneOperations(scene, operations);
    if (!applied.ok)
      return {
        ok: false as const,
        code: "operation_rejected",
        error: applied.reason,
        signInRequired: false,
      };
    scene = applied.value.scene;
    seq += 1;
    return savedOf(seq, operations.length);
  };
  return { save, writes, requests, scene: () => scene, seq: () => seq };
};

const sessionOf = (server: ReturnType<typeof fakeServer>, initial: Scene) =>
  new SceneAutosave(
    { revisionId: "r1", seq: 1, publishedSeq: 0, scene: initial },
    server.save,
    () => {},
    () => {},
  );

test("an unlock and an edit made before the timer restore two saves in order", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = sceneOf([frame("a", true)]);
  const server = fakeServer(saved);
  const session = sessionOf(server, saved);
  try {
    session.change(unlocked(saved));
    session.change(unlocked(saved, 40));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 1, "the unlock step leaves first");
    assert.equal(server.writes[0]?.frames[0]?.locked, false);
    assert.equal(server.writes[0]?.frames[0]?.x, 0, "the first save carries the unlock alone");
    assert.equal(session.state.dirty, true, "the edit stays dirty after the unlock step");
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 2, "the rest follows as its own save");
    assert.equal(server.writes[1]?.frames[0]?.x, 40, "the second save carries the edit");
    assert.equal(session.state.status, "saved");
    assert.equal(session.state.dirty, false);
    assert.equal(canonicalScene(server.scene()), canonicalScene(unlocked(saved, 40)));
  } finally {
    session.dispose();
  }
});

test("an uncertain unlock step replays the exact payload before the later edit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = sceneOf([frame("a", true)]);
  const server = fakeServer(saved, (_next, _seq, attempt) => attempt !== 1);
  const session = sessionOf(server, saved);
  try {
    session.change(unlocked(saved, 40));
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.requests.length, 1);
    const first = server.requests[0];
    assert.equal(first?.scene.frames[0]?.locked, false);
    assert.equal(first?.scene.frames[0]?.x, 0, "the first attempt is the unlock step only");
    assert.equal(session.state.status, "error");
    session.retry();
    await settle();
    assert.equal(server.requests.length, 2, "the retry replays the uncertain attempt");
    const replayed = server.requests[1];
    assert.equal(replayed?.requestId, first?.requestId, "the replay keeps the exact request identity");
    assert.equal(replayed?.expectedSeq, first?.expectedSeq, "the replay keeps the exact sequence");
    assert.equal(canonicalScene(replayed?.scene ?? saved), canonicalScene(first?.scene ?? saved));
    assert.equal(canonicalScene(server.scene()), canonicalScene(unlocked(saved, 0)));
    assert.equal(session.state.dirty, true, "the later edit waits for its own save");
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 3);
    assert.equal(server.writes[2]?.frames[0]?.x, 40);
    assert.equal(canonicalScene(server.scene()), canonicalScene(unlocked(saved, 40)));
  } finally {
    session.dispose();
  }
});

test("undo twice over a lock saves both steps without a refusal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = sceneOf([frame("a", true)]);
  const server = fakeServer(saved);
  const session = sessionOf(server, saved);
  try {
    const released = unlocked(saved);
    const edited = unlocked(saved, 40);
    session.change(released);
    session.change(edited);
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 2);
    assert.equal(canonicalScene(server.scene()), canonicalScene(edited));

    const stacks = commitHistory([], [], saved);
    const second = commitHistory(stacks.undo, stacks.redo, released);
    const backOnce = undoHistory(second.undo, second.redo, edited);
    assert.ok(backOnce !== null);
    session.change(backOnce.scene);
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 3, "the first undo saves");
    assert.equal(canonicalScene(server.scene()), canonicalScene(released));

    const backTwice = undoHistory(backOnce.undo, backOnce.redo, backOnce.scene);
    assert.ok(backTwice !== null);
    session.change(backTwice.scene);
    t.mock.timers.tick(AUTOSAVE_MS);
    await settle();
    assert.equal(server.writes.length, 4, "the second undo saves back into the lock");
    assert.equal(canonicalScene(server.scene()), canonicalScene(saved));
    assert.equal(session.state.status, "saved");
    assert.equal(session.state.code, undefined);
  } finally {
    session.dispose();
  }
});
