import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { markdown, markdownSchema } from "@artiflow/domain/markdown-doc";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";

import {
  SUGGESTION_META,
  suggestionMarksKey,
  suggestionMarksPlugin,
  type SuggestionWidgetRenderer,
} from "../apps/dashboard/src/components/editor/suggestion-marks.ts";
import type { SuggestionOverlay } from "../apps/dashboard/src/viewer-suggestions.ts";
import type { BlockSuggestion, DocumentViewBlock } from "../apps/dashboard/src/suggestions-api.ts";

const SOURCE = "# Notes\n\nStep two.";

const docOf = (source = SOURCE) => markdownSchema.nodeFromJSON(markdown.parse(source));

const blockOf = (text: string, suggestion: BlockSuggestion | null, id = "b_1"): DocumentViewBlock => ({
  id,
  kind: "paragraph",
  line: 3,
  endLine: 3,
  hash: `${id}-hash`,
  rev: 1,
  text,
  truncated: false,
  intent: null,
  suggestion,
});

const proposals: { overlay: SuggestionOverlay; proposed: string }[] = [];

const widget: SuggestionWidgetRenderer = (overlay, proposed) => {
  proposals.push({ overlay, proposed });
  return () => undefined as never;
};

const stateOf = (blocks: readonly DocumentViewBlock[], source = SOURCE) => {
  proposals.length = 0;
  return EditorState.create({
    schema: markdownSchema,
    doc: docOf(source),
    plugins: [suggestionMarksPlugin(() => blocks, widget)],
  });
};

const spanOf = (state: EditorState, index: number): { from: number; to: number } => {
  const spans: { from: number; to: number }[] = [];
  state.doc.forEach((node, offset) => spans.push({ from: offset, to: offset + node.nodeSize }));
  return spans[index] ?? { from: 0, to: 0 };
};

const marksOf = (state: EditorState) => suggestionMarksKey.getState(state)?.find() ?? [];

const attrsOf = (decoration: unknown): Record<string, unknown> =>
  (decoration as { type: { attrs: Record<string, unknown> } }).type.attrs;

test("a replacement strikes its block and offers the proposal after it, without editing the draft", () => {
  const state = stateOf([
    blockOf("Step two.", { id: "sg_1", op: "replace_block", markdown: "Step two, rewritten.", placement: null }),
  ]);
  const paragraph = spanOf(state, 1);
  const found = marksOf(state).sort((left, right) => left.from - right.from);
  assert.equal(found.length, 2, "one struck block and one proposal");
  assert.deepEqual([found[0]?.from, found[0]?.to], [paragraph.from, paragraph.to]);
  assert.equal(attrsOf(found[0]).class, "af-suggest-del");
  assert.equal(attrsOf(found[0])["data-suggestion-id"], "sg_1");
  assert.deepEqual([found[1]?.from, found[1]?.to], [paragraph.to, paragraph.to], "the proposal follows the block");
  assert.deepEqual(
    proposals.map((entry) => [entry.overlay.kind, entry.proposed]),
    [["replace", "Step two, rewritten."]],
    "the widget is handed the proposed markdown",
  );
  assert.deepEqual(state.doc.toJSON(), docOf().toJSON(), "the draft itself is never edited");
});

test("a deletion strikes the block and offers no proposal", () => {
  const state = stateOf([blockOf("Step two.", { id: "sg_2", op: "delete_block", markdown: null, placement: null })]);
  const paragraph = spanOf(state, 1);
  const found = marksOf(state);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]?.from, found[0]?.to], [paragraph.from, paragraph.to]);
  assert.equal(attrsOf(found[0]).class, "af-suggest-del");
  assert.deepEqual(proposals, [], "a deletion proposes no text");
});

test("an insertion offers the proposal before or after its block and strikes nothing", () => {
  const after = stateOf([
    blockOf("Step two.", { id: "sg_3", op: "insert_blocks", markdown: "Step three.", placement: "after" }),
  ]);
  const foundAfter = marksOf(after);
  assert.equal(foundAfter.length, 1, "nothing is struck");
  assert.deepEqual([foundAfter[0]?.from, foundAfter[0]?.to], [spanOf(after, 1).to, spanOf(after, 1).to]);
  assert.equal(proposals[0]?.overlay.placement, "after");
  const before = stateOf([
    blockOf("Step two.", { id: "sg_4", op: "insert_blocks", markdown: "Step one.", placement: "before" }, "b_2"),
  ]);
  const foundBefore = marksOf(before);
  assert.equal(foundBefore.length, 1);
  assert.deepEqual([foundBefore[0]?.from, foundBefore[0]?.to], [spanOf(before, 1).from, spanOf(before, 1).from]);
  assert.equal(proposals[0]?.overlay.placement, "before");
});

test("a block the draft no longer holds or one without a suggestion paints nothing", () => {
  const stale = stateOf([
    blockOf("Text the draft no longer holds", {
      id: "sg_5",
      op: "replace_block",
      markdown: "Rewritten.",
      placement: null,
    }),
  ]);
  assert.deepEqual(marksOf(stale), [], "a block that matches no node is skipped");
  const plain = stateOf([blockOf("Step two.", null)]);
  assert.deepEqual(marksOf(plain), [], "a block without an open suggestion is not decorated");
});

test("the marks repaint from the projection the page holds, and only when they must", () => {
  let blocks: readonly DocumentViewBlock[] = [];
  const state = EditorState.create({
    schema: markdownSchema,
    doc: docOf(),
    plugins: [suggestionMarksPlugin(() => blocks, widget)],
  });
  assert.deepEqual(marksOf(state), []);
  blocks = [
    blockOf("Step two.", { id: "sg_6", op: "replace_block", markdown: "Step two, rewritten.", placement: null }),
  ];
  const refreshed = state.apply(state.tr.setMeta(SUGGESTION_META, true));
  assert.equal(marksOf(refreshed).length, 2, "a refreshed projection repaints the marks");
  const kept = refreshed.apply(refreshed.tr.setMeta("unrelated", true));
  assert.deepEqual(
    marksOf(kept).map((decoration) => [decoration.from, decoration.to]),
    marksOf(refreshed).map((decoration) => [decoration.from, decoration.to]),
    "an unrelated transaction keeps the marks where they were",
  );
  const typed: Transaction = kept.tr.insertText(" More.", spanOf(kept, 1).to - 1);
  assert.equal(
    marksOf(kept.apply(typed)).length,
    2,
    "an edited document repaints from the current projection rather than the stale positions",
  );
});

test("the decoration set is empty before anything is suggested", () => {
  const state = stateOf([]);
  assert.deepEqual(marksOf(state), []);
  assert.equal(DecorationSet.create(state.doc, []).find().length, 0);
});

const cssRule = (styles: string, selector: string): string => {
  const start = styles.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `the stylesheet draws ${selector}`);
  return styles.slice(start, styles.indexOf("}", start) + 1);
};

test("the mark draws no box, no label and no wash inside the page", () => {
  const styles = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const tokens = readFileSync(new URL("../apps/dashboard/src/styles/tokens.css", import.meta.url), "utf8");
  const deleted = cssRule(styles, ".markdown-editor .af-suggest-del");
  assert.match(deleted, /text-decoration: line-through;/);
  assert.match(deleted, /color: var\(--fg-muted\);/);
  assert.equal(deleted.includes("background"), false, "deleted text has no background");
  assert.equal(deleted.includes("text-decoration-color"), false, "no custom decoration color");
  assert.equal(deleted.includes("text-decoration-thickness"), false, "no custom decoration thickness");
  const proposed = cssRule(styles, ".markdown-editor .af-suggest-ins");
  assert.match(proposed, /display: block;/);
  assert.match(proposed, /margin: 0 0 calc\(10px \* var\(--doc-page-zoom\)\);/);
  assert.match(proposed, /padding: 0;/);
  assert.match(proposed, /border: 0;/);
  assert.match(proposed, /background: none;/);
  assert.match(proposed, /color: var\(--ins-text\);/);
  assert.match(proposed, /font: inherit;/);
  assert.match(proposed, /text-decoration: none;/);
  assert.match(proposed, /white-space: pre-wrap;/);
  assert.equal(styles.includes(".af-suggest-label"), false, "the label style is gone");
  assert.equal(styles.includes(".af-suggest-body"), false, "the body wrapper style is gone");
  assert.equal(tokens.includes("--ins-line"), false, "the unused line token is gone");
  assert.equal(tokens.includes("--ins-wash"), false, "the unused wash token is gone");
  assert.equal(tokens.includes("--ins-text"), true, "the proposed text still has its color token");
});
