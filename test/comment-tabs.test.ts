import assert from "node:assert/strict";
import { test } from "node:test";

import { COMMENT_MAIN_TAB, commentTabOf, commentsOnTab, storedCommentTab } from "@artiflow/domain/comment-tabs";

const root = (tabId: string | null) => ({ id: `root-${tabId ?? "main"}`, parentId: null, tabId });
const reply = (parentId: string, tabId: string | null = null) => ({ id: `${parentId}-reply`, parentId, tabId });

test("the main tab is stored as no tab and read back as the main tab", () => {
  assert.equal(COMMENT_MAIN_TAB, "main");
  for (const scope of [undefined, "main"]) {
    assert.equal(storedCommentTab(scope), null, `${String(scope)} is stored as no tab at all`);
  }
  assert.equal(storedCommentTab("metrics"), "metrics", "a named tab is stored as itself");
  assert.equal(commentTabOf({ tabId: null }), "main", "a row with no tab belongs to the main tab");
  assert.equal(commentTabOf({ tabId: "metrics" }), "metrics", "a row keeps the tab it names");
});

test("one tab answers its own roots and every reply that hangs from them", () => {
  const rows = [root(null), reply("root-main"), root("metrics"), reply("root-metrics"), root("faq")];
  assert.deepEqual(
    commentsOnTab(rows, null).map((row) => row.id),
    ["root-main", "root-main-reply"],
    "the main scope keeps its root and its reply only",
  );
  assert.deepEqual(
    commentsOnTab(rows, "metrics").map((row) => row.id),
    ["root-metrics", "root-metrics-reply"],
    "a named scope keeps its root and its reply only",
  );
  assert.deepEqual(commentsOnTab(rows, "gone"), [], "a tab with no root answers nothing");
  assert.deepEqual(
    commentsOnTab([root("faq"), reply("root-faq", "metrics")], "metrics").map((row) => row.id),
    [],
    "a reply never outlives the root whose tab scoped it out",
  );
});

test("a root stored before tabs existed reads as the main tab", () => {
  const legacy = { id: "root-legacy", parentId: null } as unknown as {
    id: string;
    parentId: string | null;
    tabId: string | null;
  };
  assert.deepEqual(
    commentsOnTab([legacy], null).length,
    1,
    "a row without the column is on the main tab rather than filtered away",
  );
  assert.deepEqual(commentsOnTab([legacy], "metrics"), [], "and it is not on any other tab");
});
