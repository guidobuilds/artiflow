import assert from "node:assert/strict";
import { test } from "node:test";

import { blockMarkdown } from "@artiflow/domain/document-block-resolve";
import {
  PENDING_KIND,
  PENDING_MARKER,
  blockHash,
  pendingIntent,
  reconcileBlocks,
} from "@artiflow/domain/document-blocks";
import { documentBlocks } from "@artiflow/domain/document-operations";

const index = (text: string) => reconcileBlocks([], documentBlocks(text)).blocks;
const MINTED = /^b_[0-9a-f]{8}$/;

test("blockHash keeps the sixteen hex shape of the content hash", () => {
  const hash = blockHash("# Guide");
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(hash, blockHash("# Guide"), "the same content digests to the same value");
  assert.notEqual(hash, blockHash("# Guide "), "normalisation is not part of the digest");
  assert.equal(index("# Guide\n\nbody")[0]?.hash, hash, "the reconciliation hashes content with the same helper");
});

test("editing one paragraph keeps its id", () => {
  const before = index("# Guide\n\nAlpha beta gamma delta epsilon\n\nClosing paragraph that stays the same");
  const after = reconcileBlocks(
    before,
    documentBlocks("# Guide\n\nAlpha beta gamma delta epsilon zeta\n\nClosing paragraph that stays the same"),
  );
  assert.deepEqual(after.minted, []);
  assert.deepEqual(after.deleted, []);
  assert.deepEqual(
    after.blocks.map((block) => block.id),
    before.map((block) => block.id),
    "every block keeps its id",
  );
  assert.notEqual(after.blocks[1]?.hash, before[1]?.hash, "the edited block carries the new hash");
  assert.equal(after.blocks[1]?.content, "Alpha beta gamma delta epsilon zeta");
  assert.deepEqual(
    after.blocks.map((block) => block.ordinal),
    [0, 1, 2],
  );
});

test("inserting a block leaves the other ids untouched", () => {
  const before = index("# Guide\n\nFirst paragraph.\n\nThird paragraph.");
  const after = reconcileBlocks(
    before,
    documentBlocks("# Guide\n\nFirst paragraph.\n\nSecond paragraph inserted.\n\nThird paragraph."),
  );
  assert.deepEqual(after.deleted, []);
  assert.equal(after.minted.length, 1);
  assert.match(after.minted[0] as string, MINTED);
  assert.deepEqual(
    after.blocks.map((block) => block.id),
    [before[0]?.id, before[1]?.id, after.minted[0], before[2]?.id],
  );
  assert.deepEqual(
    after.blocks.map((block) => block.line),
    [1, 3, 5, 7],
  );
});

test("deleting a block reports the lost id without touching the survivors", () => {
  const before = index("# Guide\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.");
  const after = reconcileBlocks(before, documentBlocks("# Guide\n\nFirst paragraph.\n\nThird paragraph."));
  assert.deepEqual(after.minted, []);
  assert.deepEqual(after.deleted, [before[2]?.id]);
  assert.deepEqual(
    after.blocks.map((block) => block.id),
    [before[0]?.id, before[1]?.id, before[3]?.id],
  );
});

test("splitting a paragraph keeps its id on the first part", () => {
  const before = index("# Guide\n\nAlpha beta gamma delta epsilon zeta");
  const after = reconcileBlocks(before, documentBlocks("# Guide\n\nAlpha beta gamma delta\n\nEpsilon zeta"));
  assert.deepEqual(after.deleted, []);
  assert.equal(after.blocks[1]?.id, before[1]?.id, "the first part inherits the id");
  assert.equal(after.minted.length, 1, "the second part is new");
  assert.equal(after.blocks[2]?.id, after.minted[0]);
  assert.equal(after.blocks[2]?.content, "Epsilon zeta");
});

test("merging paragraphs keeps the id of the first one", () => {
  const before = index("# Guide\n\nAlpha beta gamma delta\n\nEpsilon zeta seven");
  const after = reconcileBlocks(before, documentBlocks("# Guide\n\nAlpha beta gamma delta epsilon zeta seven"));
  assert.deepEqual(after.minted, []);
  assert.deepEqual(after.deleted, [before[2]?.id]);
  assert.equal(after.blocks[1]?.id, before[1]?.id, "the merged block inherits the first id");
  assert.equal(after.blocks[1]?.content, "Alpha beta gamma delta epsilon zeta seven");
});

test("a complete rewrite mints a fresh id for every block", () => {
  const before = index("# Alpha\n\none two three");
  const after = reconcileBlocks(before, documentBlocks("# Completely different\n\nother sentence entirely"));
  assert.deepEqual(
    after.deleted,
    before.map((block) => block.id),
  );
  assert.equal(after.minted.length, after.blocks.length);
  for (const block of after.blocks) {
    assert.match(block.id, MINTED);
    assert.equal(
      before.some((previous) => previous.id === block.id),
      false,
      "no previous id is reused",
    );
  }
  assert.deepEqual(
    after.blocks.map((block) => block.id),
    after.minted,
  );
});

test("minted ids are unique within one call and never collide with a kept id", () => {
  const before = index("alpha beta gamma delta");
  const after = reconcileBlocks(before, documentBlocks("alpha beta gamma delta\n\nzeta\n\nzeta"));
  assert.equal(after.blocks[0]?.id, before[0]?.id, "the surviving block keeps its id");
  assert.equal(after.minted.length, 2);
  assert.equal(new Set(after.minted).size, 2, "the two minted ids differ");
  for (const id of after.minted) assert.match(id, MINTED);
  assert.equal(after.minted.includes(before[0]?.id as string), false);
});

test("pendingIntent reads the intent of a pending skeleton block and nothing else", () => {
  assert.equal(pendingIntent(`${PENDING_MARKER} Alcance: qué cubre`), "Alcance: qué cubre");
  assert.equal(
    pendingIntent(`  ${PENDING_MARKER}   indented marker  `),
    "indented marker",
    "leading blanks are tolerated",
  );
  assert.equal(
    pendingIntent(`${PENDING_MARKER} first line\n> continued here\n> and here`),
    "first line continued here and here",
    "the blockquote continuation belongs to the intent",
  );
  assert.equal(pendingIntent(`${PENDING_MARKER} intent\nplain tail`), "intent", "an unquoted line ends the quote");
  assert.equal(pendingIntent(`${PENDING_MARKER} `), "", "the marker alone is a pending block with an empty intent");
  assert.equal(pendingIntent("> a plain quote"), undefined, "another blockquote is not pending");
  assert.equal(pendingIntent("paragraph with > [!pending] inside"), undefined, "the marker must open the block");
  assert.equal(pendingIntent("`> [!pending] x`"), undefined, "a code fence does not open a pending block");
});

test("a pending skeleton block is indexed with the pending kind and its intent", () => {
  const blocks = index(`# Guide\n\n${PENDING_MARKER} purpose\n\nbody`);
  assert.deepEqual(
    blocks.map((block) => [block.kind, block.intent]),
    [
      ["heading", undefined],
      [PENDING_KIND, "purpose"],
      ["paragraph", undefined],
    ],
    "only the marker block turns pending",
  );
  const pending = blocks[1];
  assert.equal(
    pending?.hash,
    blockHash(pending?.content as string),
    "its hash covers its content like any other block",
  );
});

test("block markdown drops only the outer newlines, in linear time", () => {
  assert.equal(blockMarkdown("\n\na\n\nb\n\n"), "a\n\nb");
  assert.equal(blockMarkdown("\n\n"), "");
  assert.equal(blockMarkdown(" a\r\n"), " a\r");
  const inner = `a${"\n".repeat(200_000)}b`;
  const started = performance.now();
  assert.equal(blockMarkdown(`\n${inner}\n`), inner);
  assert.ok(performance.now() - started < 1000, "a long inner run of newlines is not rescanned");
});
