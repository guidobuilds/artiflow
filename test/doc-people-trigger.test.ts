import assert from "node:assert/strict";
import { test } from "node:test";

import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";

import { docEditorExtensions } from "../apps/dashboard/src/doc/doc-extensions.ts";
import {
  createDocPeopleTriggerPlugin,
  DOC_PEOPLE_TRIGGER_KEY,
  docAtOpensMenu,
  replaceDocTrigger,
} from "../apps/dashboard/src/doc/doc-people-trigger.ts";

const schema = getSchema(
  docEditorExtensions({
    undo: () => {},
    redo: () => {},
    link: () => {},
    imageSrc: () => "",
    onResize: () => {},
    onIndexEditBlocked: () => {},
  }),
);

const paragraph = (text: string) => schema.nodes.paragraph!.create(null, text === "" ? [] : schema.text(text));

const stateOf = (...texts: string[]) => {
  const state = EditorState.create({
    doc: schema.nodes.doc!.create(null, texts.map(paragraph)),
    plugins: [createDocPeopleTriggerPlugin({ editable: () => true, onChange: () => {} })],
  });
  return caretAt(state, state.doc.content.size - 1);
};

const caretAt = (state: EditorState, pos: number) =>
  state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));

const type = (state: EditorState, text: string) =>
  [...text].reduce((current, letter) => current.apply(current.tr.insertText(letter)), state);

const typeAt = (state: EditorState) =>
  state.apply(state.tr.insertText("@").setMeta(DOC_PEOPLE_TRIGGER_KEY, { action: "type", from: state.selection.from }));

const remote = (state: EditorState, change: (transaction: Transaction) => Transaction) =>
  state.apply(change(state.tr).setMeta("docSyncPatch", true));

const trigger = (state: EditorState) => DOC_PEOPLE_TRIGGER_KEY.getState(state) ?? null;

const mention = { type: "mention", attrs: { nodeId: null, label: "Nora Ellis", userId: "u-nora" } } as const;

test("an @ opens the menu at the start of a line or after a space, and not inside a word or an email", () => {
  const at = (text: string) => {
    const state = stateOf(text);
    return docAtOpensMenu(state, state.selection.from, state.selection.from);
  };
  assert.equal(at(""), true);
  assert.equal(at("Led by "), true);
  assert.equal(at("Led by"), false);
  assert.equal(at("nora"), false);
  const code = EditorState.create({ doc: schema.nodes.doc!.create(null, [schema.nodes.codeBlock!.create()]) });
  assert.equal(docAtOpensMenu(code, 1, 1), false);
});

test("the @ and the letters after it are document text and become the search", () => {
  const state = type(typeAt(stateOf("Led by ")), "no");
  assert.equal(state.doc.textContent, "Led by @no");
  assert.equal(trigger(state)?.query, "no");
  assert.equal(trigger(type(state, " el"))?.query, "no el");
});

test("text that arrives without typing the @ does not open the menu", () => {
  const pasted = stateOf("Led by ").apply(stateOf("Led by ").tr.insertText("@nora"));
  assert.equal(trigger(pasted), null);
  const beside = caretAt(stateOf("Led by @nora"), 10);
  assert.equal(trigger(beside), null);
});

test("deleting the @, leaving the text or adding a line closes the menu and keeps the text", () => {
  const open = type(typeAt(stateOf("Led by ")), "no");
  const range = trigger(open)!;
  assert.equal(trigger(open.apply(open.tr.delete(range.from, range.to))), null);
  const left = caretAt(open, 3);
  assert.equal(trigger(left), null);
  assert.equal(left.doc.textContent, "Led by @no");
  assert.equal(trigger(caretAt(left, open.selection.from)), null);
  assert.equal(trigger(open.apply(open.tr.split(open.selection.from))), null);
});

test("a dismissed @ stays closed while the person keeps typing", () => {
  const open = type(typeAt(stateOf("Led by ")), "no");
  const closed = open.apply(open.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, { action: "close" }));
  const more = type(closed, "ra");
  assert.equal(trigger(more), null);
  assert.equal(more.doc.textContent, "Led by @nora");
});

test("choosing replaces the @ and its letters in one step", () => {
  const open = type(typeAt(stateOf("Led by ")), "no");
  const next = open.apply(replaceDocTrigger(open, mention)!);
  const line = next.doc.firstChild!;
  assert.equal(line.childCount, 2);
  assert.equal(line.firstChild!.text, "Led by ");
  assert.equal(line.lastChild!.type.name, "mention");
  assert.equal(line.lastChild!.attrs.userId, "u-nora");
  assert.equal(trigger(next), null);
  assert.equal(next.selection.from, 1 + line.content.size);
});

test("an edit by someone else before, inside or after the typed text never widens what is replaced", () => {
  const open = type(typeAt(stateOf("First", "Led by ")), "no");
  const start = trigger(open)!.from;

  const before = remote(open, (tr) => tr.insertText("Very ", 1).insertText("now ", start + 5));
  assert.equal(before.doc.child(1).textContent, "Led by now @no");
  assert.equal(trigger(before)?.query, "no");
  const replacedBefore = before.apply(replaceDocTrigger(before, mention)!);
  assert.equal(replacedBefore.doc.firstChild!.textContent, "Very First");
  assert.equal(replacedBefore.doc.child(1).firstChild!.text, "Led by now ");

  const inside = remote(open, (tr) => tr.insertText("X", start + 2));
  assert.equal(trigger(inside)?.query, "nXo");

  const after = remote(open, (tr) => tr.insertText(" tomorrow", start + 3));
  assert.equal(trigger(after)?.query, "no");
  const replacedAfter = after.apply(replaceDocTrigger(after, mention)!);
  assert.equal(replacedAfter.doc.child(1).lastChild!.text, " tomorrow");

  const gone = remote(open, (tr) => tr.delete(start - 2, start + 3));
  assert.equal(trigger(gone), null);
  assert.equal(replaceDocTrigger(gone, mention), null);
});

test("opened from the Insert menu there is no @ in the document and closing leaves nothing", () => {
  const state = stateOf("Led by ");
  const open = state.apply(state.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, { action: "insert", view: "date" }));
  assert.equal(trigger(open)?.mode, "inserted");
  assert.equal(trigger(open)?.view, "date");
  assert.equal(open.doc.textContent, "Led by ");
  const closed = open.apply(open.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, { action: "close" }));
  assert.ok(closed.doc.eq(state.doc));
  const moved = remote(open, (tr) => tr.insertText("Now ", 1));
  const dated = moved.apply(
    replaceDocTrigger(moved, { type: "date", attrs: { nodeId: null, start: "2027-01-15", end: null } })!,
  );
  assert.equal(dated.doc.firstChild!.firstChild!.text, "Now Led by ");
  assert.equal(dated.doc.firstChild!.lastChild!.attrs.start, "2027-01-15");
});
