import assert from "node:assert/strict";
import test from "node:test";

import { frameHtmlOf, frameNodesOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import {
  addNode,
  bringToFront,
  frameCarriesInlineArtboard,
  layerRows,
  locateNode,
  selectionBounds,
  setFrameLocked,
} from "../apps/dashboard/src/canvas/scene-api.ts";

const HTML = "<!doctype html><html><body><p>Inline artboard</p></body></html>";

const board: SceneFrame = {
  id: "board",
  name: "Board",
  x: 0,
  y: 0,
  w: 390,
  h: 320,
  html: HTML,
  mode: "fixed",
  page: "page-1",
  isInteractive: true,
} as unknown as SceneFrame;

const drawn: SceneFrame = {
  id: "drawn",
  name: "Drawn",
  x: 480,
  y: 0,
  w: 320,
  h: 200,
  page: "page-1",
  nodes: [{ id: "node-1", type: "rect", x: 8, y: 8, w: 64, h: 32, fill: "#e5e7eb" }],
} as unknown as SceneFrame;

const editorialScene = (): Scene =>
  ({ formatVersion: 2, pages: [{ id: "page-1", name: "Page" }], frames: [board, drawn] }) as unknown as Scene;

test("the editor reads a v2 inline artboard as an artboard, not as a frame with nodes", () => {
  assert.equal(frameCarriesInlineArtboard(board), true, "an inline artboard is an artboard");
  assert.equal(frameCarriesInlineArtboard(drawn), false, "a drawn frame keeps the node path");
  assert.equal(frameHtmlOf(board), HTML);
  assert.deepEqual(frameNodesOf(board), [], "the artboard has no scene nodes at all");

  assert.deepEqual(layerRows({ nodes: frameNodesOf(board) }), [], "the layer panel shows no scene nodes for it");
  assert.deepEqual(
    layerRows({ nodes: frameNodesOf(drawn) }).map((row) => row.id),
    ["node-1"],
  );
});

test("locating, reordering and adding nodes never walks the artboard's missing node list", () => {
  const scene = editorialScene();
  assert.equal(locateNode(scene, "node-1")?.frame?.id, "drawn");
  assert.equal(locateNode(scene, "board"), null, "an artboard is not a node container");
  assert.equal(selectionBounds(board, ["node-1"]), null);

  const promoted = bringToFront(scene, ["node-1"]);
  const [promotedBoard] = promoted.frames;
  assert.ok(promotedBoard !== undefined);
  assert.deepEqual(frameNodesOf(promotedBoard), [], "reordering leaves the artboard without nodes");
  assert.equal("nodes" in (promotedBoard as Record<string, unknown>), false);

  const added = addNode(scene, "board", { id: "node-2", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000" });
  assert.equal(added, scene, "a node cannot be added to an inline artboard");
  const [addedBoard] = added.frames;
  assert.ok(addedBoard !== undefined);
  assert.equal("nodes" in (addedBoard as Record<string, unknown>), false);
});

test("frame-level edits still change an inline artboard", () => {
  const locked = setFrameLocked(editorialScene(), "board", true);
  const [lockedBoard] = locked.frames;
  assert.ok(lockedBoard !== undefined);
  assert.equal(lockedBoard.locked, true);
  assert.equal(frameHtmlOf(lockedBoard), HTML);
});
