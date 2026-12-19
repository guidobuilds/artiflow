import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import {
  createComment,
  deleteComment,
  listComments,
  parseComments,
  resolveComment,
} from "../apps/dashboard/src/comments-api.ts";
import type { TextRangeAnchor } from "@artiflow/domain/comment-anchors";
import { Autosave } from "../apps/dashboard/src/editor-autosave.ts";
import { canvasTreeSource } from "./helpers/canvas-source.ts";
import { editorCommands, blockTypes } from "../apps/dashboard/src/editor-markdown.ts";
import { CONFLICT_MESSAGE } from "../apps/dashboard/src/components/comments/comment-errors.ts";
import { DRAFT_FLAG_SELECTOR, publishDraftFlag, republishedSince } from "../apps/dashboard/src/viewer-thread-sync.ts";

test("every editor chrome, selection and comment action uses the shared noninteractive tooltip", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const page = read("../apps/dashboard/src/EditorPage.tsx");
  const toolbar = read("../apps/dashboard/src/components/editor/document-bar.tsx");
  const toolbarItems = read("../apps/dashboard/src/components/editor/document-bar-items.ts");
  const sidebar = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  const card = read("../apps/dashboard/src/components/comments/comment-thread-card.tsx");
  const composer = read("../apps/dashboard/src/components/comments/comment-composer.tsx");
  assert.doesNotMatch(
    sidebar,
    /<IconAction\s+icon="trash"\s+label=\{root/,
    "the shared margin replaced the old sidebar actions",
  );
  const actions = [
    ...(page + sidebar + card + composer).matchAll(/<IconAction\s+icon="([^"]+)"\s+label=("[^"]+"|\{[^}]+\})/g),
  ].map((match) => [match[1], match[2]]);
  const bar = read("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  assert.match(bar, /icon="history"/, "the version history action lives in the shared bar");
  assert.match(bar, /<ArtifactStatusButton\b/, "the save status lives in the shared bar");
  assert.match(page, /documentStatus\(\{/, "the reload and retry actions come from the status table");
  assert.deepEqual(actions, [
    ["left", '"Previous thread"'],
    ["right", '"Next thread"'],
    ["x", '"Close thread"'],
    ["trash", "{`Delete reply by ${authorName(entry.author)}"],
    ["x", '"Cancel comment"'],
  ]);
  assert.equal(
    [...(page + toolbar).matchAll(/<button\b/g)].length,
    0,
    "every bar control is drawn by the shared toolbar button",
  );
  for (const label of ["Add row", "Add column", "Delete row", "Delete column", "Delete table"])
    assert.match(toolbar, new RegExp(`>\\s*${label}\\s*<`), `the table menu offers ${label}`);
  assert.match(toolbarItems, /documentBarItems/);
  const control = read("../apps/dashboard/src/components/comments/comment-topbar-control.tsx");
  assert.match(control, /<Icon name="chat" className="size-4" \/>/, "the topbar toggle keeps the chat glyph");
  assert.match(control, /<Tooltip|title=\{visible \? "Hide comments" : "Show comments"\}/);
  const menu = read("../apps/dashboard/src/components/editor/selection-menu.tsx");
  assert.deepEqual(
    [...menu.matchAll(/<ToolbarButton\s+label="([^"]+)"/g)].map((match) => match[1]),
    ["Bold", "Italic", "Strikethrough", "Code", "Link", "Comment on this"],
    "the selection bubble uses the shared toolbar buttons",
  );
  assert.match(menu, /<Toolbar\b[^>]*label="Selection actions"/s, "the bubble keeps role=toolbar and its name");
  assert.match(
    menu,
    /\{canFormat && canComment \? <ToolbarSeparator[^>]*\/> : null\}/,
    "the separator only shows between formatting and Comment",
  );
  assert.match(menu, /\{canFormat \? \(/, "formatting buttons follow the canFormat prop");
  assert.match(menu, /label="Comment on this"/, "commenting is icon-only in the bubble");
  assert.equal(menu.includes("showLabel"), false, "the word Comment disappears");
  assert.match(
    sidebar,
    /<button\s+ref=\{pillRef\}\s+type="button"/,
    "only the pill is a native button so keyboard focus works; every icon action keeps the shared tooltip",
  );
  assert.match(toolbar, /<ActionBar\b/, "the bar is drawn by the shared action bar");
  assert.deepEqual(
    editorCommands.map((entry) => entry.label),
    [
      "Undo",
      "Redo",
      "Bold",
      "Italic",
      "Strikethrough",
      "Code",
      "Bullet list",
      "Numbered list",
      "Task list",
      "Link",
      "Image",
      "Table",
      "Divider",
    ],
  );
  assert.deepEqual(
    blockTypes.map((e) => e.label),
    ["Text", "Heading 1", "Heading 2", "Heading 3", "Quote", "Code block"],
  );
  assert.match(toolbar, /blockTypes\.map/, "the text style menu lists the block types");
  assert.match(toolbar, /icon=\{block\.icon\}/, "dropdown options have visible names and icons");
  assert.match(toolbar, /<DropdownMenuRadioGroup value=\{blockLabel\}>/);
  assert.match(toolbar, /<DropdownMenuRadioItem[\s\S]*?value=\{block\.label\}[\s\S]*?icon=\{block\.icon\}/);
  assert.ok(
    toolbar.indexOf("<DropdownMenuSeparator") < toolbar.lastIndexOf(">\n                Divider\n"),
    "Divider sits at the end of the text style menu after a separator",
  );
  const interiorToolbar = read("../apps/dashboard/src/canvas/interior-text-toolbar.tsx");
  assert.match(interiorToolbar, /<DropdownMenuRadioGroup value=\{styleValue\}>/);
  assert.match(
    interiorToolbar,
    /<DropdownMenuRadioGroup value=\{align\.id\}>/,
    "alignment marks the current value as a radio item",
  );
  assert.doesNotMatch(interiorToolbar, /align\?\.id/);
  assert.match(
    interiorToolbar,
    /<DropdownMenuRadioGroup value=\{list\?\.id \?\? ""\}>/,
    "lists mark the current value as a radio item",
  );
  assert.equal(interiorToolbar.includes("DropdownMenuCheckboxItem"), false);
  const icon = read("../apps/dashboard/src/components/ui/icon.tsx");
  assert.match(
    icon,
    /<Tooltip disableHoverableContent>/,
    "action labels must not trap the pointer in transit between triggers",
  );
  assert.match(icon, /<TooltipTrigger asChild>\s*<button[^>]*aria-label=\{label\}/);
  assert.match(icon, /<TooltipContent>\{label\}<\/TooltipContent>/);
});

test("composer quotes the rendered selection and offers rendered occurrences, never source edits", () => {
  const sidebar = readFileSync(
    new URL("../apps/dashboard/src/components/comments/markdown-comments.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    sidebar,
    /Markdown source|Select comment source|Select source to comment|sourceInput|setSelectionRange/,
  );
  assert.match(sidebar, /mapRenderedSelection/);
  assert.match(sidebar, /renderedQuote\(draft\.quotedText\)/);
  assert.match(sidebar, /quotedText: quote/);
  assert.match(sidebar, /kind: "text-range"/);
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /sourceBlockSpan/);
});

test("canvas selection opens the panel at the selection; cards mark, scroll when needed and flash", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const markdown = readFileSync(
    new URL("../apps/dashboard/src/components/comments/markdown-comments.tsx", import.meta.url),
    "utf8",
  );
  const margin = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-thread-margin.tsx", import.meta.url),
    "utf8",
  );
  const callback = page.match(/const selectThread = \(id: string\) => \{([^]*?)\n  \};/);
  assert.ok(callback, "canvas navigation has an isolated state-only callback");
  let active: string | null = null;
  const opened: string[] = [];
  const select = compileFunction(`return (id) => {${callback[1]}}`, ["setActiveThread", "panel"])(
    (value: string | null) => {
      active = value;
    },
    { open: (name: string) => opened.push(name) },
  );
  select("thread");
  assert.equal(active, "thread", "a highlight selects its thread");
  assert.deepEqual(opened, ["comments"], "and opens the comments panel");
  assert.match(page, /handleClick:/);
  assert.match(page, /handleKeyDown:[^]*?event.key !== "Enter"[^]*?selection.empty/);
  assert.match(page, /onActivate=\{\(id\) => \{[\s\S]*?markAnchor\(id\)/);
  assert.match(page, /activeId=\{activeThread\}/);
  assert.match(page, /top: Math\.max\(0, position\.top/);
  assert.match(markdown, /begin\(selection\.text, selection\.span, selection\.top\)/);
  assert.match(markdown, /<CommentsPanel\b/);
  assert.match(markdown, /draft=\{draft === null \? null : \{ quotedText: draft\.quotedText, error: draftError \}\}/);
  assert.match(page, /box\.top < 0 \|\| box\.bottom > window\.innerHeight/);
  assert.match(page, /block: "center"/);
  assert.match(page, /classList\.add\("comment-marker-flash"\)/);
  assert.match(margin, /data-thread-id=\{thread\.id\}/);
  assert.match(margin, /<button\s+ref=\{pillRef\}\s+type="button"\s+data-thread-id=\{thread\.id\}/);
  assert.match(margin, /aria-expanded=\{active\}/);
  assert.match(markdown, /activateCallback\.current\(null\)/);
});

test("the editor markers follow the thread state and stay visible with the panel closed", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const hook = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/use-artifact-panel.ts", import.meta.url),
    "utf8",
  );
  const styles = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  assert.equal(page.includes("if (!live.current.visible) return []"), false, "markers no longer depend on the panel");
  assert.match(page, /live\.current\.showResolved \|\| thread\.resolvedAt === null/);
  assert.match(page, /"comment-marker-active"/);
  assert.match(page, /"comment-marker-resolved"/);
  assert.match(
    hook,
    /readCommentsVisible\(commentStorage, false\)/,
    "the hook reads the preference with closed fallback",
  );
  assert.match(hook, /writeCommentsVisible\(storageRef\.current, next === "comments"\)/);
  assert.match(page, /useArtifactPanel\(/);
  assert.match(styles, /\.comment-marker-active \{/);
  assert.match(styles, /\.comment-marker-stale \{[^}]*border-bottom: 1px dotted var\(--fg-subtle\)/);
  assert.equal(styles.includes(".editor-margin-open"), false, "the old document margin grid is gone");
  assert.equal(
    readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8").includes("CommentSidebar"),
    false,
  );
});

test("anchor positions recompute on resize, scroll, content and font load", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.equal(page.includes("window.scrollY"), false, "the stage scrolls, not the window");
  assert.equal(page.includes("window.scrollTo"), false, "the stage scrolls, not the window");
  assert.match(page, /const base = canvas\.getBoundingClientRect\(\)\.top \+ scroller\.scrollTop;/);
  assert.match(page, /coordsAtPos\(range\.from\)\.top \+ scroller\.scrollTop - base/);
  assert.match(page, /new ResizeObserver\(frame\)/);
  assert.match(page, /scroller\?\.addEventListener\("scroll", frame\)/);
  assert.match(page, /window\.addEventListener\("resize", frame\)/);
  assert.match(page, /document\.fonts\?\.ready\.then\(frame\)/);
  assert.match(
    page,
    /scroller\?\.addEventListener\("scroll", onScroll, \{ passive: true \}\)/,
    "following listens to the stage",
  );
  assert.match(page, /\[measureAnchors, comments\.list, state\.text, showResolved, pageZoom\]/);
});

test("a typed draft is advertised on the shell the poller reads and the framed viewer watches it", () => {
  assert.equal(
    DRAFT_FLAG_SELECTOR,
    "[data-comment-draft='typed'], [data-comment-input='typed']",
    "both draft surfaces the margin already renders are watched",
  );
  const target = { dataset: {} as Record<string, string | undefined> };
  publishDraftFlag({ querySelector: () => null }, target);
  assert.equal(target.dataset.commentDraft, undefined, "no draft, no flag");
  publishDraftFlag({ querySelector: () => ({}) }, target);
  assert.equal(target.dataset.commentDraft, "typed", "a typed draft is advertised where the poller looks");
  publishDraftFlag({ querySelector: () => null }, target);
  assert.equal(
    "commentDraft" in target.dataset,
    false,
    "ending the draft removes the flag instead of leaving a stale one",
  );

  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  assert.match(frame, /attributeFilter: \["data-comment-draft", "data-comment-input"\]/);
  assert.match(frame, /draftFlagOf\(root\) !== null/, "the framed viewer reads the flag before it words a republish");
  assert.match(frame, /attributeFilter: \["data-revision-stale"\]/);
});

test("the draft panel says the artifact was republished while the draft was open", () => {
  const field = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-field.tsx", import.meta.url),
    "utf8",
  );
  const composer = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-composer.tsx", import.meta.url),
    "utf8",
  );
  const view = readFileSync(new URL("../apps/dashboard/src/view/HtmlViewPage.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  assert.equal(republishedSince({ dataset: {} }), false, "a page that was never republished says nothing");
  assert.equal(republishedSince({ dataset: { revisionStale: "4" } }), true, "the poller's mark is what is read");
  assert.match(composer, /republished\?: boolean/, "the public composer takes it as an optional prop");
  assert.match(composer, /republished while your draft was open/, "and says what happened");
  assert.match(composer, /role="status"/, "the line is announced, not just painted");
  assert.match(field, /republished\?: boolean/, "the shared field takes it as an optional prop");
  assert.match(field, /republished while your draft was open/, "and says what happened");
  assert.match(field, /role="status"/);
  assert.match(
    view,
    /republished=\{frameComments\.draft !== null && frameComments\.republished\}/,
    "the page field receives the deferred reload notice",
  );
  assert.match(
    frame,
    /draftFlagOf\(root\) !== null/,
    "the framed viewer refuses the line unless a typed draft is open",
  );
  assert.match(frame, /republished: republished \|\| shellRepublished/, "the frame combines its own republish mark");
  assert.match(frame, /republished=\{shownAsRepublished\}/, "the public composer receives the combined notice");
});

const anchor: TextRangeAnchor = {
  kind: "text-range",
  startLine: 1,
  startCol: 1,
  endLine: 1,
  endCol: 6,
  quotedText: "Hello",
};
const row = {
  id: "comment",
  authorId: "author",
  author: { id: "author", name: "Author One", image: null },
  anchor,
  body: "Thought",
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  canDelete: false,
};
test("thread parsing preserves server permissions, source anchors and ordered replies", () => {
  const payload = {
    canComment: false,
    comments: [
      {
        ...row,
        quotedText: "Hello",
        tabId: "main",
        replies: [{ ...row, anchor: null, quotedText: "", id: "reply" }],
      },
    ],
  };
  assert.deepEqual(parseComments(payload), payload);
  assert.equal(
    parseComments({ ...payload, comments: [{ ...payload.comments[0], tabId: undefined }] })?.comments[0]?.tabId,
    null,
    "a thread from before tabs parses as the main tab",
  );
  assert.equal(parseComments({ comments: payload.comments }), null);
  assert.equal(
    parseComments({ ...payload, comments: [{ ...row, replies: [{ ...row, canDelete: undefined }] }] }),
    null,
  );
  assert.equal(parseComments({ ...payload, comments: [{ ...row, anchor: null, replies: [] }] }), null);
});
test("a tab asks for its own comment list and stamps the tab on a new root", async () => {
  const original = globalThis.fetch;
  const calls: { path: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ path: String(input), init });
    return new Response(
      JSON.stringify(init.method === "GET" ? { canComment: true, comments: [] } : { id: "comment" }),
      { status: 200 },
    );
  };
  try {
    assert.equal((await listComments("doc", "metrics")).ok, true, "a tab listing answers");
    assert.equal((await listComments("doc")).ok, true, "the main listing stays the plain endpoint");
    assert.equal(
      (await createComment("doc", { anchor, body: "Thought", expectedRevisionId: "revision-one", tabId: "metrics" }))
        .ok,
      true,
      "a tab root is created",
    );
    assert.deepEqual(
      calls.map(({ path: requested }) => requested),
      ["/api/artifacts/doc/comments?tab=metrics", "/api/artifacts/doc/comments", "/api/artifacts/doc/comments"],
      "only a named tab adds the query, so the main tab keeps the old request",
    );
    assert.deepEqual(
      JSON.parse(String(calls[2]?.init.body)),
      { anchor, body: "Thought", expectedRevisionId: "revision-one", tabId: "metrics" },
      "the root carries the tab it was written on",
    );
  } finally {
    globalThis.fetch = original;
  }
});
test("comment requests use only comments endpoints and JSON; forbidden remains authoritative; autosave unaffected", async () => {
  const original = globalThis.fetch;
  const calls: { path: string; init: RequestInit }[] = [];
  const controller = new Autosave(
    { artifactId: "doc", title: "Title", kind: "markdown", text: "Hello", revisionId: "v1", revisionNumber: 1 },
    async () => {
      throw new Error("Commenting must not save");
    },
    () => {
      throw new Error("Commenting must not dirty the document");
    },
    () => {},
  );
  let forbidden = false;
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ path: String(input), init });
    return new Response(
      JSON.stringify(
        forbidden
          ? { error: "forbidden" }
          : init.method === "GET"
            ? { canComment: true, comments: [{ ...row, replies: [] }] }
            : { id: "comment" },
      ),
      { status: forbidden ? 403 : 200 },
    );
  };
  try {
    assert.equal((await listComments("doc")).ok, true);
    assert.equal(
      (await createComment("doc", { anchor, body: "Thought", expectedRevisionId: "revision-one" })).ok,
      true,
    );
    assert.equal((await resolveComment("doc", "comment", true)).ok, true);
    assert.equal((await resolveComment("doc", "comment", false)).ok, true);
    assert.equal((await deleteComment("doc", "comment")).ok, true);
    assert.deepEqual(
      calls.map(({ path, init }) => [path, init.method]),
      [
        ["/api/artifacts/doc/comments", "GET"],
        ["/api/artifacts/doc/comments", "POST"],
        ["/api/artifacts/doc/comments/comment/resolve", "POST"],
        ["/api/artifacts/doc/comments/comment/unresolve", "POST"],
        ["/api/artifacts/doc/comments/comment", "DELETE"],
      ],
    );
    for (const { init } of calls.slice(1)) {
      assert.equal(new Headers(init.headers).get("content-type"), "application/json");
      assert.equal(init.credentials, "same-origin");
      assert.ok(init.body);
    }
    assert.deepEqual(
      JSON.parse(String(calls[1]?.init.body)),
      { anchor, body: "Thought", expectedRevisionId: "revision-one" },
      "a root comment names the revision the editor was saved against, on the same body as its anchor",
    );
    forbidden = true;
    const result = await createComment("doc", { anchor, body: "Thought", expectedRevisionId: "revision-one" });
    assert.ok(!result.ok);
    assert.equal(result.code, "forbidden");
    assert.deepEqual(
      [controller.state.text, controller.state.status, controller.state.dirty],
      ["Hello", "saved", false],
    );
    await controller.flush();
  } finally {
    controller.dispose();
    globalThis.fetch = original;
  }
});

test("the framed viewer names the revision its page was served and words a conflict the reader can act on", () => {
  const viewer = readFileSync(new URL("../apps/dashboard/src/viewer-comments.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  const submitStart = frame.lastIndexOf("const onSubmitDraft");
  const submit = frame.slice(submitStart, frame.indexOf("const onCancelDraft", submitStart));
  assert.match(submit, /const submittedRevision = revisionIdRef\.current/, "the submission binds the served revision");
  assert.match(submit, /expectedRevisionId: submittedRevision/, "a root comment names the served revision");
  assert.doesNotMatch(submit, /parentId/, "a reply carries the anchor's thread and no revision");
  assert.match(viewer, /revisionId\?: string/, "the island reads it from the page config");
  assert.match(frame, /const writer = useMemo<HtmlFrameWriter \| null>/, "the writer is narrowed once");
  assert.match(
    frame,
    /writer\.create\(\{ anchor, body, expectedRevisionId: submittedRevision \}\)/,
    "only the signed-in framed viewer writes",
  );
  assert.doesNotMatch(frame, /\w+!\s*[,)(]/, "no non-null assertion marks a write the page may not have");
  assert.doesNotMatch(viewer, /postJson|deleteRequest|fetch\(/, "the shared page has no write path left");
  assert.doesNotMatch(CONFLICT_MESSAGE, /\d{3}/, "no raw status reaches the reader");
  assert.match(CONFLICT_MESSAGE, /reload/i, "the reader is told what to do");
});

test("the editor submits the revision it was saved against and explains a conflict instead of retrying blind", () => {
  const editor = readFileSync(
    new URL("../apps/dashboard/src/components/comments/markdown-comments.tsx", import.meta.url),
    "utf8",
  );
  const submit = editor.slice(editor.indexOf("const submitDraft"), editor.indexOf("return ("));
  assert.match(submit, /expectedRevisionId: revisionId/, "the root comment names the revision the editor holds");
  assert.doesNotMatch(
    editor.slice(editor.indexOf("onReply="), editor.indexOf("onDelete=")),
    /expectedRevisionId/,
    "a reply still names no revision",
  );
  const errors = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-errors.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    errors,
    /code === "revision_conflict" \|\| code === "expected_revision_required"\s*\?\s*CONFLICT_MESSAGE/,
    "a conflict is explained rather than answered with the generic retry line",
  );
  assert.match(
    editor,
    /const message = commentErrorMessage\(result\.code\);/,
    "the editor words every failure through the one shared mapper",
  );
  assert.equal(
    (editor + errors).match(/This artifact changed since this page loaded/g)?.length,
    1,
    "the conflict sentence is written once, not copied per surface",
  );
});

test("reading comments and the comment permission no longer wait for the panel to be visible", () => {
  const page = readFileSync("apps/dashboard/src/EditorPage.tsx", "utf8");
  const column = readFileSync("apps/dashboard/src/components/comments/use-artifact-comments.ts", "utf8");
  assert.doesNotMatch(column, /commentsVisible|visible/, "the panel's visibility gates nothing in the comment data");
  assert.match(
    column,
    /canComment: list\.canComment && !commentLocked/,
    "the permission rides on the lock, not on the panel",
  );
  assert.match(
    page,
    /useArtifactComments\(\{[\s\S]*?commentLocked: editRefused[,\n]/,
    "a refused edit locks the list while a pinned old version keeps the threads answerable",
  );
  assert.match(
    page,
    /const readOnly = !canEdit \|\| editRefused;/,
    "permission and refusal both make the editor read-only",
  );
  assert.doesNotMatch(page, /setComments\b|onData=/, "the editor no longer mirrors the list in its own state");
  assert.match(
    page,
    /useArtifactComments\(\{[\s\S]*?tabId,[\s\S]*?commentLocked: editRefused[,\n]/,
    "the column reads the comments of the tab the editor is showing",
  );
  assert.match(page, /<MarkdownComments[\s\S]*?tabId=\{tabId\}/, "and writes every new root on that same tab");
});

test("the canvas draws its comments with the shared field and one provider", () => {
  const layer = readFileSync("apps/dashboard/src/canvas/interior-comments.tsx", "utf8");
  const scene = readFileSync("apps/dashboard/src/canvas/scene-comments.tsx", "utf8");
  const helpers = readFileSync("apps/dashboard/src/canvas/interior-comments.ts", "utf8");
  assert.match(
    layer,
    /import \{ CommentField \} from "@\/components\/comments\/comment-field\.tsx";/,
    "the canvas composes a new comment with the shared field",
  );
  assert.match(layer, /const pins = useScenePins\(\);/, "the layer reads the shared comment provider");
  assert.equal(layer.includes("CommentThreadCard"), false, "the duplicated thread card is gone");
  assert.equal(layer.includes("CommentComposer"), false, "the duplicated composer is gone");
  assert.equal(layer.includes("<textarea"), false, "the field brings the only comment field");
  assert.equal(layer.includes("createComment"), false, "the layer no longer mutates comments itself");
  assert.equal(layer.includes("resolveComment"), false);
  assert.equal(layer.includes("deleteComment"), false);
  assert.match(scene, /useArtifactComments\(\{ artifactId, revisionId: revision, commentLocked: false \}\)/);
  assert.match(scene, /interiorCommentResolveOf\(/);
  assert.equal(canvasTreeSource().includes("commentsQuery"), false, "no canvas file queries comments on its own");
  assert.match(helpers, /export const INTERIOR_COMMENT_UNAVAILABLE =/, "the canvas keeps its own anchor messages");
  assert.match(helpers, /export const INTERIOR_COMMENT_CHANGED =/);
  assert.equal(helpers.includes("INTERIOR_COMMENT_FAILED"), false, "the shared errors replaced the copied sentences");
  assert.equal(helpers.includes("INTERIOR_COMMENT_CONFLICT"), false);
});

test("a failed comment mutation keeps the inline message instead of the load-error panel", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const editor = read("../apps/dashboard/src/components/comments/markdown-comments.tsx");
  const panel = read("../apps/dashboard/src/components/comments/comments-panel.tsx");
  const field = read("../apps/dashboard/src/components/comments/comment-field.tsx");
  const margin = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  assert.match(
    editor,
    /status=\{status\}/,
    "the panel answers the comment list status, so an empty list stays empty rather than failed",
  );
  assert.doesNotMatch(editor, /status=\{[^}\n]*error[^}\n]*\}/, "a mutation error never becomes a load failure");
  assert.match(editor, /return message;/, "a mutation error is returned inline");
  assert.match(field, /role="alert"/, "the field draws the mutation message under itself");
  assert.match(panel, /Could not load comments\./, "the load-error panel still exists for a real load failure");
  assert.match(margin, /publishError/, "the public viewer keeps its inline message beside the margin");
});

test("closing the comment panel forgets the active thread instead of resurrecting it", () => {
  const page = readFileSync("apps/dashboard/src/EditorPage.tsx", "utf8");
  assert.match(page, /const activeThread = activeThreadState;/);
  assert.match(page, /const previousPanel = useRef\(panel\.panel\);/);
  assert.match(
    page,
    /if \(previousPanel\.current === "comments" && panel\.panel !== "comments"\) setActiveThread\(null\);/,
  );
});
