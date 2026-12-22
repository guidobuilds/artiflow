import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { BRIDGE_CHANNEL, BRIDGE_VERSION, createMessageBudget } from "../packages/domain/src/bridge/html-bridge.ts";
import { htmlFrameProps, parseHtmlDocument } from "../apps/dashboard/src/html/html-document-api.ts";
import { acceptFrameMessage } from "../apps/dashboard/src/html/html-frame-bridge.ts";
import { htmlFollowStamp, htmlRefreshDecision } from "../apps/dashboard/src/html/html-refresh.ts";
import { viewHandoffOf } from "../apps/dashboard/src/html/html-surface.ts";
import { openSurfaceHref, openSurfaceOf, ownArtifactOpenHref } from "../apps/dashboard/src/lib/library-access.ts";
import { parseViewSearch, viewSearch } from "../apps/dashboard/src/lib/route-search.ts";
import { renameMessage, renameNotice, renameState } from "../apps/dashboard/src/lib/artifact-api.ts";

const PAGE = "c2f7a1b9-8e3d-4a6f-b4c1-7d0e2f9a3b58";
const root = new URL("..", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const pageFiles = [
  "HtmlViewPage.tsx",
  "html-notice.tsx",
  "html-refresh.ts",
  "use-page-conflict.ts",
  "use-page-document.ts",
  "use-page-draft.ts",
  "use-page-keys.ts",
  "use-page-shortcuts.ts",
  "use-page-zoom.ts",
]
  .map((name) => read(`../apps/dashboard/src/html/${name}`))
  .join("\n");

const served = '<!doctype html><p>Kept exactly</p><script nonce="abc">bridge()</script>';

test("the page frame sandboxes scripts only and renders the served document unchanged", () => {
  const props = htmlFrameProps(served);
  assert.equal(props.sandbox, "allow-scripts");
  assert.equal(props.sandbox.includes("allow-same-origin"), false);
  assert.equal(props.referrerPolicy, "no-referrer");
  assert.equal(props.srcDoc, served);
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  assert.match(page, /sandbox=\{frameProps\.sandbox\}/);
  assert.match(page, /referrerPolicy=\{frameProps\.referrerPolicy\}/);
  assert.match(page, /srcDoc=\{frameProps\.srcDoc\}/);
  assert.equal(pageFiles.includes("allow-same-origin"), false);
  assert.equal(pageFiles.includes("srcDoc={value.html"), false, "the page does not rewrite the served document");
});

test("the dashboard never grants an artifact frame a real origin", () => {
  const dashboard = fileURLToPath(new URL("../apps/dashboard/src", import.meta.url));
  const files = walk(dashboard);
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("allow-same-origin"), false, file);
  }
});

test("a frame message with the wrong nonce or from another source is dropped", () => {
  const frame = { name: "frame" };
  const other = { name: "other" };
  const ready = { channel: BRIDGE_CHANNEL, version: BRIDGE_VERSION, nonce: "nonce-1", type: "ready" };
  const input = { nonce: "nonce-1", frame, budget: createMessageBudget() };
  assert.equal(acceptFrameMessage({ data: ready, source: frame }, input)?.type, "ready");
  assert.equal(acceptFrameMessage({ data: { ...ready, nonce: "other" }, source: frame }, input), null);
  assert.equal(acceptFrameMessage({ data: ready, source: other }, input), null);
  const page = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  const bridge = read("../apps/dashboard/src/html/html-frame-bridge.ts");
  assert.match(page, /acceptFrameMessage\(event,/);
  assert.match(bridge, /source: event\.source/);
  assert.match(page, /encodeFrameCommand/);
  assert.match(bridge, /commandCarriesCommentText\(command\)/);
});

test("view search keeps a revision pin and still reads the legacy focus view without writing it", () => {
  assert.deepEqual(parseViewSearch({ revision: "rev-1", view: "focus" }), { revision: "rev-1", view: "focus" });
  assert.deepEqual(parseViewSearch({ revision: "  rev-2  ", view: "play" }), { revision: "rev-2" });
  assert.deepEqual(parseViewSearch({ revision: "   ", view: "focus" }), { view: "focus" });
  assert.deepEqual(parseViewSearch({ revision: 4, view: 1 }), {});
  const written = viewSearch({ revision: "rev-1" });
  assert.deepEqual(written, { revision: "rev-1" });
  assert.equal("view" in written, false, "nothing writes the legacy focus view");
  assert.deepEqual(viewSearch({ revision: null }), {});
});

test("a page opens at /view and another kind leaves that route for its own surface", () => {
  assert.equal(openSurfaceOf("html"), "view");
  assert.equal(openSurfaceHref("html", PAGE), `/view/${PAGE}`);
  assert.equal(ownArtifactOpenHref("html", PAGE), `/view/${PAGE}`);
  assert.equal(viewHandoffOf("html", "rev-1"), null);
  assert.equal(viewHandoffOf("canvas", "rev-1")?.to, "/canvas/$artifactId");
  assert.equal(viewHandoffOf("deck", null)?.to, "/deck/$artifactId");
  assert.equal(viewHandoffOf("doc", "rev-1")?.to, "/edit/$artifactId");
  assert.deepEqual(viewHandoffOf("canvas", "rev-1")?.search, { revision: "rev-1" });
});

test("a live page reloads on a new revision, waits while a draft has text, and a pin never reloads", () => {
  const seen = { revisionNumber: 2, sha256: "aaa" };
  const next = { revisionNumber: 3, sha256: "bbb" };
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next, draftHasText: false }), "reload");
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next, draftHasText: true }), "defer");
  assert.equal(htmlRefreshDecision({ pinned: true, seen, next, draftHasText: false }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: true, seen, next, draftHasText: true }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: false, seen, next: seen, draftHasText: false }), "stay");
  assert.equal(htmlRefreshDecision({ pinned: false, seen: null, next, draftHasText: false }), "stay");
  assert.equal(htmlFollowStamp({ pinned: false, seen, next, draftHasText: true, followed: "held" }), "held");
  assert.equal(htmlFollowStamp({ pinned: false, seen, next, draftHasText: false, followed: "held" }), "3:bbb");
  assert.equal(htmlFollowStamp({ pinned: true, seen, next, draftHasText: false, followed: "held" }), "held");
  const document = parseHtmlDocument({
    revisionId: "rev",
    revisionNumber: 2,
    sha256: "aaa",
    nonce: "nonce",
    html: served,
    canComment: true,
  });
  assert.equal(document?.html, served);
  assert.equal(parseHtmlDocument({ ...document, html: 1 }), null);
});

test("a rename refuses nothing new, a blank title or one past the cap, and says which", () => {
  assert.equal(renameState("Pricing", "Pricing"), "unchanged", "the prefilled title is not a change");
  assert.equal(renameState("Pricing", "  Pricing  "), "unchanged", "nor is the same title with whitespace");
  assert.equal(renameState("Pricing", "Pricing v2"), "ready", "a different title can be saved");
  assert.equal(renameState(null, "First title"), "ready", "an untitled artifact can be given one");
  for (const blank of ["", "   ", "\n\t "]) assert.equal(renameState("Pricing", blank), "empty");
  assert.equal(renameState(null, ""), "empty", "an untitled artifact cannot be saved empty");
  assert.equal(renameState("Pricing", "x".repeat(200)), "ready", "200 characters is inside the cap");
  assert.equal(renameState("Pricing", "x".repeat(201)), "too_long");
  assert.equal(renameState("Pricing", `  ${"x".repeat(201)}  `), "too_long", "the cap counts the trimmed value");
  assert.equal(renameState("Pricing", "\u200b"), "ready", "a zero-width space is a title, not a blank one");
  assert.equal(renameNotice("ready"), null);
  assert.equal(renameNotice("empty"), "Enter a title to save.");
  assert.match(String(renameNotice("too_long")), /200 characters/, "the cap is stated as a count");
});

test("the page renames through one metadata patch and its refusals tell the reader what to do", () => {
  const api = read("../apps/dashboard/src/lib/artifact-api.ts");
  assert.match(
    api,
    /manageRequest\(\s*`\/api\/artifacts\/\$\{encodeURIComponent\(artifactId\)\}\/metadata`,\s*"PATCH",/,
    "one PATCH to the metadata endpoint",
  );
  assert.equal((api.match(/"PATCH"/g) ?? []).length, 1, "and no second write route");
  assert.equal(renameMessage("title_required"), "Enter a title to save.");
  assert.match(String(renameMessage("title_too_long")), /too long/);
  const missing = String(renameMessage("not_found"));
  assert.match(missing, /not yours/, "a refusal covers an artifact that is not the reader's");
  assert.match(missing, /no longer available/, "and one that was deleted, in the same words");
  assert.equal(
    /deleted|removed|does not exist|never existed/i.test(missing),
    false,
    "it never tells the caller which of the two it hit",
  );
  assert.equal(renameMessage("network"), undefined, "a transport failure keeps the client's own message");
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  const bar = read("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  assert.match(page, /onRenamed=\{setTitleOverride\}/, "the page delegates rename to the shared bar");
  assert.match(
    bar,
    /import \{ ArtifactRenameDialog \} from "@\/components\/chrome\/artifact-rename-dialog\.tsx";/,
    "the shared bar renders the shared rename dialog",
  );
  assert.equal(pageFiles.includes("<ArtifactRenameDialog"), false, "the page keeps no dialog of its own");
  const dialog = read("../apps/dashboard/src/components/chrome/artifact-rename-dialog.tsx");
  assert.match(
    dialog,
    /import \{ renameArtifact, renameNotice, renameState \} from "@\/lib\/artifact-api\.ts";/,
    "the shared dialog imports the one copy of the rules",
  );
  assert.equal(/200/.test(pageFiles), false, "and keeps no cap of its own");
});

test("Share leaves the menu and lives on the shared bar", () => {
  const bar = read("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  const menu = read("../apps/dashboard/src/components/chrome/artifact-menu.tsx");
  assert.match(bar, /controls\.share\.kind === "absent"/, "the Share button is gated by the control table");
  assert.match(
    bar,
    /<ShareWindow[\s\S]*?artifactId=\{artifactId\}[\s\S]*?kind=\{kind\}/,
    "Share opens the shared share window",
  );
  assert.equal(menu.includes("Share"), false, "Share no longer lives in the menu");
  assert.equal(pageFiles.includes("ShareModal"), false, "the page keeps no modal copy");
  assert.equal(
    /className="artifact-action-button"[^\n]*\n\s*Share\n/.test(pageFiles),
    false,
    "no loose Share button sits in the viewer header",
  );
});

const topBarOf = (page: string): string => {
  const start = page.indexOf("<ArtifactTopBar");
  assert.notEqual(start, -1, "the viewer renders the shared artifact top bar");
  const end = page.indexOf("\n  );", start);
  assert.ok(end > start, "the top bar closes over its props");
  return page.slice(start, end);
};

test("the viewer renders the shared artifact top bar with the editor title and page actions", () => {
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  assert.match(page, /import \{ ArtifactTopBar \} from "@\/components\/chrome\/artifact-top-bar\.tsx";/);
  const bar = topBarOf(page);
  assert.match(bar, /kind="html"/);
  assert.match(bar, /titleId="editor-title"/, "the page title id comes from the shared bar");
  assert.match(bar, /titleId="editor-title"/, "the page title id comes from the shared bar");
  assert.match(page, /labelledBy="editor-title"/, "the frame labels itself with the bar title");
  assert.match(page, /<VersionHistoryPanel/, "the page draws the shared history panel");
  assert.equal(pageFiles.includes("RevisionChrome"), false, "the old revision strip is gone");
  assert.equal(pageFiles.includes("editor-topbar"), false, "no hand-written top bar remains");
  assert.equal(pageFiles.includes("html-view-doc"), false, "the old title trigger class is gone");
});

test("the viewer uses the shared role-driven menu and version action", () => {
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  const bar = topBarOf(page);
  const menu = read("../apps/dashboard/src/components/chrome/artifact-menu.tsx");
  assert.match(bar, /controls=\{controls\}/, "the shared menu reads the control table");
  assert.match(page, /artifactControlsOf\(\{/, "the viewer derives the controls from its role");
  assert.match(page, /access: role,/);
  assert.match(page, /artifact: "html"/);
  assert.match(page, /canDelete=\{embed \? false : capabilities\?\.delete === true\}/);
  assert.match(bar, /number: value\.revisionNumber > 0 \? value\.revisionNumber : null/);
  assert.match(bar, /old: revision !== null/);
  assert.match(menu, /controls\.rename/, "Rename follows the control table");
  assert.match(menu, /canDelete && remove\.kind !== "absent"/, "Delete is gated by the capability");
  assert.match(menu, /controls\.reload/);
  assert.match(menu, /controls\.shortcuts/);
});

test("the viewer header has no loose Share control", () => {
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  assert.equal(pageFiles.includes("canvas-present-button"), false, "both present buttons are gone");
  assert.equal((pageFiles.match(/Share…/g) ?? []).length, 0, "the menu no longer says Share");
  assert.equal((pageFiles.match(/label="Share/g) ?? []).length, 0, "no Share icon action");
  assert.equal((pageFiles.match(/>Share</g) ?? []).length, 0, "no Share button text");
  assert.equal(topBarOf(page).includes("artifact-action-button"), false);
});

test("the viewer header keeps comment mode and reads the shared panel preference", () => {
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  const hook = read("../apps/dashboard/src/components/chrome/use-artifact-panel.ts");
  assert.match(page, /useArtifactPanel\(\{ commentStorage: commentStorage\.current \}\)/);
  assert.match(
    hook,
    /readCommentsVisible\(commentStorage, false\)/,
    "the viewer reads the preference with a closed fallback",
  );
});

test("the old focus exit is gone from the page viewer", () => {
  const styles = read("../apps/dashboard/src/styles/globals.css");
  assert.equal(pageFiles.includes("Exit focus"), false, "the old focus exit is gone");
  assert.equal(pageFiles.includes("html-view-exit"), false, "the old exit button is gone");
  assert.equal(pageFiles.includes("focusKeyOf"), false, "the old focus key reader is gone");
  assert.equal(styles.includes(".html-view-exit"), false, "the old exit style is gone");
});

test("the html viewer reads and writes threads in a popover over the page stage", () => {
  const frame = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  const styles = read("../apps/dashboard/src/styles/globals.css");
  assert.match(frame, /<CommentThreadCard/);
  assert.match(frame, /<HtmlCommentPopover/);
  assert.match(frame, /className="html-comment-popover"/);
  assert.doesNotMatch(frame, /emptyHint=/, "the empty margin says nothing");
  assert.match(styles, /\.html-view-stage \{[^}]*position: relative;/);
  assert.match(styles, /\.html-comment-popover \{[^}]*position: absolute;/);
});

test("the page draws the shared comments panel and the new comment box beside its pin", () => {
  const page = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  const frame = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  const styles = read("../apps/dashboard/src/styles/globals.css");
  assert.match(page, /<ArtifactFrame\b/);
  assert.match(page, /<CommentsPanel\b/);
  assert.match(page, /<PageDraftBox\b/);
  assert.match(read("../apps/dashboard/src/html/page-draft-box.tsx"), /<CommentField\b/);
  assert.match(page, /<CommentPopover\b/);
  assert.match(page, /className="comment-new-box comment-new-box-page"/);
  assert.equal((pageFiles.match(/<CommentPopover\b/g) ?? []).length, 1, "one shared draft box");
  assert.match(page, /useHtmlFrameComments\(/);
  assert.equal(pageFiles.includes("function PageCommentBox"), false, "the page shares the one placement component");
  assert.match(frame, /<CommentPopover\b/, "the public viewer uses the same placement component");
  assert.match(frame, /className="html-comment-popover"/, "the public class is passed as a prop");
  const popover = read("../apps/dashboard/src/components/comments/comment-popover.tsx");
  assert.match(popover, /visibility: position\.hidden \? "hidden" : undefined/);
  assert.match(popover, /querySelector<HTMLElement>\("textarea, input"\)/);
  assert.match(popover, /field\.focus\(\)/);
  assert.match(styles, /\.comment-new-box \{[^}]*width: 270px;/);
  assert.equal(styles.includes(".html-view .html-frame-comments"), false, "the old page rail column is gone");
  assert.match(
    frame,
    /className="html-frame-comments"/,
    "the public viewer keeps its own drawing over the shared logic",
  );
});

test("the framed viewer pins only the threads it shows", () => {
  const frame = read("../apps/dashboard/src/html/html-frame-comments.tsx");
  assert.match(frame, /openPins\(bridgePins\(rows\), rows, showResolved\)/);
  assert.match(frame, /\[showResolved, visible\]/);
  assert.match(
    frame,
    /const pins = useCallback\(\(\) => \{\s*const saved = pinsFor\(threads\);/,
    "the pins are derived from the query the page was given, never from a copy of it",
  );
  assert.doesNotMatch(frame, /useState<readonly HtmlFrameThread\[\]>/, "no state mirrors the thread query");
  assert.match(frame, /shown\.find\(\(thread\) => thread\.id === activeId/);
});

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
  }
  return files;
}

void root;

test("the four surfaces render viewer chrome under embed and normal routes keep their own bar", () => {
  const bar = read("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  assert.match(bar, /embed\?: boolean;/, "the bar gains an embed prop");
  assert.match(bar, /embed = false,/, "embed is off by default, so normal routes keep their chrome");
  assert.match(
    bar,
    /import \{[^}]*\breaderStatus\b[^}]*\} from "@\/lib\/artifact-status.ts";/,
    "embed reuses the reader status instead of a second copy",
  );
  assert.match(bar, /const barStatus = embed \? readerStatus\(\) : status;/, "and only under embed");
  assert.doesNotMatch(bar, /EMBED_STATUS/, "the bar keeps no duplicate of the reader status to drift");
  assert.match(
    read("../apps/dashboard/src/lib/artifact-status.ts"),
    /export const readerStatus = \(\): ArtifactStatus => \(\{[\s\S]*?title: "You can view"/,
    "artifact-status exports the reader status embed forces",
  );
  assert.match(bar, /embed \? \(\s*<TopBarWordmark \/>/, "embed swaps Back to library for the wordmark");
  assert.match(bar, /function TopBarWordmark\(\)[\s\S]*?artiflow/, "the wordmark reads artiflow");
  assert.match(
    bar,
    /function TopBarOpenInArtiflow[\s\S]*?href=\{`\/artifact\/\$\{encodeURIComponent\(artifactId\)\}`\}/,
    "Open in Artiflow links at the artifact",
  );
  assert.match(bar, /aria-label="Open in Artiflow"/, "the link carries its accessible name");
  assert.match(bar, /controls\.people\.kind === "absent" \|\| embed/, "embed hides the people avatars");
  assert.match(
    bar,
    /embed \? \(\s*<TopBarOpenInArtiflow artifactId=\{artifactId\} \/>/,
    "embed swaps Share for the link",
  );
  assert.match(bar, /embed \? undefined : extraMenu/, "embed hides the canvas app-only menu item");
  assert.match(
    bar,
    /controls\.back\.kind === "absent" \? null : \(\s*<TopBarBack/,
    "without embed Back to library stays",
  );

  const html = read("../apps/dashboard/src/html/HtmlViewPage.tsx");
  assert.match(html, /const role = embed \|\| detailValue === null \? "reader" : artifactRoleOf\(detailValue\);/);
  assert.match(html, /const canComment = embed \? false : pageCanComment;/);
  assert.match(html, /embed=\{embed\}/);
  assert.match(html, /viewSearch\(\{ revision: next, embed: embed \? "1" : null \}\)/);

  const editor = read("../apps/dashboard/src/doc/EditorPage.tsx");
  assert.match(editor, /const canEdit = embed \? false : detail\?\.canEdit === true;/);
  assert.match(
    editor,
    /const role: ArtifactAccess = embed \|\| detail === null \? "reader" : artifactRoleOf\(detail\);/,
  );
  assert.match(editor, /embed=\{embed\}/);
  assert.match(editor, /<DocEditorPage/);

  const deck = read("../apps/dashboard/src/deck/DeckPage.tsx");
  assert.match(deck, /const role = embed \? "reader" : artifactRoleOf\(detailValue\);/);
  assert.match(deck, /const canDelete = embed \? false : detailValue\.capabilities\?\.delete === true;/);
  assert.match(deck, /embed=\{embed\}/);

  const canvas = read("../apps/dashboard/src/canvas/CanvasEditorPage.tsx");
  assert.match(
    canvas,
    /const shownOpening = embed \? embeddedOpening\(opening, published\.data\) : opening;/,
    "without embed the opening table decides unchanged",
  );
  assert.match(
    canvas,
    /const embeddedOpening = \([\s\S]*?if \(opening\.kind !== "edit"\) return opening;[\s\S]*?return \{ kind: "read", access: "view", published: answer\.value \};/,
    "an embedded owner opens the published scene read-only",
  );
  assert.match(
    canvas,
    /const detailRole: ArtifactAccess = embed \|\| detailValue === null \? "reader" : artifactRoleOf\(detailValue\);/,
  );
  assert.match(canvas, /capabilities = embed \? \{ share: false, delete: false \} :/);
  assert.match(canvas, /access=\{embed \? "view" : access\}/);
  assert.match(canvas, /embed=\{embed\}/);
  const reading = read("../apps/dashboard/src/canvas/canvas-reading.tsx");
  assert.match(reading, /route\.embed === "1"\s*\?\s*"reader"/, "the embedded canvas computes the viewer role");
  const workspace = read("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  assert.match(workspace, /embed=\{route\.embed === "1"\}/, "the canvas bar receives embed");
  const topBar = read("../apps/dashboard/src/canvas/chrome/TopBar.tsx");
  assert.match(topBar, /embed=\{embed\}/, "the canvas bar forwards embed to the shared bar");
});
