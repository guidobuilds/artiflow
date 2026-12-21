import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type DocV2SuggestionMarkEntry = {
  readonly id: string;
  readonly status: string;
  readonly diverged: boolean;
  readonly original: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[];
  readonly proposed: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[];
};

export const DOC_V2_SUGGESTION_MARKS_KEY = new PluginKey<DecorationSet>("docV2SuggestionMarks");

const snippetOf = (entry: DocV2SuggestionMarkEntry): string => {
  const proposed = entry.proposed
    .map((preview) => (preview.exists ? (preview.text ?? "") : ""))
    .find((text) => text.trim() !== "");
  if (proposed !== undefined) return proposed.trim();
  const original = entry.original
    .map((preview) => (preview.exists ? (preview.text ?? "") : ""))
    .find((text) => text.trim() !== "");
  return original?.trim() ?? "";
};

export const buildDocV2SuggestionDecorations = (
  doc: ProseMirrorNode,
  entries: readonly DocV2SuggestionMarkEntry[],
): DecorationSet => {
  const decorations: Decoration[] = [];
  for (const entry of entries) {
    if (entry.status !== "open") continue;
    const nodeIds = new Set(
      [...entry.original, ...entry.proposed]
        .filter((preview) => preview.exists && preview.nodeId !== "")
        .map((preview) => preview.nodeId),
    );
    if (nodeIds.size === 0) continue;
    const snippet = snippetOf(entry);
    doc.descendants((node, pos) => {
      const nodeId = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : "";
      if (!nodeIds.has(nodeId)) return true;
      if (!node.isTextblock) {
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            class: "docv2-suggestion-mark",
            "data-suggestion-id": entry.id,
          }),
        );
        return false;
      }
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: `docv2-suggestion-mark${entry.diverged ? " is-diverged" : ""}`,
          "data-suggestion-id": entry.id,
          ...(entry.diverged ? { "data-suggestion-diverged": "true" } : {}),
        }),
      );
      if (snippet !== "") {
        const offset = node.textContent.indexOf(snippet);
        if (offset >= 0) {
          decorations.push(
            Decoration.inline(pos + 1 + offset, pos + 1 + offset + snippet.length, {
              class: `docv2-suggestion-text${entry.diverged ? " is-diverged" : ""}`,
              "data-suggestion-id": entry.id,
            }),
          );
        }
      }
      return false;
    });
  }
  return DecorationSet.create(doc, decorations);
};

export const createDocV2SuggestionMarksPlugin = (
  entries: () => readonly DocV2SuggestionMarkEntry[],
): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: DOC_V2_SUGGESTION_MARKS_KEY,
    state: {
      init: (_config, state) => buildDocV2SuggestionDecorations(state.doc, entries()),
      apply: (transaction, previous, _old, next) =>
        transaction.docChanged || transaction.getMeta(DOC_V2_SUGGESTION_MARKS_KEY) !== undefined
          ? buildDocV2SuggestionDecorations(next.doc, entries())
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: {
      decorations: (state) => DOC_V2_SUGGESTION_MARKS_KEY.getState(state) ?? DecorationSet.empty,
    },
  });
