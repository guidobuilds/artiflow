import assert from "node:assert/strict";
import test from "node:test";

import {
  INTERIOR_STRUCTURAL_OPS,
  interiorChunksOf,
  interiorPinnedOf,
  interiorSuppressedOf,
} from "../apps/dashboard/src/canvas/interior-queue.ts";
import type { ArtboardOp } from "../packages/domain/src/scene/artboard-edits.ts";

const patch = (nodeId: string): ArtboardOp => ({
  kind: "patch",
  nodeId,
  ops: [{ kind: "inline-style", name: "color", value: "#123456" }],
});
const insert = (anchorId: string): ArtboardOp => ({ kind: "insert", anchorId, position: "after", piece: "text" });
const remove = (nodeId: string): ArtboardOp => ({ kind: "remove", nodeId });
const content = (nodeId: string): ArtboardOp => ({ kind: "content", nodeId, html: "<strong>text</strong>" });

test("a batch never carries a path-addressed operation after a structural one", () => {
  assert.deepEqual(interiorChunksOf([patch("0/1"), insert("0/2"), content("0/3"), remove("0/4")]), [
    [patch("0/1")],
    [insert("0/2")],
    [content("0/3")],
    [remove("0/4")],
  ]);
  assert.deepEqual(interiorChunksOf([content("0/1"), patch("0/1")]), [[content("0/1"), patch("0/1")]]);
  for (const chunk of interiorChunksOf([patch("0/1"), insert("0/2"), patch("0/3")])) {
    const structural = chunk.filter((op) => INTERIOR_STRUCTURAL_OPS.includes(op.kind));
    assert.ok(structural.length === 0 || (structural.length === 1 && chunk.length === 1));
  }
});

test("several non-structural operations stay in one batch, so they read one base", () => {
  assert.deepEqual(interiorChunksOf([content("0/1"), patch("0/1")]), [[content("0/1"), patch("0/1")]]);
});

test("successive writes keep the reload reference pinned to the scene revision", () => {
  const scene = "1".repeat(64);
  const first = interiorPinnedOf(undefined, scene, "2".repeat(64));
  assert.deepEqual(first, { from: scene, to: "2".repeat(64) });
  assert.equal(interiorSuppressedOf(first, scene), true, "the first write keeps the artboard from reloading");
  const second = interiorPinnedOf(first, scene, "3".repeat(64));
  assert.deepEqual(
    second,
    { from: scene, to: "3".repeat(64) },
    "the reference does not roll forward to the last digest",
  );
  assert.equal(interiorSuppressedOf(second, scene), true, "a second write keeps the session too");
  assert.equal(interiorSuppressedOf(second, "2".repeat(64)), false);
});

test("a reload from the server clears the suppression because the revision moves", () => {
  const entry = { from: "1".repeat(64), to: "2".repeat(64) };
  assert.equal(interiorSuppressedOf(entry, "9".repeat(64)), false);
  assert.equal(interiorSuppressedOf(undefined, "1".repeat(64)), false);
});
