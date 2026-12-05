import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, validateScene, type Scene, type SceneCanvasNode } from "@artiflow/domain/scene";
import { diffSceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";
import { scenePageContent } from "@artiflow/domain/scene-pages";

import {
  NOTE_COLOR,
  NOTE_FONT_SIZE,
  NOTE_H,
  NOTE_TEXT,
  NOTE_W,
  noteNode,
  removeNode,
  updateTextNode,
} from "../apps/dashboard/src/canvas/scene-api.ts";
import { addCanvasNode } from "../apps/dashboard/src/canvas/pencil.ts";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

const accepted = (input: unknown): Scene => {
  const result = validateScene(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} at ${result.path}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const pageScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [FIXTURE_PAGE],
    frames: [{ id: "frame-1", name: "Home", x: 0, y: 0, w: 800, h: 600, nodes: [], page: FIXTURE_PAGE.id }],
  }) as unknown as Scene;

const note = (id = "note-1"): SceneCanvasNode => noteNode(id, { x: 120, y: 80 }, FIXTURE_PAGE.id);

const placed = (): Scene => addCanvasNode(pageScene(), note());

const raw = (node: SceneCanvasNode): Record<string, unknown> => node as unknown as Record<string, unknown>;

test("a note is a 200 by 120 text node whose corner sits on the point that was clicked", () => {
  const node = note();
  assert.equal(node.type, "text");
  assert.deepEqual([node.x, node.y, node.w, node.h], [120, 80, NOTE_W, NOTE_H]);
  assert.deepEqual([NOTE_W, NOTE_H], [200, 120]);
  assert.equal(node.text, NOTE_TEXT);
  assert.deepEqual(node.annotation, { kind: "note" });
});

test("the note carries the active page and the sticky note text style", () => {
  const node = note();
  assert.equal(node.page, FIXTURE_PAGE.id);
  assert.deepEqual(node.style, { fontSize: NOTE_FONT_SIZE, color: NOTE_COLOR });
  assert.deepEqual([NOTE_FONT_SIZE, NOTE_COLOR], [14, "#1f2937"]);
});

test("a scene without pages leaves the page out of the note", () => {
  const bare = noteNode("note-1", { x: 0, y: 0 });
  assert.equal("page" in bare, false);
  assert.equal("page" in raw(noteNode("note-2", { x: 0, y: 0 }, null)), false);
  assert.equal("page" in noteNode("note-3", { x: 0, y: 0 }, ""), false);
});

test("a note is a canvas level node and never lands inside a frame", () => {
  const next = placed();
  assert.equal(next.nodes?.length, 1);
  assert.equal(next.nodes?.[0]?.id, "note-1");
  assert.deepEqual(next.frames[0]?.nodes ?? [], [], "the artboard keeps its own nodes untouched");
});

test("the scene with the note passes validation", () => {
  const next = accepted(placed());
  const landed = next.nodes?.[0];
  assert.ok(landed);
  assert.deepEqual(landed.annotation, { kind: "note" });
  assert.equal(landed.page, FIXTURE_PAGE.id);
  assert.equal(landed.text, NOTE_TEXT);
});

test("the note belongs to the active page content", () => {
  const next = placed();
  assert.deepEqual(
    scenePageContent(next, FIXTURE_PAGE.id).notes.map((node) => node.id),
    ["note-1"],
  );
});

test("a new note reaches the server as one add_canvas_node carrying the annotation", () => {
  const before = pageScene();
  const after = placed();
  const operations = diffSceneOperations(before, after);
  assert.deepEqual(
    operations.map((operation) => operation.op),
    ["add_canvas_node"],
    "placing a note touches no frame and no comment thread",
  );
  const landed = (operations[0] as Extract<SceneOperation, { op: "add_canvas_node" }>).node;
  assert.equal(landed.id, "note-1");
  assert.deepEqual((landed as unknown as Record<string, unknown>).annotation, { kind: "note" });
  assert.equal((landed as unknown as Record<string, unknown>).page, FIXTURE_PAGE.id);
});

test("editing the note text writes it as an update of the same node", () => {
  const before = accepted(placed());
  const after = updateTextNode(before, "note-1", { text: "Ship the dashboard" });
  const landed = after.nodes?.[0];
  assert.ok(landed);
  assert.equal(landed.type === "text" ? landed.text : "", "Ship the dashboard");
  assert.deepEqual(landed.annotation, { kind: "note" }, "editing the text keeps the note annotation");
  assert.deepEqual(
    diffSceneOperations(before, after).map((operation) => operation.op),
    ["update_canvas_node"],
  );
});

test("deleting the note removes it from the scene without touching the artboard", () => {
  const next = removeNode(accepted(placed()), "note-1");
  assert.deepEqual(next.nodes ?? [], []);
  assert.equal(next.frames[0]?.id, "frame-1");
  assert.deepEqual(
    diffSceneOperations(placed(), next).map((operation) => operation.op),
    ["remove_canvas_node"],
  );
});
