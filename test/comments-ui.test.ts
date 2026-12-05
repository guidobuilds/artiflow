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
import { toolbarGroups, blockTypes } from "../apps/dashboard/src/editor-markdown.ts";
import {
  CONFLICT_MESSAGE,
  DRAFT_FLAG_SELECTOR,
  publishDraftFlag,
  republishedSince,
} from "../apps/dashboard/src/viewer-thread-sync.ts";

test("every editor chrome, selection and comment action uses the shared noninteractive tooltip", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const page = read("../apps/dashboard/src/EditorPage.tsx");
  const toolbar = read("../apps/dashboard/src/components/editor/formatting-toolbar.tsx");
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
  const toolbarActions = [...toolbar.matchAll(/<IconAction\s+icon="([^"]+)"\s+label=("[^"]+"|\{[^}]+\})/g)].map(
    (match) => [match[1], match[2]],
  );
  assert.deepEqual(
    [...actions.slice(0, 2), ...toolbarActions, ...actions.slice(2)],
    [
      ["users", '"Share…"'],
      ["history", '"Version history"'],
      ["plus", '"Add row"'],
      ["plus", '"Add column"'],
      ["trash", '"Delete row"'],
      ["trash", '"Delete column"'],
      ["trash", '"Delete table"'],
      ["refresh", '"Reload from server (discard local edits)"'],
      ["refresh", '"Retry save"'],
      ["down", '"Reload from server"'],
      ["refresh", '"Retry history"'],
      ["history", "{`Restore version ${revision.revisionNumber}"],
      ["left", '"Previous thread"'],
      ["right", '"Next thread"'],
      ["x", '"Close thread"'],
      ["trash", "{`Delete reply by ${authorName(entry.author)}"],
      ["x", '"Cancel comment"'],
    ],
  );
  assert.equal(
    [...(page + toolbar).matchAll(/<button\b/g)].length,
    1,
    "only the text-valued block type trigger bypasses IconAction",
  );
  const control = read("../apps/dashboard/src/components/comments/comment-topbar-control.tsx");
  assert.match(control, /<Icon name="chat" className="size-4" \/>/, "the topbar toggle keeps the chat glyph");
  assert.match(control, /<Tooltip|title=\{visible \? "Hide comments" : "Show comments"\}/);
  const menu = read("../apps/dashboard/src/components/editor/selection-menu.tsx");
  assert.deepEqual(
    [...menu.matchAll(/<ToolbarButton\s+label="([^"]+)"/g)].map((match) => match[1]),
    ["Bold", "Italic", "Strikethrough", "Inline code"],
    "the selection bubble is the same Toolbar the canvas element bar renders",
  );
  assert.match(menu, /<Toolbar label="Selection actions"/, "the bubble keeps role=toolbar and its name");
  assert.match(
    menu,
    /\{canComment \? \(\s*<>\s*<ToolbarSeparator \/>\s*<CommentActionButton/,
    "the separator only shows when Comment follows it",
  );
  assert.match(menu, /<CommentActionButton showLabel onComment=\{onComment\} \/>/, "commenting shows its label");
  assert.match(
    sidebar,
    /<button\s+ref=\{pillRef\}\s+type="button"/,
    "only the pill is a native button so keyboard focus works; every icon action keeps the shared tooltip",
  );
  assert.match(toolbar, /icon=\{entry\.icon\}\s+label=\{entry\.label\}/, "every toolbar entry uses the shared tooltip");
  assert.deepEqual(
    toolbarGroups.flatMap((g) => g.entries.map((e) => e.label)),
    [
      "Undo",
      "Redo",
      "Block type",
      "Bold",
      "Italic",
      "Strikethrough",
      "Inline code",
      "Bulleted list",
      "Numbered list",
      "Checklist",
      "Link",
      "Image",
      "Table",
      "Divider",
    ],
  );
  assert.deepEqual(
    blockTypes.map((e) => e.label),
    ["Paragraph", "Heading 1", "Heading 2", "Heading 3", "Quote", "Code block"],
  );
  assert.match(toolbar, /<TooltipContent>Block type<\/TooltipContent>/);
  assert.match(
    toolbar,
    /<MenuItem[^]*?icon=\{block\.icon\}[^]*?>\s*\{block\.label\}\s*<\/MenuItem>/,
    "dropdown options have visible names and icons",
  );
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

test("canvas selection opens the margin at the selection; cards mark, scroll when needed and flash", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const margin = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-thread-margin.tsx", import.meta.url),
    "utf8",
  );
  const markdown = readFileSync(
    new URL("../apps/dashboard/src/components/comments/markdown-comments.tsx", import.meta.url),
    "utf8",
  );
  const callback = page.match(/const selectThread = \(id: string\) => \{([^]*?)\n  \};/);
  assert.ok(callback, "canvas navigation has an isolated state-only callback");
  let active: string | null = null,
    history = true;
  const select = compileFunction(`return (id) => {${callback[1]}}`, ["setActiveThread", "setHistoryOpen"])(
    (value: string | null) => {
      active = value;
    },
    (value: boolean) => {
      history = value;
    },
  );
  select("thread");
  assert.deepEqual([active, history], ["thread", false], "a highlight opens its thread and closes history");
  assert.match(page, /handleClick:/);
  assert.match(page, /handleKeyDown:[^]*?event.key !== "Enter"[^]*?selection.empty/);
  assert.match(page, /onFocusAnchor=\{markAnchor\}/);
  assert.match(page, /activeId=\{activeThread\}/);
  assert.match(page, /top: Math\.max\(0, position\.top/);
  assert.match(markdown, /begin\(selection\.text, selection\.span, selection\.top\)/);
  assert.match(markdown, /draftAnchorTop=\{draft\?\.anchorTop \?\? 0\}/);
  assert.match(page, /box\.top < 0 \|\| box\.bottom > window\.innerHeight/);
  assert.match(page, /block: "center"/);
  assert.match(page, /classList\.add\("comment-marker-flash"\)/);
  assert.match(margin, /data-thread-id=\{thread\.id\}/);
  assert.match(margin, /<button\s+ref=\{pillRef\}\s+type="button"\s+data-thread-id=\{thread\.id\}/);
  assert.match(margin, /aria-expanded=\{active\}/);
  assert.match(markdown, /activateCallback\.current\(null\)/);
});

test("the editor highlights follow the thread state and hide with the margin", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  assert.match(page, /if \(!live\.current\.visible\) return \[\]/);
  assert.match(page, /live\.current\.showResolved \|\| thread\.resolvedAt === null/);
  assert.match(page, /"comment-marker-active"/);
  assert.match(page, /"comment-marker-resolved"/);
  assert.match(page, /readCommentsVisible\(commentStorage\.current\)/);
  assert.match(page, /writeCommentsVisible\(commentStorage\.current, next\)/);
  assert.match(styles, /\.comment-marker-active \{/);
  assert.match(styles, /\.comment-marker-stale \{[^}]*border-bottom: 1px dotted var\(--fg-subtle\)/);
  assert.match(
    styles,
    /\.editor-workspace\.editor-margin-open \.editor-canvas \{[^}]*grid-template-columns: minmax\(0, 72ch\) 300px;/,
  );
  assert.match(styles, /\.editor-workspace\.editor-margin-open \.editor-canvas \{[^}]*column-gap: 24px;/);
  assert.equal(
    readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8").includes("CommentSidebar"),
    false,
  );
});

test("anchor positions recompute on resize, scroll, content and font load", () => {
  const page = readFileSync(new URL("../apps/dashboard/src/EditorPage.tsx", import.meta.url), "utf8");
  assert.match(page, /coordsAtPos\(range\.from\)\.top \+ window\.scrollY - base/);
  assert.match(page, /new ResizeObserver\(frame\)/);
  assert.match(page, /canvas\.addEventListener\("scroll", frame\)/);
  assert.match(page, /window\.addEventListener\("resize", frame\)/);
  assert.match(page, /document\.fonts\?\.ready\.then\(frame\)/);
  assert.match(page, /\[measureAnchors, comments\.list, state\.text, commentsVisible, showResolved\]/);
});

test("the viewer island advertises a typed draft on the shell the poller reads", () => {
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

  const viewer = readFileSync(new URL("../apps/dashboard/src/viewer-comments.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  assert.equal(
    [...viewer.matchAll(/watchDrafts\(host, shell, /g)].length,
    1,
    "the document mount advertises the state",
  );
  assert.match(frame, /attributeFilter: \["data-comment-draft", "data-comment-input"\]/);
  assert.match(viewer, /publishDraftFlag\(host, shell\)/, "the flag is published on the shell, not on a draft node");
  const block = viewer.slice(viewer.indexOf("const watchDrafts"), viewer.indexOf("const fetchThreads"));
  assert.match(block, /new MutationObserver\(publish\)/, "a draft opened inside the React tree is observed");
  assert.match(block, /childList: true/, "opening a draft is a childList mutation");
  assert.match(block, /subtree: true/, "the draft panel is nested under the host");
  assert.match(block, /observe\(host, \{/, "the observed node is the comments host");
  assert.match(block, /attributeFilter: \["data-comment-draft", "data-comment-input"\]/);
  assert.ok(block.includes("publish();"), "the state is published on mount, not only on mutation");
  assert.ok(
    block.indexOf("publish();") < block.indexOf("new MutationObserver"),
    "and that first publish happens before anything is observed",
  );
  assert.match(
    block,
    /new MutationObserver\(onShell\)\.observe\(shell, \{/,
    "the shell is observed too, or the island never learns the poller marked the draft",
  );
  assert.match(block, /attributeFilter: \["data-revision-stale"\]/);
});

test("the draft panel says the artifact was republished while the draft was open", () => {
  const margin = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-thread-margin.tsx", import.meta.url),
    "utf8",
  );
  const composer = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-composer.tsx", import.meta.url),
    "utf8",
  );
  const viewer = readFileSync(new URL("../apps/dashboard/src/viewer-comments.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  assert.equal(republishedSince({ dataset: {} }), false, "a page that was never republished says nothing");
  assert.equal(republishedSince({ dataset: { revisionStale: "4" } }), true, "the poller's mark is what is read");
  assert.match(composer, /republished\?: boolean/, "the composer takes it as an optional prop");
  assert.match(composer, /republished while your draft was open/, "and says what happened");
  assert.match(composer, /role="status"/, "the line is announced, not just painted");
  assert.equal([...margin.matchAll(/republished=\{republished\}/g)].length, 2, "both draft panels receive it");
  assert.match(viewer, /republishedSince\(shell\)/, "the island reads the mark the poller writes");
  assert.match(
    frame,
    /draftFlagOf\(root\) !== null/,
    "the framed viewer refuses the line unless a typed draft is open",
  );
  assert.match(viewer, /draftFlagOf\(host\) === null \? false : republishedSince\(shell\)/);
  assert.match(viewer, /republished=\{state\.republished\}/);
  assert.match(frame, /republished=\{republished \|\| shellRepublished\}/);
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

test("the island names the revision its page was served and words a conflict the reader can act on", () => {
  const viewer = readFileSync(new URL("../apps/dashboard/src/viewer-comments.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../apps/dashboard/src/html-frame-comments.tsx", import.meta.url), "utf8");
  const submit = frame.slice(frame.indexOf("onSubmitDraft"), frame.indexOf("onCancelDraft"));
  assert.match(submit, /expectedRevisionId: revisionId/, "a root comment names the served revision");
  assert.doesNotMatch(submit, /parentId/, "a reply carries the anchor's thread and no revision");
  assert.match(viewer, /revisionId\?: string/, "the island reads it from the page config");

  const save = viewer.slice(viewer.indexOf("const postJson"), viewer.indexOf("const deleteRequest"));
  assert.match(
    save,
    /if \(response\.status === 409\) throw new Error\(CONFLICT_MESSAGE\);/,
    "the server's conflict answer is not reported as a number",
  );
  assert.ok(
    save.indexOf("CONFLICT_MESSAGE") < save.indexOf("Could not save the comment"),
    "the conflict is explained before the generic status message",
  );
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
    editor.slice(editor.indexOf("onReply:"), editor.indexOf("onDelete:")),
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
    /setError\(commentErrorMessage\(result\.code\)\)/,
    "the editor words every failure through the one shared mapper",
  );
  const sync = readFileSync(new URL("../apps/dashboard/src/viewer-thread-sync.ts", import.meta.url), "utf8");
  assert.match(sync, /export \{ CONFLICT_MESSAGE \} from "\.\/components\/comments\/comment-errors\.ts"/);
  assert.equal(
    (editor + errors + sync).match(/This artifact changed since this page loaded/g)?.length,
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
    /useArtifactComments\(\{[\s\S]*?commentLocked: editRefused/,
    "a caller who may only read keeps commenting, and only a refused edit locks the panel",
  );
  assert.match(
    page,
    /const readOnly = !canEdit \|\| editRefused;/,
    "permission and refusal both make the editor read-only",
  );
  assert.doesNotMatch(page, /setComments\b|onData=/, "the editor no longer mirrors the list in its own state");
  assert.match(
    page,
    /useArtifactComments\(\{[\s\S]*?tabId,[\s\S]*?commentLocked: editRefused/,
    "the column reads the comments of the tab the editor is showing",
  );
  assert.match(page, /<MarkdownComments[\s\S]*?tabId=\{tabId\}/, "and writes every new root on that same tab");
});

test("the canvas draws its comments with the shared components", () => {
  const layer = readFileSync("apps/dashboard/src/canvas/interior-comments.tsx", "utf8");
  const helpers = readFileSync("apps/dashboard/src/canvas/interior-comments.ts", "utf8");
  assert.match(
    layer,
    /import \{ CommentComposer \} from "@\/components\/comments\/comment-composer\.tsx";/,
    "the canvas composes its comments with the shared composer",
  );
  assert.match(
    layer,
    /import \{ CommentThreadCard \} from "@\/components\/comments\/comment-thread-card\.tsx";/,
    "and with the shared thread card",
  );
  assert.match(layer, /commentErrorMessage\(code\)/, "the shared message map replaced the local notice text");
  assert.match(
    layer,
    /const \{ list, status, canComment \} = useArtifactComments\(\{/,
    "the layer reads the shared comment cache entry and its permission",
  );
  assert.equal(layer.includes("<textarea"), false, "the composer brings the only comment field");
  assert.equal(layer.includes("noticeOf"), false, "the local notice translation is gone");
  assert.equal(canvasTreeSource().includes("commentsQuery"), false, "no canvas file queries comments on its own");
  assert.match(helpers, /export const INTERIOR_COMMENT_UNAVAILABLE =/, "the canvas keeps its own anchor messages");
  assert.match(helpers, /export const INTERIOR_COMMENT_CHANGED =/);
  assert.equal(helpers.includes("INTERIOR_COMMENT_FAILED"), false, "the shared errors replaced the copied sentences");
  assert.equal(helpers.includes("INTERIOR_COMMENT_CONFLICT"), false);
});

test("a failed comment mutation keeps the inline message instead of the load-error panel", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const editor = read("../apps/dashboard/src/components/comments/markdown-comments.tsx");
  const margin = read("../apps/dashboard/src/components/comments/comment-thread-margin.tsx");
  assert.match(
    editor,
    /status=\{status\}/,
    "the margin answers the comment list status, so an empty list stays empty rather than failed",
  );
  assert.doesNotMatch(editor, /status=\{[^}\n]*error[^}\n]*\}/, "a mutation error never becomes a load failure");
  assert.match(editor, /publishError=\{error \|\| null\}/, "a mutation error keeps the inline message path");
  assert.match(margin, /Could not load comments\./, "the load-error panel still exists for a real load failure");
  assert.match(margin, /publishError/, "and the inline message is still drawn beside it");
});
