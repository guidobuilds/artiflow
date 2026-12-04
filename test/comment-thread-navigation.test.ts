import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  formatThreadHash,
  parseThreadHash,
  resolveDeepLink,
  revealCommentsForHash,
  threadHashUrl,
} from "../apps/dashboard/src/comment-thread-navigation.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("thread hashes round-trip and reject anything else", () => {
  assert.equal(parseThreadHash("#c-123e4567-e89b"), "123e4567-e89b");
  assert.equal(parseThreadHash(formatThreadHash("a b")), "a b");
  for (const hash of ["", "#", "#c-", "#section", "#c-<script>", "#c-%E0%A4%A", `#c-${"a".repeat(129)}`])
    assert.equal(parseThreadHash(hash), null);
});

test("deep links resolve only known threads", () => {
  assert.equal(resolveDeepLink("#c-t2", ["t1", "t2"]), "t2");
  assert.equal(resolveDeepLink("#c-t9", ["t1", "t2"]), null);
  assert.equal(resolveDeepLink("#top", ["t1"]), null);
});

test("the hash url keeps the path and query, replaces a thread hash and spares other fragments", () => {
  assert.equal(threadHashUrl("https://x.test/p?a=1", "t1"), "https://x.test/p?a=1#c-t1");
  assert.equal(threadHashUrl("https://x.test/p#c-t1", "t2"), "https://x.test/p#c-t2");
  assert.equal(threadHashUrl("https://x.test/p#c-t1", null), "https://x.test/p");
  assert.equal(threadHashUrl("https://x.test/p#intro", null), "https://x.test/p#intro");
  assert.equal(threadHashUrl("https://x.test/p", null), "https://x.test/p");
});

test("a thread link reveals the comments column even when the reader hid it", () => {
  assert.equal(revealCommentsForHash(true, ""), true);
  assert.equal(revealCommentsForHash(false, ""), false);
  assert.equal(revealCommentsForHash(false, "#c-abc123"), true);
  assert.equal(revealCommentsForHash(false, "#elsewhere"), false);
});

test("a thread id round-trips through the hash whatever characters it carries", () => {
  for (const id of ["plain", "with space", "a!b", "x(y)", "z*w", "ñoño", "0f8f-1c2d", "a".repeat(100)]) {
    const hash = formatThreadHash(id);
    assert.equal(parseThreadHash(hash), id, `${JSON.stringify(id)} must come back from ${hash}`);
  }
});

test("the rail keeps no J/K stepping and no keybindings of its own", () => {
  const margin = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  const navigation = read("../apps/dashboard/src/comment-thread-navigation.ts");
  for (const gone of ["shortcutFor", "stepThread", "isEditableTarget", "isChromeTarget"])
    assert.equal(navigation.includes(gone), false, `${gone} belonged to the removed rail navigation`);
  assert.equal(margin.includes("comment-thread-pills"), false, "thread pills no longer live in a fixed-width column");
  assert.equal(margin.includes("onPrevious"), false, "the margin never steps to another thread");
  assert.equal(margin.includes("onNext"), false, "the margin never steps to another thread");
});
