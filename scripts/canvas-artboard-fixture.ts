#!/usr/bin/env node
import assert from "node:assert/strict";

import { artboardTreeOf, type ArtboardTreeNode } from "@artiflow/domain/artboard-tree";
import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { SCENE_MAX_ARTBOARD_HTML_BYTES, type SceneArtboardFrame, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest, sceneArtboardOf } from "@artiflow/domain/scene-artboard";
import { applySceneOperations, type SceneOperation } from "@artiflow/domain/scene-operations";

const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Text</p><button>Buy</button></main></body></html>';
const PARAGRAPH = "0/1/0/0";

const sceneOf = (): SceneV2 =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [{ id: "f1", name: "Home", x: 0, y: 0, w: 320, h: 200, html: HTML, mode: "fluid", page: "page-1" }],
  }) as SceneV2;

const frameOf = (scene: SceneV2): SceneArtboardFrame => scene.frames[0] as SceneArtboardFrame;

const edit = (ops: unknown): SceneOperation =>
  ({ op: "edit_artboard", frameId: "f1", htmlDigest: sceneArtboardDigest(HTML), ops }) as SceneOperation;

const flat = (roots: readonly ArtboardTreeNode[]): ArtboardTreeNode[] =>
  roots.flatMap((node) => [node, ...flat(node.children)]);

console.log("canvas artboard fixture: element tree, scene edit, editor equivalence, no-op, refusals");

const report = (step: string, detail: string): void => {
  console.log(`${step.padEnd(26)} ${detail}`);
};

const tree = artboardTreeOf(HTML);
assert.equal(tree.ok, true);
if (!tree.ok) throw new Error(tree.refusal);
const nodes = flat(tree.tree.roots);
assert.deepEqual(
  nodes.map((node) => node.id),
  ["0", "0/0", "0/0/0", "0/1", "0/1/0", "0/1/0/0", "0/1/0/1"],
);
report("element tree", `${tree.tree.nodes} nodes, ids ${nodes.map((node) => node.id).join(" ")}`);

const batch = [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] }];
const applied = applySceneOperations(sceneOf(), [edit(batch)]);
assert.equal(applied.ok, true);
if (!applied.ok) throw new Error(applied.reason);
const editedHtml = frameOf(applied.value.scene).html;
const editedDigest = sceneArtboardOf(applied.value.scene, "f1")?.sha256;
assert.notEqual(editedHtml, HTML);
assert.equal(editedDigest, sceneArtboardDigest(editedHtml));
report("scene operation", `html rewritten, digest ${String(editedDigest).slice(0, 16)}`);

const editor = editArtboardHtml({
  html: HTML,
  expectedHtmlDigest: sceneArtboardDigest(HTML),
  ops: batch,
  maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES,
});
assert.equal(editor.ok, true);
if (!editor.ok) throw new Error(editor.refusal.error);
assert.equal(editedHtml, editor.html, "the editor and the scene operation must store the same bytes");
assert.equal(editedDigest, editor.htmlDigest);
report("editor equivalence", "same bytes, same digest");

const unchanged = applySceneOperations(sceneOf(), [edit([{ kind: "tag", nodeId: PARAGRAPH, tag: "p" }])]);
assert.equal(unchanged.ok, true);
if (!unchanged.ok) throw new Error(unchanged.reason);
assert.equal(frameOf(unchanged.value.scene).html, HTML, "a batch that changes nothing keeps the stored html");
report("no-op batch", "stored html untouched");

const stale = applySceneOperations(sceneOf(), [
  { op: "edit_artboard", frameId: "f1", htmlDigest: "0".repeat(64), ops: batch } as SceneOperation,
]);
assert.equal(stale.ok, false);
if (stale.ok) throw new Error("a stale digest must be refused");
assert.equal(stale.reason, "stale_artboard");
assert.equal(stale.detail.currentHtmlDigest, sceneArtboardDigest(HTML));
report("stale digest", "stale_artboard with the current digest");

const rejected = applySceneOperations(sceneOf(), [edit([{ kind: "remove", nodeId: "0" }])]);
assert.equal(rejected.ok, false);
if (rejected.ok) throw new Error("removing the document element must be refused");
assert.equal(rejected.reason, "invalid_artboard_operation");
assert.deepEqual(rejected.detail.artboard, { index: 0, kind: "remove", nodeId: "0", reason: "guarded" });
report("element rejection", "guarded at index 0 on node 0");

console.log("ok: 6 checks, no database, no browser");
