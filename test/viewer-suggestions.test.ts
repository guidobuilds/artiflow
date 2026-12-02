import assert from "node:assert/strict";
import { test } from "node:test";

import {
  chooseSuggestionNode,
  normalizeBlockText,
  suggestionOccurrences,
  suggestionOverlay,
  type SuggestionNode,
} from "../apps/dashboard/src/viewer-suggestions.ts";

const node = (from: number, text: string): SuggestionNode => ({ from, to: from + text.length + 2, text });

const blocks = [
  node(0, "Step one"),
  node(12, "Step two"),
  node(24, "Repeat me"),
  node(36, "Repeat me with more words than the block shows"),
];

test("block text is collapsed and trimmed before it is compared", () => {
  assert.equal(normalizeBlockText("  Step   one\n\tagain  "), "Step one again");
  assert.equal(normalizeBlockText("\n\n"), "");
  assert.equal(normalizeBlockText("Already clean"), "Already clean");
});

test("the first node whose text starts with the block prefix is the block node", () => {
  assert.deepEqual(chooseSuggestionNode(blocks, { text: "Step two" }), blocks[1]);
  assert.deepEqual(chooseSuggestionNode(blocks, { text: "Step   two  " }), blocks[1]);
  assert.equal(chooseSuggestionNode(blocks, { text: "Step four" }), null, "no node starts with that prefix");
  assert.equal(chooseSuggestionNode(blocks, { text: "   " }), null, "an empty block matches nothing");
});

test("a truncated block still finds its node because the prefix is enough", () => {
  const truncated = "x".repeat(2_000);
  const long = node(0, `${truncated} and the rest of the block that the wire cut`);
  assert.deepEqual(chooseSuggestionNode([long], { text: truncated }), long);
});

test("blocks that share a prefix pick their own occurrence in document order", () => {
  assert.deepEqual(chooseSuggestionNode(blocks, { text: "Repeat me", occurrence: 0 }), blocks[2]);
  assert.deepEqual(chooseSuggestionNode(blocks, { text: "Repeat me", occurrence: 1 }), blocks[3]);
  assert.equal(chooseSuggestionNode(blocks, { text: "Repeat me", occurrence: 2 }), null);
});

test("the same prefix in several blocks keeps a stable occurrence per block id", () => {
  const occurrences = suggestionOccurrences([
    { id: "b_1", text: "Repeat me" },
    { id: "b_2", text: "Step two" },
    { id: "b_3", text: "  Repeat   me " },
  ]);
  assert.equal(occurrences.get("b_1"), 0);
  assert.equal(occurrences.get("b_2"), 0);
  assert.equal(occurrences.get("b_3"), 1, "the second block with that prefix takes the second node");
});

test("a replacement projection strikes the current text and shows the proposal", () => {
  const overlay = suggestionOverlay(
    { id: "sg_1", op: "replace_block", markdown: "Step two, rewritten.", placement: null },
    { text: "Step two" },
  );
  assert.equal(overlay?.kind, "replace");
  assert.equal(overlay?.current, "Step two");
  assert.equal(overlay?.proposed, "Step two, rewritten.");
  assert.equal(overlay?.placement, "after");
});

test("a deletion projection strikes the current text and proposes nothing", () => {
  const overlay = suggestionOverlay(
    { id: "sg_2", op: "delete_block", markdown: null, placement: null },
    { text: "Step two" },
  );
  assert.equal(overlay?.kind, "delete");
  assert.equal(overlay?.current, "Step two");
  assert.equal(overlay?.proposed, null);
});

test("an insertion projection proposes text, strikes nothing and honours its placement", () => {
  const after = suggestionOverlay(
    { id: "sg_3", op: "insert_blocks", markdown: "Step three.", placement: "after" },
    { text: "Step two" },
  );
  assert.equal(after?.kind, "insert");
  assert.equal(after?.current, null);
  assert.equal(after?.proposed, "Step three.");
  assert.equal(after?.placement, "after");
  const before = suggestionOverlay(
    { id: "sg_4", op: "insert_blocks", markdown: "Step zero.", placement: "before" },
    { text: "Step two" },
  );
  assert.equal(before?.placement, "before");
  assert.equal(before?.proposed, "Step zero.");
});

test("there is nothing to paint without a suggestion or without proposal text", () => {
  assert.equal(suggestionOverlay(null, { text: "Step two" }), null);
  assert.equal(
    suggestionOverlay({ id: "sg_5", op: "insert_blocks", markdown: "", placement: null }, { text: "Step two" }),
    null,
  );
  assert.equal(
    suggestionOverlay({ id: "sg_6", op: "move_block", markdown: null, placement: null }, { text: "Step two" }),
    null,
  );
  assert.equal(
    suggestionOverlay({ id: "sg_7", op: "delete_block", markdown: null, placement: null }, { text: "   " }),
    null,
    "an empty block has no current text to strike",
  );
});
