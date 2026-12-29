import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { insertCommentMention, readCommentText } from "../packages/domain/src/comments/comment-mention-text.ts";
import { commentActionError } from "../apps/dashboard/src/components/comments/comment-errors.ts";
import { deleteQuestion } from "../apps/dashboard/src/components/comments/comment-thread-tools.ts";
import {
  commentTriggerAfter,
  followCommentTrigger,
} from "../apps/dashboard/src/components/comments/comment-trigger.ts";
import type { CommentThread } from "../apps/dashboard/src/components/comments/comment-types.ts";
import { listCommentThreads, threadAfter } from "../apps/dashboard/src/components/comments/comments-order.ts";

const server = await createServer({
  configFile: fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url)),
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});
let panelModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let selectModule: Record<string, unknown>;
let docModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/components/comments/comments-panel.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  selectModule = await server.ssrLoadModule("/src/components/comments/comment-people-select.tsx");
  docModule = await server.ssrLoadModule("/src/doc/doc-comments.tsx");
} catch (error) {
  await server.close();
  throw error;
}
after(async () => {
  await server.close();
});

const CommentsPanel = panelModule.CommentsPanel as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
type People = {
  people: { id: string; name: string; image: null }[];
  status: string;
  reload: () => void;
  viewerId: string;
  isOwner: boolean;
};
const peopleSelectStatus = selectModule.peopleSelectStatus as (
  people: People,
) => { tone: string; text: string; action?: { label: string; onSelect: () => void } } | undefined;
const peopleSelectOptions = selectModule.peopleSelectOptions as (
  people: People["people"],
  viewerId: string,
) => { value: string; label: string; meta?: string }[];
const linkedDocThread = docModule.linkedDocThread as (hash: string) => string | null;
const docThreadUnread = docModule.docThreadUnread as (thread: unknown, viewerId: string) => boolean;

const ann = { id: "ann-0001", name: "Ann", image: null };
const ben = { id: "ben-0002", name: "Ben", image: null };
const people = (patch: Partial<People> = {}): People => ({
  people: [ann, ben],
  status: "ready",
  reload: () => {},
  viewerId: ann.id,
  isOwner: true,
  ...patch,
});
const thread = (patch: Partial<CommentThread> & { id: string }): CommentThread => ({
  author: ben,
  quotedText: "quoted text",
  body: "Body",
  createdAt: new Date(2026, 0, 1).toISOString(),
  resolvedAt: null,
  canDelete: true,
  replies: [],
  assignee: null,
  reactions: [],
  ...patch,
});
const saved = async (): Promise<null> => null;
const render = (patch: Record<string, unknown> = {}, tools: Record<string, unknown> = {}): string =>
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
        canComment: true,
        viewerId: ann.id,
        onResolve: saved,
        onReply: saved,
        onDelete: saved,
        tools: {
          people: people(),
          canWrite: true,
          onEdit: saved,
          onAssign: saved,
          onReact: saved,
          onAttach: saved,
          onCopyLink: () => {},
          onQuote: () => {},
          targetName: () => "On this text",
          ...tools,
        },
        ...patch,
      }),
    ),
  );

const typed = (before: string, after: string) =>
  commentTriggerAfter(before, { value: { text: after, mentions: [] }, caret: after.length });

test("the @ menu opens only for one @ typed at the start of a line or after a space", () => {
  assert.deepEqual(typed("", "@"), { from: 0, query: "" });
  assert.deepEqual(typed("Hi ", "Hi @"), { from: 3, query: "" });
  assert.deepEqual(typed("Hi\n", "Hi\n@"), { from: 3, query: "" });
  assert.equal(typed("ann", "ann@"), null, "an email address stays text");
  assert.equal(typed("", "Hi @"), null, "pasted text does not open the menu");
  assert.equal(typed("Hi @a", "Hi @"), null, "deleting back to @ does not open the menu");
});

test("the @ menu follows the typed letters and closes when the caret leaves them", () => {
  const trigger = { key: 1, from: 3, query: "" };
  const text = (value: string) => ({ text: value, mentions: [] });
  assert.equal(followCommentTrigger(trigger, text("Hi @an"), 6)?.query, "an");
  assert.equal(followCommentTrigger(trigger, text("Hi @"), 4), trigger);
  assert.equal(followCommentTrigger(trigger, text("Hi "), 3), null);
  assert.equal(followCommentTrigger(trigger, text("Hi @an"), 2), null);
  assert.equal(followCommentTrigger(trigger, text("Hi @an\n"), 7), null);
  const { value, caret } = insertCommentMention(readCommentText("Hi @an"), { from: 3, to: 6 }, ann);
  assert.equal(followCommentTrigger(trigger, value, caret), null, "a chosen mention ends the menu");
});

test("open threads come first and focus moves to the next open thread", () => {
  const threads = [
    thread({ id: "a", resolvedAt: "2026-01-02T00:00:00.000Z" }),
    thread({ id: "b" }),
    thread({ id: "c" }),
    thread({ id: "d", resolvedAt: "2026-01-02T00:00:00.000Z" }),
  ];
  const positions = { a: { top: 1, number: 1 }, b: { top: 9, number: 2 }, c: { top: 5, number: 3 } };
  const ids = (showResolved: boolean) => listCommentThreads(threads, positions, showResolved).map((entry) => entry.id);
  assert.deepEqual(ids(false), ["c", "b"]);
  assert.deepEqual(ids(true), ["c", "b", "a", "d"]);
  const listed = listCommentThreads(threads, positions, true);
  assert.equal(threadAfter(listed, "c")?.id, "b");
  assert.equal(threadAfter(listed, "b")?.id, "c", "the last open thread falls back to the one before it");
  assert.equal(threadAfter([threads[1]!], "b"), null);
  assert.equal(threadAfter(listed, "missing"), null);
});

test("the delete question matches what is deleted", () => {
  assert.equal(deleteQuestion(null), "Delete this reply? This cannot be undone.");
  assert.equal(deleteQuestion(0), "Delete this comment? This cannot be undone.");
  assert.equal(deleteQuestion(1), "Delete this comment? Its reply is deleted too. This cannot be undone.");
  assert.equal(deleteQuestion(2), "Delete this comment? Its 2 replies are deleted too. This cannot be undone.");
});

test("a failed action names the action and what to do next", () => {
  for (const [action, lead] of [
    ["sent", "Not sent"],
    ["assigned", "Not assigned"],
    ["resolved", "Not resolved"],
    ["deleted", "Not deleted"],
  ] as const)
    assert.equal(commentActionError(action, "network"), `${lead}. Check your connection and try again.`);
  assert.equal(commentActionError("sent", "forbidden"), "Your access changed. You can no longer do this.");
  assert.equal(commentActionError("resolved", "comment_not_found"), "This comment no longer exists.");
});

test("the people controls say when people are loading, missing or could not load", () => {
  assert.equal(peopleSelectStatus(people()), undefined);
  assert.equal(peopleSelectStatus(people({ status: "loading", people: [] }))?.tone, "loading");
  let reloaded = 0;
  const failed = peopleSelectStatus(people({ status: "error", people: [], reload: () => (reloaded += 1) }));
  assert.equal(failed?.tone, "error");
  assert.equal(failed?.action?.label, "Try again");
  failed?.action?.onSelect();
  assert.equal(reloaded, 1);
  assert.equal(peopleSelectStatus(people({ people: [ann] }))?.tone, "note");
});

test("people with the same name are told apart and the viewer is marked", () => {
  const options = peopleSelectOptions([ann, ben, { ...ben, id: "ben-0003" }], ann.id);
  assert.equal(options[0]?.label, "Ann (you)");
  assert.equal(options[0]?.meta, undefined);
  assert.ok(options[1]?.meta);
  assert.notEqual(options[1]?.meta, options[2]?.meta);
});

test("new and old comment links open the same thread", () => {
  const id = "4bb73e12-7128-4b77-b7ca-e2bcb52d0990";
  assert.equal(linkedDocThread(`#c-${id}`), id);
  assert.equal(linkedDocThread(`#comment-${id}`), id);
  assert.equal(linkedDocThread("#heading"), null);
  assert.equal(linkedDocThread(""), null);
});

test("a thread is unread only for what other people wrote", () => {
  const entry = (authorId: string, read: boolean) => ({ authorId, read, replies: [] as unknown[] });
  const unread = (root: object, replies: object[] = []) => docThreadUnread({ ...root, unread: true, replies }, ann.id);
  assert.equal(unread(entry(ben.id, false)), true);
  assert.equal(unread(entry(ann.id, false)), false);
  assert.equal(unread(entry(ann.id, false), [entry(ben.id, false)]), true);
  assert.equal(unread(entry(ben.id, true), [entry(ann.id, false)]), false);
  assert.equal(docThreadUnread({ ...entry(ben.id, false), unread: false }, ann.id), false);
});

test("cards show names instead of mention codes and say Unread, Edited and Resolved in words", () => {
  const html = render({
    threads: [
      thread({
        id: "a",
        body: "Ask @[Ben](mention:ben-0002) today",
        unread: true,
        editedAt: "2026-01-02T00:00:00.000Z",
      }),
      thread({ id: "b", resolvedAt: "2026-01-02T00:00:00.000Z" }),
    ],
    showResolved: true,
  });
  assert.equal(html.includes("mention:"), false);
  assert.match(html, /@Ben/);
  for (const word of ["Unread", "Edited", "Resolved"]) assert.match(html, new RegExp(`>${word}<`));
  assert.match(html, /aria-pressed="true"[^>]*>(?:<[^>]*>)*Resolved 1/);
  assert.match(html, /aria-label="Resolve thread by Ben"/);
  assert.match(html, /aria-label="Reopen thread by Ben"/);
  assert.equal(html.includes("Mark as read"), false);
});

test("the resolved filter is hidden while nothing is resolved", () => {
  assert.equal(render({ threads: [thread({ id: "a" })] }).includes("Resolved"), false);
  const html = render({ threads: [thread({ id: "b", resolvedAt: "2026-01-02T00:00:00.000Z" })] });
  assert.match(html, /Resolved 1/);
  assert.match(html, /No open comments/);
});

test("a thread whose text was removed is kept and can be attached again", () => {
  const threads = [thread({ id: "a", removed: true })];
  const html = render({ threads });
  assert.match(html, /The commented text was removed\. The thread is kept\./);
  assert.match(html, /Attach to selection/);
  assert.equal(render({ threads }, { canWrite: false }).includes("Attach to selection"), false);
});

test("someone who can only read sees the comments and no controls to change them", () => {
  const html = render(
    { threads: [thread({ id: "a", canDelete: false })], canComment: false, onResolve: undefined, onReply: undefined },
    { canWrite: false },
  );
  assert.match(html, /You can read comments here\. Ask the owner for access to comment\./);
  assert.match(html, /Body/);
  for (const control of ["Resolve thread", "Assign thread", "React to", "Reply to", "Mention someone"])
    assert.equal(html.includes(control), false, control);
});

test("the composer names its target, keeps the failed text and offers Mention and Assign", () => {
  const html = render({
    onSubmitDraft: saved,
    onCancelDraft: () => {},
    draft: {
      key: 1,
      quotedText: "January",
      heading: "On this text",
      body: "Ask @[Ben](mention:ben-0002)",
      onBodyChange: () => {},
      error: "Not sent. Check your connection and try again.",
      assign: { value: ben, onChange: () => {} },
    },
  });
  assert.match(html, /On this text/);
  assert.match(html, /January/);
  assert.match(html, />Ask @Ben<\/textarea>/);
  assert.match(html, /Not sent\. Check your connection and try again\./);
  assert.match(html, /aria-label="Mention someone/);
  assert.match(html, /aria-label="Assign comment/);
  assert.equal(html.includes("mention:"), false);
});

test("loading errors use the same words and offer another try", () => {
  const html = render({ status: "error", onRetry: () => {} });
  assert.match(html, /Could not load comments\./);
  assert.match(html, /Try again/);
});
