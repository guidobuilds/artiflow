import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type DocSearchHighlight = {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly activeIndex: number;
};

export const DOC_SEARCH_MARKS_KEY = new PluginKey<DecorationSet>("docSearchMarks");

export const buildDocSearchDecorations = (doc: ProseMirrorNode, state: DocSearchHighlight): DecorationSet => {
  const needle = state.caseSensitive ? state.query : state.query.toLowerCase();
  if (needle === "") return DecorationSet.empty;
  const decorations: Decoration[] = [];
  let matchIndex = 0;
  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph" && node.type.name !== "heading") return true;
    const text = node.textContent;
    const haystack = state.caseSensitive ? text : text.toLowerCase();
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, from);
      if (found === -1) break;
      const active = matchIndex === state.activeIndex;
      decorations.push(
        Decoration.inline(pos + 1 + found, pos + 1 + found + needle.length, {
          class: `doc-search-match${active ? " is-active" : ""}`,
          "data-search-match": String(matchIndex),
          ...(active ? { "data-search-active": "true" } : {}),
        }),
      );
      matchIndex += 1;
      from = found + Math.max(1, needle.length);
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
};

export const createDocSearchMarksPlugin = (state: () => DocSearchHighlight): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: DOC_SEARCH_MARKS_KEY,
    state: {
      init: (_config, editorState) => buildDocSearchDecorations(editorState.doc, state()),
      apply: (transaction, previous, _old, next) =>
        transaction.docChanged || transaction.getMeta(DOC_SEARCH_MARKS_KEY) !== undefined
          ? buildDocSearchDecorations(next.doc, state())
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: {
      decorations: (editorState) => DOC_SEARCH_MARKS_KEY.getState(editorState) ?? DecorationSet.empty,
    },
  });
