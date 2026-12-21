import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { DocV2State } from "@artiflow/domain/doc-v2";
import {
  assignComment,
  createComment,
  markCommentRead,
  parseComments,
  reactToComment,
  relinkComment,
  updateComment,
} from "../apps/dashboard/src/comments-api.ts";
import {
  docV2AnchorAtSelection,
  docV2ImageAssetOf,
  docV2ImageRegionAnchor,
} from "../apps/dashboard/src/doc-v2/doc-v2-comment-anchors.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = {
  paragraph: nodeIdOf(1),
  code: nodeIdOf(2),
  cell: nodeIdOf(3),
  image: nodeIdOf(4),
  cellP: nodeIdOf(5),
};

const stateOf = (): DocV2State => ({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: ids.paragraph },
        content: [{ type: "text", text: "Una palabra y otra palabra." }],
      },
      {
        type: "codeBlock",
        attrs: { nodeId: ids.code, language: "ts" },
        content: [{ type: "text", text: "const one = 1;\nconst two = 2;" }],
      },
      {
        type: "table",
        attrs: { nodeId: nodeIdOf(6), columns: [{ key: "c", label: "C", type: "text", formula: null }] },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: nodeIdOf(7) },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: ids.cell },
                content: [
                  { type: "paragraph", attrs: { nodeId: ids.cellP }, content: [{ type: "text", text: "$15.000" }] },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "image",
        attrs: {
          nodeId: ids.image,
          kind: "asset",
          sha256: "c".repeat(64),
          alt: "Cafeteria",
          caption: null,
          width: 640,
          alignment: null,
        },
      },
    ],
  },
});

type FakeNode = {
  type: { name: string };
  attrs: Record<string, unknown>;
  text: string;
  textContent: string;
  textBetween: (from: number, to: number) => string;
};

const fakeNode = (name: string, attrs: Record<string, unknown>, text = ""): FakeNode => ({
  type: { name },
  attrs,
  text,
  textContent: text,
  textBetween: (from: number, to: number) => text.slice(from, to),
});

const fakeEditorOf = (
  stack: FakeNode[],
  fromOffset: number,
  selection: { from: number; to: number; node?: FakeNode },
) => {
  const parent = stack[stack.length - 1]!;
  const $from = {
    parent,
    parentOffset: fromOffset,
    depth: stack.length,
    node: (depth: number) => stack[depth - 1]!,
    sameParent: () => true,
  };
  const $to = { ...$from, parentOffset: selection.to };
  return {
    isDestroyed: false,
    state: {
      selection: {
        ...selection,
        $from,
        $to,
      },
    },
  } as never;
};

test("doc-v2 selection finds text, repeated occurrence, line, cell and image anchors", () => {
  const state = stateOf();
  const paragraph = fakeNode("paragraph", { nodeId: ids.paragraph }, "Una palabra y otra palabra.");
  const textSelection = docV2AnchorAtSelection({
    editor: fakeEditorOf([paragraph], 19, { from: 19, to: 26 }),
    state,
    tabId: "main",
  });
  assert.equal(textSelection?.anchor.kind, "doc-v2");
  assert.equal(textSelection?.anchor.targetKind, "text");
  assert.equal(textSelection?.anchor.start, 19);
  assert.equal(textSelection?.anchor.end, 26);
  assert.equal(textSelection?.anchor.quotedText, "palabra");

  const code = fakeNode("codeBlock", { nodeId: ids.code }, "const one = 1;\nconst two = 2;");
  const lineSelection = docV2AnchorAtSelection({
    editor: fakeEditorOf([code], 20, { from: 20, to: 20 }),
    state,
    tabId: "main",
  });
  assert.equal(lineSelection?.anchor.targetKind, "line");
  assert.equal(lineSelection?.anchor.line, 2);
  assert.equal(lineSelection?.anchor.quotedText, "const two = 2;");

  const cellP = fakeNode("paragraph", { nodeId: ids.cellP }, "$15.000");
  const cell = fakeNode("tableCell", { nodeId: ids.cell }, "$15.000");
  const cellSelection = docV2AnchorAtSelection({
    editor: fakeEditorOf([cell, cellP], 2, { from: 2, to: 2 }),
    state,
    tabId: "main",
  });
  assert.equal(cellSelection?.anchor.targetKind, "cell");
  assert.equal(cellSelection?.anchor.nodeId, ids.cell);

  const image = fakeNode("image", { nodeId: ids.image });
  const imageSelection = docV2AnchorAtSelection({
    editor: fakeEditorOf([image], 0, { from: 1, to: 1, node: image }),
    state,
    tabId: "main",
  });
  assert.equal(imageSelection?.anchor.targetKind, "image");
  assert.equal(imageSelection?.anchor.nodeId, ids.image);
  assert.equal(imageSelection?.anchor.quotedText, "Cafeteria");

  const emptyParagraph = fakeNode("paragraph", { nodeId: ids.paragraph }, "Una palabra y otra palabra.");
  const block = docV2AnchorAtSelection({
    editor: fakeEditorOf([emptyParagraph], 0, { from: 0, to: 0 }),
    state,
    tabId: "main",
  });
  assert.equal(block?.anchor.targetKind, "block");
});

test("image region anchors are built from a validated normalized rectangle", () => {
  const state = stateOf();
  const context = docV2ImageRegionAnchor({
    state,
    tabId: "main",
    nodeId: ids.image,
    region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
  });
  assert.equal(context?.anchor.targetKind, "image");
  assert.deepEqual(context?.anchor.region, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
  assert.equal(context?.targetLabel, "Image region");
  assert.equal(
    docV2ImageRegionAnchor({
      state,
      tabId: "main",
      nodeId: ids.image,
      region: { x: 0.9, y: 0.2, width: 0.3, height: 0.4 },
    }),
    null,
  );
  assert.deepEqual(docV2ImageAssetOf(state, ids.image), { sha256: "c".repeat(64), alt: "Cafeteria" });
  assert.equal(docV2ImageAssetOf(state, ids.paragraph), null);
});

test("comment client parses doc-v2 anchors, thread metadata and sends extended mutations", async () => {
  const anchor = {
    kind: "doc-v2" as const,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "text" as const,
    start: 19,
    end: 26,
    quotedText: "palabra",
  };
  const payload = {
    canComment: true,
    comments: [
      {
        id: "thread",
        authorId: "author",
        author: { id: "author", name: "Author", image: null },
        anchor,
        quotedText: "palabra",
        body: `Hola @[Ana](mention:ana)`,
        resolvedAt: null,
        createdAt: "2026-12-20T10:00:00.000Z",
        canDelete: true,
        editedAt: null,
        assignee: { id: "ana", name: "Ana", image: null },
        mentions: [{ id: "ana", name: "Ana", image: null }],
        reactions: [{ emoji: "👍", count: 2, reacted: true }],
        read: false,
        orphaned: false,
        unread: true,
        tabId: "main",
        replies: [
          {
            id: "reply",
            authorId: "ana",
            author: { id: "ana", name: "Ana", image: null },
            anchor: null,
            quotedText: "",
            body: "Respuesta",
            resolvedAt: null,
            createdAt: "2026-12-20T10:01:00.000Z",
            canDelete: false,
            read: false,
          },
        ],
      },
    ],
  };
  const parsed = parseComments(payload);
  assert.deepEqual(parsed, payload);
  assert.equal(parsed?.comments[0]?.quotedText, "palabra");
  assert.equal(parsed?.comments[0]?.orphaned, false);
  assert.equal(parsed?.comments[0]?.unread, true);
  assert.equal(parsed?.comments[0]?.replies[0]?.quotedText, "");
  assert.equal(
    parseComments({
      ...payload,
      comments: [{ ...payload.comments[0], reactions: [{ emoji: "👍", count: 0, reacted: true }] }],
    }),
    null,
  );

  const original = globalThis.fetch;
  const calls: { path: string; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ path: String(input), init });
    return new Response(JSON.stringify({ id: "thread" }), { status: 200 });
  };
  try {
    assert.equal((await createComment("doc", { anchor, body: "Hola", tabId: "main", mentionIds: ["ana"] })).ok, true);
    assert.equal((await updateComment("doc", "thread", "Editado")).ok, true);
    assert.equal((await assignComment("doc", "thread", "ana")).ok, true);
    assert.equal((await reactToComment("doc", "thread", "👍")).ok, true);
    assert.equal((await markCommentRead("doc", "thread")).ok, true);
    assert.equal((await relinkComment("doc", "thread", anchor)).ok, true);
    assert.deepEqual(
      calls.map(({ path, init }) => [path, init.method]),
      [
        ["/api/artifacts/doc/comments", "POST"],
        ["/api/artifacts/doc/comments/thread", "PATCH"],
        ["/api/artifacts/doc/comments/thread/assign", "POST"],
        ["/api/artifacts/doc/comments/thread/reactions", "POST"],
        ["/api/artifacts/doc/comments/thread/read", "POST"],
        ["/api/artifacts/doc/comments/thread/relink", "POST"],
      ],
    );
    assert.deepEqual(JSON.parse(String(calls[2]?.init.body)), { assigneeId: "ana" });
    assert.deepEqual(JSON.parse(String(calls[3]?.init.body)), { emoji: "👍" });
    assert.deepEqual(JSON.parse(String(calls[5]?.init.body)), { anchor });
  } finally {
    globalThis.fetch = original;
  }
});

test("the doc-v2 editor mounts the isolated comments module with the expected user controls", () => {
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const component = read("../apps/dashboard/src/doc-v2/doc-v2-comments.tsx");
  const anchors = read("../apps/dashboard/src/doc-v2/doc-v2-comment-anchors.ts");
  const picker = read("../apps/dashboard/src/doc-v2/doc-v2-image-region.tsx");
  const ui = read("../apps/dashboard/src/doc-v2/doc-v2-editor-ui.tsx");
  assert.match(page, /import \{[^}]*\bDocV2Comments\b[^}]*\} from "\.\/doc-v2-comments\.tsx"/);
  assert.match(page, /<DocV2Comments/);
  assert.match(page, /commentLocked=\{localPermissionLost \|\| embed\}/);
  assert.equal(page.includes("initialDocument.readOnly === true"), false);
  assert.match(page, /state=\{localState\}/);
  assert.match(component, /aria-label="Comments panel"/);
  assert.match(component, /aria-label="New comment"/);
  assert.match(component, /placeholder="Write a comment…"/);
  assert.match(component, /aria-label="Mention someone"/);
  assert.match(component, /aria-label="Assign thread"/);
  assert.match(component, /aria-label=\{`React with \$\{emoji\}`\}/);
  assert.match(component, /Relink to selection/);
  assert.match(component, /Mark as read/);
  assert.match(component, /Copy link/);
  assert.match(component, /Open thread by/);
  assert.match(anchors, /parent\.textBetween\(start, end, undefined, "\\uFFFC"\)/);
  assert.match(anchors, /targetKind: "line"/);
  assert.match(anchors, /targetKind: "cell"/);
  assert.match(anchors, /blockAnchor\(state, tabId, nodeId, "image"\)/);
  assert.match(component, /Pick image region/);
  assert.match(component, /Custom emoji/);
  assert.match(component, /documentSeq/);
  assert.match(component, /readCommentsVisible\(storage, false\)/);
  assert.match(component, /<DocV2ImageRegionPicker/);
  assert.match(picker, /aria-label="Pick image region"/);
  assert.match(picker, /data-docv2-region-box=""/);
  assert.match(picker, /onPointerDown/);
  assert.match(page, /<DocV2ImageDialog/);
  assert.match(page, /insertImageBlockAfter\(/);
  assert.match(page, /uploadDocV2Image\(/);
  assert.match(ui, /aria-label="Insert image"/);
  assert.match(ui, /aria-label="Image file"/);
});
