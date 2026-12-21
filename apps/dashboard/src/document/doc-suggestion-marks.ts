import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type DocSuggestionMarkEntry = {
  readonly id: string;
  readonly status: string;
  readonly diverged: boolean;
  readonly original: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[];
  readonly proposed: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[];
  readonly current?: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[];
};

export const DOC_SUGGESTION_MARKS_KEY = new PluginKey<DecorationSet>("docSuggestionMarks");

const previewTextOf = (
  previews: readonly { readonly nodeId: string; readonly exists: boolean; readonly text: string | null }[] | undefined,
  nodeId: string,
): string => {
  const match = previews?.find(
    (preview) => preview.nodeId === nodeId && preview.exists && (preview.text ?? "").trim() !== "",
  );
  return match?.text ?? "";
};

const inlineSnippetOf = (entry: DocSuggestionMarkEntry, nodeId: string): string => {
  const original = previewTextOf(entry.original, nodeId);
  const current = previewTextOf(entry.current, nodeId);
  const proposed = previewTextOf(entry.proposed, nodeId);
  return entry.diverged ? current || original || proposed : original || current || proposed;
};

export const buildDocSuggestionDecorations = (
  doc: ProseMirrorNode,
  entries: readonly DocSuggestionMarkEntry[],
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
    doc.descendants((node, pos) => {
      const nodeId = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : "";
      if (!nodeIds.has(nodeId)) return true;
      if (!node.isTextblock) {
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            class: "doc-suggestion-mark",
            "data-suggestion-id": entry.id,
          }),
        );
        return false;
      }
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: `doc-suggestion-mark${entry.diverged ? " is-diverged" : ""}`,
          "data-suggestion-id": entry.id,
          ...(entry.diverged ? { "data-suggestion-diverged": "true" } : {}),
        }),
      );
      const snippet = inlineSnippetOf(entry, nodeId);
      const offset = snippet === "" ? -1 : node.textContent.indexOf(snippet);
      const inlineLength = offset >= 0 ? snippet.length : node.content.size;
      if (inlineLength > 0) {
        const inlineOffset = offset >= 0 ? offset : 0;
        decorations.push(
          Decoration.inline(pos + 1 + inlineOffset, pos + 1 + inlineOffset + inlineLength, {
            class: `doc-suggestion-text${entry.diverged ? " is-diverged" : ""}`,
            "data-suggestion-id": entry.id,
          }),
        );
      }
      return false;
    });
  }
  return DecorationSet.create(doc, decorations);
};

export const createDocSuggestionMarksPlugin = (
  entries: () => readonly DocSuggestionMarkEntry[],
): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: DOC_SUGGESTION_MARKS_KEY,
    state: {
      init: (_config, state) => buildDocSuggestionDecorations(state.doc, entries()),
      apply: (transaction, previous, _old, next) =>
        transaction.docChanged || transaction.getMeta(DOC_SUGGESTION_MARKS_KEY) !== undefined
          ? buildDocSuggestionDecorations(next.doc, entries())
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: {
      decorations: (state) => DOC_SUGGESTION_MARKS_KEY.getState(state) ?? DecorationSet.empty,
    },
  });
