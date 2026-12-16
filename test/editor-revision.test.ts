import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import {
  editorRevisionMode,
  parseRevisionDocument,
  REVISION_NOT_FOUND_CODE,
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
  assert.equal(pinned.restore, true, "but an editor can still restore the version it is reading");
  assert.equal(pinned.autosave, false, "and nothing autosaves over the old text");
  assert.equal(pinned.collab, false, "and no live session is joined for a version that cannot change");
  assert.equal(pinned.comments, "read-only");

  const live = editorRevisionMode({ kind: "markdown", canEdit: true, pinnedRevision: null });
  assert.equal(live.readOnly, false);
  assert.equal(live.autosave, true);
  assert.equal(live.collab, true);
  assert.equal(live.comments, "editable");

  const viewer = editorRevisionMode({ kind: "markdown", canEdit: false, pinnedRevision: null });
  assert.equal(viewer.readOnly, true, "a viewer never writes even on the current version");
  assert.equal(viewer.comments, "read-only");
  assert.equal(viewer.restore, false);
  assert.equal(
    editorRevisionMode({ kind: "markdown", canEdit: false, pinnedRevision: REVISION }).restore,
    false,
    "a reader never restores",
  );
  assert.equal(live.restore, false, "nothing to restore on the current version");
});

test("only the kinds the server can compare offer a comparison of two revisions", () => {
  assert.equal(editorRevisionMode({ kind: "markdown", canEdit: true, pinnedRevision: null }).compare, false);
  assert.equal(editorRevisionMode({ kind: "html", canEdit: true, pinnedRevision: null }).compare, false);
  assert.equal(editorRevisionMode({ kind: "canvas", canEdit: true, pinnedRevision: null }).compare, true);
  assert.equal(editorRevisionMode({ kind: "deck", canEdit: true, pinnedRevision: null }).compare, true);
});

test("the editor keeps one version list, links each version and never refetches over an old one", () => {
  const page = read(`${SRC}/EditorPage.tsx`);
  const chrome = read(`${SRC}/revisions/RevisionChrome.tsx`);
  const banner = read(`${SRC}/revisions/RevisionBanner.tsx`);
  assert.doesNotMatch(page, /RevisionChrome/, "the chrome's own list never duplicates version history in the editor");
  assert.doesNotMatch(page, /<select/, "the editor grows no second revision picker");
  assert.match(page, /import \{ RevisionBanner \} from "@\/revisions\/RevisionBanner\.tsx";/);
  assert.match(
    page,
    /<RevisionBanner\n\s+label=\{viewingRevisionLabel\(pinned\.revisionNumber\)\}/,
    "a pinned version is named by the banner alone",
  );
  assert.match(
    page,
    /\{revision\.id === pinnedRevision \? null : \(\n\s+<TextLink className="mt-2" onClick=\{\(\) => onOpenRevision\(revision\.id\)\}>\n\s+\{`View version \$\{revision\.revisionNumber\}`\}/,
    "the one history panel opens a version, and never re-opens the pinned one",
  );
  assert.match(
    page,
    /detail=\{multipleTabs \? "A version holds the whole document, so its tabs are not shown\." : null\}/,
    "a version that covers every tab says so instead of guessing one",
  );
  assert.match(
    page,
    /\{pinnedRevision === null \? \(\n\s+<DocumentTabSwitcher/,
    "a pinned version hides the tab switcher it cannot serve",
  );
  assert.match(chrome, /<RevisionBanner/, "canvas, deck and view keep the shared banner");
  assert.match(banner, /Back to current/);
  assert.match(
    page,
    /if \(collab !== null \|\| !editor \|\| pinnedRevision !== null \|\| initial\.revisionId === null\) return;/,
    "no refresh while pinned or before an unpublished tab has a revision",
  );
  assert.match(page, /queryKeys\.artifact\.revisionDocument\(artifactId, pinnedRevision\)/);
  assert.match(page, /getRevisionDocument\(artifactId, pinnedRevision\)/);
  assert.match(page, /UNKNOWN_REVISION_NOTICE/, "an unknown revision is named instead of shown empty");
  assert.match(page, /result\.code === REVISION_NOT_FOUND_CODE/);
});

test("restoring a pinned version keeps the tab it was pinned over and returns to current", () => {
  const page = read(`${SRC}/EditorPage.tsx`);
  const restore = page.slice(page.indexOf("const restore = async"), page.indexOf("const hideSelectionMenu"));
  assert.match(
    page,
    /restore=\{\n\s+restoreRevisionAllowed\(\{ canEdit: canRestore, viewingId: pinned\.id, currentId: currentRevisionId \}\)\n\s+\? \{ onRestore: \(\) => void restore\(pinned\), restoring: restoringPinned \}/,
    "the banner restores through the editor's own path",
  );
  assert.match(
    restore,
    /const restored = await restoreRevision\(\n\s+initial\.artifactId,\n\s+revision\.id,\n\s+currentRevisionId \?\? knownRevisionId,\n\s+tabId,\n\s+\);/,
    "a pinned restore names the tab it was pinned over",
  );
  assert.match(restore, /setPinnedNotice\(restoreRefusal\(restored\.code\)\)/, "a refusal is named");
  assert.match(
    restore,
    /refreshDocument\(\);\n\s+onOpenRevision\(null\);\n\s+return;/,
    "a restored version leaves the reader on current",
  );
  assert.match(page, /code === "restore_pending_changes"/, "unpublished edits keep their own refusal");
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
    /canCreateComment=\{controls\.comment\.kind === "enabled"\}/,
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
