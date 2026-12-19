import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import {
  activeDocumentCollab,
  documentRestoreBlockedReason,
  documentRevisionNumberOf,
  editorRevisionMode,
  parseRevisionDocument,
  REVISION_NOT_FOUND_CODE,
  restoreExpectedRevisionOf,
  restoredDocumentState,
} from "../apps/dashboard/src/revisions/editor-revisions.ts";
import { getRevisionDocument, revisionDocumentPath } from "../apps/dashboard/src/revisions/revision-document-api.ts";

const SRC = "../apps/dashboard/src";
const ARTIFACT = "0b6f9d2c-1d3e-4c5a-8b7f-2a1c3d4e5f60";
const REVISION = "7c1f2b3d-4e5f-4a6b-9c8d-0e1f2a3b4c5d";
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const body = {
  artifactId: ARTIFACT,
  title: "Release notes",
  kind: "markdown",
  revisionId: REVISION,
  revisionNumber: 4,
  text: "# Release notes\n",
  readOnly: true,
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const stub = (status: number, payload: unknown, seen: string[] = []): void => {
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? "GET"} ${String(input)}`);
    return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
};

test("a revision document carries the version it shows and promises the editor nothing writable", () => {
  assert.deepEqual(parseRevisionDocument(body), {
    artifactId: ARTIFACT,
    title: "Release notes",
    kind: "markdown",
    revisionId: REVISION,
    revisionNumber: 4,
    text: "# Release notes\n",
  });
  assert.equal(parseRevisionDocument({ ...body, title: "" })?.title, "Untitled document");
  for (const field of ["artifactId", "revisionId", "revisionNumber", "kind", "text", "readOnly"] as const) {
    const broken: Record<string, unknown> = { ...body };
    delete broken[field];
    assert.equal(parseRevisionDocument(broken), null, `a revision without ${field} is not a revision`);
  }
  assert.equal(parseRevisionDocument({ ...body, readOnly: false }), null, "an editable revision is not read-only");
  assert.equal(parseRevisionDocument({ ...body, kind: "spreadsheet" }), null, "an unknown kind is not a document");
  assert.equal(parseRevisionDocument({ ...body, revisionNumber: 0 }), null, "revisions are numbered from one");
  assert.equal(parseRevisionDocument({ ...body, revisionNumber: 2.5 }), null);
  assert.equal(parseRevisionDocument({ ...body, revisionId: "" }), null);
  assert.equal(parseRevisionDocument(null), null);
  assert.equal(parseRevisionDocument([]), null);
});

test("reading a revision asks the document endpoint for that revision only", async () => {
  const seen: string[] = [];
  stub(200, body, seen);
  const result = await getRevisionDocument(ARTIFACT, REVISION);
  assert.equal(result.ok, true);
  assert.deepEqual(seen, [`GET /api/artifacts/${ARTIFACT}/document?revision=${REVISION}`]);
  assert.equal(revisionDocumentPath("a b", "c/d"), "/api/artifacts/a%20b/document?revision=c%2Fd");
});

test("a missing revision is a named refusal, not an empty document", async () => {
  stub(404, { error: REVISION_NOT_FOUND_CODE });
  const missing = await getRevisionDocument(ARTIFACT, REVISION);
  assert.equal(missing.ok, false);
  assert.equal(missing.ok === false && missing.code, "revision_not_found");

  stub(404, { error: "not_found" });
  const forbidden = await getRevisionDocument(ARTIFACT, REVISION);
  assert.equal(forbidden.ok, false);
  assert.equal(
    forbidden.ok === false && forbidden.code,
    "not_found",
    "no access is told apart from a missing revision",
  );

  stub(200, { ...body, readOnly: false });
  const unreadable = await getRevisionDocument(ARTIFACT, REVISION);
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.ok === false && unreadable.code, "unreadable_answer");
});

test("a pinned revision turns every write surface off and keeps reading on", () => {
  const pinned = editorRevisionMode({ kind: "markdown", canEdit: true, pinnedRevision: REVISION });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.readOnly, true, "an editor opening an old version types nowhere");
  assert.equal(pinned.autosave, false, "and nothing autosaves over the old text");
  assert.equal(pinned.collab, false, "and no live session is joined for a version that cannot change");

  const live = editorRevisionMode({ kind: "markdown", canEdit: true, pinnedRevision: null });
  assert.equal(live.readOnly, false);
  assert.equal(live.autosave, true);
  assert.equal(live.collab, true);

  const viewer = editorRevisionMode({ kind: "markdown", canEdit: false, pinnedRevision: null });
  assert.equal(viewer.readOnly, true, "a viewer never writes even on the current version");
});

test("the editor keeps one version list and opens it in the shared panel", () => {
  const page = read(`${SRC}/EditorPage.tsx`);
  assert.doesNotMatch(page, /RevisionChrome|RevisionBanner/);
  assert.doesNotMatch(page, /<select|<option/, "the editor grows no second revision picker or native options");
  assert.match(page, /import \{ VersionHistoryPanel \} from "@\/revisions\/version-history-panel\.tsx";/);
  assert.match(page, /<VersionHistoryPanel[\s\S]*?versions=\{history\.versions\}/);
  assert.match(page, /status=\{history\.status\}/);
  assert.match(page, /controls=\{controls\}/);
  assert.match(page, /viewingId=\{pinnedRevision\}/);
  assert.match(
    page,
    /note=\{\s*multipleTabs && pinnedRevision !== null\s*\? "A version holds the whole document, so its tabs are not shown\."\s*: null\s*\}/,
    "a version that covers every tab says so instead of guessing one",
  );
  assert.match(page, /restoringId=\{restoringId\}/);
  assert.match(page, /notice=\{restoreNotice \|\| null\}/);
  assert.equal(page.includes("Restoring creates a new version"), false, "the old paragraph is gone");
  assert.match(
    page,
    /pinnedRevision === null \? \(\n\s+<DocumentTabSwitcher/,
    "a pinned version hides the tab switcher",
  );
  assert.match(
    page,
    /if \(collab !== null \|\| !editor \|\| pinnedRevision !== null \|\| initial\.revisionId === null\) return;/,
    "no refresh while pinned or before an unpublished tab has a revision",
  );
  assert.match(page, /queryKeys\.artifact\.revisionDocument\(artifactId, pinnedRevision\)/);
  assert.match(page, /getRevisionDocument\(artifactId, pinnedRevision\)/);
  assert.match(
    page,
    /<AccessFailureScreen\s+code=\{failure\.code\}\s+version=\{pinnedRevision !== null\}/,
    "an unknown revision opens the shared version screen",
  );
  assert.doesNotMatch(page, /UNKNOWN_REVISION_NOTICE/, "the old inline notice is retired from the editor");
});

test("restoring a pinned version keeps the tab it was pinned over and returns to current", () => {
  const page = read(`${SRC}/EditorPage.tsx`);
  const finish = page.slice(page.indexOf("const finishRestore = async"), page.indexOf("const restore = async"));
  const restore = page.slice(page.indexOf("const restore = async"), page.indexOf("const hideSelectionMenu"));
  assert.match(
    restore,
    /Restore version \$\{version\.number\} as a new version\?/,
    "the confirmation names the version",
  );
  assert.match(
    restore,
    /Everyone editing this document sees it immediately/,
    "the collaborative path keeps its warning",
  );
  assert.match(restore, /This discards your unsaved local edits/, "the dirty draft path keeps its warning");
  assert.equal(
    (restore.match(/expectedRevisionId: restoreExpectedRevisionOf\(\{/g) ?? []).length,
    3,
    "all three restore paths choose the expected revision through the pure rule",
  );
  const plainConfirm = restore.slice(
    restore.indexOf("if (controller === null)"),
    restore.indexOf("if (\n      !window.confirm("),
  );
  assert.match(
    plainConfirm,
    /window\.confirm\(`Restore version \$\{version\.number\} as a new version\?`\)/,
    "the sessionless old view confirms without the collaborative warning",
  );
  assert.match(restore, /tabId,/);
  assert.match(
    restore,
    /restoreErrorMessage\(restored\.code, "document"\)|restoreErrorMessage\(result\.code, "document"\)/,
  );
  assert.match(finish, /toast\.toast\(`Version \$\{version\.number\} restored as v\$\{/);
  assert.match(restore, /refreshDocument\(\);/);
  assert.match(finish, /onOpenRevision\(null\)/);
});

test("a pinned version restores against the current revision and never reuses a closed collab session", () => {
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: true,
      collaborative: false,
      hasLocalSession: false,
      currentRevisionId: "current-id",
      knownRevisionId: "old-id",
    }),
    "current-id",
    "viewing an old version always sends the current one",
  );
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: true,
      collaborative: true,
      hasLocalSession: true,
      currentRevisionId: "current-id",
      knownRevisionId: "old-id",
    }),
    "current-id",
    "a stale collaborative state still names the current revision while pinned",
  );
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: true,
      collaborative: false,
      hasLocalSession: false,
      currentRevisionId: null,
      knownRevisionId: "old-id",
    }),
    "old-id",
    "without a current revision the known one is the only guard left",
  );
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: false,
      collaborative: true,
      hasLocalSession: true,
      currentRevisionId: "detail-id",
      knownRevisionId: "live-id",
    }),
    "live-id",
  );
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: false,
      collaborative: false,
      hasLocalSession: true,
      currentRevisionId: "detail-id",
      knownRevisionId: "live-id",
    }),
    "live-id",
  );
  assert.equal(
    restoreExpectedRevisionOf({
      pinned: false,
      collaborative: false,
      hasLocalSession: false,
      currentRevisionId: "detail-id",
      knownRevisionId: null,
    }),
    "detail-id",
  );
  const collab = { tabId: "main", outcome: "ok" };
  assert.equal(activeDocumentCollab({ collaborative: true, collab, tabId: "main" }), collab);
  assert.equal(activeDocumentCollab({ collaborative: false, collab, tabId: "main" }), null);
  assert.equal(activeDocumentCollab({ collaborative: true, collab, tabId: "notes" }), null);
  assert.equal(activeDocumentCollab({ collaborative: true, collab: null, tabId: "main" }), null);
  assert.equal(documentRestoreBlockedReason({ busy: true, reloadRequired: true }), "One moment");
  assert.equal(documentRestoreBlockedReason({ busy: false, reloadRequired: true }), "Reload the page first");
  assert.equal(documentRestoreBlockedReason({ busy: false, reloadRequired: false }), null);
  const page = read(`${SRC}/EditorPage.tsx`);
  assert.match(
    page,
    /const liveCollab = activeDocumentCollab\(\{ collaborative: mode\.collab, collab, tabId \}\);/,
    "the view only receives a collab session for a live, matching tab",
  );
  assert.match(
    page,
    /collab=\{liveCollab !== null && liveCollab\.outcome\.ok \? liveCollab\.outcome\.session : null\}/,
  );
  assert.match(
    page,
    /fallback=\{liveCollab !== null && !liveCollab\.outcome\.ok \? liveCollab\.outcome\.fallback : null\}/,
  );
  assert.match(
    page,
    /restoreBlockedReason=\{documentRestoreBlockedReason\(\{\s*busy,\s*reloadRequired: state\.code === "reload_required",\s*\}\)\}/,
  );
});

test("after a restore the new version is current for the bar, the panel and the next expected revision", () => {
  const restored = { revisionId: "rev-3", revisionNumber: 3 };
  const state = restoredDocumentState(
    { revisionId: "rev-2", revisionNumber: 2, text: "typed", dirty: true, status: "unsaved" },
    restored,
  );
  assert.deepEqual(state, {
    revisionId: "rev-3",
    revisionNumber: 3,
    text: "typed",
    dirty: true,
    status: "unsaved",
  });
  assert.equal(
    documentRevisionNumberOf({ pinned: false, initial: 2, reported: 2, current: 3 }),
    3,
    "the live bar counts the refreshed detail revision over a stale report",
  );
  assert.equal(
    documentRevisionNumberOf({ pinned: false, initial: 2, reported: 4, current: 3 }),
    4,
    "a save report still wins when it is newer",
  );
  assert.equal(
    documentRevisionNumberOf({ pinned: true, initial: 1, reported: 1, current: 3 }),
    1,
    "viewing an old version keeps showing that version",
  );
  const refreshedDetailRevisionId = restored.revisionId;
  assert.equal(refreshedDetailRevisionId ?? state.revisionId, "rev-3", "the panel's current card follows detail");
  for (const collaborative of [true, false]) {
    assert.equal(
      restoreExpectedRevisionOf({
        pinned: false,
        collaborative,
        hasLocalSession: true,
        currentRevisionId: refreshedDetailRevisionId,
        knownRevisionId: state.revisionId,
      }),
      "rev-3",
      "the next restore sends the restored revision",
    );
  }
  const page = read(`${SRC}/EditorPage.tsx`);
  const finish = page.slice(page.indexOf("const finishRestore = async"), page.indexOf("const restore = async"));
  assert.match(
    finish,
    /await client\.invalidateQueries\(\{ queryKey: queryKeys\.artifact\.byId\(initial\.artifactId\) \}\);/,
  );
  assert.match(
    finish,
    /await client\.refetchQueries\(\{\s*queryKey: queryKeys\.artifact\.document\(initial\.artifactId, tabId\),\s*exact: true,\s*\}\);/,
    "the inactive current document query is refreshed before leaving the old view",
  );
  assert.ok(finish.indexOf("invalidateQueries") < finish.indexOf("toast.toast"));
  assert.ok(finish.indexOf("refetchQueries") < finish.indexOf("toast.toast"));
  assert.ok(finish.indexOf("toast.toast") < finish.indexOf("onOpenRevision(null)"));
  const restore = page.slice(page.indexOf("const restore = async"), page.indexOf("const hideSelectionMenu"));
  assert.equal((restore.match(/await finishRestore\(/g) ?? []).length, 3, "the three paths share one ending");
  assert.match(page, /const opening = initialRef\.current;[\s\S]*new Autosave\(\s*opening/);
  assert.match(page, /\}, \[canEdit, collab, editor, initialRef, tabId, refreshDocument\]\);/);
});

test("a pinned version keeps its comments answerable but offers no new comment", () => {
  const page = read(`${SRC}/EditorPage.tsx`);
  const comments = read(`${SRC}/components/comments/markdown-comments.tsx`);
  const listed = read(`${SRC}/components/comments/use-artifact-comments.ts`);
  const panel = read(`${SRC}/components/comments/comments-panel.tsx`);
  const card = read(`${SRC}/components/comments/comment-card.tsx`);
  assert.match(page, /const readOnly = !canEdit \|\| editRefused;/);
  assert.match(
    page,
    /const canCreateComment = controls\.comment\.kind === "enabled";/,
    "new comments follow the control table",
  );
  assert.match(page, /commentLocked: editRefused[,\n]/, "a pinned version keeps the threads readable and answerable");
  assert.match(page, /commentLocked=\{editRefused\}/);
  assert.match(page, /canCreate=\{canCreateComment\}/, "the old version blocks starting a new comment");
  assert.match(listed, /canComment: list\.canComment && !commentLocked/, "the lock wins over the server's permission");
  assert.match(
    comments,
    /if \(!canCreate \|\| list\.canComment === false\) setDraft\(null\)/,
    "no draft survives the blocked creation",
  );
  assert.match(panel, /const canDelete = canComment && onDelete !== undefined;/);
  assert.match(panel, /canReply=\{canComment\}/, "a reader gets no reply field");
  assert.match(card, /const replyAllowed = active && canReply && !resolved && onSubmitReply !== undefined;/);
  assert.match(card, /active && thread\.canDelete && onDeleteThread \?/, "delete shows only on the active card");
  assert.match(card, /active && reply\.canDelete && onDeleteReply \?/, "reply delete shows only on the active card");
});
