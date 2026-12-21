import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type DocV2CommentMarkThread = {
  readonly id: string;
  readonly resolvedAt: string | null;
  readonly anchor: {
    readonly kind: string;
    readonly tabId?: string;
    readonly nodeId?: string;
    readonly targetKind?: string;
    readonly start?: number;
    readonly end?: number;
  };
};

export const DOC_V2_COMMENT_MARKS_KEY = new PluginKey<DecorationSet>("docV2CommentMarks");

export const buildDocV2CommentDecorations = (
  doc: ProseMirrorNode,
  threads: readonly DocV2CommentMarkThread[],
  tabId: string,
): DecorationSet => {
  const decorations: Decoration[] = [];
  for (const thread of threads) {
    if (thread.resolvedAt !== null) continue;
    const anchor = thread.anchor;
    if (anchor.kind !== "doc-v2" || anchor.tabId !== tabId) continue;
    const nodeId = typeof anchor.nodeId === "string" ? anchor.nodeId : "";
    if (nodeId === "") continue;
    doc.descendants((node, pos) => {
      const currentId = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : "";
      if (currentId !== nodeId) return true;
      const hasRange =
        anchor.targetKind === "text" &&
        typeof anchor.start === "number" &&
        typeof anchor.end === "number" &&
        anchor.end > anchor.start &&
        node.isTextblock;
      if (hasRange) {
        const start = Math.max(0, Math.min(anchor.start as number, node.content.size));
        const end = Math.max(start, Math.min(anchor.end as number, node.content.size));
        if (end > start) {
          decorations.push(
            Decoration.inline(pos + 1 + start, pos + 1 + end, {
              class: "docv2-comment-mark",
              "data-comment-id": thread.id,
            }),
          );
          return false;
        }
      }
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: "docv2-comment-mark docv2-comment-mark-block",
          "data-comment-id": thread.id,
        }),
      );
      return false;
    });
  }
  return DecorationSet.create(doc, decorations);
};

export const createDocV2CommentMarksPlugin = (
  threads: () => readonly DocV2CommentMarkThread[],
  tabId: string,
): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: DOC_V2_COMMENT_MARKS_KEY,
    state: {
      init: (_config, state) => buildDocV2CommentDecorations(state.doc, threads(), tabId),
      apply: (transaction, previous, _old, next) =>
        transaction.docChanged || transaction.getMeta(DOC_V2_COMMENT_MARKS_KEY) !== undefined
          ? buildDocV2CommentDecorations(next.doc, threads(), tabId)
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: {
      decorations: (state) => DOC_V2_COMMENT_MARKS_KEY.getState(state) ?? DecorationSet.empty,
    },
  });
