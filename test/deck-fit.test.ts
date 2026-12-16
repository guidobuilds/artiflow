import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DECK_BOTTOM_RESERVE,
  DECK_ZOOM_IN_BLOCKED,
  DECK_ZOOM_OUT_BLOCKED,
  clampDeckZoom,
  deckFitScale,
  deckStageLayout,
  deckZoomBlockedReason,
  deckZoomLabel,
  nextDeckZoom,
  roundDisplay,
} from "../apps/dashboard/src/deck/deck-fit.ts";

const WIDE = { w: 1280, h: 748 };
const SLIDE = { w: 1600, h: 1000 };

test("a slide fits with the 1280x800 caps and stays centred above the bottom reserve", () => {
  const fit = deckFitScale(WIDE, SLIDE, 1280);
  const area = WIDE.h - DECK_BOTTOM_RESERVE;
  const expected = Math.min(980 / SLIDE.w, (0.84 * area) / SLIDE.h);
  assert.equal(fit, expected);
  assert.ok(Math.abs((fit ?? 0) * 1000 - 574.56) < 0.001, "the height cap is 574.56 at 1280x800");
  const layout = deckStageLayout({ stage: WIDE, slide: SLIDE, frameWidth: 1280 });
  assert.ok(layout !== null);
  assert.equal(layout?.scale, expected);
  assert.equal(layout?.frameW, SLIDE.w * expected);
  assert.equal(layout?.frameH, SLIDE.h * expected);
  assert.equal(layout?.canvasW, WIDE.w);
  assert.equal(layout?.canvasH, WIDE.h);
  assert.equal(layout?.centerX, 640);
  assert.equal(layout?.centerY, area / 2);
  assert.equal(layout?.narrow, false);
});

test("an open desktop panel shrinks the stage width once and keeps the height cap", () => {
  const stage = { w: 960, h: 748 };
  const layout = deckStageLayout({ stage, slide: SLIDE, frameWidth: 1280 });
  const expected = Math.min((0.84 * 960) / SLIDE.w, (0.84 * 684) / SLIDE.h);
  assert.equal(layout?.scale, expected);
  assert.ok(Math.abs((layout?.frameW ?? 0) - 806.4) < 0.001, "the panel width cap is 806.4");
  assert.equal(layout?.canvasW, 960);
  assert.equal(layout?.centerX, 480);
  assert.equal(layout?.narrow, false, "a panel does not make the frame narrow");
});

test("narrow uses the frame and the 0.92 width cap while keeping the height limit", () => {
  const stage = { w: 390, h: 792 };
  const expected = Math.min((0.92 * 390) / SLIDE.w, (0.84 * (792 - 64)) / SLIDE.h);
  const layout = deckStageLayout({ stage, slide: SLIDE, frameWidth: 390 });
  assert.equal(layout?.scale, expected);
  assert.ok(Math.abs((layout?.frameW ?? 0) - 358.8) < 0.001);
  assert.equal(layout?.narrow, true);
  const narrowByFrame = deckStageLayout({ stage: { w: 960, h: 748 }, slide: SLIDE, frameWidth: 500 });
  assert.equal(narrowByFrame?.scale, (0.92 * 960) / SLIDE.w, "narrow reads the frame width, not the reduced stage");
  const wideFrame = deckStageLayout({ stage: { w: 960, h: 748 }, slide: SLIDE, frameWidth: 1280 });
  assert.equal(wideFrame?.scale, (0.84 * 960) / SLIDE.w);
});

test("fit allows enlargement and never stretches a slide to 16:10", () => {
  const small = deckStageLayout({ stage: WIDE, slide: { w: 100, h: 100 }, frameWidth: 1280 });
  assert.ok((small?.scale ?? 0) > 1, "a small slide enlarges");
  const tall = deckStageLayout({ stage: WIDE, slide: { w: 400, h: 700 }, frameWidth: 1280 });
  assert.ok(
    Math.abs((tall?.frameW ?? 0) / (tall?.frameH ?? 1) - 400 / 700) < 1e-12,
    "the slide keeps its own proportion",
  );
});

test("explicit zoom multiplies the fit inside a centred scrollable canvas", () => {
  const fit = deckStageLayout({ stage: WIDE, slide: SLIDE, frameWidth: 1280 });
  const zoomin = deckStageLayout({ stage: WIDE, slide: SLIDE, frameWidth: 1280, zoom: 150 });
  const zoomout = deckStageLayout({ stage: WIDE, slide: SLIDE, frameWidth: 1280, zoom: 50 });
  assert.ok(fit !== null && zoomin !== null && zoomout !== null);
  assert.equal(zoomin.scale, (fit?.scale ?? 0) * 1.5);
  assert.equal(zoomout.scale, (fit?.scale ?? 0) * 0.5);
  assert.ok(zoomin.frameW > WIDE.w, "zoomed in the slide is wider than the stage");
  assert.equal(zoomin.canvasW, zoomin.frameW);
  assert.equal(zoomin.centerX, zoomin.frameW / 2);
  assert.equal(zoomin.canvasH, zoomin.frameH + DECK_BOTTOM_RESERVE);
  assert.equal(zoomin.centerY, zoomin.frameH / 2);
  assert.equal(zoomout.canvasW, WIDE.w, "zoomed out the canvas stays the stage size");
  assert.equal(zoomout.canvasH, WIDE.h);
});

test("an unmeasured or too short stage has no layout", () => {
  assert.equal(deckFitScale({ w: 0, h: 0 }, SLIDE, 1280), null);
  assert.equal(deckFitScale({ w: 1280, h: 0 }, SLIDE, 1280), null);
  assert.equal(deckFitScale({ w: 1280, h: 64 }, SLIDE, 1280), null);
  assert.equal(deckFitScale(WIDE, { w: 0, h: 100 }, 1280), null);
  assert.equal(deckStageLayout({ stage: { w: 0, h: 0 }, slide: SLIDE, frameWidth: 0 }), null);
  assert.equal(roundDisplay(12.3456), 12.35);
});

test("zoom clamps to 50-150 in ten point steps and explains both bounds", () => {
  assert.equal(clampDeckZoom(Number.NaN), 100);
  assert.equal(clampDeckZoom(10), 50);
  assert.equal(clampDeckZoom(50), 50);
  assert.equal(clampDeckZoom(96), 100);
  assert.equal(clampDeckZoom(150), 150);
  assert.equal(clampDeckZoom(190), 150);
  assert.equal(nextDeckZoom(100, 1), 110);
  assert.equal(nextDeckZoom(150, 1), 150);
  assert.equal(nextDeckZoom(100, -1), 90);
  assert.equal(nextDeckZoom(50, -1), 50);
  assert.equal(deckZoomLabel(100), "100%");
  assert.equal(deckZoomBlockedReason(50, -1), DECK_ZOOM_OUT_BLOCKED);
  assert.equal(deckZoomBlockedReason(50, 1), null);
  assert.equal(deckZoomBlockedReason(150, 1), DECK_ZOOM_IN_BLOCKED);
  assert.equal(deckZoomBlockedReason(150, -1), null);
});
