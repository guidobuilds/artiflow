import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canWithdrawSuggestion,
  pendingIntentOf,
  suggestionAuthorLabel,
  suggestionOpLabel,
  suggestionRows,
} from "../apps/dashboard/src/viewer-blocks.ts";
import type { DocumentView, Suggestion } from "../apps/dashboard/src/suggestions-api.ts";

test("a pending block reads its intent after the marker and strips the marker itself", () => {
  assert.equal(pendingIntentOf("[!pending] What shipped"), "What shipped");
  assert.equal(pendingIntentOf("  [!pending]   Upgrade steps  "), "Upgrade steps");
  assert.equal(pendingIntentOf("[!pending]"), "", "the block is pending even without wording");
  assert.equal(pendingIntentOf("[!pending]\nOpen issues\nmore detail"), "Open issues more detail");
});

test("a block that does not open with the marker is not pending", () => {
  assert.equal(pendingIntentOf("A paragraph with [!pending] inside"), undefined);
  assert.equal(pendingIntentOf("`[!pending] x`"), undefined);
  assert.equal(pendingIntentOf(""), undefined);
});

test("suggestion labels name the block operation and the author kind", () => {
  assert.equal(suggestionOpLabel("replace_block"), "Replace");
  assert.equal(suggestionOpLabel("insert_blocks"), "Insert");
  assert.equal(suggestionOpLabel("delete_block"), "Delete");
  assert.equal(suggestionOpLabel("move_block"), "Move");
  assert.equal(suggestionOpLabel("rewrap"), "Change");
  assert.equal(suggestionOpLabel("replace_text"), "Change", "an operation the review does not know reads as a change");
  assert.equal(suggestionOpLabel(""), "Change");
  assert.equal(suggestionAuthorLabel("person"), "Person");
  assert.equal(suggestionAuthorLabel("agent"), "Agent");
  assert.equal(suggestionAuthorLabel("service"), "service");
});

const suggestion = (overrides: Partial<Suggestion> = {}): Suggestion => ({
  id: "s1",
  status: "open",
  authorKind: "person",
  authorId: "u1",
  createdAt: "2026-03-04T10:00:00.000Z",
  asOf: "rev-7",
  blocks: [{ blockId: "b_00000001", op: "replace_block", markdown: "New words" }],
  ...overrides,
});

const view = (blocks: DocumentView["blocks"]): DocumentView => ({
  artifactId: "a1",
  seq: 3,
  kind: "markdown",
  blocks,
});

test("an open suggestion can be withdrawn by the person who wrote it", () => {
  assert.equal(canWithdrawSuggestion(suggestion(), "u1"), true);
  assert.equal(canWithdrawSuggestion(suggestion(), "u2"), false, "another author cannot withdraw it");
  assert.equal(canWithdrawSuggestion(suggestion(), null), false, "without a session there is no author to match");
  assert.equal(canWithdrawSuggestion(suggestion({ status: "withdrawn" }), "u1"), false, "it is already decided");
  assert.equal(canWithdrawSuggestion(suggestion({ status: "accepted" }), "u1"), false);
  assert.equal(canWithdrawSuggestion(suggestion({ status: "rejected" }), "u1"), false);
});

test("a suggestion row carries the proposal and the block line of the document view", () => {
  const rows = suggestionRows(
    [suggestion()],
    view([
      {
        id: "b_00000001",
        kind: "paragraph",
        line: 4,
        endLine: 4,
        hash: "h",
        rev: 2,
        text: "Step one",
        truncated: false,
        intent: null,
        suggestion: { id: "s1", op: "replace_block", markdown: "New words", placement: null },
      },
    ]),
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    suggestionId: "s1",
    asOf: "rev-7",
    authorKind: "person",
    authorLabel: "Person",
    createdAt: "2026-03-04T10:00:00.000Z",
    blockId: "b_00000001",
    op: "replace_block",
    opLabel: "Replace",
    markdown: "New words",
    line: 4,
  });
});

test("a row without a document view or a known block keeps the proposal and no line", () => {
  const rows = suggestionRows(
    [suggestion({ blocks: [{ blockId: "b_00000009", op: "delete_block", markdown: null }] })],
    null,
  );
  assert.equal(rows[0]?.line, null);
  assert.equal(rows[0]?.markdown, null);
  assert.equal(rows[0]?.opLabel, "Delete");
  const missing = suggestionRows(
    [suggestion({ blocks: [{ blockId: "b_0000000a", op: "insert_blocks", markdown: "" }] })],
    view([]),
  );
  assert.equal(missing[0]?.line, null);
  assert.equal(missing[0]?.markdown, "");
});

test("every block of a suggestion becomes its own review row", () => {
  const rows = suggestionRows(
    [
      suggestion({
        blocks: [
          { blockId: "b_00000001", op: "replace_block", markdown: "A" },
          { blockId: "b_00000002", op: "delete_block", markdown: null },
        ],
      }),
      suggestion({ id: "s2", blocks: [{ blockId: "b_00000003", op: "insert_blocks", markdown: "B" }] }),
    ],
    view([
      {
        id: "b_00000002",
        kind: "paragraph",
        line: 9,
        endLine: 11,
        hash: "h",
        rev: 1,
        text: "Step two",
        truncated: false,
        intent: null,
        suggestion: null,
      },
    ]),
  );
  assert.deepEqual(
    rows.map((row) => [row.suggestionId, row.blockId, row.line, row.opLabel]),
    [
      ["s1", "b_00000001", null, "Replace"],
      ["s1", "b_00000002", 9, "Delete"],
      ["s2", "b_00000003", null, "Insert"],
    ],
  );
});
