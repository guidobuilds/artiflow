import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import {
  artifactPanelAfterToggle,
  hashAfterPanelChange,
  initialArtifactPanel,
} from "../apps/dashboard/src/components/chrome/use-artifact-panel.ts";
import {
  defaultActiveCommentId,
  orderCommentThreads,
  type CommentAnchorPosition,
} from "../apps/dashboard/src/components/comments/comments-order.ts";
import { commentTimeLabel } from "../apps/dashboard/src/components/comments/comment-time.ts";
import type { CommentThread } from "../apps/dashboard/src/components/comments/comment-types.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let panelModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let fieldModule: Record<string, unknown>;
let menuModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/components/comments/comments-panel.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  fieldModule = await server.ssrLoadModule("/src/components/comments/comment-field.tsx");
  menuModule = await server.ssrLoadModule("/src/components/editor/selection-menu.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const CommentsPanel = panelModule.CommentsPanel as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const SelectionMenu = menuModule.SelectionMenu as ComponentType<Record<string, unknown>>;
const mountCommentField = fieldModule.mountCommentField as (gate: { mounted: boolean }) => () => void;
const submitCommentField = fieldModule.submitCommentField as (args: {
  body: string;
  sending: boolean;
  gate: { mounted: boolean };
  submit: (body: string) => string | null | void | Promise<string | null | void>;
  setState: (next: { sending: boolean; error: string | null }) => void;
}) => Promise<void>;

const author = { id: "u1", name: "Ann", image: null };
const thread = (overrides: Partial<CommentThread> & { id: string }): CommentThread => ({
  author,
  quotedText: "quoted text",
  body: "Body text",
  createdAt: new Date(2026, 0, 1, 12, 0, 0).toISOString(),
  resolvedAt: null,
  canDelete: false,
  replies: [],
  ...overrides,
});

const renderPanel = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(CommentsPanel, {
        onClose: () => {},
        threads: [],
        status: "ready",
        activeId: null,
        onActivate: () => {},
        canComment: false,
        ...patch,
      }),
    ),
  );

test("the panel state changes through toggle and the hook has no trivial helpers", () => {
  assert.equal(artifactPanelAfterToggle(null, "comments"), "comments");
  assert.equal(artifactPanelAfterToggle("comments", "comments"), null);
  assert.equal(artifactPanelAfterToggle("inspector", "history"), "history");
  const hook = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/use-artifact-panel.ts", import.meta.url),
    "utf8",
  );
  assert.equal(hook.includes("artifactPanelAfterOpen"), false);
  assert.equal(hook.includes("artifactPanelAfterClose"), false);
});

test("the remembered comments preference opens comments except on a narrow container and a thread link always wins", () => {
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "", narrow: false }), null);
  assert.equal(initialArtifactPanel({ storedVisible: true, hash: "", narrow: false }), "comments");
  assert.equal(initialArtifactPanel({ storedVisible: true, hash: "", narrow: true }), null);
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "#c-thread-1", narrow: true }), "comments");
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "#other", narrow: false }), null);
});

test("the panel is left without a thread hash after it closes or is replaced", () => {
  assert.equal(hashAfterPanelChange("https://x.test/p#c-t1", "comments"), "https://x.test/p#c-t1");
  assert.equal(hashAfterPanelChange("https://x.test/p#c-t1", null), "https://x.test/p");
  assert.equal(hashAfterPanelChange("https://x.test/p#c-t1", "history"), "https://x.test/p");
  assert.equal(hashAfterPanelChange("https://x.test/p#intro", null), "https://x.test/p#intro");
  const hook = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/use-artifact-panel.ts", import.meta.url),
    "utf8",
  );
  assert.match(hook, /if \(next !== "comments"\) clearThreadHash\(next\);/);
  assert.match(hook, /hashAfterPanelChange\(href, next\)/);
  assert.match(hook, /return useMemo\(\(\) => \(\{ panel, open, toggle, close \}\)/);
  assert.doesNotMatch(hook, /setPanel\(\(current\)/);
});

test("the field frees Send and shows the message after a failure, also when mounted twice", async () => {
  const gate = { mounted: false };
  const firstCleanup = mountCommentField(gate);
  firstCleanup();
  const cleanup = mountCommentField(gate);
  assert.equal(gate.mounted, true, "the second setup keeps the field mounted under StrictMode");
  let state = { sending: false, error: null as string | null };
  let release: (error: string | null) => void = () => {};
  const pending = new Promise<string | null>((resolve) => {
    release = resolve;
  });
  let submitted = false;
  const sending = submitCommentField({
    body: "A comment",
    sending: state.sending,
    gate,
    submit: () => {
      submitted = true;
      return pending;
    },
    setState: (next) => {
      state = next;
    },
  });
  assert.equal(submitted, true);
  assert.deepEqual(state, { sending: true, error: null }, "Send turns grey while the request runs");
  release("The source changed. Select the text again; your comment is kept here.");
  await sending;
  assert.deepEqual(state, {
    sending: false,
    error: "The source changed. Select the text again; your comment is kept here.",
  });
  cleanup();
  const panelSource = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comments-panel.tsx", import.meta.url),
    "utf8",
  );
  const fieldSource = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comment-field.tsx", import.meta.url),
    "utf8",
  );
  assert.match(panelSource, /<CommentQuote text=\{draft\.quotedText\} flush \/>/);
  assert.match(fieldSource, /useEffect\(\(\) => mountCommentField\(gate\.current\), \[\]\);/);
  assert.match(fieldSource, /role="alert"/);
  assert.match(fieldSource, /bare && "mx-\[10px\] mb-2"/, "bare field messages clear the box border");
});

test("the selection menu for someone who can only comment shows only Comment on this", () => {
  const html = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(SelectionMenu, {
        editor: {},
        active: null,
        canComment: true,
        canFormat: false,
        onComment: () => {},
      }),
    ),
  );
  assert.match(html, /aria-label="Comment on this"/);
  assert.equal(html.includes('aria-label="Comment"'), false, "the word Comment disappears");
  for (const label of ["Bold", "Italic", "Strikethrough", "Code", "Link"]) {
    assert.equal(html.includes(`aria-label="${label}"`), false, `${label} is absent for a commenter`);
  }
  assert.equal(html.includes("w-px"), false, "no separator without formatting buttons");
  const formatting = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(SelectionMenu, {
        editor: {},
        active: null,
        canComment: true,
        canFormat: true,
        onComment: () => {},
      }),
    ),
  );
  assert.match(formatting, /aria-label="Bold"/);
  assert.match(formatting, /aria-label="Link"/);
  assert.match(formatting, /aria-label="Comment on this"/);
  assert.match(formatting, /w-px/, "the separator sits between formatting and Comment");
  const viewer = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(SelectionMenu, {
        editor: {},
        active: null,
        canComment: false,
        canFormat: false,
        onComment: () => {},
      }),
    ),
  );
  assert.equal(viewer, "", "a viewer does not see the selection menu");
});

test("the page comment panel reports loading, error, empty and ready", async () => {
  const { commentPanelStatus } = await import("../apps/dashboard/src/query/comments.ts");
  const failure = { ok: false as const, error: "down", code: "network", signInRequired: false };
  const list = { ok: true as const, value: { canComment: true, comments: [] } };
  const one = {
    ok: true as const,
    value: {
      canComment: true,
      comments: [
        {
          id: "c1",
          authorId: "u1",
          author,
          anchor: {
            kind: "element" as const,
            selector: "p",
            textHint: "Hi",
            point: { x: 0.5, y: 0.5 },
            viewportWidth: 800,
          },
          quotedText: "",
          body: "Hi",
          resolvedAt: null,
          createdAt: new Date().toISOString(),
          canDelete: false,
          replies: [],
          tabId: null,
        },
      ],
    },
  };
  assert.equal(commentPanelStatus({ data: undefined, isError: false }), "loading");
  assert.equal(commentPanelStatus({ data: undefined, isError: true }), "error");
  assert.equal(commentPanelStatus({ data: failure, isError: false }), "error");
  assert.equal(commentPanelStatus({ data: list, isError: false }), "empty");
  assert.equal(commentPanelStatus({ data: one, isError: false }), "ready");
  const page = readFileSync(new URL("../apps/dashboard/src/view/HtmlViewPage.tsx", import.meta.url), "utf8");
  assert.match(page, /status=\{commentPanelStatus\(comments\)\}/);
  assert.match(page, /onRetry=\{\(\) => \{\s*void comments\.refetch\(\);\s*\}\}/);
});

test("a thread link opens comments even when the reader hid them", () => {
  assert.equal(initialArtifactPanel({ storedVisible: true, hash: "", narrow: false }), "comments");
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "", narrow: false }), null);
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "#c-abc123", narrow: false }), "comments");
  assert.equal(initialArtifactPanel({ storedVisible: false, hash: "#elsewhere", narrow: false }), null);
});

test("threads are ordered by content position then pin number and unplaced threads form their own group", () => {
  const threads = [
    thread({ id: "unplaced" }),
    thread({ id: "second", resolvedAt: "2026-01-02T00:00:00.000Z" }),
    thread({ id: "first" }),
    thread({ id: "tie-b" }),
    thread({ id: "tie-a" }),
  ];
  const positions: Record<string, CommentAnchorPosition> = {
    first: { top: 10, number: 4 },
    second: { top: 20, number: 1 },
    "tie-a": { top: 10, number: 2 },
    "tie-b": { top: 10, number: 3 },
    unplaced: { top: null, number: 5 },
  };
  const openOnly = orderCommentThreads(threads, positions, false);
  assert.deepEqual(
    openOnly.located.map((entry) => entry.id),
    ["tie-a", "tie-b", "first"],
  );
  assert.deepEqual(
    openOnly.unplaced.map((entry) => entry.id),
    ["unplaced"],
  );
  const withResolved = orderCommentThreads(threads, positions, true);
  assert.deepEqual(
    withResolved.located.map((entry) => entry.id),
    ["tie-a", "tie-b", "first", "second"],
  );
});

test("the first open thread is drawn active only when no thread was chosen", () => {
  const ordered = orderCommentThreads(
    [thread({ id: "a", resolvedAt: "2026-01-02T00:00:00.000Z" }), thread({ id: "b" }), thread({ id: "c" })],
    { a: { top: 1, number: 1 }, b: { top: 2, number: 2 }, c: { top: 3, number: 3 } },
    true,
  );
  assert.equal(defaultActiveCommentId(ordered, null), "b");
  assert.equal(defaultActiveCommentId(ordered, "c"), "c");
  assert.equal(defaultActiveCommentId(ordered, "missing"), "b");
  assert.equal(defaultActiveCommentId({ located: [], unplaced: [] }, null), null);
});

test("the time label reads now, minutes, hours, days and the date after seven days", () => {
  const base = new Date(2026, 11, 3, 12, 0, 0);
  const now = base.getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(commentTimeLabel(ago(0), now), "now");
  assert.equal(commentTimeLabel(ago(30_000), now), "now");
  assert.equal(commentTimeLabel(ago(10 * 60_000), now), "10 min");
  assert.equal(commentTimeLabel(ago(2 * 60 * 60_000), now), "2 h");
  assert.equal(commentTimeLabel(ago(3 * 24 * 60 * 60_000), now), "3 d");
  assert.equal(
    commentTimeLabel(new Date(2026, 11, 3, 12, 0, 0).toISOString(), new Date(2026, 11, 11, 12, 0, 0).getTime()),
    "Dec 3",
  );
  assert.equal(commentTimeLabel("not-a-date", now), "");
});

test("each role sees only its permitted controls in the active card", () => {
  const active = thread({
    id: "t1",
    canDelete: true,
    replies: [{ id: "r1", author, body: "Reply", createdAt: new Date().toISOString(), canDelete: true }],
  });
  const viewer = renderPanel({ threads: [active], activeId: "t1", canComment: false, onDelete: () => null });
  assert.equal(viewer.includes('aria-label="Reply"'), false);
  assert.equal(viewer.includes('aria-label="Resolve this comment"'), false);
  assert.equal(viewer.includes('aria-label="Delete this comment"'), false);
  assert.equal(viewer.includes('aria-label="Delete this reply"'), false);
  const commenter = renderPanel({
    threads: [active],
    activeId: "t1",
    canComment: true,
    onResolve: () => null,
    onReply: () => null,
    onDelete: () => null,
  });
  assert.match(commenter, /aria-label="Reply"/);
  assert.match(commenter, /aria-label="Resolve this comment"/);
  assert.match(commenter, /aria-label="Delete this comment"/);
  assert.match(commenter, /aria-label="Delete this reply"/);
  const editor = renderPanel({
    threads: [active],
    activeId: "t1",
    canComment: true,
    onResolve: () => null,
    onReply: () => null,
    onDelete: () => null,
    viewerId: "u9",
  });
  assert.match(editor, /aria-label="Delete this comment"/);
  assert.match(editor, /aria-label="Delete this reply"/);
});

test("resolved threads show the reopen action and reopened threads show resolve", () => {
  const resolved = thread({ id: "t1", resolvedAt: new Date().toISOString() });
  const withResolved = renderPanel({
    threads: [resolved],
    showResolved: true,
    activeId: "t1",
    canComment: true,
    onResolve: () => null,
  });
  assert.match(withResolved, />Resolved</);
  assert.match(withResolved, /aria-label="Reopen this comment"/);
  const reopened = renderPanel({
    threads: [thread({ id: "t2" })],
    activeId: "t2",
    canComment: true,
    onResolve: () => null,
  });
  assert.match(reopened, /aria-label="Resolve this comment"/);
});

test("the panel renders loading, load error, empty and new comment states", () => {
  const loading = renderPanel({ status: "loading" });
  assert.equal((loading.match(/data-comment-skeleton/g) ?? []).length, 2);
  const failed = renderPanel({ status: "error", onRetry: () => {} });
  assert.match(failed, /Could not load comments\./);
  assert.match(failed, /aria-label="Retry"|>Retry</);
  const empty = renderPanel({ status: "empty" });
  assert.match(empty, /No open comments/);
  const draft = renderPanel({
    threads: [],
    draft: { quotedText: "Quoted line" },
    onSubmitDraft: () => null,
    onCancelDraft: () => {},
    autoFocusDraft: true,
  });
  assert.match(draft, /Quoted line/);
  assert.match(draft, /aria-label="Comment"/);
  assert.match(draft, /placeholder="Add a comment"/);
  assert.match(draft, /aria-label="Send"/);
  assert.match(draft, /aria-label="Discard"/);
  assert.match(draft, /data-comment-draft="empty"/);
  assert.match(draft, /data-comment-input="empty"/);
  assert.match(draft, /aria-label="Send"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Send"/);
  const draftQuote = /<blockquote[^>]*>Quoted line<\/blockquote>/.exec(draft)?.[0] ?? "";
  assert.match(draftQuote, /\bmt-0\b/, "the first quote in the new card has no top margin");
  assert.doesNotMatch(draftQuote, /\bmt-1\.5\b/);
  const threadHtml = renderPanel({
    threads: [thread({ id: "changed", stale: true, staleLabel: "Text changed" })],
    activeId: "changed",
  });
  const threadQuote = /<blockquote[^>]*>quoted text<\/blockquote>/.exec(threadHtml)?.[0] ?? "";
  assert.match(threadQuote, /\bmt-1\.5\b/, "a quote inside a thread card keeps its 6px top margin");
});

test("the panel groups unplaced threads under No location and marks the first open one active by default", () => {
  const html = renderPanel({
    threads: [
      thread({ id: "orphan", body: "Orphan body", stale: true, staleLabel: "Thread 2 points nowhere." }),
      thread({ id: "placed", body: "Placed body" }),
    ],
    anchors: { placed: 10 },
    activeId: null,
    status: "ready",
  });
  assert.ok(html.indexOf("Placed body") < html.indexOf("No location"), "placed threads precede the group title");
  assert.ok(html.indexOf("No location") < html.indexOf("Orphan body"));
  assert.match(html, /<h3[^>]*>No location<\/h3>/);
  assert.match(
    html,
    /data-comment-card-id="placed"[^>]*data-active="true"|data-active="true"[^>]*data-comment-card-id="placed"/,
  );
  assert.match(html, /Thread 2 points nowhere\./);
});

test("the panel source wires the resolved toast and the head resolved action", () => {
  const source = readFileSync(
    new URL("../apps/dashboard/src/components/comments/comments-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /Comment resolved/);
  assert.match(source, /label="Show resolved comments"/);
  assert.match(source, /pressed=\{showResolved\}/);
  assert.match(source, /window\.confirm\(message\)/);
});
