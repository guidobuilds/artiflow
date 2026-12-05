import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, validateScene, type PathNode, type Scene } from "@artiflow/domain/scene";

import { VISIBLE_TOOLS, toolShortcut } from "../apps/dashboard/src/canvas/canvas-tools.ts";
import {
  STROKE_COLOR,
  STROKE_MAX_POINTS,
  STROKE_MIN_LENGTH,
  STROKE_WIDTH,
  addCanvasNode,
  simplifyStroke,
  strokeLength,
  strokeNode,
  updateStrokeNode,
  type StrokePoint,
} from "../apps/dashboard/src/canvas/pencil.ts";

const line = (count: number): StrokePoint[] => Array.from({ length: count }, (_, at) => ({ x: at * 4, y: 0 }));

const scene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "frame-1",
      name: "Home",
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      nodes: [],
      page: "page-1",
    },
  ],
  nodes: [],
});

const stroke = (): PathNode & { page?: string } =>
  strokeNode(
    [
      { x: 100, y: 100 },
      { x: 140, y: 120 },
      { x: 180, y: 100 },
    ],
    { id: "stroke-1", page: "page-1" },
  );

test("simplifyStroke collapses points that sit on one straight line", () => {
  const simplified = simplifyStroke(line(20), 1.5);
  assert.deepEqual(simplified, [
    { x: 0, y: 0 },
    { x: 76, y: 0 },
  ]);
});

test("simplifyStroke keeps the corners a tolerance would otherwise cut", () => {
  const corner: StrokePoint[] = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 50, y: 50 },
  ];
  assert.equal(simplifyStroke(corner, 1.5).length, 3);
  assert.deepEqual(simplifyStroke(corner, 60), [
    { x: 0, y: 0 },
    { x: 50, y: 50 },
  ]);
});

test("simplifyStroke keeps the ends, drops the jitter and stays deterministic", () => {
  const jitter: StrokePoint[] = [
    { x: 0, y: 0 },
    { x: 10, y: 0.4 },
    { x: 20, y: -0.3 },
    { x: 30, y: 0.2 },
    { x: 40, y: 0 },
  ];
  const first = simplifyStroke(jitter, 1.5);
  assert.deepEqual(first, [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
  ]);
  assert.deepEqual(simplifyStroke(jitter, 1.5), first);
});

test("simplifyStroke with a zero tolerance and short strokes keeps every point", () => {
  const points = line(5);
  assert.deepEqual(simplifyStroke(points, 0), points);
  assert.deepEqual(simplifyStroke([], 1.5), []);
  assert.deepEqual(
    simplifyStroke(
      [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
      1.5,
    ),
    [
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ],
  );
});

test("simplifyStroke drops repeated points instead of drawing them twice", () => {
  const repeated: StrokePoint[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 0 },
  ];
  assert.deepEqual(simplifyStroke(repeated, 1.5), [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
  ]);
});

test("strokeLength adds the distance between consecutive points", () => {
  assert.equal(strokeLength([]), 0);
  assert.equal(strokeLength([{ x: 3, y: 4 }]), 0);
  assert.equal(
    strokeLength([
      { x: 0, y: 0 },
      { x: 3, y: 4 },
      { x: 3, y: 14 },
    ]),
    15,
  );
});

test("strokeNode builds a rounded path box grown by half the stroke on every side", () => {
  const node = stroke();
  assert.equal(node.type, "path");
  assert.equal(node.x, 98.5);
  assert.equal(node.y, 98.5);
  assert.equal(node.w, 83);
  assert.equal(node.h, 23);
  assert.equal(node.stroke, STROKE_COLOR);
  assert.equal(node.strokeWidth, STROKE_WIDTH);
  assert.equal(node.page, "page-1");
  assert.equal((node as { fill?: string }).fill, undefined);
  assert.equal(node.d, "M 1.5 1.5 Q 41.5 21.5 61.5 11.5 L 81.5 1.5");
});

test("strokeNode writes the path relative to its own box and never below one pixel", () => {
  const dot = strokeNode([{ x: 10, y: 20 }], { id: "dot", strokeWidth: 4 });
  assert.equal(dot.x, 8);
  assert.equal(dot.y, 18);
  assert.equal(dot.w, 4);
  assert.equal(dot.h, 4);
  assert.equal(dot.d, "M 2 2");
  assert.equal(dot.page, undefined);

  const thrown = strokeNode([], { id: "empty" });
  assert.equal(thrown.w >= 1, true);
  assert.equal(thrown.h >= 1, true);
  assert.notEqual(thrown.d, "");
});

test("strokeNode clamps its stroke width and honours a custom colour", () => {
  assert.equal(strokeNode(line(2), { id: "thin", strokeWidth: 0 }).strokeWidth, 1);
  assert.equal(strokeNode(line(2), { id: "fat", strokeWidth: 400 }).strokeWidth, 24);
  assert.equal(strokeNode(line(2), { id: "blue", stroke: "#3b82f6", strokeWidth: 6 }).stroke, "#3b82f6");
});

test("strokeNode rounds every path number to two decimals", () => {
  const node = strokeNode(
    [
      { x: 0.1234, y: 0.9876 },
      { x: 31.4567, y: 12.3456 },
    ],
    { id: "rounded", strokeWidth: 3 },
  );
  for (const number of node.d.match(/-?\d+(\.\d+)?/g) ?? []) {
    assert.equal((number.split(".")[1]?.length ?? 0) <= 2, true, `${number} has more than two decimals`);
  }
});

test("the canvas keeps one stroke per node and ignores a repeated id", () => {
  const base = scene();
  const once = addCanvasNode(base, stroke());
  assert.equal(once.nodes?.length, 1);
  assert.equal(once.nodes?.[0]?.id, "stroke-1");
  assert.equal(once.frames[0]?.nodes.length, 0);
  assert.equal(addCanvasNode(once, stroke()), once);
});

test("a scene holding the stroke passes validation and keeps its page", () => {
  const drawn = addCanvasNode(scene(), stroke());
  const checked = validateScene(drawn);
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  const stored = checked.value.nodes?.[0];
  assert.equal(stored?.type, "path");
  assert.equal(stored?.page, "page-1");
  assert.equal(stored?.d, stroke().d);
});

test("updateStrokeNode paints the stroke colour and width and leaves other nodes alone", () => {
  const drawn = addCanvasNode(scene(), stroke());
  const painted = updateStrokeNode(drawn, "stroke-1", { stroke: "#ef4444", strokeWidth: 8 });
  const node = painted.nodes?.[0] as PathNode | undefined;
  assert.equal(node?.stroke, "#ef4444");
  assert.equal(node?.strokeWidth, 8);
  assert.equal(node?.d, stroke().d);
  assert.equal(updateStrokeNode(drawn, "missing", { stroke: "#ef4444" }), drawn);
});

test("updateStrokeNode clamps the width to the inspector range", () => {
  const drawn = addCanvasNode(scene(), stroke());
  const widthAfter = (strokeWidth: number): number | undefined =>
    (updateStrokeNode(drawn, "stroke-1", { strokeWidth }).nodes?.[0] as PathNode | undefined)?.strokeWidth;
  assert.equal(widthAfter(0.2), 1);
  assert.equal(widthAfter(99), 24);
  assert.equal(widthAfter(Number.NaN), 3);
});

test("the pencil is a visible creation tool with a P shortcut", () => {
  assert.equal(VISIBLE_TOOLS.includes("pencil"), true);
  assert.equal(toolShortcut({ key: "p" }), "pencil");
  assert.equal(toolShortcut({ key: "P" }), "pencil");
  assert.equal(STROKE_MAX_POINTS, 500);
  assert.equal(STROKE_MIN_LENGTH, 3);
});
