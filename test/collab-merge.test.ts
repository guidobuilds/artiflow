import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeDocumentText } from "../apps/api/src/collab/text-merge.ts";

test("an untouched side takes the other side's text", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "a\nb\nc", theirs: "a\nb\nc\nD" }), {
    status: "clean",
    text: "a\nb\nc\nD",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "a\nB\nc", theirs: "a\nb\nc" }), {
    status: "clean",
    text: "a\nB\nc",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb", mine: "a\nb", theirs: "a\nb" }), {
    status: "clean",
    text: "a\nb",
  });
});

test("identical changes on both sides land once instead of duplicating", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb", mine: "a\nB", theirs: "a\nB" }), {
    status: "clean",
    text: "a\nB",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "a\nb\nc\nD", theirs: "a\nb\nc\nD" }), {
    status: "clean",
    text: "a\nb\nc\nD",
  });
});

test("independent changes in distinct regions over a non-empty base combine", () => {
  assert.deepEqual(
    mergeDocumentText({
      base: "# Start\n\nopening\n\ntail",
      mine: "# Start\n\nopening typed by a human\n\ntail",
      theirs: "# Start\n\nopening\n\ntail\n\nagent nudge",
    }),
    { status: "clean", text: "# Start\n\nopening typed by a human\n\ntail\n\nagent nudge" },
  );
  assert.deepEqual(
    mergeDocumentText({
      base: "one\ntwo\nthree\nfour\nfive",
      mine: "ONE\ntwo\nthree\nfour\nFIVE",
      theirs: "one\ntwo\nTHREE\nfour\nfive",
    }),
    { status: "clean", text: "ONE\ntwo\nTHREE\nfour\nFIVE" },
  );
  assert.deepEqual(
    mergeDocumentText({
      base: "one\ntwo\nthree\nfour\nfive",
      mine: "one\ntwo\nthree\nfour\nFIVE",
      theirs: "one\ntwo\nTHREE\nfour\nfive",
    }),
    { status: "clean", text: "one\ntwo\nTHREE\nfour\nFIVE" },
  );
});

test("adjacent region changes keep both sides in base order", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "A\nb\nc", theirs: "a\nb\nC" }), {
    status: "clean",
    text: "A\nb\nC",
  });
});

test("overlapping replacements of the same region conflict instead of picking a side", () => {
  assert.deepEqual(
    mergeDocumentText({
      base: "# Start\n\nopening\n\ntail",
      mine: "# Start\n\nopening typed by a human\n\ntail",
      theirs: "# Start\n\nopening rewritten by an agent\n\ntail",
    }),
    { status: "conflict", reason: "overlapping_changes" },
  );
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "A\nB\nc", theirs: "a\nX\nc" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc\nd", mine: "a\nB\nc\nd", theirs: "a\nB2\nc2\nd" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
});

test("insertions at the same point with different content conflict instead of concatenating", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb", mine: "a\nb\nM", theirs: "a\nb\nT" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb", mine: "a\nb\nM", theirs: "a\nb\nM" }), {
    status: "clean",
    text: "a\nb\nM",
  });
});

test("an insertion inside the region another side replaced conflicts", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc\nd\ne", mine: "a\nb\nc\nM\nd\ne", theirs: "a\nb\nX\ne" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
});

test("an empty common base with two different texts conflicts instead of interleaving", () => {
  assert.deepEqual(mergeDocumentText({ base: "", mine: "# Live\n\nfirst line", theirs: "agent nudge one" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
  assert.deepEqual(mergeDocumentText({ base: "", mine: "", theirs: "agent nudge one" }), {
    status: "clean",
    text: "agent nudge one",
  });
  assert.deepEqual(mergeDocumentText({ base: "", mine: "# Live", theirs: "" }), { status: "clean", text: "# Live" });
});

test("a deletion by one side and an independent change by the other merge or conflict deterministically", () => {
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc\nd", mine: "a\nc\nd", theirs: "a\nb\nc\nD" }), {
    status: "clean",
    text: "a\nc\nD",
  });
  assert.deepEqual(mergeDocumentText({ base: "a\nb\nc", mine: "a\nc", theirs: "a\nX\nc" }), {
    status: "conflict",
    reason: "overlapping_changes",
  });
});

test("multiple hunks per side interleave without losing either side", () => {
  assert.deepEqual(
    mergeDocumentText({
      base: "l1\nl2\nl3\nl4\nl5\nl6\nl7",
      mine: "L1\nl2\nl3\nl4\nl5\nL6\nl7",
      theirs: "l1\nT2\nl3\nl4\nl5\nl6\nT7",
    }),
    { status: "clean", text: "L1\nT2\nl3\nl4\nl5\nL6\nT7" },
  );
});
