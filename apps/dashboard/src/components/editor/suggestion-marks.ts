import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { DocumentViewBlock } from "../../suggestions-api.ts";
import {
  chooseSuggestionNode,
  suggestionOccurrences,
  suggestionOverlay,
  type SuggestionNode,
  type SuggestionOverlay,
} from "../../viewer-suggestions.ts";

export const SUGGESTION_META = "af-suggestions";

export const suggestionMarksKey = new PluginKey<DecorationSet>("suggestionMarks");

/** The widget constructor ProseMirror accepts, so the DOM stays outside this module. */
export type SuggestionWidget = Extract<Parameters<typeof Decoration.widget>[1], (...args: never[]) => unknown>;

export type SuggestionWidgetRenderer = (overlay: SuggestionOverlay, proposed: string) => SuggestionWidget;

export type SuggestionMarkOptions = {
  blocks: () => readonly DocumentViewBlock[];
  widget: SuggestionWidgetRenderer;
};

const NO_BLOCKS = (): readonly DocumentViewBlock[] => [];

const NO_WIDGET: SuggestionWidgetRenderer = () => () => {
  throw new Error("SuggestionMarks needs a widget renderer");
};

const topLevelNodesOf = (doc: ProseMirrorNode): SuggestionNode[] => {
  const nodes: SuggestionNode[] = [];
  doc.forEach((node, offset) => {
    nodes.push({ from: offset, to: offset + node.nodeSize, text: node.textContent });
  });
  return nodes;
};

export function suggestionDecorations(
  doc: ProseMirrorNode,
  blocks: readonly DocumentViewBlock[],
  widget: SuggestionWidgetRenderer,
): DecorationSet {
  const nodes = topLevelNodesOf(doc);
  const occurrences = suggestionOccurrences(blocks);
  const decorations: Decoration[] = [];
  for (const block of blocks) {
    const overlay = suggestionOverlay(block.suggestion, block);
    if (overlay === null) continue;
    const node = chooseSuggestionNode(nodes, { text: block.text, occurrence: occurrences.get(block.id) ?? 0 });
    if (node === null) continue;
    const proposed = overlay.proposed;
    if (overlay.current !== null)
      decorations.push(
        Decoration.node(node.from, node.to, {
          class: "af-suggest-del",
          "data-suggestion-id": overlay.suggestionId,
        }),
      );
    if (proposed !== null) {
      const before = overlay.placement === "before";
      decorations.push(
        Decoration.widget(before ? node.from : node.to, widget(overlay, proposed), {
          side: before ? -1 : 1,
          key: `af-suggest-${overlay.suggestionId}-${block.id}`,
        }),
      );
    }
  }
  return DecorationSet.create(doc, decorations);
}

export const suggestionMarksPlugin = (
  blocks: () => readonly DocumentViewBlock[],
  widget: SuggestionWidgetRenderer,
): Plugin<DecorationSet> => {
  const build = (doc: ProseMirrorNode) => suggestionDecorations(doc, blocks(), widget);
  return new Plugin<DecorationSet>({
    key: suggestionMarksKey,
    state: {
      init: (_config, state) => build(state.doc),
      apply: (transaction, previous: DecorationSet, _old, next: EditorState) =>
        transaction.docChanged || transaction.getMeta(SUGGESTION_META) !== undefined
          ? build(next.doc)
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: { decorations: (state) => suggestionMarksKey.getState(state) ?? DecorationSet.empty },
  });
};

export const SuggestionMarks = Extension.create<SuggestionMarkOptions>({
  name: "suggestionMarks",
  addOptions: () => ({ blocks: NO_BLOCKS, widget: NO_WIDGET }),
  addProseMirrorPlugins() {
    return [suggestionMarksPlugin(this.options.blocks, this.options.widget)];
  },
});
