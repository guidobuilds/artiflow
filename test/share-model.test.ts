import assert from "node:assert/strict";
import { test } from "node:test";

import type { PublicLinkRow } from "../apps/dashboard/src/lib/auth-client.ts";
import {
  accessSummaryOf,
  createInputOf,
  defaultLinkDraft,
  draftOfLink,
  linkCapabilitiesOf,
  linkDetailOf,
  linkMatchesPatch,
  linkNameOf,
  linkSummaryRows,
  patchOf,
  previewSentenceOf,
  previewSrcOf,
  sameDraft,
  snapshotFor,
  withContent,
} from "../apps/dashboard/src/share/share-model.ts";

const DOC = linkCapabilitiesOf("doc");
const CANVAS = linkCapabilitiesOf("canvas");
const HTML = linkCapabilitiesOf("html");
const names: Record<string, string> = { main: "Overview", budget: "Budget", notes: "Private notes" };
const tabNameOf = (tabId: string) => names[tabId] ?? tabId;

const link = (patch: Partial<PublicLinkRow> = {}): PublicLinkRow => ({
  id: "link-1",
  createdLabel: "2026-10-19",
  revokedLabel: null,
  name: null,
  tabs: ["main"],
  downloads: false,
  showComments: false,
  showGeneration: true,
  pinnedRevisionId: null,
  pinnedRevisions: null,
  pinnedRevisionNumber: null,
  pinnedTitle: null,
  ...patch,
});
const pinned = (patch: Partial<PublicLinkRow> = {}) =>
  link({
    tabs: ["main", "budget"],
    pinnedRevisionId: "rev-main",
    pinnedRevisions: { main: "rev-main", budget: "rev-budget" },
    pinnedRevisionNumber: 4,
    ...patch,
  });

test("a new link shows one tab, live, with downloads and comments off", () => {
  const draft = defaultLinkDraft("budget");
  assert.deepEqual(createInputOf(draft, DOC, null), {
    name: null,
    tabs: ["budget"],
    downloads: false,
    showComments: false,
    pinnedRevisionId: null,
  });
  assert.deepEqual(linkSummaryRows({ draft, link: null, versions: [], can: DOC, tabNameOf }), [
    { label: "Tabs shown", value: "Budget" },
    { label: "Content", value: "Live, including unpublished edits" },
    { label: "Downloads", value: "Off" },
    { label: "Comments", value: "Hidden" },
  ]);
});

test("each kind only offers the settings the server honors", () => {
  assert.deepEqual(DOC, { tabs: true, downloads: true, comments: true });
  assert.deepEqual(CANVAS, { tabs: false, downloads: false, comments: false });
  assert.deepEqual(linkCapabilitiesOf("deck"), { tabs: false, downloads: false, comments: false });
  assert.deepEqual(HTML, { tabs: false, downloads: false, comments: true });
  const draft = { ...defaultLinkDraft("budget"), downloads: true, comments: true };
  const input = createInputOf(draft, CANVAS, null);
  assert.deepEqual([input.tabs, input.downloads, input.showComments], [["main"], false, false]);
  const rows = linkSummaryRows({ draft, link: null, versions: [], can: CANVAS, tabNameOf });
  assert.deepEqual(rows, [{ label: "Content", value: "Live, latest version" }]);
});

test("pinning turns comments off and going back to live does not turn them on again", () => {
  const draft = { ...defaultLinkDraft("main"), comments: true };
  const pin = withContent(draft, { mode: "version", versionId: "rev-1" });
  assert.equal(pin.comments, false);
  assert.equal(withContent(pin, { mode: "live" }).comments, false);
  assert.equal(createInputOf({ ...pin, comments: true }, DOC, { main: "rev-1" }).showComments, false);
});

test("a pinned link that goes live hides the comments it had stored", () => {
  const stored = pinned({ showComments: true });
  const baseline = draftOfLink(stored, DOC);
  assert.equal(baseline.comments, false);
  const patch = patchOf(withContent(baseline, { mode: "live" }), baseline, stored, DOC, null);
  assert.deepEqual(patch, { showComments: false, pinnedRevisions: null });
});

test("renaming a pinned link never touches its pins", () => {
  const stored = pinned();
  const baseline = draftOfLink(stored, DOC);
  const draft = { ...baseline, name: "  Board " };
  assert.equal(snapshotFor(draft, baseline, true), null);
  assert.deepEqual(patchOf(draft, baseline, stored, DOC, null), { name: "Board" });
});

test("adding a tab to a pinned link pins only the added tab and keeps the others", () => {
  const stored = pinned();
  const baseline = draftOfLink(stored, DOC);
  const draft = { ...baseline, tabs: ["budget", "notes"] };
  assert.deepEqual(snapshotFor(draft, baseline, true), { tabs: ["notes"], versionId: null });
  assert.deepEqual(patchOf(draft, baseline, stored, DOC, { notes: "rev-notes" }), {
    tabs: ["budget", "notes"],
    pinnedRevisions: { budget: "rev-budget", notes: "rev-notes" },
  });
});

test("an older link without a tab list never sends one", () => {
  const stored = link({ tabs: null });
  const baseline = draftOfLink(stored, DOC);
  assert.deepEqual(baseline.tabs, ["main"]);
  assert.deepEqual(patchOf({ ...baseline, tabs: ["main", "budget"], downloads: true }, baseline, stored, DOC, null), {
    downloads: true,
  });
});

test("a draft is unchanged when it goes back to the saved settings", () => {
  const baseline = draftOfLink(pinned(), DOC);
  assert.equal(sameDraft({ ...baseline, tabs: ["budget", "main"], name: " " }, baseline), true);
  assert.equal(sameDraft({ ...baseline, content: { mode: "live" } }, baseline), false);
});

test("a stored link is compared with every value of a save whose answer was lost", () => {
  const stored = pinned({ name: "Board", downloads: true });
  assert.equal(linkMatchesPatch(stored, { name: "Board", downloads: true, tabs: ["budget", "main"] }), true);
  assert.equal(linkMatchesPatch(stored, { downloads: false }), false);
  assert.equal(linkMatchesPatch(stored, { pinnedRevisions: null }), false);
  assert.equal(linkMatchesPatch(stored, { pinnedRevisions: { main: "rev-main" } }), true);
  assert.equal(linkMatchesPatch(stored, { pinnedRevisions: { main: "rev-other" } }), false);
});

test("the access summary tells who can open the artifact", () => {
  assert.deepEqual(accessSummaryOf(0, 0), {
    icon: "lock",
    title: "Only you can open this",
    detail: "Invite someone, or create a link anyone can view.",
  });
  assert.equal(accessSummaryOf(1, 0).title, "You and 1 person can open this");
  assert.equal(accessSummaryOf(3, 0).title, "You and 3 people can open this");
  assert.deepEqual(accessSummaryOf(0, 1), {
    icon: "globe",
    title: "Anyone with the link can view",
    detail: "1 public link is on.",
  });
  assert.deepEqual(accessSummaryOf(2, 2), {
    icon: "globe",
    title: "Anyone with a link can view",
    detail: "2 public links are on. 2 people also have access.",
  });
});

test("a link is named after its tabs and says if it is live or pinned", () => {
  assert.equal(linkNameOf(pinned(), DOC, tabNameOf), "Overview, Budget");
  assert.equal(linkNameOf(pinned({ name: "Board" }), DOC, tabNameOf), "Board");
  assert.equal(linkNameOf(link(), CANVAS, tabNameOf), "Public link");
  assert.equal(linkDetailOf(pinned(), DOC), "Pinned, version 4 · 2 tabs");
  assert.equal(linkDetailOf(link(), DOC), "Live · 1 tab");
});

test("the preview shows the settings on screen, saved or not", () => {
  const src = (draft: ReturnType<typeof defaultLinkDraft>, row: PublicLinkRow | null, doc = true, can = DOC) =>
    new URL(previewSrcOf({ artifactId: "art 1", draft, link: row, can, doc }), "https://example.test");
  const live = src({ ...defaultLinkDraft("budget"), downloads: true, comments: true }, null);
  assert.equal(live.pathname, "/api/artifacts/art%201/delivery-preview");
  assert.deepEqual(Object.fromEntries(live.searchParams), { tabs: "budget", downloads: "1", showComments: "1" });

  const saved = draftOfLink(pinned(), DOC);
  assert.deepEqual(Object.fromEntries(src(saved, pinned()).searchParams), { linkId: "link-1" });
  assert.deepEqual(Object.fromEntries(src({ ...saved, tabs: ["main", "notes"] }, pinned()).searchParams), {
    linkId: "link-1",
    tabs: "main,notes",
  });

  assert.equal(src(defaultLinkDraft("main"), link({ showGeneration: false })).searchParams.get("showGeneration"), "0");

  const version = withContent(defaultLinkDraft("main"), { mode: "version", versionId: "v1" });
  assert.equal(src(version, null).searchParams.get("docVersion"), "v1");
  assert.equal(src(version, null, false, HTML).searchParams.get("revision"), "v1");
});

test("the preview sentence repeats the settings in words", () => {
  const draft = { ...defaultLinkDraft("main"), tabs: ["main", "budget"] };
  assert.equal(
    previewSentenceOf(draft, null, [], DOC),
    "This is what anyone with the link sees: 2 tabs, live with unpublished edits, downloads off.",
  );
  assert.equal(
    previewSentenceOf(draftOfLink(pinned(), HTML), pinned(), [], HTML),
    "This is what anyone with the link sees: pinned to version 4.",
  );
});

test("the preview says comments load on the public page only when comments are shown", () => {
  const draft = { ...defaultLinkDraft("main"), comments: true };
  assert.equal(
    previewSentenceOf(draft, null, [], DOC),
    "This is what anyone with the link sees: 1 tab, live with unpublished edits, downloads off, comments shown. Comments load on the public page, not in this preview.",
  );
  assert.equal(
    previewSentenceOf({ ...draft, comments: false }, null, [], DOC),
    "This is what anyone with the link sees: 1 tab, live with unpublished edits, downloads off.",
  );
  assert.equal(
    previewSentenceOf({ ...draft, content: { mode: "version", versionId: "rev-1" } }, null, [], DOC),
    "This is what anyone with the link sees: 1 tab, pinned to one version, downloads off.",
  );
  assert.equal(
    previewSentenceOf(draft, null, [], CANVAS),
    "This is what anyone with the link sees: the latest version.",
  );
});
