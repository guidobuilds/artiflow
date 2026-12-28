import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_IMAGE_BAR_GAP,
  DOC_IMAGE_BAR_INSET,
  DOC_IMAGE_DETAILS_GAP,
  DOC_IMAGE_DETAILS_MIN_HEIGHT,
  intersectDocImageRects,
  placeDocImageBar,
  placeDocImageDetails,
  type DocImageRect,
} from "../apps/dashboard/src/doc/doc-image-bar-layout.ts";

const rect = (left: number, top: number, right: number, bottom: number): DocImageRect => ({
  left,
  top,
  right,
  bottom,
});
const scroller = rect(0, 100, 800, 700);
const bar = { width: 344, height: 40 };

test("the image bar sits 12px above the frame, moves below the figure when above lacks room, and pins 8px inside the scroller top", () => {
  const frame = rect(120, 300, 520, 500);
  const figure = rect(120, 300, 520, 524);
  const above = placeDocImageBar({ scroller, frame, figure, bar, keepVisible: false });
  assert.equal(above.hidden, false);
  assert.equal(above.mode, "above");
  assert.equal(above.top, frame.top - DOC_IMAGE_BAR_GAP - bar.height);
  assert.equal(above.left, frame.left);

  const nearTop = rect(120, 130, 520, 330);
  const nearTopFigure = rect(120, 130, 520, 354);
  const below = placeDocImageBar({ scroller, frame: nearTop, figure: nearTopFigure, bar, keepVisible: false });
  assert.equal(below.hidden, false);
  assert.equal(below.mode, "below");
  assert.equal(below.top, nearTopFigure.bottom + DOC_IMAGE_BAR_GAP);

  const tall = rect(120, 80, 520, 760);
  const tallFigure = rect(120, 80, 520, 784);
  const pinned = placeDocImageBar({ scroller, frame: tall, figure: tallFigure, bar, keepVisible: false });
  assert.equal(pinned.hidden, false);
  assert.equal(pinned.mode, "pinned");
  assert.equal(pinned.top, scroller.top + DOC_IMAGE_BAR_INSET);
});

test("the image bar clamps left inside the scroller and hides only when fully outside without focus or open panels", () => {
  const leftOfScroller = rect(-40, 300, 240, 500);
  const leftPlaced = placeDocImageBar({
    scroller,
    frame: leftOfScroller,
    figure: leftOfScroller,
    bar,
    keepVisible: false,
  });
  assert.equal(leftPlaced.left, scroller.left + DOC_IMAGE_BAR_INSET);

  const rightOfScroller = rect(760, 300, 1000, 500);
  const rightPlaced = placeDocImageBar({
    scroller,
    frame: rightOfScroller,
    figure: rightOfScroller,
    bar,
    keepVisible: false,
  });
  assert.equal(rightPlaced.left, scroller.right - DOC_IMAGE_BAR_INSET - bar.width);

  const aboveScroller = rect(120, 20, 520, 80);
  const hidden = placeDocImageBar({
    scroller,
    frame: aboveScroller,
    figure: aboveScroller,
    bar,
    keepVisible: false,
  });
  assert.equal(hidden.hidden, true);

  const kept = placeDocImageBar({
    scroller,
    frame: aboveScroller,
    figure: aboveScroller,
    bar,
    keepVisible: true,
  });
  assert.equal(kept.hidden, false);
  assert.equal(kept.mode, "pinned");
  assert.equal(kept.top, scroller.top + DOC_IMAGE_BAR_INSET);
});

test("Details prefers right, then below the figure or bar, then above, and clamps inside the scroller", () => {
  const frame = rect(120, 250, 320, 450);
  const figure = rect(120, 250, 320, 474);
  const panel = { width: 320, height: 300 };
  const right = placeDocImageDetails({
    scroller,
    frame,
    figure,
    bar: { mode: "above", top: figure.top - DOC_IMAGE_BAR_GAP - 40, height: 40 },
    panel,
  });
  assert.equal(right.side, "right");
  assert.equal(right.left, frame.right + DOC_IMAGE_BAR_GAP);
  assert.equal(right.top, frame.top);
  assert.equal(right.maxHeight, null);
  assert.equal(right.overImage, false);

  const wideFrame = rect(0, 250, 740, 450);
  const wideFigure = rect(0, 250, 740, 474);
  const below = placeDocImageDetails({
    scroller,
    frame: wideFrame,
    figure: wideFigure,
    bar: { mode: "above", top: wideFigure.top - DOC_IMAGE_BAR_GAP - 40, height: 40 },
    panel,
  });
  assert.equal(below.side, "bottom");
  assert.equal(below.left, scroller.left + DOC_IMAGE_BAR_INSET);
  assert.equal(below.top, wideFigure.bottom + DOC_IMAGE_BAR_GAP);

  const nearBottom = rect(0, 500, 740, 690);
  const nearBottomFigure = rect(0, 500, 740, 714);
  const above = placeDocImageDetails({
    scroller,
    frame: nearBottom,
    figure: nearBottomFigure,
    bar: { mode: "below", top: nearBottomFigure.bottom + DOC_IMAGE_BAR_GAP, height: 40 },
    panel,
  });
  assert.equal(above.side, "top");
  assert.equal(above.top, nearBottom.top - DOC_IMAGE_BAR_GAP - panel.height);
  assert.equal(above.overImage, false);

  const shortScroller = rect(0, 100, 800, 420);
  const tallFrame = rect(0, 80, 740, 400);
  const tallFigure = rect(0, 80, 740, 424);
  const scrolled = placeDocImageDetails({
    scroller: shortScroller,
    frame: tallFrame,
    figure: tallFigure,
    bar: { mode: "pinned", top: shortScroller.top + DOC_IMAGE_BAR_INSET, height: 40 },
    panel,
  });
  assert.equal(scrolled.side, "bottom");
  assert.equal(scrolled.top, shortScroller.top + DOC_IMAGE_BAR_INSET + 40 + DOC_IMAGE_DETAILS_GAP);
  assert.equal(scrolled.maxHeight, shortScroller.bottom - DOC_IMAGE_BAR_INSET - scrolled.top);
  assert.equal(scrolled.scrolls, true);
  assert.equal(scrolled.overImage, true);
});

test("Details below a below-mode bar keeps a 6px gap from the bar", () => {
  const frame = rect(0, 120, 700, 160);
  const figure = rect(0, 120, 700, 180);
  const placed = placeDocImageDetails({
    scroller: rect(0, 100, 800, 700),
    frame,
    figure,
    bar: { mode: "below", top: 192, height: 40 },
    panel: { width: 320, height: 100 },
  });
  assert.equal(placed.side, "bottom");
  assert.equal(placed.top, 192 + 40 + DOC_IMAGE_DETAILS_GAP);
});

test("Details requires a usable minimum height before choosing constrained above or below space, otherwise it falls back to the larger side around the bar over the image", () => {
  const scroller = rect(0, 98, 1280, 800);
  const frame = rect(348, 215.39, 988, 1115.39);
  const figure = rect(292, 215.39, 988, 1155.39);
  const bar = { mode: "above" as const, top: 163.39, height: 40 };
  const panel = { width: 320, height: 304 };
  const placed = placeDocImageDetails({ scroller, frame, figure, bar, panel });
  assert.equal(placed.side, "bottom");
  assert.equal(placed.top, bar.top + bar.height + DOC_IMAGE_DETAILS_GAP);
  assert.equal(placed.maxHeight, scroller.bottom - DOC_IMAGE_BAR_INSET - placed.top);
  assert.ok((placed.maxHeight ?? 0) >= panel.height);
  assert.equal(placed.overImage, true);

  const smallAboveOnly = placeDocImageDetails({
    scroller: rect(0, 100, 1280, 900),
    frame: rect(0, 300, 1000, 600),
    figure: rect(0, 300, 1000, 640),
    bar: { mode: "above", top: 246, height: 40 },
    panel: { width: 320, height: 304 },
  });
  assert.equal(smallAboveOnly.side, "bottom");
  assert.equal(smallAboveOnly.top, 640 + DOC_IMAGE_BAR_GAP);
  assert.equal(smallAboveOnly.maxHeight, 900 - DOC_IMAGE_BAR_INSET - smallAboveOnly.top);
  assert.ok((smallAboveOnly.maxHeight ?? 0) >= DOC_IMAGE_DETAILS_MIN_HEIGHT);
  assert.ok(smallAboveOnly.scrolls);

  const usableAbove = placeDocImageDetails({
    scroller: rect(0, 100, 1280, 900),
    frame: rect(0, 700, 1000, 800),
    figure: rect(0, 700, 1000, 840),
    bar: { mode: "below", top: 852, height: 40 },
    panel: { width: 320, height: 304 },
  });
  assert.equal(usableAbove.side, "top");
  assert.equal(usableAbove.scrolls, false);
  assert.equal(usableAbove.maxHeight, null);
});

test("intersectDocImageRects clips the scroller to the visual viewport", () => {
  const clipped = intersectDocImageRects(rect(0, 98, 390, 784), rect(0, 0, 390, 480));
  assert.deepEqual(clipped, rect(0, 98, 390, 480));
  const offset = intersectDocImageRects(rect(0, 98, 390, 784), rect(10, 40, 400, 520));
  assert.deepEqual(offset, rect(10, 98, 390, 520));
});
test("a below-mode bar near the scroller bottom falls back above the bar with usable space instead of a 1px sliver", () => {
  const scroller = rect(0, 98, 1280, 800);
  const frame = rect(292, 154, 988, 734);
  const figure = rect(292, 154, 988, 734);
  const bar = { mode: "below" as const, top: 746, height: 40 };
  const panel = { width: 320, height: 304 };
  const placed = placeDocImageDetails({ scroller, frame, figure, bar, panel });
  assert.equal(placed.side, "top");
  assert.equal(placed.maxHeight, bar.top - DOC_IMAGE_DETAILS_GAP - (scroller.top + DOC_IMAGE_BAR_INSET));
  assert.ok((placed.maxHeight ?? 0) >= DOC_IMAGE_DETAILS_MIN_HEIGHT);
  assert.equal(placed.top, bar.top - DOC_IMAGE_DETAILS_GAP - panel.height);
  assert.equal(placed.scrolls, false);
  assert.equal(placed.overImage, true);
});

test("a keyboard-shrunk 480px viewport fallback picks the larger space around the bar", () => {
  const scroller = rect(0, 102, 390, 480);
  const frame = rect(20, 100, 380, 600);
  const figure = rect(20, 100, 380, 640);
  const bar = { mode: "above" as const, top: 265, height: 52 };
  const panel = { width: 320, height: 370 };
  const placed = placeDocImageDetails({ scroller, frame, figure, bar, panel });
  assert.equal(placed.side, "top");
  assert.equal(placed.maxHeight, 149);
  assert.equal(placed.top, 102 + DOC_IMAGE_BAR_INSET);
  assert.equal(placed.scrolls, true);
});
