import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const REVEAL_META = "af-reveal";

export type RevealRequest = { index: number; durationMs: number; delayMs: number };

type RevealState = readonly RevealRequest[];

export const revealBlocksKey = new PluginKey<RevealState>("revealBlocks");

const topLevelRanges = (doc: ProseMirrorNode): { from: number; to: number }[] => {
  const ranges: { from: number; to: number }[] = [];
  doc.forEach((node, offset) => ranges.push({ from: offset, to: offset + node.nodeSize }));
  return ranges;
};

export const revealDecorations = (doc: ProseMirrorNode, requests: RevealState): DecorationSet => {
  if (requests.length === 0) return DecorationSet.empty;
  const ranges = topLevelRanges(doc);
  const decorations: Decoration[] = [];
  for (const request of requests) {
    const range = ranges[request.index];
    if (range === undefined) continue;
    decorations.push(
      Decoration.node(range.from, range.to, {
        class: "af-reveal",
        style: `--af-reveal-ms: ${Math.round(request.durationMs)}ms; --af-reveal-delay: ${Math.round(request.delayMs)}ms`,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
};

export const RevealBlocks = Extension.create({
  name: "revealBlocks",
  addProseMirrorPlugins() {
    return [
      new Plugin<RevealState>({
        key: revealBlocksKey,
        state: {
          init: () => [],
          apply: (transaction, previous) => {
            const meta = transaction.getMeta(REVEAL_META) as RevealState | undefined;
            if (meta !== undefined) return meta;
            return transaction.docChanged ? [] : previous;
          },
        },
        props: {
          decorations: (state) => revealDecorations(state.doc, revealBlocksKey.getState(state) ?? []),
        },
      }),
    ];
  },
});
