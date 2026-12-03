import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

import { moveNode } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { SceneGesture } from "../apps/dashboard/src/canvas/scene-gesture.ts";
import { commitHistory, undoHistory } from "../apps/dashboard/src/canvas/hooks/useSceneHistory.ts";
import { AUTOSAVE_MS } from "../apps/dashboard/src/editor-autosave.ts";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const scene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [
    {
      id: "frame-1",
      name: "Home",
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      nodes: [{ id: "rect-1", type: "rect", x: 40, y: 40, w: 200, h: 120, fill: "#e5e7eb" }],
    },
  ],
});

const nodeOf = (value: Scene, id: string) => value.frames[0]?.nodes.find((node) => node.id === id);

const savedAt = (seq: number) => ({
  ok: true as const,
  value: {
    artifactId: "a",
    seq,
    headSeq: seq,
    publishedSeq: seq,
    frozen: true,
    applied: 1,
    revisionId: `r${seq}`,
    publish: "published" as const,
    publishFailure: null,
  },
});

const harnessOf = (snapshot: Scene) => {
  const writes: Scene[] = [];
  let changes = 0;
  let paints = 0;
  let nextSeq = 5;
  const session: SceneAutosave = new SceneAutosave(
    { revisionId: "r0", seq: 4, publishedSeq: 2, scene: snapshot },
    async (next) => {
      writes.push(next);
      nextSeq += 1;
      return savedAt(nextSeq);
    },
    () => {},
    () => {},
  );
  const gesture = () =>
    new SceneGesture({
      scene: snapshot,
      writer: {
        hold: () => session.hold(),
        release: () => session.release(),
        change: (next) => {
          changes += 1;
          session.change(next);
        },
      },
      paint: () => {
        paints += 1;
      },
    });
  return { session, writes, gesture, changes: () => changes, paints: () => paints };
};

test("a whole drag reaches the server once, at release, with the final position", async () => {
  const start = scene();
  const { session, writes, gesture, changes } = harnessOf(start);
  const drag = gesture();
  for (let step = 1; step <= 20; step += 1)
    drag.move(moveNode(start, "rect-1", step * 3, step), { x: step * 3, y: step });
  assert.equal(changes(), 0, "no move publishes the scene to the editor root");
  assert.equal(writes.length, 0, "no move reaches the server");
  assert.equal(session.state.dirty, false, "the autosave sees nothing to write during the gesture");
  assert.equal(session.state.status, "saved");

  const outcome = drag.settle();
  assert.equal(outcome.changed, true, "the release is the one commit point of the gesture");
  assert.equal(changes(), 1, "the release publishes the final scene once");
  assert.equal(session.state.dirty, true);
  await session.flush();
  assert.equal(writes.length, 1, "one gesture is one write");
  assert.deepEqual(
    { x: nodeOf(writes[0] ?? start, "rect-1")?.x, y: nodeOf(writes[0] ?? start, "rect-1")?.y },
    {
      x: 100,
      y: 60,
    },
  );
  session.dispose();
});

test("a pause in the middle of a drag writes nothing until the pointer is released", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const start = scene();
  const { session, writes, gesture } = harnessOf(start);
  const drag = gesture();
  drag.move(moveNode(start, "rect-1", 12, 0), { x: 12, y: 0 });
  t.mock.timers.tick(AUTOSAVE_MS * 3);
  await flush();
  assert.equal(writes.length, 0, "a still pointer keeps the whole scene in memory");
  drag.settle();
  t.mock.timers.tick(AUTOSAVE_MS);
  await flush();
  assert.equal(writes.length, 1, "the release is what schedules the single write");
  session.dispose();
});

test("a cancelled gesture leaves no write, no history entry and no held autosave", async () => {
  const start = scene();
  const { session, writes, gesture, changes } = harnessOf(start);
  const drag = gesture();
  drag.move(moveNode(start, "rect-1", 30, 30), { x: 30, y: 30 });
  drag.cancel();
  assert.equal(changes(), 0, "a cancelled gesture never publishes the scene");
  assert.equal(session.state.dirty, false, "a cancelled gesture leaves nothing pending");
  assert.equal(writes.length, 0);

  session.change(moveNode(start, "rect-1", 5, 5));
  await session.flush();
  assert.equal(writes.length, 1, "the cancelled gesture released the autosave it held");
  session.dispose();
});

test("a drag that returns the scene to where it started is no write and no history entry", async () => {
  const start = scene();
  const { session, writes, gesture, changes } = harnessOf(start);
  const drag = gesture();
  drag.move(moveNode(start, "rect-1", 18, 0), { x: 18, y: 0 });
  drag.move(moveNode(start, "rect-1", 0, 0), { x: 0, y: 0 });
  const outcome = drag.settle();
  assert.equal(outcome.changed, false, "a gesture that restored the scene settles nothing");
  assert.equal(changes(), 0);
  assert.equal(writes.length, 0);
  session.dispose();
});

test("undo walks back over a settled gesture in one step", async () => {
  const start = scene();
  const { session, gesture } = harnessOf(start);
  const drag = gesture();
  drag.move(moveNode(start, "rect-1", 44, 12), { x: 44, y: 12 });
  const outcome = drag.settle();
  const stacks = commitHistory([], [], outcome.before);
  assert.equal(stacks.undo.length, 1, "one drag is one history entry");
  const back = undoHistory(stacks.undo, stacks.redo, outcome.after);
  assert.equal(back?.scene, start, "undo restores the scene the gesture replaced");
  assert.deepEqual(nodeOf(back?.scene ?? start, "rect-1"), nodeOf(start, "rect-1"));
  session.dispose();
});

test("a press still selects before the gesture starts painting", () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const between = (text: string, from: string, to: string): string => {
    const at = text.indexOf(from);
    const end = at < 0 ? -1 : text.indexOf(to, at + from.length);
    assert.ok(at >= 0 && end > at, `the gesture source still carries ${from} up to ${to}`);
    return text.slice(at, end);
  };
  const gestures = source("../apps/dashboard/src/canvas/hooks/useStageGestures.ts");

  const startDrag = between(gestures, "const startDrag =", "const onPointerMove =");
  assert.equal(
    startDrag.indexOf("if (!group) setSelected([node.id]);") < startDrag.indexOf("openGesture(snapshot"),
    true,
    "a node press selects it before the transient scene replaces the published one",
  );
  const startFrame = between(gestures, "const startFrameDrag =", "const onFrameDragMove =");
  assert.equal(
    startFrame.indexOf("showFrame(entry.id)") < startFrame.indexOf("openGesture(snapshot"),
    true,
    "a frame press activates the frame before the drag starts painting",
  );
  assert.equal(
    startFrame.indexOf("setArtboardSelected(entry.id)") < startFrame.indexOf("openGesture(snapshot"),
    true,
    "a frame press marks the artboard selected before the drag starts painting",
  );
  assert.match(gestures, /setMarquee\(/, "the marquee still answers the pointer while a gesture runs");
});
