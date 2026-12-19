import assert from "node:assert/strict";
import { test } from "node:test";

import {
  IDLE_TOOL_HANDLERS,
  VISIBLE_TOOLS,
  sceneToScreen,
  screenToScene,
  toolHandlersOf,
  toolShortcut,
  type CanvasTool,
  type CanvasToolHandlers,
} from "../apps/dashboard/src/canvas/canvas-tools.ts";

const approx = (actual: { x: number; y: number }, expected: { x: number; y: number }) => {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9, `x: ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9, `y: ${actual.y} != ${expected.y}`);
};

test("screenToScene accounts for the view offset, the scale and a non zero layout origin", () => {
  const surface = { view: { x: 120, y: -40 }, scale: 2, origin: { x: 50, y: 70 } };
  approx(screenToScene({ x: 120, y: -40 }, surface), { x: 50, y: 70 });
  approx(screenToScene({ x: 320, y: 160 }, surface), { x: 150, y: 170 });

  const scenePoint = { x: 275, y: 143 };
  approx(screenToScene(sceneToScreen(scenePoint, surface), surface), scenePoint);
});

test("screen and scene coordinates agree on an empty surface with a zero origin", () => {
  const surface = { view: { x: 0, y: 0 }, scale: 1, origin: { x: 0, y: 0 } };
  approx(screenToScene({ x: 42, y: 17 }, surface), { x: 42, y: 17 });
  approx(sceneToScreen({ x: 42, y: 17 }, surface), { x: 42, y: 17 });

  approx(screenToScene({ x: 10, y: 20 }, { view: { x: 10, y: 20 }, scale: 1, origin: { x: 0, y: 0 } }), { x: 0, y: 0 });
});

test("sceneToScreen is the inverse of screenToScene across scales", () => {
  for (const scale of [0.25, 1, 1.75, 4]) {
    const surface = { view: { x: -33, y: 91 }, scale, origin: { x: 18, y: -7 } };
    const scenePoint = { x: 64, y: 32 };
    approx(screenToScene(sceneToScreen(scenePoint, surface), surface), scenePoint);
  }
});

test("a zero scale falls back to unit scale instead of dividing by zero", () => {
  const surface = { view: { x: 0, y: 0 }, scale: 0, origin: { x: 5, y: 6 } };
  approx(screenToScene({ x: 10, y: 10 }, surface), { x: 15, y: 16 });
  approx(sceneToScreen({ x: 15, y: 16 }, surface), { x: 10, y: 10 });
});

test("the selection tools, artboard, note and pencil are the visible ones", () => {
  assert.deepEqual([...VISIBLE_TOOLS], ["select", "hand", "artboard", "note", "pencil"]);
});

test("tool shortcuts map V, H and A to the visible tools", () => {
  assert.equal(toolShortcut({ key: "v" }), "select");
  assert.equal(toolShortcut({ key: "V" }), "select");
  assert.equal(toolShortcut({ key: "h" }), "hand");
  assert.equal(toolShortcut({ key: "H" }), "hand");
  assert.equal(toolShortcut({ key: "a" }), "artboard");
  assert.equal(toolShortcut({ key: "A" }), "artboard");
});

test("the note shortcut follows the visible tool list", () => {
  assert.equal(toolShortcut({ key: "n" }), VISIBLE_TOOLS.includes("note") ? "note" : null);
  assert.equal(toolShortcut({ key: "N" }), VISIBLE_TOOLS.includes("note") ? "note" : null);
  assert.equal(toolShortcut({ key: "z" }), null);
  assert.equal(toolShortcut({ key: "?" }), null);
});

test("the pencil shortcut follows the visible tool list", () => {
  assert.equal(toolShortcut({ key: "p" }), VISIBLE_TOOLS.includes("pencil") ? "pencil" : null);
});

test("tool shortcuts stay off under modifiers, while typing and during composition", () => {
  assert.equal(toolShortcut({ key: "v", metaKey: true }), null);
  assert.equal(toolShortcut({ key: "v", ctrlKey: true }), null);
  assert.equal(toolShortcut({ key: "v", altKey: true }), null);
  assert.equal(toolShortcut({ key: "v", shiftKey: true }), null);
  assert.equal(toolShortcut({ key: "v", isComposing: true }), null);
  assert.equal(toolShortcut({ key: "v", defaultPrevented: true }), null);

  const typing = { closest: (selector: string) => (selector.includes("input") ? {} : null) };
  const combobox = { closest: (selector: string) => (selector.includes('role="combobox"') ? {} : null) };
  assert.equal(toolShortcut({ key: "v", target: typing }), null);
  assert.equal(toolShortcut({ key: "h", target: typing }), null);
  assert.equal(toolShortcut({ key: "v", target: combobox }), null);
  assert.equal(toolShortcut({ key: "h", target: combobox }), null);

  const body = { closest: () => null };
  assert.equal(toolShortcut({ key: "h", target: body }), "hand");
  assert.equal(toolShortcut({ key: "h", target: null }), "hand");
});

test("the tool handler map falls back to idle handlers for an unknown tool", () => {
  const selectOnly: CanvasToolHandlers = {
    onPointerDown: () => {},
    onPointerMove: () => {},
    onPointerUp: () => {},
    onPointerCancel: () => {},
  };
  const map = Object.fromEntries(
    ["select", "hand", "artboard", "note", "pencil"].map((tool) => [tool, selectOnly]),
  ) as Record<CanvasTool, CanvasToolHandlers>;
  assert.equal(toolHandlersOf(map, "select"), selectOnly);
  assert.equal(toolHandlersOf(map, "unknown" as CanvasTool), IDLE_TOOL_HANDLERS);
});
