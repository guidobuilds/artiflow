import assert from "node:assert/strict";
import { test } from "node:test";

import {
  commentPopoverPlacement,
  frameGeometryTop,
  frameLengthToStage,
  framePointToStage,
  NEW_COMMENT_BELOW,
  NEW_COMMENT_BOTTOM,
  placeNewCommentBox,
  STAGE_EDGE,
} from "../apps/dashboard/src/components/comments/page-geometry.ts";

test("frame positions are converted to the stage by the zoom", () => {
  const input = { x: 100, y: 200, scrollX: 10, scrollY: 20, zoom: 1.5, frameLeft: 4, frameTop: 52 };
  assert.deepEqual(framePointToStage(input), { x: (100 - 10) * 1.5 + 4, y: (200 - 20) * 1.5 + 52 });
  assert.deepEqual(framePointToStage({ ...input, zoom: 1, frameLeft: 0, frameTop: 0 }), { x: 90, y: 180 });
  assert.deepEqual(framePointToStage({ ...input, zoom: 0.8 }), {
    x: 90 * 0.8 + 4,
    y: 180 * 0.8 + 52,
  });
  assert.equal(frameLengthToStage(40, 1.6), 64);
  assert.equal(frameGeometryTop(101, 1.6), 162);
  assert.equal(frameGeometryTop(101, 1), 101);
});

test("the new comment box sits 8 px below the point and inside the stage with 80 px free below", () => {
  assert.equal(NEW_COMMENT_BELOW, 8);
  assert.equal(NEW_COMMENT_BOTTOM, 80);
  assert.equal(STAGE_EDGE, 8);
  const centered = placeNewCommentBox({
    pinLeft: 300,
    pinTop: 200,
    stageWidth: 1280,
    stageHeight: 748,
    width: 270,
    height: 140,
  });
  assert.deepEqual(centered, { left: 300, top: 208 });
  const rightEdge = placeNewCommentBox({
    pinLeft: 1200,
    pinTop: 100,
    stageWidth: 1280,
    stageHeight: 748,
    width: 270,
    height: 140,
  });
  assert.equal(rightEdge.left, 1280 - 270 - 8, "the box never leaves the stage on the right");
  const leftEdge = placeNewCommentBox({
    pinLeft: -40,
    pinTop: 100,
    stageWidth: 1280,
    stageHeight: 748,
    width: 270,
    height: 140,
  });
  assert.equal(leftEdge.left, 8, "nor on the left");
  const bottom = placeNewCommentBox({
    pinLeft: 300,
    pinTop: 700,
    stageWidth: 1280,
    stageHeight: 748,
    width: 270,
    height: 140,
  });
  assert.equal(bottom.top, 748 - 80 - 140, "80 px stay free below the box");
  assert.equal(bottom.top + 140 + 80, 748);
  const topEdge = placeNewCommentBox({
    pinLeft: 300,
    pinTop: -50,
    stageWidth: 1280,
    stageHeight: 748,
    width: 270,
    height: 140,
  });
  assert.equal(topEdge.top, 8, "the box never leaves the stage above");
});

test("the beside popover keeps frame-parent coordinates in a stacked public layout", () => {
  const frameParent = { left: 10, top: 10, width: 900, height: 600 };
  const frame = { left: 20, top: 30, width: 880, height: 500 };
  const rail = { left: 0, top: 540, width: 900, height: 300 };
  const beside = commentPopoverPlacement({
    placement: "beside",
    frameRect: frame,
    frameParentRect: frameParent,
    popoverParentRect: rail,
    anchorX: 200,
    anchorY: 150,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
  });
  assert.ok(beside);
  assert.deepEqual(beside.stageRect, frameParent, "beside placement measures against the frame parent");
  assert.deepEqual(beside.pin, { x: 210, y: 170 });
  assert.equal(beside.hidden, false);
  const railRelative = framePointToStage({
    x: 200,
    y: 150,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
    frameLeft: frame.left - rail.left,
    frameTop: frame.top - rail.top,
  });
  assert.ok(railRelative.y < 0, "rail-based coordinates would have hidden the pin");
  const above = commentPopoverPlacement({
    placement: "beside",
    frameRect: frame,
    frameParentRect: frameParent,
    popoverParentRect: rail,
    anchorX: 200,
    anchorY: -50,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
  });
  assert.equal(above?.hidden, true);
  const belowFrame = commentPopoverPlacement({
    placement: "beside",
    frameRect: frame,
    frameParentRect: frameParent,
    popoverParentRect: rail,
    anchorX: 200,
    anchorY: 900,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
  });
  assert.equal(belowFrame?.hidden, true);
});

test("the below popover measures against its own parent, including without a frame", () => {
  const frameParent = { left: 0, top: 0, width: 900, height: 500 };
  const rail = { left: 10, top: 520, width: 880, height: 260 };
  const frame = { left: 30, top: 40, width: 840, height: 460 };
  const below = commentPopoverPlacement({
    placement: "below",
    frameRect: frame,
    frameParentRect: frameParent,
    popoverParentRect: rail,
    anchorX: 100,
    anchorY: 60,
    scrollX: 0,
    scrollY: 0,
    zoom: 1,
  });
  assert.ok(below);
  assert.deepEqual(below.stageRect, rail);
  assert.deepEqual(below.pin, { x: 120, y: 60 + 40 - 520 });
  assert.equal(below.hidden, false);
  const noFrame = commentPopoverPlacement({
    placement: "below",
    frameRect: null,
    frameParentRect: frameParent,
    popoverParentRect: rail,
    anchorX: 100,
    anchorY: 60,
    scrollX: 0,
    scrollY: 0,
    zoom: 1.5,
  });
  assert.ok(noFrame);
  assert.deepEqual(noFrame.stageRect, rail);
  assert.deepEqual(noFrame.pin, { x: 150, y: 90 });
  assert.equal(noFrame.hidden, false);
  assert.equal(
    commentPopoverPlacement({
      placement: "beside",
      frameRect: null,
      frameParentRect: frameParent,
      popoverParentRect: rail,
      anchorX: 100,
      anchorY: 60,
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    }),
    null,
  );
});
