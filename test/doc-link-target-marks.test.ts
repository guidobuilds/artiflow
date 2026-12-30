import assert from "node:assert/strict";
import { test } from "node:test";

import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { docStateToEditorJson } from "@artiflow/domain/doc-editor";
import { docEditorExtensions } from "../apps/dashboard/src/doc/doc-extensions.ts";
import { applyDocStatePatch } from "../apps/dashboard/src/doc/doc-editor-patch.ts";
import {
  clearDocLinkTarget,
  createDocLinkTargetMarksPlugin,
  DOC_LINK_TARGET_MARKS_KEY,
  getDocLinkTarget,
  setDocLinkTarget,
} from "../apps/dashboard/src/doc/doc-link-target-marks.ts";

const schema = getSchema(docEditorExtensions({ undo: () => {}, redo: () => {}, link: () => {} }));
const paragraphDoc = (text: string) =>
  schema.node("doc", null, [
    schema.node("paragraph", { nodeId: "n04" }, [schema.text("hello "), schema.text(text), schema.text(" world")]),
  ]);
const attrsOf = (entry: unknown): Record<string, string> | undefined =>
  (entry as { type?: { attrs?: Record<string, string> } }).type?.attrs;

test("the plugin state holds the only range, draws the class decoration and set/clear add no history or document change", () => {
  const doc = paragraphDoc("link");
  const plugin = createDocLinkTargetMarksPlugin();
  const initial = EditorState.create({ doc, plugins: [plugin] });
  const decorationsOf = (state: EditorState) => {
    const provider = plugin.props.decorations;
    assert.equal(typeof provider, "function");
    const result = (provider as unknown as (state: EditorState) => { find: () => unknown[] }).call(plugin, state);
    return result.find();
  };
  assert.equal(getDocLinkTarget(initial), null);
  assert.equal(decorationsOf(initial).length, 0);
  const set = setDocLinkTarget(initial.tr, { from: 7, to: 11 });
  assert.equal(set.getMeta("addToHistory"), false);
  assert.equal(set.steps.length, 0);
  assert.equal(set.doc.eq(initial.doc), true);
  const targeted = initial.apply(set);
  assert.deepEqual(getDocLinkTarget(targeted), { from: 7, to: 11 });
  const decorations = decorationsOf(targeted);
  assert.equal(decorations.length, 1);
  assert.equal((decorations[0] as { from: number }).from, 7);
  assert.equal((decorations[0] as { to: number }).to, 11);
  assert.equal(attrsOf(decorations[0])?.class, "doc-link-target");
  const clear = clearDocLinkTarget(targeted.tr);
  assert.equal(clear.getMeta("addToHistory"), false);
  assert.equal(clear.steps.length, 0);
  assert.equal(clear.doc.eq(targeted.doc), true);
  const cleared = targeted.apply(clear);
  assert.equal(getDocLinkTarget(cleared), null);
  assert.equal(decorationsOf(cleared).length, 0);
});

test("mapping keeps text inserted at the edges outside and includes text inserted inside", () => {
  const doc = paragraphDoc("link");
  const plugin = createDocLinkTargetMarksPlugin();
  const state = EditorState.create({ doc, plugins: [plugin] });
  const targeted = state.apply(setDocLinkTarget(state.tr, { from: 7, to: 11 }));
  const insertAt = (current: EditorState, pos: number, text: string) => {
    const next = current.apply(current.tr.insertText(text, pos));
    const range = getDocLinkTarget(next);
    return { next, range, selected: range === null ? "" : next.doc.textBetween(range.from, range.to) };
  };
  const atStart = insertAt(targeted, 7, "X");
  assert.deepEqual(atStart.range, { from: 8, to: 12 });
  assert.equal(atStart.selected, "link");
  const atEnd = insertAt(targeted, 11, "Y");
  assert.deepEqual(atEnd.range, { from: 7, to: 11 });
  assert.equal(atEnd.selected, "link");
  const inside = insertAt(targeted, 9, "Z");
  assert.deepEqual(inside.range, { from: 7, to: 12 });
  assert.equal(inside.selected, "liZnk");
  const deleted = targeted.apply(targeted.tr.delete(7, 11));
  assert.equal(getDocLinkTarget(deleted), null);
});

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const linkMark = (href: string) => ({ type: "link", attrs: { href, title: null } });

const docStateOf = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, validated.ok ? "" : validated.error.reason);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const paragraphNode = (id: string, content: unknown[]) => ({
  type: "paragraph",
  attrs: { nodeId: id },
  content,
});
const textNode = (text: string, marks?: unknown[]) => ({
  type: "text",
  text,
  ...(marks === undefined ? {} : { marks }),
});

type TestEditor = {
  isDestroyed: boolean;
  schema: typeof schema;
  readonly state: EditorState;
  view: { dispatch: (transaction: Transaction) => void };
};

const createEditor = (state: DocState): TestEditor => {
  let current = EditorState.create({
    doc: schema.nodeFromJSON(docStateToEditorJson(state)),
    plugins: [createDocLinkTargetMarksPlugin()],
  });
  const editor: TestEditor = {
    isDestroyed: false,
    schema,
    get state() {
      return current;
    },
    view: {
      dispatch(transaction) {
        current = current.apply(transaction);
      },
    },
  };
  return editor;
};

const setTarget = (editor: TestEditor, from: number, to: number): void => {
  editor.view.dispatch(setDocLinkTarget(editor.state.tr, { from, to }));
};

const targetText = (doc: ProseMirrorNode, range: { from: number; to: number } | null): string | null =>
  range === null ? null : doc.textBetween(range.from, range.to);

const withEditor = (initial: DocState, run: (editor: TestEditor) => void): void => {
  run(createEditor(initial));
};

const applyPatch = (editor: TestEditor, state: DocState): boolean =>
  applyDocStatePatch(editor as unknown as Parameters<typeof applyDocStatePatch>[0], state);

test("a remote insertion before, inside or after the target keeps exact positions and text", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const before = docStateOf([paragraphNode(nodeIdOf(1), [textNode("New Before target after")])]);
    assert.equal(applyPatch(editor, before), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 12, to: 18 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const inside = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before taXrget after")])]);
    assert.equal(applyPatch(editor, inside), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 15 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "taXrget");
  });
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const after = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after more")])]);
    assert.equal(applyPatch(editor, after), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 14 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("remote edits on both sides of the target re-anchor to the exact target text", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const changed = docStateOf([paragraphNode(nodeIdOf(1), [textNode("XX target YY")])]);
    assert.equal(applyPatch(editor, changed), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 4, to: 10 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("a remote formatting change on the target keeps the target text anchored", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const formatted = docStateOf([
      paragraphNode(nodeIdOf(1), [textNode("Before "), textNode("target", [{ type: "bold" }]), textNode(" after")]),
    ]);
    assert.equal(applyPatch(editor, formatted), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 14 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const wholeBold = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after", [{ type: "bold" }])])]);
    assert.equal(applyPatch(editor, wholeBold), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 14 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("a moved block re-anchors to its occurrence by the previous offset inside the block", () => {
  const base = docStateOf([
    paragraphNode(nodeIdOf(1), [textNode("First block")]),
    paragraphNode(nodeIdOf(2), [textNode("Second target here")]),
  ]);
  const p1Size = "First block".length + 2;
  const targetFrom = p1Size + 1 + "Second ".length;
  const targetTo = targetFrom + "target".length;
  withEditor(base, (editor) => {
    setTarget(editor, targetFrom, targetTo);
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
    const moved = docStateOf([
      paragraphNode(nodeIdOf(2), [textNode("Second target here")]),
      paragraphNode(nodeIdOf(1), [textNode("First block")]),
    ]);
    assert.equal(applyPatch(editor, moved), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 14 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("a deleted block closes the target when the block cannot be found", () => {
  const base = docStateOf([
    paragraphNode(nodeIdOf(1), [textNode("First")]),
    paragraphNode(nodeIdOf(2), [textNode("Second target here")]),
  ]);
  const p1Size = "First".length + 2;
  const targetFrom = p1Size + 1 + "Second ".length;
  withEditor(base, (editor) => {
    setTarget(editor, targetFrom, targetFrom + "target".length);
    const deleted = docStateOf([paragraphNode(nodeIdOf(1), [textNode("First")])]);
    assert.equal(applyPatch(editor, deleted), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
});

test("deleting the target text clears the target", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before target after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 14);
    const deleted = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before after")])]);
    assert.equal(applyPatch(editor, deleted), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
});

test("a not-moved rewrite with a repeated word in the rewritten region clears the target", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("first target then target end")])]);
  const secondOffset = "first target then ".length;
  const targetFrom = 1 + secondOffset;
  withEditor(base, (editor) => {
    setTarget(editor, targetFrom, targetFrom + "target".length);
    const changed = docStateOf([paragraphNode(nodeIdOf(1), [textNode("FIRST target then target END")])]);
    assert.equal(applyPatch(editor, changed), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
  const firstFrom = 1 + "first ".length;
  withEditor(base, (editor) => {
    setTarget(editor, firstFrom, firstFrom + "target".length);
    const changed = docStateOf([paragraphNode(nodeIdOf(1), [textNode("FIRST target then target END")])]);
    assert.equal(applyPatch(editor, changed), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
});

test("deleting the first or second occurrence of a repeated word clears the target", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("one target two target three")])]);
  const firstFrom = 1 + "one ".length;
  withEditor(base, (editor) => {
    setTarget(editor, firstFrom, firstFrom + "target".length);
    const deleted = docStateOf([paragraphNode(nodeIdOf(1), [textNode("one  two target three")])]);
    assert.equal(applyPatch(editor, deleted), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
  const secondFrom = 1 + "one target two ".length;
  withEditor(base, (editor) => {
    setTarget(editor, secondFrom, secondFrom + "target".length);
    const deleted = docStateOf([paragraphNode(nodeIdOf(1), [textNode("one target two  three")])]);
    assert.equal(applyPatch(editor, deleted), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
});

test("a moved block with a repeated word accepts the same text at the same offset", () => {
  const base = docStateOf([
    paragraphNode(nodeIdOf(1), [textNode("First block")]),
    paragraphNode(nodeIdOf(2), [textNode("one target two target three")]),
  ]);
  const p1Size = "First block".length + 2;
  const firstFrom = p1Size + 1 + "one ".length;
  const secondFrom = p1Size + 1 + "one target two ".length;
  withEditor(base, (editor) => {
    setTarget(editor, secondFrom, secondFrom + "target".length);
    const moved = docStateOf([
      paragraphNode(nodeIdOf(2), [textNode("one target two target three")]),
      paragraphNode(nodeIdOf(1), [textNode("First block")]),
    ]);
    assert.equal(applyPatch(editor, moved), true);
    assert.deepEqual(getDocLinkTarget(editor.state), {
      from: 1 + "one target two ".length,
      to: 1 + "one target two ".length + "target".length,
    });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
  withEditor(base, (editor) => {
    setTarget(editor, firstFrom, firstFrom + "target".length);
    const moved = docStateOf([
      paragraphNode(nodeIdOf(2), [textNode("one target two target three")]),
      paragraphNode(nodeIdOf(1), [textNode("First block")]),
    ]);
    assert.equal(applyPatch(editor, moved), true);
    assert.deepEqual(getDocLinkTarget(editor.state), {
      from: 1 + "one ".length,
      to: 1 + "one ".length + "target".length,
    });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("a target inside one link-marked text keeps the link mark while anchoring", () => {
  const base = docStateOf([
    paragraphNode(nodeIdOf(1), [
      textNode("Go "),
      textNode("target", [linkMark("https://example.com/a")]),
      textNode(" now"),
    ]),
  ]);
  withEditor(base, (editor) => {
    setTarget(editor, 4, 10);
    const changed = docStateOf([
      paragraphNode(nodeIdOf(1), [
        textNode("Start "),
        textNode("target", [linkMark("https://example.com/a")]),
        textNode(" end"),
      ]),
    ]);
    assert.equal(applyPatch(editor, changed), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 7, to: 13 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "target");
  });
});

test("a remote replacement of the whole target clears it instead of linking the replacement", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before north pier after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 18);
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "north pier");
    const replaced = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before SOUTH after")])]);
    assert.equal(applyPatch(editor, replaced), true);
    assert.equal(getDocLinkTarget(editor.state), null);
  });
});

test("a remote edit that leaves part of the target follows the remaining text", () => {
  const base = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before north pier after")])]);
  withEditor(base, (editor) => {
    setTarget(editor, 8, 18);
    const partial = docStateOf([paragraphNode(nodeIdOf(1), [textNode("Before pier after")])]);
    assert.equal(applyPatch(editor, partial), true);
    assert.deepEqual(getDocLinkTarget(editor.state), { from: 8, to: 12 });
    assert.equal(targetText(editor.state.doc, getDocLinkTarget(editor.state)), "pier");
  });
});

test("a target over several blocks survives edits at its ends", () => {
  const base = docStateOf([
    paragraphNode(nodeIdOf(1), [textNode("First block")]),
    paragraphNode(nodeIdOf(2), [textNode("Second block")]),
  ]);
  withEditor(base, (editor) => {
    setTarget(editor, 1, 26);
    const changed = docStateOf([
      paragraphNode(nodeIdOf(1), [textNode("Xirst block")]),
      paragraphNode(nodeIdOf(2), [textNode("Second blocX")]),
    ]);
    assert.equal(applyPatch(editor, changed), true);
    const range = getDocLinkTarget(editor.state);
    assert.deepEqual(range, { from: 1, to: 26 });
    assert.equal(
      range === null ? null : editor.state.doc.textBetween(range.from, range.to, "|"),
      "Xirst block|Second blocX",
    );
  });
});

test("the plugin state survives a transaction with no document change", () => {
  const doc = paragraphDoc("link");
  const plugin = createDocLinkTargetMarksPlugin();
  const state = EditorState.create({ doc, plugins: [plugin] });
  const targeted = state.apply(setDocLinkTarget(state.tr, { from: 7, to: 11 }));
  const selectionOnly = (transaction: Transaction) => transaction.setMeta("addToHistory", false);
  const next = targeted.apply(selectionOnly(targeted.tr));
  assert.deepEqual(DOC_LINK_TARGET_MARKS_KEY.getState(next), { from: 7, to: 11 });
  assert.equal(DOC_LINK_TARGET_MARKS_KEY.getState(state), null);
});
