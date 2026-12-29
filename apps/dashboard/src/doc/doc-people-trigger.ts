import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

export type DocPeopleView = "list" | "date";

export type DocPeopleTrigger = {
  readonly key: number;
  readonly mode: "typed" | "inserted";
  readonly view: DocPeopleView;
  readonly from: number;
  readonly to: number;
  readonly query: string;
};

type TriggerMeta =
  | { readonly action: "type"; readonly from: number }
  | { readonly action: "insert"; readonly view: DocPeopleView }
  | { readonly action: "close" }
  | { readonly action: "refresh" };

export const DOC_PEOPLE_TRIGGER_KEY = new PluginKey<DocPeopleTrigger | null>("docPeopleTrigger");

const LEAF = "\uFFFC";

export const docAtOpensMenu = (state: EditorState, from: number, to: number): boolean => {
  const $from = state.doc.resolve(from);
  if (!$from.parent.isTextblock || $from.parent.type.spec.code === true) return false;
  if (!$from.sameParent(state.doc.resolve(to))) return false;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, LEAF);
  return before === "" || /\s$/.test(before);
};

const triggerText = (state: EditorState, from: number, to: number): string | null => {
  if (from < 0 || to <= from || to > state.doc.content.size) return null;
  const $from = state.doc.resolve(from);
  if (!$from.parent.isTextblock || !$from.sameParent(state.doc.resolve(to))) return null;
  const text = state.doc.textBetween(from, to, "\n", LEAF);
  return text.startsWith("@") && !text.includes(LEAF) && !text.includes("\n") ? text : null;
};

const followTrigger = (
  current: DocPeopleTrigger,
  transaction: Transaction,
  state: EditorState,
  composing: boolean,
): DocPeopleTrigger | null => {
  const remote = transaction.getMeta("docSyncPatch") === true;
  const from = transaction.mapping.map(current.from, 1);
  const to = Math.max(from, transaction.mapping.map(current.to, remote ? -1 : 1));
  if (current.mode === "inserted")
    return from === current.from && to === current.to ? current : { ...current, from, to };
  const text = triggerText(state, from, to);
  if (text === null) return null;
  const { empty, from: caret } = state.selection;
  if (!remote && !composing && (!empty || caret <= from || caret > to)) return null;
  const query = composing ? current.query : text.slice(1);
  return from === current.from && to === current.to && query === current.query
    ? current
    : { ...current, from, to, query };
};

export type DocPeopleTriggerOptions = {
  readonly editable: () => boolean;
  readonly onChange: (trigger: DocPeopleTrigger | null) => void;
};

export const createDocPeopleTriggerPlugin = (options: DocPeopleTriggerOptions): Plugin<DocPeopleTrigger | null> => {
  let composing = false;
  let opened = 0;
  return new Plugin<DocPeopleTrigger | null>({
    key: DOC_PEOPLE_TRIGGER_KEY,
    state: {
      init: () => null,
      apply: (transaction, current, _before, state) => {
        const meta = transaction.getMeta(DOC_PEOPLE_TRIGGER_KEY) as TriggerMeta | undefined;
        if (meta?.action === "close") return null;
        if (meta?.action === "type") {
          opened += 1;
          return { key: opened, mode: "typed", view: "list", from: meta.from, to: meta.from + 1, query: "" };
        }
        if (meta?.action === "insert") {
          opened += 1;
          const { from, to } = state.selection;
          return { key: opened, mode: "inserted", view: meta.view, from, to, query: "" };
        }
        return current === null ? null : followTrigger(current, transaction, state, composing);
      },
    },
    props: {
      handleTextInput: (view, from, to, text, deflt) => {
        if (text !== "@" || !options.editable() || !docAtOpensMenu(view.state, from, to)) return false;
        const at = view.domAtPos(from).node;
        const element = at instanceof Element ? at : at.parentElement;
        if (element !== null && element.closest(".doc-code-block, [data-block-type]") !== null) return false;
        const meta: TriggerMeta = { action: "type", from };
        view.dispatch(deflt().setMeta(DOC_PEOPLE_TRIGGER_KEY, meta));
        return true;
      },
      handleDOMEvents: {
        compositionstart: () => {
          composing = true;
          return false;
        },
        compositionend: (view) => {
          composing = false;
          window.setTimeout(() => {
            if (view.isDestroyed || composing || DOC_PEOPLE_TRIGGER_KEY.getState(view.state) === null) return;
            const meta: TriggerMeta = { action: "refresh" };
            view.dispatch(view.state.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, meta));
          }, 60);
          return false;
        },
      },
    },
    view: () => ({
      update: (view, before) => {
        const next = DOC_PEOPLE_TRIGGER_KEY.getState(view.state) ?? null;
        if (next !== (DOC_PEOPLE_TRIGGER_KEY.getState(before) ?? null)) options.onChange(next);
      },
      destroy: () => options.onChange(null),
    }),
  });
};

export const docPeopleTrigger = (options: DocPeopleTriggerOptions) =>
  Extension.create({
    name: "docPeopleTrigger",
    priority: 1000,
    addProseMirrorPlugins: () => [createDocPeopleTriggerPlugin(options)],
  });

export const openDocPeopleMenu = (view: EditorView, start: DocPeopleView): void => {
  const meta: TriggerMeta = { action: "insert", view: start };
  view.dispatch(view.state.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, meta));
};

export const closeDocPeopleMenu = (view: EditorView): void => {
  if ((DOC_PEOPLE_TRIGGER_KEY.getState(view.state) ?? null) === null) return;
  const meta: TriggerMeta = { action: "close" };
  view.dispatch(view.state.tr.setMeta(DOC_PEOPLE_TRIGGER_KEY, meta));
};

export type DocInlineChoice =
  | { readonly type: "mention"; readonly attrs: { nodeId: null; label: string; userId: string } }
  | { readonly type: "date"; readonly attrs: { nodeId: null; start: string; end: string | null } };

export const replaceDocTrigger = (state: EditorState, choice: DocInlineChoice): Transaction | null => {
  const trigger = DOC_PEOPLE_TRIGGER_KEY.getState(state) ?? null;
  const type = state.schema.nodes[choice.type];
  if (trigger === null || type === undefined) return null;
  if (trigger.mode === "typed" && triggerText(state, trigger.from, trigger.to) === null) return null;
  const meta: TriggerMeta = { action: "close" };
  return state.tr
    .replaceRangeWith(trigger.from, trigger.to, type.create(choice.attrs))
    .setMeta(DOC_PEOPLE_TRIGGER_KEY, meta)
    .scrollIntoView();
};
