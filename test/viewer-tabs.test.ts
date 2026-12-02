import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTabList } from "../apps/dashboard/src/tabs-api.ts";
import {
  DEFAULT_TAB_ID,
  EXPORT_OFFERINGS,
  exportUrl,
  isTabId,
  tabFromSearch,
  tabLabel,
  withTab,
} from "../apps/dashboard/src/viewer-tabs.ts";

test("the tab query names a valid tab and anything else opens the main tab", () => {
  assert.equal(DEFAULT_TAB_ID, "main");
  assert.equal(tabFromSearch(""), "main");
  assert.equal(tabFromSearch("?tab=notes"), "notes");
  assert.equal(tabFromSearch("tab=notes"), "notes");
  assert.equal(tabFromSearch("?tab=main"), "main");
  assert.equal(tabFromSearch("?view=split&tab=notes-2"), "notes-2");
  assert.equal(tabFromSearch("?tab=under_score"), "under_score");
  for (const bogus of ["?tab=", "?tab=Notes", "?tab=with space", "?tab=-lead", "?tab=a".repeat(40)]) {
    assert.equal(tabFromSearch(bogus), "main", bogus);
  }
  assert.equal(isTabId("a"), true);
  assert.equal(isTabId("Tab"), false);
  assert.equal(isTabId("x".repeat(32)), true);
  assert.equal(isTabId("x".repeat(33)), false);
});

test("rewriting the tab keeps every other parameter and falls back to the main tab", () => {
  assert.equal(withTab("", "notes"), "?tab=notes");
  assert.equal(withTab("?tab=notes", "main"), "?tab=main");
  assert.equal(withTab("?view=split&tab=notes", "plan"), "?view=split&tab=plan");
  assert.equal(withTab("?view=split", "notes"), "?view=split&tab=notes");
  assert.equal(withTab("?filter=mine", "Main"), "?filter=mine&tab=main");
  assert.equal(withTab("?tab=notes", ""), "?tab=main");
});

test("the export url names the artifact, the format and the tab", () => {
  assert.equal(exportUrl("art-1", "markdown"), "/api/artifacts/art-1/export?format=markdown&tabId=main");
  assert.equal(exportUrl("art-1", "docx", "notes"), "/api/artifacts/art-1/export?format=docx&tabId=notes");
  assert.equal(exportUrl("art-1", "pdf", "main"), "/api/artifacts/art-1/export?format=pdf&tabId=main");
  assert.equal(
    exportUrl("art/one two?x", "pdf", "notes"),
    "/api/artifacts/art%2Fone%20two%3Fx/export?format=pdf&tabId=notes",
  );
  assert.equal(
    exportUrl("art-1", "pdf", "Not A Tab"),
    `/api/artifacts/art-1/export?format=pdf&tabId=${DEFAULT_TAB_ID}`,
  );
  assert.deepEqual(
    EXPORT_OFFERINGS.map((offering) => offering.format),
    ["markdown", "docx", "pdf"],
  );
});

test("a tab label falls back to its position when the name is empty", () => {
  assert.equal(tabLabel({ tabId: "main", name: "Main", position: 0 }), "Main");
  assert.equal(tabLabel({ tabId: "notes", name: "  Meeting notes  ", position: 1 }), "Meeting notes");
  assert.equal(tabLabel({ tabId: "main", name: "   ", position: 0 }), "Main");
  assert.equal(tabLabel({ tabId: "notes", name: "", position: 2 }), "Tab 3");
  assert.equal(tabLabel({ tabId: "notes", name: "" }), "Tab 1");
});

test("the tab list wire rejects a row it cannot trust instead of guessing", () => {
  const row = {
    tabId: "notes",
    name: "Notes",
    position: 1,
    publishedSeq: 7,
    currentRevisionId: "rev-1",
  };
  assert.deepEqual(parseTabList({ artifactId: "art-1", tabs: [row] }), {
    artifactId: "art-1",
    tabs: [{ tabId: "notes", name: "Notes", position: 1, publishedSeq: 7, currentRevisionId: "rev-1" }],
  });
  assert.deepEqual(
    parseTabList({ artifactId: "art-1", tabs: [{ ...row, currentRevisionId: null }] })?.tabs[0]?.currentRevisionId,
    null,
  );
  for (const broken of [
    { ...row, tabId: "Not A Tab" },
    { ...row, name: 3 },
    { ...row, position: "1" },
    { ...row, publishedSeq: -1 },
    { ...row, currentRevisionId: 4 },
    { ...row, tabId: undefined },
  ]) {
    assert.equal(parseTabList({ artifactId: "art-1", tabs: [broken] }), null, JSON.stringify(broken));
  }
  assert.equal(parseTabList({ artifactId: "art-1" }), null);
  assert.equal(parseTabList({ tabs: [] }), null);
  assert.equal(parseTabList(null), null);
});
