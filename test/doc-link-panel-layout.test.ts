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
