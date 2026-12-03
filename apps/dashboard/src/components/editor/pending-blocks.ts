import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { PENDING_MARKER, pendingIntentOf } from "../../viewer-blocks.ts";

export const pendingBlocksKey = new PluginKey("pendingBlocks");

export function pendingBlockDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "blockquote") return true;
    const text = node.textContent;
    const intent = pendingIntentOf(text);
    if (intent === undefined) return false;
    decorations.push(
      Decoration.node(position, position + node.nodeSize, {
        class: "af-pending",
        ...(intent === "" ? {} : { "data-intent": intent }),
      }),
    );
    const markerAt = text.indexOf(PENDING_MARKER);
    if (markerAt >= 0)
      decorations.push(
        Decoration.inline(position + 1 + markerAt, position + 1 + markerAt + PENDING_MARKER.length, {
          class: "af-pending-marker",
        }),
      );
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export const PendingBlocks = Extension.create({
  name: "pendingBlocks",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: pendingBlocksKey,
      props: { decorations: (state) => pendingBlockDecorations(state.doc) },
    }),
  ],
});
