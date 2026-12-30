import assert from "node:assert/strict";
import { test } from "node:test";

import type { DocImageRect } from "../apps/dashboard/src/doc/doc-image-bar-layout.ts";
import {
  DOC_LINK_PANEL_GAP,
  DOC_LINK_PANEL_INSET,
  placeDocLinkPanel,
} from "../apps/dashboard/src/doc/doc-link-panel-layout.ts";

const rect = (left: number, top: number, right: number, bottom: number): DocImageRect => ({
  left,
  top,
  right,
  bottom,
});
const visible = rect(0, 100, 800, 700);
const panel = { width: 360, height: 120 };

test("the panel sits below by default, aligned with the last selected line", () => {
  const line = rect(120, 200, 400, 224);
  const placed = placeDocLinkPanel({ visible, first: line, last: line, panel });
  assert.deepEqual(placed, { side: "below", left: 120, top: 224 + DOC_LINK_PANEL_GAP });
});

test("the panel moves above when below lacks room and prefers the previous side when it fits", () => {
  const nearBottom = rect(120, 600, 400, 624);
  const above = placeDocLinkPanel({ visible, first: nearBottom, last: nearBottom, panel });
  assert.deepEqual(above, {
    side: "above",
    left: 120,
    top: 600 - DOC_LINK_PANEL_GAP - panel.height,
  });
  const middle = rect(120, 300, 400, 324);
  const preferredAbove = placeDocLinkPanel({
    visible,
    first: middle,
    last: middle,
    panel,
    previousSide: "above",
  });
  assert.deepEqual(preferredAbove, {
    side: "above",
    left: 120,
    top: 300 - DOC_LINK_PANEL_GAP - panel.height,
  });
  const preferredBelow = placeDocLinkPanel({
    visible,
    first: nearBottom,
    last: nearBottom,
    panel,
    previousSide: "below",
  });
  assert.equal(preferredBelow.side, "above");
});

test("a multiline selection aligns below with the last line and above with the first line", () => {
  const first = rect(100, 300, 500, 324);
  const last = rect(50, 450, 550, 474);
  const below = placeDocLinkPanel({ visible, first, last, panel });
  assert.deepEqual(below, { side: "below", left: 50, top: 474 + DOC_LINK_PANEL_GAP });
  const above = placeDocLinkPanel({ visible, first, last, panel, previousSide: "above" });
  assert.deepEqual(above, {
    side: "above",
    left: 100,
    top: 300 - DOC_LINK_PANEL_GAP - panel.height,
  });
});

test("the panel clamps 8px inside both side edges and narrow windows", () => {
  const leftLine = rect(-40, 300, 240, 324);
  const left = placeDocLinkPanel({ visible, first: leftLine, last: leftLine, panel });
  assert.equal(left.left, visible.left + DOC_LINK_PANEL_INSET);
  assert.equal(left.side, "below");
  const rightLine = rect(900, 300, 1100, 324);
  const right = placeDocLinkPanel({ visible, first: rightLine, last: rightLine, panel });
  assert.equal(right.left, visible.right - DOC_LINK_PANEL_INSET - panel.width);
  const narrow = rect(0, 100, 390, 700);
  const narrowLine = rect(400, 300, 600, 324);
  const narrowPlaced = placeDocLinkPanel({
    visible: narrow,
    first: narrowLine,
    last: narrowLine,
    panel: { width: 360, height: 120 },
  });
  assert.equal(narrowPlaced.left, narrow.right - DOC_LINK_PANEL_INSET - 360);
});

test("the panel pins 8px inside the bottom when neither side fits and uses the top-left inset when oversized", () => {
  const first = rect(100, 100, 700, 124);
  const last = rect(100, 680, 700, 700);
  const pinned = placeDocLinkPanel({ visible, first, last, panel });
  assert.deepEqual(pinned, {
    side: "pinned",
    left: 100,
    top: visible.bottom - DOC_LINK_PANEL_INSET - panel.height,
  });
  const short = rect(0, 100, 800, 350);
  const oversized = placeDocLinkPanel({
    visible: short,
    first: rect(-30, 150, 500, 174),
    last: rect(-30, 200, 500, 224),
    panel: { width: 500, height: 300 },
  });
  assert.deepEqual(oversized, {
    side: "pinned",
    left: short.left + DOC_LINK_PANEL_INSET,
    top: short.top + DOC_LINK_PANEL_INSET,
  });
});

test("the panel keeps only below and above while they fit and drops a stale pinned side", () => {
  const middle = rect(120, 300, 400, 324);
  const pinned = placeDocLinkPanel({ visible, first: middle, last: middle, panel, previousSide: "pinned" });
  assert.deepEqual(pinned, {
    side: "below",
    left: 120,
    top: 324 + DOC_LINK_PANEL_GAP,
  });
  const nearBottom = rect(120, 600, 400, 624);
  const pinnedNearBottom = placeDocLinkPanel({
    visible,
    first: nearBottom,
    last: nearBottom,
    panel,
    previousSide: "pinned",
  });
  assert.deepEqual(pinnedNearBottom, {
    side: "above",
    left: 120,
    top: 600 - DOC_LINK_PANEL_GAP - panel.height,
  });
});

test("a reduced visible height keeps the panel above the on-screen keyboard", () => {
  const keyboardVisible = rect(0, 100, 390, 480);
  const line = rect(20, 360, 380, 384);
  const placed = placeDocLinkPanel({
    visible: keyboardVisible,
    first: line,
    last: line,
    panel: { width: 360, height: 140 },
  });
  assert.deepEqual(placed, {
    side: "above",
    left: 20,
    top: 360 - DOC_LINK_PANEL_GAP - 140,
  });
});

test("an obstacle that is absent or clear leaves today's placement untouched", () => {
  const line = rect(120, 300, 400, 324);
  const base = placeDocLinkPanel({ visible, first: line, last: line, panel });
  const noObstacle = placeDocLinkPanel({ visible, first: line, last: line, panel, obstacle: null });
  assert.deepEqual(noObstacle, base);
  const clear = placeDocLinkPanel({
    visible,
    first: line,
    last: line,
    panel,
    obstacle: rect(120, 600, 500, 640),
  });
  assert.deepEqual(clear, base);
});

test("an obstacle touching the chosen placement moves the panel into the space above it", () => {
  const line = rect(120, 300, 400, 324);
  const obstacle = rect(100, 456, 520, 496);
  const placed = placeDocLinkPanel({
    visible,
    first: line,
    last: line,
    panel,
    obstacle,
  });
  assert.deepEqual(placed, {
    side: "above",
    left: 120,
    top: 300 - DOC_LINK_PANEL_GAP - panel.height,
  });
  assert.ok(placed.top + panel.height <= obstacle.top - DOC_LINK_PANEL_GAP + 0.01);
});

test("an obstacle touching a preferred side keeps the sticky rule within the space above it", () => {
  const first = rect(120, 300, 500, 324);
  const last = rect(80, 420, 520, 444);
  const obstacle = rect(100, 560, 520, 600);
  const placed = placeDocLinkPanel({
    visible,
    first,
    last,
    panel,
    previousSide: "above",
    obstacle,
  });
  assert.deepEqual(placed, {
    side: "above",
    left: 120,
    top: 300 - DOC_LINK_PANEL_GAP - panel.height,
  });
  const pinned = placeDocLinkPanel({
    visible,
    first,
    last,
    panel,
    previousSide: "pinned",
    obstacle,
  });
  assert.deepEqual(pinned, {
    side: "above",
    left: 120,
    top: 300 - DOC_LINK_PANEL_GAP - panel.height,
  });
});

test("an obstacle with no room above moves the panel below it", () => {
  const line = rect(120, 200, 400, 224);
  const obstacle = rect(100, 230, 520, 300);
  const placed = placeDocLinkPanel({
    visible,
    first: line,
    last: line,
    panel,
    obstacle,
  });
  assert.equal(placed.side, "below");
  assert.equal(placed.left, 120);
  assert.ok(placed.top >= obstacle.bottom + DOC_LINK_PANEL_GAP - 0.01);
  assert.ok(placed.top + panel.height <= visible.bottom - DOC_LINK_PANEL_INSET + 0.01);
});

test("an obstacle that leaves room in neither space uses the least overlapping position", () => {
  const short = rect(0, 100, 800, 340);
  const line = rect(120, 200, 400, 224);
  const tallPanel = { width: 360, height: 160 };
  const obstacle = rect(100, 205, 520, 265);
  const base = placeDocLinkPanel({ visible: short, first: line, last: line, panel: tallPanel });
  const placed = placeDocLinkPanel({
    visible: short,
    first: line,
    last: line,
    panel: tallPanel,
    obstacle,
  });
  const overlap = (candidate: { left: number; top: number }): number => {
    const left = Math.max(candidate.left, obstacle.left);
    const right = Math.min(candidate.left + tallPanel.width, obstacle.right);
    const top = Math.max(candidate.top, obstacle.top);
    const bottom = Math.min(candidate.top + tallPanel.height, obstacle.bottom);
    return Math.max(0, right - left) * Math.max(0, bottom - top);
  };
  assert.ok(
    overlap(placed) < overlap(base),
    `expected ${JSON.stringify(placed)} to overlap less than ${JSON.stringify(base)}`,
  );
});

test("text scrolled out of view clamps the panel to the nearest edge", () => {
  const scrolledAbove = rect(100, -50, 500, -26);
  const fromAbove = placeDocLinkPanel({ visible, first: scrolledAbove, last: scrolledAbove, panel });
  assert.deepEqual(fromAbove, {
    side: "below",
    left: 100,
    top: visible.top + DOC_LINK_PANEL_INSET,
  });
  const scrolledBelow = rect(100, 760, 500, 784);
  const fromBelow = placeDocLinkPanel({ visible, first: scrolledBelow, last: scrolledBelow, panel });
  assert.deepEqual(fromBelow, {
    side: "above",
    left: 100,
    top: visible.bottom - DOC_LINK_PANEL_INSET - panel.height,
  });
});
