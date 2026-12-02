import assert from "node:assert/strict";
import { test } from "node:test";

import { artboardTreeOf, type ArtboardTreeNode } from "@artiflow/domain/artboard-tree";

const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Text</p><img src="/a.png" alt="A"><br><button>Buy</button></main></body></html>';

const flat = (roots: readonly ArtboardTreeNode[]): ArtboardTreeNode[] =>
  roots.flatMap((node) => [node, ...flat(node.children)]);

const tree = (
  options: {
    readonly rootId?: string;
    readonly limits?: { maxDepth?: number; maxNodes?: number; textLimit?: number };
  } = {},
) => {
  const outcome = artboardTreeOf(HTML, options);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) throw new Error("unreachable");
  return outcome.tree;
};

test("the tree names every element by the identity its operations address", () => {
  const outcome = tree();
  const nodes = flat(outcome.roots);
  assert.deepEqual(
    nodes.map((node) => [node.id, node.tag]),
    [
      ["0", "html"],
      ["0/0", "head"],
      ["0/0/0", "title"],
      ["0/1", "body"],
      ["0/1/0", "main"],
      ["0/1/0/0", "p"],
      ["0/1/0/1", "img"],
      ["0/1/0/2", "br"],
      ["0/1/0/3", "button"],
    ],
  );
  const paragraph = nodes.find((node) => node.id === "0/1/0/0");
  assert.deepEqual([paragraph?.text, paragraph?.attributes.class, paragraph?.selfClosing], ["Text", "lead", false]);
  const image = nodes.find((node) => node.id === "0/1/0/1");
  assert.deepEqual([image?.selfClosing, image?.attributes.src], [true, "/a.png"]);
  assert.deepEqual([outcome.nodes, outcome.truncated], [9, false]);
});

test("every element carries a digest that changes only where the content changed", () => {
  const before = tree();
  const changed = artboardTreeOf(HTML.replace(">Text<", ">Other<"));
  assert.equal(changed.ok, true);
  if (!changed.ok) throw new Error("unreachable");
  const digestOf = (roots: readonly ArtboardTreeNode[], id: string): string | undefined =>
    flat(roots).find((node) => node.id === id)?.digest;
  assert.notEqual(digestOf(changed.tree.roots, "0/1/0/0"), digestOf(before.roots, "0/1/0/0"));
  assert.equal(digestOf(changed.tree.roots, "0/1/0/3"), digestOf(before.roots, "0/1/0/3"));
  assert.equal(new Set(flat(before.roots).map((node) => node.digest)).size, 9);
});

test("an element id narrows the read to that one subtree", () => {
  const outcome = tree({ rootId: "0/1/0" });
  assert.deepEqual(
    outcome.roots.map((node) => node.id),
    ["0/1/0"],
  );
  assert.deepEqual(
    outcome.roots[0]?.children.map((node) => node.id),
    ["0/1/0/0", "0/1/0/1", "0/1/0/2", "0/1/0/3"],
  );
});

test("an id that is not a path and an id the artboard does not hold are different refusals", () => {
  assert.deepEqual(artboardTreeOf(HTML, { rootId: "main" }), { ok: false, refusal: "invalid_element_id" });
  assert.deepEqual(artboardTreeOf(HTML, { rootId: "0/9" }), { ok: false, refusal: "unknown_element" });
});

test("the tree truncates at the editor's depth and node limits instead of growing unbounded", () => {
  const shallow = tree({ limits: { maxDepth: 1 } });
  assert.deepEqual([shallow.nodes, shallow.truncated, shallow.truncation], [1, true, ["depth"]]);
  const narrow = tree({ limits: { maxNodes: 3 } });
  assert.deepEqual([narrow.nodes, narrow.truncation], [3, ["nodes"]]);
  const short = tree({ limits: { textLimit: 2 } });
  assert.equal(flat(short.roots).find((node) => node.id === "0/1/0/0")?.text, "Te");
});
