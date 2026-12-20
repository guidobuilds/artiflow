import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor, Node } from "@tiptap/core";

import { createInitialDocV2State, editorJsonToDocV2State } from "@artiflow/domain/doc-v2-editor";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import {
  blockLabelOf,
  editorAriaAttributes,
  filterSlashItems,
  INSERT_ITEMS,
  moveSlashIndex,
  normalizeLinkHref,
  STYLE_ITEMS,
} from "../apps/dashboard/src/doc-v2/doc-v2-controls.ts";
import { insertBlockAfter, insertImageBlockAfter, setBlocksType } from "../apps/dashboard/src/doc-v2/doc-v2-actions.ts";
import {
  DocV2LocalHistory,
  changeBetween,
  linkedHeadingTitle,
  titleRenameBetween,
} from "../apps/dashboard/src/doc-v2/doc-v2-history.ts";
import { applyDocV2NodeIds } from "../apps/dashboard/src/doc-v2/doc-v2-editor-identities.ts";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const stateOf = (blocks: ReturnType<typeof paragraph>[]): DocV2State => {
  let next = 100;
  const converted = editorJsonToDocV2State(
    { type: "doc", attrs: { schemaVersion: 1 }, content: blocks },
    { mintNodeId: () => id(next++) },
  );
  assert.equal(converted.ok, true, converted.ok ? "" : converted.error.reason);
  if (!converted.ok) throw new Error("unreachable");
  return converted.value;
};

test("style and insert menus expose every heading level with synchronized labels", () => {
  const styleLabels = STYLE_ITEMS.map((item) => item.label);
  for (let level = 1; level <= 6; level += 1) {
    assert.ok(styleLabels.includes(`Heading ${level}`), `Text style offers Heading ${level}`);
  }
  const insertLabels = INSERT_ITEMS.map((item) => item.label);
  for (let level = 1; level <= 6; level += 1) {
    assert.ok(insertLabels.includes(`Heading ${level}`), `Insert offers Heading ${level}`);
  }
  assert.ok(insertLabels.includes("Image"), "Insert offers Image");
  assert.equal(insertLabels.indexOf("Image") > insertLabels.indexOf("Table"), true);
  assert.equal(blockLabelOf({ type: "heading", attrs: { level: 4 } }), "Heading 4");
  assert.equal(blockLabelOf({ type: "heading", attrs: { level: 1 } }), "Heading 1");
});

test("slash items filter by keyboard query and wrap the active index", () => {
  const headings = filterSlashItems("head");
  assert.equal(
    headings.filter((item) => item.label.startsWith("Heading")).length,
    6,
    "heading query lists every heading level",
  );
  assert.equal(filterSlashItems("quote")[0]?.label, "Quote");
  assert.deepEqual(filterSlashItems("zzz"), []);
  assert.equal(moveSlashIndex(0, 1, 3), 1);
  assert.equal(moveSlashIndex(2, 1, 3), 0);
  assert.equal(moveSlashIndex(0, -1, 3), 2);
  assert.equal(moveSlashIndex(0, 1, 0), 0);
});

test("links without protocol become https and unsafe schemes stay refused", () => {
  assert.equal(normalizeLinkHref("example.com"), "https://example.com");
  assert.equal(normalizeLinkHref("www.example.com/docs?q=1"), "https://www.example.com/docs?q=1");
  assert.equal(normalizeLinkHref("sub.example.co.uk/path#top"), "https://sub.example.co.uk/path#top");
  assert.equal(normalizeLinkHref("https://example.com/a"), "https://example.com/a");
  assert.equal(normalizeLinkHref("mailto:hola@example.com"), "mailto:hola@example.com");
  assert.equal(normalizeLinkHref("/docs/page"), "/docs/page");
  assert.equal(normalizeLinkHref("#section"), "#section");
  assert.equal(normalizeLinkHref("javascript:alert(1)"), null);
  assert.equal(normalizeLinkHref("//evil.example"), null);
  assert.equal(normalizeLinkHref("text with spaces"), null);
});

test("heading conversions keep stable node ids and produce the requested level", () => {
  const state = stateOf([paragraph(id(1), "Uno"), paragraph(id(2), "Dos")]);
  for (let level = 1; level <= 6; level += 1) {
    const result = setBlocksType(state, [id(1)], `heading${level}` as never);
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    const block = result.value.doc.content[0];
    assert.equal(block?.type, "heading");
    assert.equal(block?.attrs.level, level);
    assert.equal(block?.attrs.nodeId, id(1));
  }
});

test("inserting on an empty paragraph replaces it, returns the new id and keeps a valid tree", () => {
  const state = stateOf([paragraph(id(1), "Uno"), paragraph(id(2), ""), paragraph(id(3), "Tres")]);
  const inserted = insertBlockAfter(state, id(2), "heading4", { replaceEmpty: true });
  assert.equal(inserted.ok, true);
  if (!inserted.ok) return;
  assert.equal(inserted.newNodeId !== undefined, true, "the inserted block id is reported to focus it");
  assert.equal(inserted.value.doc.content.length, 3, "the empty paragraph is replaced, not duplicated");
  const block = inserted.value.doc.content[1];
  assert.equal(block?.type, "heading");
  assert.equal(block?.attrs.level, 4);
  assert.equal(block?.attrs.nodeId, inserted.newNodeId);
  assert.equal(inserted.value.doc.content[0]?.attrs.nodeId, id(1));
  assert.equal(inserted.value.doc.content[2]?.attrs.nodeId, id(3));

  const after = insertBlockAfter(state, id(1), "paragraph");
  assert.equal(after.ok, true);
  if (after.ok) {
    assert.equal(after.value.doc.content.length, 4, "a non-empty target receives the block after it");
    assert.equal(after.value.doc.content[1]?.attrs.nodeId, after.newNodeId);
    assert.equal(after.value.doc.content[2]?.attrs.nodeId, id(2));
  }
});

test("new editor blocks receive their v2 ids immediately without replacing the document", () => {
  const state = createInitialDocV2State({ title: "Nuevo", mintNodeId: () => id(1) });
  const Document = Node.create({ name: "doc", topNode: true, content: "block+" });
  const IdParagraph = Node.create({
    name: "paragraph",
    group: "block",
    content: "inline*",
    addAttributes() {
      return { nodeId: { default: null } };
    },
  });
  const TextNode = Node.create({ name: "text", group: "inline" });
  const editor = new Editor({
    element: null,
    extensions: [Document, IdParagraph, TextNode],
    content: {
      type: "doc",
      content: [{ type: "paragraph", attrs: { nodeId: null }, content: [{ type: "text", text: "Nuevo" }] }],
    },
  });
  try {
    const target = {
      ...state,
      doc: {
        ...state.doc,
        content: [{ type: "paragraph", attrs: { nodeId: id(50) }, content: [{ type: "text", text: "Nuevo" }] }],
      },
    } as DocV2State;
    applyDocV2NodeIds(editor, target);
    assert.equal(editor.state.doc.child(0).attrs.nodeId, id(50));
    assert.equal(editor.getText(), "Nuevo", "content is not replaced while assigning ids");
  } finally {
    editor.destroy();
  }
});

test("history cuts groups by paragraph, action kind and maximum duration and restores cursor", () => {
  const one = stateOf([paragraph(id(1), "Uno")]);
  const two = stateOf([paragraph(id(1), "Uno"), paragraph(id(2), "Dos")]);
  const typedOne = stateOf([paragraph(id(1), "Uno mas")]);
  const typedOneMore = stateOf([paragraph(id(1), "Uno mas todavia")]);
  const typedTwo = stateOf([paragraph(id(1), "Uno"), paragraph(id(2), "Dos mas")]);

  assert.deepEqual(changeBetween(one, typedOne), { action: "text", key: id(1) });
  assert.deepEqual(changeBetween(one, two), { action: "structure", key: "structure" });
  assert.deepEqual(changeBetween(one, typedOne), changeBetween(typedOne, typedOneMore));

  const history = new DocV2LocalHistory({ maxGroupMs: 1000, pauseMs: 600 });
  const selection = { anchorNodeId: id(1), anchorOffset: 3, headNodeId: id(1), headOffset: 3 };
  assert.equal(history.record({ state: one, selection }, typedOne, 100), true);
  assert.equal(history.record({ state: typedOne, selection }, typedOneMore, 250), false, "same paragraph coalesces");
  assert.equal(history.record({ state: typedOneMore, selection }, typedTwo, 300), true, "another paragraph cuts");
  assert.equal(history.record({ state: typedTwo, selection }, two, 400), true, "structure cuts");
  assert.equal(history.record({ state: two, selection }, typedOne, 1500), true, "max duration cuts");

  const undone = history.undo({ state: typedOne });
  assert.ok(undone !== null);
  assert.equal(undone?.state, two);
  const redone = history.redo({ state: undone!.state, selection });
  assert.equal(redone?.state, typedOne);

  const after = history.undo({ state: typedOne });
  assert.equal(after?.selection, selection, "undo restores the selection captured with the group");
});

test("history tracks linked heading renames through coalescing, undo and redo and ignores independent headings", () => {
  const headingState = (text: string, linked: boolean): DocV2State => {
    const converted = editorJsonToDocV2State(
      {
        type: "doc",
        attrs: { schemaVersion: 1 },
        content: [
          {
            type: "heading",
            attrs: { nodeId: id(9), level: 1, ...(linked ? { titleLink: true } : {}) },
            content: [{ type: "text", text }],
          },
        ],
      },
      { mintNodeId: () => id(100) },
    );
    assert.equal(converted.ok, true, converted.ok ? "" : converted.error.reason);
    if (!converted.ok) throw new Error("unreachable");
    return converted.value;
  };
  const titleA = headingState("Titulo A", true);
  const titleB = headingState("Titulo B", true);
  const titleC = headingState("Titulo C", true);
  const independentA = headingState("Independiente", false);
  const independentB = headingState("Independiente editado", false);

  assert.deepEqual(linkedHeadingTitle(titleA), { nodeId: id(9), text: "Titulo A" });
  assert.equal(linkedHeadingTitle(independentA), null);
  assert.deepEqual(titleRenameBetween(titleA, titleB), {
    nodeId: id(9),
    beforeTitle: "Titulo A",
    afterTitle: "Titulo B",
  });
  assert.equal(titleRenameBetween(titleA, independentB), null, "an independent heading never names the title");

  const history = new DocV2LocalHistory({ maxGroupMs: 1000, pauseMs: 600 });
  assert.equal(history.record({ state: titleA }, titleB, 100), true);
  assert.equal(history.record({ state: titleB }, titleC, 250), false, "a heading typing burst coalesces");
  const undone = history.undo({ state: titleC });
  assert.equal(undone?.state, titleA);
  assert.deepEqual(
    undone?.titleRename,
    { nodeId: id(9), beforeTitle: "Titulo A", afterTitle: "Titulo C" },
    "undo of the coalesced group reverts the whole rename",
  );
  const redone = history.redo({ state: titleA });
  assert.equal(redone?.state, titleC);
  assert.deepEqual(redone?.titleRename, {
    nodeId: id(9),
    beforeTitle: "Titulo A",
    afterTitle: "Titulo C",
  });
  const undoneAgain = history.undo({ state: titleC });
  assert.equal(undoneAgain?.state, titleA);
  assert.deepEqual(undoneAgain?.titleRename, {
    nodeId: id(9),
    beforeTitle: "Titulo A",
    afterTitle: "Titulo C",
  });

  const independent = new DocV2LocalHistory({ maxGroupMs: 1000, pauseMs: 600 });
  assert.equal(independent.record({ state: independentA }, independentB, 100), true);
  const independentUndo = independent.undo({ state: independentB });
  assert.equal(independentUndo?.state, independentA);
  assert.equal(independentUndo?.titleRename, undefined, "independent headings carry no title coupling");
});

test("a reservation reveal stays atomic across pauses until another block cuts the group and redo carries its id", () => {
  const placeholder = stateOf([paragraph(id(1), "[!pending] Resumen")]);
  const firstChunk = stateOf([paragraph(id(1), "Humano")]);
  const laterChunk = stateOf([paragraph(id(1), "Humano mas")]);
  const otherBlock = stateOf([paragraph(id(1), "Humano mas"), paragraph(id(2), "Otro")]);
  const history = new DocV2LocalHistory({ maxGroupMs: 1000, pauseMs: 600 });
  assert.equal(
    history.record({ state: placeholder }, firstChunk, 100, { keepGroup: true }),
    true,
    "the first reservation edit opens a sticky entry",
  );
  assert.equal(
    history.record({ state: firstChunk }, laterChunk, 9000),
    false,
    "the same reservation keeps merging beyond the normal pause and group window",
  );
  assert.equal(
    history.record({ state: laterChunk }, otherBlock, 9100),
    true,
    "editing another block cuts the sticky group",
  );
  const firstUndo = history.undo({ state: otherBlock });
  assert.equal(firstUndo?.state, laterChunk);
  assert.equal(firstUndo?.reservationId, undefined);
  const secondUndo = history.undo({ state: firstUndo!.state });
  assert.ok(secondUndo !== null);
  assert.equal(secondUndo?.state, placeholder, "one undo reverts the whole reservation edit atomically");
  assert.equal(secondUndo?.reservationId, id(1));
  assert.equal(history.future[history.future.length - 1]?.forward, placeholder);
  const redone = history.redo({ state: secondUndo!.state });
  assert.equal(redone?.reservationId, id(1), "redo keeps the reservation marker");
  assert.equal(redone?.forward, placeholder, "redo carries the state it was undone from as its merge base");
  assert.equal(history.past[history.past.length - 1]?.reservationId, id(1));
  assert.equal(history.past[history.past.length - 1]?.forward, laterChunk);
  history.settlePastBase(otherBlock);
  assert.equal(history.past[history.past.length - 1]?.forward, otherBlock);
  history.discardPastTail();
  assert.equal(history.past.length, 0);
});

test("editing mode exposes textbox attributes and reading mode exposes a readonly document", () => {
  assert.equal(editorAriaAttributes(false).role, "textbox");
  assert.equal(editorAriaAttributes(false)["aria-readonly"], undefined);
  assert.equal(editorAriaAttributes(true).role, "document");
  assert.equal(editorAriaAttributes(true)["aria-readonly"], "true");
});

test("image insertion creates a validated asset node and replaces an empty paragraph", () => {
  const state = stateOf([paragraph(id(1), "")]);
  const inserted = insertImageBlockAfter(
    state,
    id(1),
    { sha256: "a".repeat(64), alt: "Cafeteria" },
    { replaceEmpty: true },
  );
  assert.equal(inserted.ok, true, inserted.ok ? "" : inserted.reason);
  if (!inserted.ok) return;
  assert.equal(inserted.value.doc.content.length, 1);
  const node = inserted.value.doc.content[0] as { type: string; attrs: Record<string, unknown> };
  assert.equal(node.type, "image");
  assert.equal(node.attrs.sha256, "a".repeat(64));
  assert.equal(node.attrs.alt, "Cafeteria");
  assert.equal(node.attrs.kind, "asset");
  assert.equal(inserted.newNodeId, node.attrs.nodeId);
  const invalid = insertImageBlockAfter(state, null, { sha256: "not-a-sha", alt: "x" });
  assert.equal(invalid.ok, false);
});
