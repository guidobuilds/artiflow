import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import {
  applyDocDocumentBatch,
  type DocAnchor,
  type DocDocumentOperation,
} from "@artiflow/domain/doc-operations";
import {
  DOC_COMMENT_ANCHOR_KIND,
  docCommentReadAt,
  docDocAnchorOf,
  docImageRegionIsValid,
  docLineAnchorFromSelection,
  docNodeAnchorOf,
  docTextAnchorFromSelection,
  formatMentionToken,
  markDocCommentRead,
  mentionIdsOfCommentBody,
  normalizeReactionEmoji,
  resolveDocCommentAnchor,
  summarizeDocReactions,
  toggleDocReaction,
  validateDocCommentAnchor,
  type DocCommentAnchor,
} from "@artiflow/domain/doc-comments";
import { retargetDocCommentAnchor } from "../apps/api/src/domain/comments/doc-comment-support.ts";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = {
  paragraph: nodeIdOf(1),
  code: nodeIdOf(2),
  table: nodeIdOf(3),
  headerRow: nodeIdOf(4),
  headerCell: nodeIdOf(5),
  priceRow: nodeIdOf(6),
  priceCell: nodeIdOf(7),
  noteRow: nodeIdOf(8),
  noteCell: nodeIdOf(9),
  image: nodeIdOf(10),
};

const rawState = (): Record<string, unknown> => ({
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
        content: [{ type: "text", text: "const one = 1;\nconst two = 2;\nconst three = 3;" }],
      },
      {
        type: "table",
        attrs: { nodeId: ids.table, columns: [{ key: "price", label: "Price", type: "text", formula: null }] },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: ids.headerRow },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: ids.headerCell },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeIdOf(11) }, content: [{ type: "text", text: "Price" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: ids.priceRow },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: ids.priceCell },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeIdOf(12) }, content: [{ type: "text", text: "$15.000" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: ids.noteRow },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: ids.noteCell },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeIdOf(13) }, content: [{ type: "text", text: "Note" }] },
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
          sha256: "a".repeat(64),
          alt: "Cafeteria facade",
          caption: "Street sign",
          width: 640,
          alignment: "center",
        },
      },
    ],
  },
});

const stateOf = (): DocState => {
  const result = validateDocState(rawState());
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
  if (!result.ok) throw new Error("invalid fixture");
  return result.value;
};

const apply = (state: DocState, anchors: DocAnchor[], operations: DocDocumentOperation[]) => {
  const outcome = applyDocDocumentBatch({
    artifactId: "artifact-1",
    tabs: [{ tabId: "main", state, seq: 1, anchors }],
    operations,
  });
  assert.equal(outcome.ok, true, outcome.ok ? "" : JSON.stringify(outcome.error));
  if (!outcome.ok) throw new Error("operation failed");
  return outcome.value;
};

test("text anchors distinguish repeated text and remap through the B2 reducer", () => {
  const state = stateOf();
  const second = docTextAnchorFromSelection({
    state,
    tabId: "main",
    nodeId: ids.paragraph,
    start: 19,
    end: 26,
  });
  assert.equal(second.ok, true);
  assert.equal(second.ok && second.value.quotedText, "palabra");
  assert.equal(second.ok && second.value.start, 19);
  const first = docTextAnchorFromSelection({ state, tabId: "main", nodeId: ids.paragraph, start: 4, end: 11 });
  assert.equal(first.ok, true);
  assert.notEqual(second.ok && second.value.start, first.ok && first.value.start);

  const docAnchor = docDocAnchorOf({
    id: "comment-1",
    tabId: "main",
    anchor: (second as { value: DocCommentAnchor }).value,
  });
  const edited = apply(
    state,
    [docAnchor],
    [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 1,
        operations: [
          {
            op: "replace_range",
            target: { nodeId: ids.paragraph },
            start: 0,
            end: 2,
            content: [{ type: "text", text: "XX" }],
          },
        ],
      },
    ],
  );
  const tab = edited.tabs[0]!;
  const shifted = tab.anchors.find((anchor) => anchor.id === "comment-1")!;
  assert.equal(shifted.target.kind, "text");
  assert.equal(shifted.target.kind === "text" && shifted.target.start, 19);
  const resolved = resolveDocCommentAnchor({
    state: tab.state,
    anchor: (second as { value: DocCommentAnchor }).value,
    docAnchor: shifted,
  });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.orphaned, false);
  assert.equal(resolved.anchor.quotedText, "palabra");

  const deleted = apply(tab.state, tab.anchors, [
    {
      kind: "tab_batch",
      tabId: "main",
      baseSeq: 1,
      operations: [{ op: "delete_node", node: { nodeId: ids.paragraph } }],
    },
  ]);
  assert.equal(
    deleted.tabs[0]!.anchors.some((anchor) => anchor.id === "comment-1"),
    false,
  );
  const orphan = resolveDocCommentAnchor({
    state: deleted.tabs[0]!.state,
    anchor: (second as { value: DocCommentAnchor }).value,
    docAnchor: null,
  });
  assert.equal(orphan.resolved, false);
  assert.equal(orphan.orphaned, true);
  assert.equal(orphan.anchor.quotedText, "palabra");

  const overlapped = apply(
    state,
    [docAnchor],
    [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 1,
        operations: [
          {
            op: "replace_range",
            target: { nodeId: ids.paragraph },
            start: 19,
            end: 22,
            content: [],
          },
        ],
      },
    ],
  );
  assert.equal(overlapped.tabs[0]!.anchors.length, 0);
  const orphanByReplace = resolveDocCommentAnchor({
    state: overlapped.tabs[0]!.state,
    anchor: (second as { value: DocCommentAnchor }).value,
    docAnchor: null,
  });
  assert.equal(orphanByReplace.resolved, false);
  assert.equal(orphanByReplace.orphaned, true);
  assert.equal(orphanByReplace.anchor.quotedText, "palabra");
});

test("text anchors respect Unicode boundaries and refuse a mismatched quote", () => {
  const state = stateOf();
  const surrogate = validateDocState({
    ...rawState(),
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: ids.paragraph },
          content: [{ type: "text", text: "a😀b" }],
        },
      ],
    },
  });
  assert.equal(surrogate.ok, true);
  if (!surrogate.ok) return;
  const split = validateDocCommentAnchor(surrogate.value, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "text",
    start: 1,
    end: 3,
    quotedText: "😀",
  });
  assert.equal(split.ok, true);
  const inside = validateDocCommentAnchor(surrogate.value, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "text",
    start: 2,
    end: 4,
    quotedText: "b",
  });
  assert.equal(inside.ok, false);
  assert.equal(inside.ok === false && inside.reason, "invalid_anchor");
  const mismatch = validateDocCommentAnchor(state, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "text",
    start: 4,
    end: 12,
    quotedText: "palabra",
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.ok === false && mismatch.reason, "anchor_mismatch");
  const tooLarge = validateDocCommentAnchor(state, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "block",
    quotedText: "x".repeat(2001),
  });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.ok === false && tooLarge.reason, "too_large");
});

test("line anchors follow the quoted code line when lines move and orphan when it vanishes", () => {
  const state = stateOf();
  const line = docLineAnchorFromSelection({ state, tabId: "main", nodeId: ids.code, line: 2 });
  assert.equal(line.ok, true);
  if (!line.ok) return;
  assert.equal(line.value.targetKind, "line");
  assert.equal(line.value.quotedText, "const two = 2;");
  const resolved = resolveDocCommentAnchor({
    state,
    anchor: line.value,
    docAnchor: docDocAnchorOf({ id: "c-line", tabId: "main", anchor: line.value }),
  });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.anchor.line, 2);

  const moved = validateDocState({
    ...rawState(),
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
          content: [{ type: "text", text: "const three = 3;\nconst two = 2;" }],
        },
      ],
    },
  });
  assert.equal(moved.ok, true);
  if (!moved.ok) return;
  const found = resolveDocCommentAnchor({ state: moved.value, anchor: line.value, docAnchor: null });
  assert.equal(found.resolved, true);
  assert.equal(found.anchor.line, 2);
  const goneState = validateDocState({
    ...rawState(),
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "codeBlock",
          attrs: { nodeId: ids.code, language: "ts" },
          content: [{ type: "text", text: "const one = 1;" }],
        },
      ],
    },
  });
  assert.equal(goneState.ok, true);
  if (!goneState.ok) return;
  const gone = resolveDocCommentAnchor({ state: goneState.value, anchor: line.value, docAnchor: null });
  assert.equal(gone.resolved, false);
  assert.equal(gone.orphaned, true);
});

test("cell anchors follow their cell when a row moves and duplicate never copies the thread", () => {
  const state = stateOf();
  const cell = docNodeAnchorOf({ state, tabId: "main", nodeId: ids.priceCell, targetKind: "cell" });
  assert.equal(cell.ok, true);
  if (!cell.ok) return;
  assert.equal(cell.value.quotedText, "$15.000");
  const docAnchor = docDocAnchorOf({ id: "c-cell", tabId: "main", anchor: cell.value });
  const moved = apply(
    state,
    [docAnchor],
    [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 1,
        operations: [{ op: "move_table_row", table: { nodeId: ids.table }, row: { nodeId: ids.priceRow }, toIndex: 2 }],
      },
    ],
  );
  const tab = moved.tabs[0]!;
  assert.deepEqual(tab.anchors[0]?.target, { kind: "node", nodeId: ids.priceCell });
  const resolved = resolveDocCommentAnchor({
    state: tab.state,
    anchor: cell.value,
    docAnchor: tab.anchors[0],
  });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.anchor.nodeId, ids.priceCell);

  const duplicated = apply(tab.state, tab.anchors, [
    {
      kind: "tab_batch",
      tabId: "main",
      baseSeq: 1,
      operations: [
        {
          op: "copy_node",
          source: { nodeId: ids.table },
          destination: { after: { nodeId: ids.table } },
          idMap: {
            [ids.table]: nodeIdOf(100),
            [ids.headerRow]: nodeIdOf(101),
            [ids.headerCell]: nodeIdOf(102),
            [ids.priceRow]: nodeIdOf(103),
            [ids.priceCell]: nodeIdOf(104),
            [ids.noteRow]: nodeIdOf(105),
            [ids.noteCell]: nodeIdOf(106),
            [nodeIdOf(11)]: nodeIdOf(111),
            [nodeIdOf(12)]: nodeIdOf(112),
            [nodeIdOf(13)]: nodeIdOf(113),
          },
        },
      ],
    },
  ]);
  assert.deepEqual(
    duplicated.tabs[0]!.anchors.map((anchor) => anchor.id),
    ["c-cell"],
  );
  assert.equal(duplicated.tabs[0]!.anchors[0]?.target.nodeId, ids.priceCell);
});

test("image region anchors validate ratios and survive node moves while replacement orphans them", () => {
  const state = stateOf();
  const image = docNodeAnchorOf({
    state,
    tabId: "main",
    nodeId: ids.image,
    targetKind: "image",
    region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
  });
  assert.equal(image.ok, true);
  if (!image.ok) return;
  assert.equal(image.value.quotedText, "Street sign");
  assert.equal(docImageRegionIsValid({ x: 0.8, y: 0.2, width: 0.3, height: 0.4 }), false);
  const invalid = docNodeAnchorOf({
    state,
    tabId: "main",
    nodeId: ids.image,
    targetKind: "image",
    region: { x: 0.1, y: 0.1, width: 0, height: 0.2 },
  });
  assert.equal(invalid.ok, false);
  const docAnchor = docDocAnchorOf({ id: "c-image", tabId: "main", anchor: image.value });
  const moved = apply(
    state,
    [docAnchor],
    [
      {
        kind: "tab_batch",
        tabId: "main",
        baseSeq: 1,
        operations: [{ op: "move_node", node: { nodeId: ids.image }, destination: { parent: "doc", index: 0 } }],
      },
    ],
  );
  const tab = moved.tabs[0]!;
  assert.equal(tab.anchors[0]?.target.nodeId, ids.image);
  const resolved = resolveDocCommentAnchor({ state: tab.state, anchor: image.value, docAnchor: tab.anchors[0] });
  assert.equal(resolved.resolved, true);
  assert.deepEqual(resolved.anchor.region, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });

  const removed = apply(tab.state, tab.anchors, [
    { kind: "tab_batch", tabId: "main", baseSeq: 1, operations: [{ op: "delete_node", node: { nodeId: ids.image } }] },
  ]);
  assert.equal(removed.tabs[0]!.anchors.length, 0);
  const orphan = resolveDocCommentAnchor({
    state: removed.tabs[0]!.state,
    anchor: image.value,
    docAnchor: null,
  });
  assert.equal(orphan.resolved, false);
  assert.equal(orphan.orphaned, true);
});

test("reactions toggle, read receipts and mentions stay local and never grant access", () => {
  assert.equal(normalizeReactionEmoji("👍"), "👍");
  assert.equal(normalizeReactionEmoji(""), null);
  assert.equal(normalizeReactionEmoji("a b"), null);
  let reactions = toggleDocReaction([], { emoji: "👍", userId: "u1" });
  reactions = toggleDocReaction(reactions, { emoji: "👍", userId: "u2" });
  assert.deepEqual(summarizeDocReactions(reactions, "u1"), [{ emoji: "👍", count: 2, reacted: true }]);
  reactions = toggleDocReaction(reactions, { emoji: "👍", userId: "u1" });
  assert.deepEqual(summarizeDocReactions(reactions, "u1"), [{ emoji: "👍", count: 1, reacted: false }]);

  const receipts = markDocCommentRead([], { userId: "u1", readAt: "2026-12-20T10:00:00.000Z" });
  assert.equal(docCommentReadAt(receipts, "u1"), "2026-12-20T10:00:00.000Z");
  assert.equal(docCommentReadAt(receipts, "u2"), null);
  const next = markDocCommentRead(receipts, { userId: "u1", readAt: "2026-12-20T11:00:00.000Z" });
  assert.equal(next.length, 1);
  assert.equal(docCommentReadAt(next, "u1"), "2026-12-20T11:00:00.000Z");

  const body = `Hola ${formatMentionToken("Ana", "user-ana")} y @[Luis](mention:user-luis)`;
  assert.deepEqual(mentionIdsOfCommentBody(body), ["user-ana", "user-luis"]);
  assert.deepEqual(mentionIdsOfCommentBody("sin menciones"), []);
});

test("retargeting a comment anchor follows a relocated doc draft anchor", () => {
  const stored = {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: "main",
    nodeId: ids.paragraph,
    targetKind: "text",
    start: 19,
    end: 26,
    quotedText: "palabra",
  };
  const next = retargetDocCommentAnchor(stored, {
    id: "comment-1",
    type: "comment",
    tabId: "main",
    target: { kind: "text", nodeId: ids.paragraph, start: 25, end: 32 },
  });
  assert.deepEqual(next, { ...stored, start: 25, end: 32 });
  const movedTab = retargetDocCommentAnchor(stored, {
    id: "comment-1",
    type: "comment",
    tabId: "notes",
    target: { kind: "node", nodeId: ids.image },
  });
  assert.equal(movedTab?.tabId, "notes");
  assert.equal(movedTab?.nodeId, ids.image);
  assert.equal(movedTab?.targetKind, "text");
  assert.equal(
    retargetDocCommentAnchor(
      { kind: "block" },
      {
        id: "comment-1",
        type: "comment",
        tabId: "main",
        target: { kind: "node", nodeId: ids.image },
      },
    ),
    null,
  );
});
