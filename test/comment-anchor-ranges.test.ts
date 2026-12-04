import assert from "node:assert/strict";
import { test } from "node:test";

import { anchorText, type AnyCommentAnchor } from "../packages/domain/src/comment-anchors.ts";
import {
  blockAnchorOffsets,
  blockContentOf,
  commentAnchorRange,
  commentThreadIsStale,
  placeableThreadsOf,
  type CommentBlockSpan,
} from "../apps/dashboard/src/comment-anchor-ranges.ts";
import { textRangeThreadsOf, type CommentThread } from "../apps/dashboard/src/comments-api.ts";

const source = [
  "# Launch plan",
  "",
  "The launch happens in two waves.",
  "",
  "- First wave: internal teams.",
  "- Second wave: everyone else.",
  "",
  "> Ship behind the flag for a week.",
].join("\n");

const blocks: CommentBlockSpan[] = [
  { blockId: "b-title", line: 1, endLine: 1 },
  { blockId: "b-para", line: 3, endLine: 3 },
  { blockId: "b-first", line: 5, endLine: 5 },
  { blockId: "b-second", line: 6, endLine: 6 },
  { blockId: "b-list", line: 5, endLine: 6 },
  { blockId: "b-quote", line: 8, endLine: 8 },
];

const threadOf = (id: string, anchor: AnyCommentAnchor): CommentThread => ({
  id,
  authorId: "user-1",
  author: { id: "user-1", name: "Ana", image: null },
  anchor,
  tabId: null,
  quotedText: "quotedText" in anchor ? anchor.quotedText : "",
  body: `body ${id}`,
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  canDelete: false,
  replies: [],
});

test("a block anchor is placed at its quote inside the block", () => {
  const anchor = { kind: "block", blockId: "b-second", offset: 2, quotedText: "Second wave" } as const;
  const range = commentAnchorRange(source, blocks, anchor);
  assert.ok(range, "the block anchor resolves instead of falling into No location");
  assert.equal(range.kind, "text-range");
  assert.equal(anchorText(source, range), "Second wave");
  const offsets = blockAnchorOffsets(source, blocks, anchor);
  assert.deepEqual(offsets, { start: source.indexOf("Second wave"), end: source.indexOf("Second wave") + 11 });
});

test("an offset inside a multi-line block maps to the line it falls on", () => {
  const content = blockContentOf(source, { blockId: "b-list", line: 5, endLine: 6 });
  assert.equal(content, "- First wave: internal teams.\n- Second wave: everyone else.");
  const offset = content.indexOf("Second wave");
  const range = commentAnchorRange(source, blocks, {
    kind: "block",
    blockId: "b-list",
    offset,
    quotedText: "Second wave",
  });
  assert.ok(range);
  assert.equal(anchorText(source, range), "Second wave");
  assert.equal(range.startLine, 6, "the second list item line, not the block start");
});

test("a block anchor that no longer matches its quote is stale and unplaceable", () => {
  const moved = { kind: "block", blockId: "b-second", offset: 0, quotedText: "Second wave" } as const;
  assert.equal(commentAnchorRange(source, blocks, moved), null);
  assert.equal(commentThreadIsStale(source, blocks, moved, moved.quotedText), true);
  const gone = { kind: "block", blockId: "b-deleted", offset: 0, quotedText: "Second wave" } as const;
  assert.equal(commentAnchorRange(source, blocks, gone), null, "a block that is gone cannot be placed");
  assert.equal(commentThreadIsStale(source, blocks, gone, gone.quotedText), true);
  const current = { kind: "block", blockId: "b-second", offset: 2, quotedText: "Second wave" } as const;
  assert.equal(commentThreadIsStale(source, blocks, current, current.quotedText), false);
});

test("text-range anchors keep their coordinates and their own staleness", () => {
  const anchor = {
    kind: "text-range",
    startLine: 3,
    startCol: 5,
    endLine: 3,
    endCol: 11,
    quotedText: "launch",
  } as const;
  const range = commentAnchorRange(source, blocks, anchor);
  assert.deepEqual(range, anchor, "the editor still marks a text range whose text was edited");
  assert.equal(commentThreadIsStale(source, blocks, anchor, "launch"), false);
  assert.equal(commentThreadIsStale(source, blocks, anchor, "kickoff"), true, "an edited quote is stale");
  assert.equal(
    commentThreadIsStale(
      source,
      blocks,
      { kind: "element", selector: "#hero", label: "Hero" } as unknown as AnyCommentAnchor,
      "Hero",
    ),
    false,
    "anchors that are not text ranges are never claimed as stale",
  );
});

test("placeable threads include block anchors that the text-range reader drops", () => {
  const threads = [
    threadOf("block-1", { kind: "block", blockId: "b-title", offset: 2, quotedText: "Launch" }),
    threadOf("block-2", { kind: "block", blockId: "b-quote", offset: 2, quotedText: "Ship" }),
    threadOf("text-1", {
      kind: "text-range",
      startLine: 3,
      startCol: 5,
      endLine: 3,
      endCol: 11,
      quotedText: "launch",
    }),
    threadOf("block-gone", { kind: "block", blockId: "b-nowhere", offset: 0, quotedText: "Ship" }),
  ];
  assert.deepEqual(
    textRangeThreadsOf(threads).map((thread) => thread.id),
    ["text-1"],
  );
  const placeable = placeableThreadsOf(source, blocks, threads);
  assert.deepEqual(
    placeable.map((thread) => thread.id),
    ["block-1", "block-2", "text-1"],
  );
  assert.deepEqual(
    placeable.map((thread) => anchorText(source, thread.anchor)),
    ["Launch", "Ship", "launch"],
  );
});
