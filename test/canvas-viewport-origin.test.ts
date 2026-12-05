import assert from "node:assert/strict";
import { test } from "node:test";

import { originShiftedPan } from "../apps/dashboard/src/canvas/hooks/useViewport.ts";

const pan = { x: 300, y: 200 };

test("growing the surface to the left and up moves the pan so existing content stays put", () => {
  const from = { x: 0, y: 0, ids: ["a"] };
  const to = { x: -400, y: -100, ids: ["a", "note"] };
  const next = originShiftedPan(pan, from, to, 0.5);
  assert.deepEqual(next, { x: 100, y: 150 });
  const sceneX = 0;
  assert.equal(pan.x + (sceneX - from.x) * 0.5, (next?.x ?? 0) + (sceneX - to.x) * 0.5);
});

test("the pan is left alone when the origin does not move", () => {
  assert.equal(originShiftedPan(pan, { x: 5, y: 5, ids: ["a"] }, { x: 5, y: 5, ids: ["a", "b"] }, 1), null);
});

test("switching to content with nothing in common keeps the pan, as on a page change", () => {
  assert.equal(originShiftedPan(pan, { x: 0, y: 0, ids: ["a"] }, { x: 900, y: 40, ids: ["b"] }, 1), null);
});
