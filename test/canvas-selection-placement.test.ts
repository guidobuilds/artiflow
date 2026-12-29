import assert from "node:assert/strict";
import { test } from "node:test";

import {
  placeSelectionBar,
  type PlacementRect,
  type SelectionPlacement,
  type SelectionPlacementInput,
} from "../apps/dashboard/src/canvas/selection-placement.ts";

const rect = (left: number, top: number, width: number, height: number): PlacementRect => ({
  left,
  top,
  width,
  height,
});

const stage = rect(0, 0, 1000, 700);
const bar = rect(0, 0, 240, 40);

const place = (patch: Partial<SelectionPlacementInput> = {}): SelectionPlacement | null =>
  placeSelectionBar({
    selection: rect(200, 200, 300, 100),
    bar,
    stage,
    obstacles: [],
    header: 0,
    ...patch,
  });

const assertInsideStage = (
  result: SelectionPlacement | null,
  barRect: PlacementRect = bar,
  stageRect: PlacementRect = stage,
  margin = 8,
): void => {
  assert.notEqual(result, null, "a placement exists");
  if (result === null) return;
  assert.ok(result.left >= stageRect.left + margin, "left margin");
  assert.ok(result.top >= stageRect.top + margin, "top margin");
  assert.ok(result.left + barRect.width <= stageRect.left + stageRect.width - margin, "right margin");
  assert.ok(result.top + barRect.height <= stageRect.top + stageRect.height - margin, "bottom margin");
};

test("the bar starts at the selection left and eight pixels above it", () => {
  assert.deepEqual(place(), { left: 200, top: 152, side: "above" });
  assert.deepEqual(place({ selection: rect(200, 200, 300, 100), header: 36 }), {
    left: 200,
    top: 116,
    side: "above",
  });
});

test("four edges clamp sideways and fall back below at the top", () => {
  const top = place({ selection: rect(200, 0, 300, 100) });
  assert.deepEqual(top, { left: 200, top: 108, side: "below" });
  const bottom = place({ selection: rect(200, 650, 300, 40) });
  assert.deepEqual(bottom, { left: 200, top: 602, side: "above" });
  const left = place({ selection: rect(2, 200, 300, 100) });
  assert.deepEqual(left, { left: 8, top: 152, side: "above" });
  const right = place({ selection: rect(900, 200, 90, 100) });
  assert.deepEqual(right, { left: 752, top: 152, side: "above" });
  for (const result of [top, bottom, left, right]) assertInsideStage(result);
});

test("a straight stroke with zero width or height still counts as visible", () => {
  const horizontal = place({ selection: rect(200, 300, 240, 0) });
  assert.deepEqual(horizontal, { left: 200, top: 252, side: "above" });
  const vertical = place({ selection: rect(300, 260, 0, 120) });
  assert.deepEqual(vertical, { left: 300, top: 212, side: "above" });
  const topLine = place({ selection: rect(200, 0, 240, 0) });
  assert.deepEqual(topLine, { left: 200, top: 8, side: "below" });
  assert.equal(place({ selection: rect(1200, 300, 240, 0) }), null);
  assert.equal(place({ selection: rect(200, 800, 240, 0) }), null);
});

test("four corners stay inside the margin", () => {
  assert.deepEqual(place({ selection: rect(0, 0, 120, 80) }), { left: 8, top: 88, side: "below" });
  assert.deepEqual(place({ selection: rect(880, 0, 120, 80) }), {
    left: 752,
    top: 88,
    side: "below",
  });
  assert.deepEqual(place({ selection: rect(0, 620, 120, 80) }), {
    left: 8,
    top: 572,
    side: "above",
  });
  assert.deepEqual(place({ selection: rect(880, 620, 120, 80) }), {
    left: 752,
    top: 572,
    side: "above",
  });
});

test("an open panel on the right slides the bar left of the grown obstacle", () => {
  const panel = rect(680, 52, 320, 648);
  const result = place({
    selection: rect(600, 200, 200, 100),
    obstacles: [panel],
  });
  assert.deepEqual(result, { left: 432, top: 152, side: "above" });
  assert.ok(result !== null && result.left + bar.width <= panel.left - 8);
});

test("a bottom sheet keeps the bar in the visible selection above it", () => {
  const sheet = rect(0, 520, 1000, 180);
  const result = place({
    selection: rect(100, 20, 800, 600),
    obstacles: [sheet],
  });
  assert.deepEqual(result, { left: 100, top: 28, side: "inside" });
  assert.ok(result !== null && result.top + bar.height <= sheet.top - 8);
  assertInsideStage(result);
});

test("a selection larger than the stage sits inside its visible top", () => {
  const result = place({ selection: rect(-200, -100, 1400, 900) });
  assert.deepEqual(result, { left: 8, top: 8, side: "inside" });
  assertInsideStage(result);
});

test("an inside bar slides down past an obstacle while staying in the visible selection", () => {
  const result = place({
    selection: rect(-200, -100, 1400, 900),
    obstacles: [rect(0, 0, 1000, 60)],
  });
  assert.deepEqual(result, { left: 8, top: 68, side: "inside" });
  assertInsideStage(result);
});

test("the bar is hidden off screen or under one obstacle", () => {
  assert.equal(place({ selection: rect(1200, 200, 100, 100) }), null);
  assert.equal(place({ selection: rect(-200, 200, 100, 100) }), null);
  assert.equal(place({ selection: rect(-100, -100, 100, 100) }), null);
  assert.equal(
    place({
      selection: rect(200, 200, 200, 100),
      obstacles: [rect(150, 150, 300, 200)],
    }),
    null,
  );
  const split = place({
    selection: rect(200, 200, 200, 100),
    obstacles: [rect(150, 150, 150, 200), rect(300, 150, 150, 200)],
  });
  assert.deepEqual(split, { left: 458, top: 152, side: "above" });
});

test("the bar stays inside the stage at several zoom sizes", () => {
  const zoomBar = rect(0, 0, 280, 40);
  for (const zoom of [0.25, 0.5, 1, 1.93, 4]) {
    const width = 320 * zoom;
    const height = 220 * zoom;
    const selection = rect(500 - width / 2, 350 - height / 2, width, height);
    const result = place({ selection, bar: zoomBar });
    assertInsideStage(result, zoomBar);
  }
  assert.equal(place({ selection: rect(1100, 100, 300, 200), bar: zoomBar }), null);
  const partial = place({ selection: rect(900, 100, 300, 200), bar: zoomBar });
  assertInsideStage(partial, zoomBar);
  assert.equal(partial?.side, "above");
});

test("the toggles in the top right corner are cleared with the margin", () => {
  const toggle = rect(944, 8, 40, 40);
  const result = place({
    selection: rect(820, 60, 150, 100),
    obstacles: [toggle],
  });
  assert.deepEqual(result, { left: 696, top: 12, side: "above" });
  assert.ok(result !== null && result.left + bar.width <= toggle.left - 8);
  assert.deepEqual(place({ selection: rect(820, 20, 150, 100), obstacles: [toggle] }), {
    left: 752,
    top: 128,
    side: "below",
  });
});

test("sideways sliding uses the nearest free position with the margin grown", () => {
  const obstacle = rect(300, 150, 100, 100);
  const result = place({
    selection: rect(250, 250, 100, 100),
    obstacles: [obstacle],
  });
  assert.deepEqual(result, { left: 408, top: 202, side: "above" });
  assert.ok(result !== null && result.left >= obstacle.left + obstacle.width + 8);
});
