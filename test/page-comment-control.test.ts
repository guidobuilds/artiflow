import assert from "node:assert/strict";
import { test } from "node:test";

import { effectiveCommentControl } from "../apps/dashboard/src/view/page-comment-control.ts";

const ENABLED = { kind: "enabled" } as const;
const ABSENT = { kind: "absent" } as const;
const BLOCKED_OLD = { kind: "blocked", reason: "Go back to the current version to comment" } as const;
const BLOCKED_EMPTY = { kind: "blocked", reason: "There’s nothing to comment on yet" } as const;

test("a ready page turns the comment control absent when the server denies commenting", () => {
  assert.deepEqual(effectiveCommentControl(ENABLED, true, "ready"), ENABLED);
  assert.deepEqual(effectiveCommentControl(ENABLED, false, "ready"), ABSENT);
  assert.deepEqual(effectiveCommentControl(ABSENT, true, "ready"), ABSENT);
  assert.deepEqual(effectiveCommentControl(ABSENT, false, "ready"), ABSENT);
});

test("loading, empty and old-version keep the role table control untouched", () => {
  assert.deepEqual(effectiveCommentControl(BLOCKED_OLD, false, "old-version"), BLOCKED_OLD);
  assert.deepEqual(effectiveCommentControl(BLOCKED_OLD, true, "old-version"), BLOCKED_OLD);
  assert.deepEqual(effectiveCommentControl(BLOCKED_EMPTY, false, "empty"), BLOCKED_EMPTY);
  assert.deepEqual(effectiveCommentControl(BLOCKED_EMPTY, true, "empty"), BLOCKED_EMPTY);
  assert.deepEqual(effectiveCommentControl(BLOCKED_EMPTY, false, "loading"), BLOCKED_EMPTY);
  assert.deepEqual(effectiveCommentControl(ABSENT, false, "loading"), ABSENT);
});
