import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { navigationShortcutOf } from "../apps/dashboard/src/canvas/canvas-navigation.ts";
import { ZOOM_PRESETS, frameBoxView, presetView, unionArea } from "../apps/dashboard/src/canvas/canvas-zoom.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const close = (actual: number, expected: number, message: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, received ${actual}`);

const press = (init: { key: string; code?: string } & Record<string, unknown>) => ({
  defaultPrevented: false,
  isComposing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});

test("the zoom presets are the four offered levels", () => {
  assert.deepEqual([...ZOOM_PRESETS], [0.25, 0.5, 1, 2]);
});

test("a preset keeps the surface point under the viewport center", () => {
  const viewport = { w: 1000, h: 800 };
  const current = { scale: 0.5, view: { x: 120, y: 40 } };
  const centerX = viewport.w / 2;
  const centerY = viewport.h / 2;
  const originX = (centerX - current.view.x) / current.scale;
  const originY = (centerY - current.view.y) / current.scale;
  for (const preset of ZOOM_PRESETS) {
    const next = presetView(preset, viewport, current);
    assert.equal(next.scale, preset);
    close(originX * next.scale + next.view.x, centerX, `preset ${preset} holds the horizontal center`);
    close(originY * next.scale + next.view.y, centerY, `preset ${preset} holds the vertical center`);
  }
});

test("a preset stays inside the scale limits of the viewport api", () => {
  const viewport = { w: 1000, h: 800 };
  const current = { scale: 1, view: { x: 0, y: 0 } };
  assert.equal(presetView(100, viewport, current).scale, 12, "the biggest preset clamps to the ceiling");
  assert.equal(presetView(0.001, viewport, current).scale, 0.02, "the smallest preset clamps to the floor");
});

test("framing a box fits it with the fit margin and centers it", () => {
  const viewport = { w: 1000, h: 800 };
  const framed = frameBoxView({ x: 0, y: 0, w: 500, h: 400 }, viewport);
  assert.equal(framed.scale, 1.72, "min(2, 2) times the fit ratio");
  assert.equal(framed.view.x, 70);
  assert.equal(framed.view.y, 56);
  const box = { x: 600, y: 300, w: 400, h: 200 };
  const offset = frameBoxView(box, viewport);
  close(box.x * offset.scale + offset.view.x, viewport.w / 2 - (box.w * offset.scale) / 2, "the box centers across");
  close(box.y * offset.scale + offset.view.y, viewport.h / 2 - (box.h * offset.scale) / 2, "the box centers down");
});

test("a union of surface areas keeps the outer edges and drops empty ones", () => {
  assert.equal(unionArea([]), null);
  assert.equal(unionArea([{ x: 0, y: 0, w: 0, h: 5 }]), null, "an empty area is nothing to frame");
  assert.deepEqual(
    unionArea([
      { x: 10, y: 20, w: 100, h: 50 },
      { x: 60, y: 10, w: 40, h: 30 },
    ]),
    { x: 10, y: 10, w: 100, h: 60 },
  );
});

test("the zoom shortcuts ride on the key code, not the layout", () => {
  assert.deepEqual(navigationShortcutOf(press({ key: "!", code: "Digit1", shiftKey: true })), {
    kind: "zoom",
    target: "fit",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: '"', code: "Digit2", shiftKey: true })), {
    kind: "zoom",
    target: "selection",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "0", code: "Digit0", ctrlKey: true })), {
    kind: "zoom",
    target: "actual",
  });
  assert.deepEqual(navigationShortcutOf(press({ key: "0", code: "Digit0", metaKey: true })), {
    kind: "zoom",
    target: "actual",
  });
});

test("the zoom shortcuts leave every other combination alone", () => {
  assert.equal(navigationShortcutOf(press({ key: "1", code: "Digit1" })), null, "a bare digit types");
  assert.equal(navigationShortcutOf(press({ key: "1", code: "Digit1", ctrlKey: true, shiftKey: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "0", code: "Digit0", shiftKey: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "1", code: "Digit1", altKey: true, shiftKey: true })), null);
  assert.equal(navigationShortcutOf(press({ key: "0" })), null, "a press without a code is not a zoom");
  assert.equal(
    navigationShortcutOf(press({ key: "1", code: "Digit1", shiftKey: true, defaultPrevented: true })),
    null,
    "a handled key stays handled",
  );
  assert.equal(
    navigationShortcutOf(press({ key: "2", code: "Digit2", shiftKey: true, isComposing: true })),
    null,
    "an IME keeps its own keys",
  );
  assert.deepEqual(navigationShortcutOf(press({ key: "ArrowRight" })), { kind: "step", delta: 1 });
  assert.deepEqual(navigationShortcutOf(press({ key: "?" })), { kind: "help" });
});

test("the zoom menu offers the presets, the fit and the selection framing", () => {
  const zoomControl = source("../apps/dashboard/src/canvas/chrome/ZoomControl.tsx");
  assert.match(zoomControl, /ZOOM_PRESETS\.map/);
  assert.match(zoomControl, /aria-label=\{`Zoom level, \$\{zoomLevel\}%`\}/);
  assert.match(zoomControl, /label="Zoom to fit"/);
  assert.match(zoomControl, /label="Zoom to selection"/);
  assert.match(zoomControl, /disabled=\{selectionBox === null\}/);
  assert.match(zoomControl, /navigationShortcutOf\(event\)/);
  assert.match(zoomControl, /editableTarget\(event\.target\)/);
  const dock = source("../apps/dashboard/src/canvas/chrome/UtilityDock.tsx");
  const shortcuts = source("../apps/dashboard/src/artifact-shortcuts.ts");
  assert.equal(dock.includes("Zoom to fit"), false, "the shortcuts list left the dock for the shared bar");
  for (const [label, keys] of [
    ["Zoom to fit", "⇧ 1"],
    ["Zoom to selection", "⇧ 2"],
    ["Zoom to 100%", "⌘ 0"],
  ])
    assert.equal(shortcuts.includes(`label: "${label}", keys: "${keys}"`), true, `the shortcuts list ${label}`);
  assert.match(zoomControl, /shortcut="⇧ 1"/, "the zoom menu still names its shortcuts");
  const workspace = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  assert.match(workspace, /selectionBox=\{zoomSelectionBox\}/);
  assert.match(workspace, /if \(artboard !== null\) return artboard;/, "the selected artboard wins");
  assert.match(workspace, /return nodes \?\? areaOfFrame\(frame\);/, "then the selected nodes, then the frame");
});
