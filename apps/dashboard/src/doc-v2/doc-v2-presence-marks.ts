import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { DocV2PersonPresence } from "./doc-v2-presence.ts";

export type DocV2LocalPresence = {
  readonly cursor: { readonly nodeId: string; readonly offset: number };
  readonly selection: {
    readonly anchorNodeId: string;
    readonly anchorOffset: number;
    readonly headNodeId: string;
    readonly headOffset: number;
  } | null;
};

export const DOC_V2_PRESENCE_MARKS_KEY = new PluginKey<DecorationSet>("docV2PresenceMarks");

export const localPresenceAtSelection = (editor: Editor): DocV2LocalPresence | null => {
  if (editor.isDestroyed) return null;
  const selection = editor.state.selection;
  const targetOf = (pos: number, $pos: typeof selection.$from): { nodeId: string; offset: number } | null => {
    for (let depth = $pos.depth; depth >= 1; depth -= 1) {
      const node = $pos.node(depth);
      const nodeId = node.attrs.nodeId;
      if (typeof nodeId === "string" && node.isTextblock) {
        return { nodeId, offset: Math.max(0, Math.min(pos - ($pos.before(depth) + 1), node.content.size)) };
      }
    }
    for (let depth = $pos.depth; depth >= 1; depth -= 1) {
      const node = $pos.node(depth);
      const nodeId = node.attrs.nodeId;
      if (typeof nodeId === "string") return { nodeId, offset: 0 };
    }
    return null;
  };
  const anchor = targetOf(selection.from, selection.$from);
  const head = targetOf(selection.to, selection.$to);
  if (anchor === null || head === null) return null;
  return {
    cursor: { nodeId: head.nodeId, offset: head.offset },
    selection:
      selection.from === selection.to
        ? null
        : {
            anchorNodeId: anchor.nodeId,
            anchorOffset: anchor.offset,
            headNodeId: head.nodeId,
            headOffset: head.offset,
          },
  };
};

const nodePositionOf = (doc: ProseMirrorNode, nodeId: string): { pos: number; node: ProseMirrorNode } | null => {
  let found: { pos: number; node: ProseMirrorNode } | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.attrs.nodeId === nodeId) {
      found = { pos, node };
      return false;
    }
    return true;
  });
  return found;
};

const clampOffset = (node: ProseMirrorNode, offset: number): number =>
  Math.max(0, Math.min(offset, node.isTextblock ? node.content.size : 0));

const cursorElement = (person: DocV2PersonPresence): HTMLElement => {
  const span = document.createElement("span");
  span.className = "docv2-remote-cursor";
  span.setAttribute("contenteditable", "false");
  span.setAttribute("data-person-id", person.userId);
  span.setAttribute("aria-label", `${person.name}'s cursor`);
  span.setAttribute("title", `${person.name} is here`);
  span.style.backgroundColor = person.color;
  return span;
};

export const buildDocV2PresenceDecorations = (
  doc: ProseMirrorNode,
  people: readonly DocV2PersonPresence[],
): DecorationSet => {
  const decorations: Decoration[] = [];
  for (const person of people) {
    if (person.self) continue;
    const selection = person.selection ?? null;
    if (selection !== null && selection.anchorNodeId === selection.headNodeId) {
      const found = nodePositionOf(doc, selection.anchorNodeId);
      if (found !== null && found.node.isTextblock) {
        const start = clampOffset(found.node, Math.min(selection.anchorOffset, selection.headOffset));
        const end = clampOffset(found.node, Math.max(selection.anchorOffset, selection.headOffset));
        if (end > start) {
          decorations.push(
            Decoration.inline(found.pos + 1 + start, found.pos + 1 + end, {
              class: "docv2-remote-selection",
              "data-person-id": person.userId,
              style: `background-color:${person.color}33`,
            }),
          );
        }
      }
    }
    const cursor = person.cursor ?? null;
    if (cursor === null) continue;
    const found = nodePositionOf(doc, cursor.nodeId);
    if (found === null) continue;
    const position = found.pos + 1 + clampOffset(found.node, cursor.offset);
    decorations.push(
      Decoration.widget(position, () => cursorElement(person), {
        side: 1,
        key: `docv2-remote-cursor-${person.userId}-${cursor.nodeId}-${cursor.offset}`,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
};

export const createDocV2PresenceMarksPlugin = (people: () => readonly DocV2PersonPresence[]): Plugin<DecorationSet> =>
  new Plugin<DecorationSet>({
    key: DOC_V2_PRESENCE_MARKS_KEY,
    state: {
      init: (_config, state) => buildDocV2PresenceDecorations(state.doc, people()),
      apply: (transaction, previous, _old, next) =>
        transaction.docChanged || transaction.getMeta(DOC_V2_PRESENCE_MARKS_KEY) !== undefined
          ? buildDocV2PresenceDecorations(next.doc, people())
          : previous.map(transaction.mapping, transaction.doc),
    },
    props: {
      decorations: (state) => DOC_V2_PRESENCE_MARKS_KEY.getState(state) ?? DecorationSet.empty,
    },
  });
