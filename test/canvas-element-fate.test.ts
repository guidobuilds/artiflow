import assert from "node:assert/strict";
import { test } from "node:test";

import { elementFateOf, type ArtboardNode } from "../apps/dashboard/src/canvas/element-fate.ts";
import { interiorRemovedBatches, type InteriorBatch } from "../apps/dashboard/src/canvas/interior-queue.ts";

const el = (tag: string, text = "", children: ArtboardNode[] = []): ArtboardNode => ({
  tag,
  mark: JSON.stringify([tag, text, children.map((child) => child.mark)]),
  children,
});
const page = (...body: ArtboardNode[]): ArtboardNode => el("html", "", [el("head"), el("body", "", body)]);
const title = el("h1", "Title");
const first = el("p", "First");
const second = el("p", "Second");
const pay = el("button", "Pay");

test("an element missing from its place is removed, its siblings are kept", () => {
  const base = page(title, first, second, pay);
  const now = page(title, second, pay);
  assert.equal(elementFateOf(base, now, "0/1/1"), "removed");
  for (const id of ["0", "0/1", "0/1/0", "0/1/2", "0/1/3"]) assert.equal(elementFateOf(base, now, id), "kept", id);
});

test("an element that changed in place is kept, also inside a container that changed", () => {
  assert.equal(elementFateOf(page(title, first), page(title, el("p", "New words")), "0/1/1"), "kept");
  const base = page(el("div", "", [title, first]), pay);
  const now = page(el("div", "", [title, el("p", "New words")]), pay);
  assert.equal(elementFateOf(base, now, "0/1/0/1"), "kept");
});

test("an element removed with its container, or from inside it, is removed", () => {
  const base = page(el("div", "", [title, first]), pay);
  assert.equal(elementFateOf(base, page(pay), "0/1/0/1"), "removed");
  assert.equal(elementFateOf(base, page(el("div", "", [title]), pay), "0/1/0/1"), "removed");
});

test("a deletion next to an edited sibling of another kind is still a deletion", () => {
  assert.equal(elementFateOf(page(title, first), page(el("h1", "New title")), "0/1/1"), "removed");
});

test("a move, a twin and an edited sibling of the same kind stay unsure", () => {
  assert.equal(elementFateOf(page(title, first, pay), page(first, title, pay), "0/1/0"), "unsure");
  assert.equal(elementFateOf(page(title, first), page(title, el("div", "", [first])), "0/1/1"), "unsure");
  assert.equal(elementFateOf(page(first, first), page(first), "0/1/0"), "unsure");
  assert.equal(elementFateOf(page(first, second), page(el("p", "New words")), "0/1/0"), "unsure");
  assert.equal(elementFateOf(page(title), page(title), "0/1/7"), "unsure");
});

test("scripts and styles added around the content never look like content", () => {
  const now = page(el("style", "x"), title, first, el("script", "y"));
  assert.equal(elementFateOf(page(title, first), now, "0/1/1"), "kept");
});

const batch = (opId: string, frameId: string, op: InteriorBatch["ops"][number]): InteriorBatch => ({
  opId,
  frameId,
  ops: [op],
  fallback: null,
  baseSeq: 1,
  baseDigest: "base",
  from: "base",
});
const patch = (nodeId: string) => ({ kind: "patch", nodeId, ops: [{ kind: "text", value: "x" }] }) as const;

test("only the edits to the removed element are dropped", () => {
  const failed = batch("a", "one", patch("0/1/1"));
  const batches = [
    failed,
    batch("b", "two", patch("0/1/1")),
    batch("c", "one", patch("0/1/0")),
    batch("d", "one", patch("0/1/1")),
    batch("e", "one", { kind: "remove", nodeId: "0/1/0" }),
    batch("f", "one", patch("0/1/1")),
  ];
  const dropped = interiorRemovedBatches({ failed, batches, removed: (nodeId) => nodeId === "0/1/1" });
  assert.deepEqual([...dropped], ["a", "d"]);
});
