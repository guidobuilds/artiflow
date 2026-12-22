import type { Editor } from "@tiptap/react";

import { type DocState, validateDocState } from "@artiflow/domain/doc";

import { blockPlainText } from "./doc-actions.ts";

export const firstHeadingTitle = (state: DocState): { nodeId: string; text: string; titleLink: boolean } | null => {
  const first = state.doc.content[0];
  if (first?.type !== "heading" || first.attrs.level !== 1 || typeof first.attrs.nodeId !== "string") return null;
  return {
    nodeId: first.attrs.nodeId,
    text: blockPlainText(state, [first.attrs.nodeId]),
    titleLink: first.attrs.titleLink === true,
  };
};

export const clearHeadingTitleLink = (state: DocState, nodeId: string): DocState => {
  const first = state.doc.content[0];
  if (first?.type !== "heading" || first.attrs.nodeId !== nodeId || first.attrs.titleLink !== true) return state;
  const { titleLink: _removed, ...attrs } = first.attrs;
  const validated = validateDocState({
    ...state,
    doc: { ...state.doc, content: [{ ...first, attrs }, ...state.doc.content.slice(1)] },
  });
  return validated.ok ? validated.value : state;
};

export const clearEditorTitleLink = (editor: Editor, nodeId: string): void => {
  const target: { pos: number; attrs: Record<string, unknown> } = { pos: -1, attrs: {} };
  editor.state.doc.descendants((node, pos) => {
    if (target.pos >= 0) return false;
    if (node.type.name === "heading" && node.attrs.nodeId === nodeId && node.attrs.titleLink === true) {
      target.pos = pos;
      target.attrs = { ...node.attrs };
      return false;
    }
    return true;
  });
  if (target.pos < 0) return;
  const tr = editor.state.tr.setNodeMarkup(target.pos, undefined, { ...target.attrs, titleLink: false });
  tr.setMeta("preventUpdate", true);
  editor.view.dispatch(tr);
};
