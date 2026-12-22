import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

import { blockLabelOf } from "./doc-controls.ts";
import { focusSourceBlockById } from "./doc-source-focus.ts";

export type SavedSelection = {
  anchorNodeId: string | null;
  anchorOffset: number;
  headNodeId: string | null;
  headOffset: number;
};

export const topNodeAtSelection = (editor: Editor): { nodeId: string | null; label: string } => {
  const { selection, doc } = editor.state;
  const { $from } = selection;
  for (let depth = 1; depth <= $from.depth; depth += 1) {
    const node = $from.node(depth);
    if (depth === 1) {
      return {
        nodeId: typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null,
        label: blockLabelOf(node),
      };
    }
  }
  if (selection instanceof Object && "node" in selection) {
    const node = (selection as { node?: { attrs?: Record<string, unknown>; type?: { name: string } } }).node;
    if (node !== undefined)
      return { nodeId: typeof node.attrs?.nodeId === "string" ? node.attrs.nodeId : null, label: blockLabelOf(node) };
  }
  const first = doc.firstChild;
  return {
    nodeId: first !== null && typeof first.attrs.nodeId === "string" ? first.attrs.nodeId : null,
    label: blockLabelOf(first ?? undefined),
  };
};

export const selectionNodeOf = (
  selection: Selection,
  side: "from" | "to",
): { nodeId: string | null; offset: number } => {
  const $pos = side === "from" ? selection.$from : selection.$to;
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    if (typeof node.attrs.nodeId === "string") {
      return { nodeId: node.attrs.nodeId, offset: Math.max(0, $pos.pos - $pos.start(depth)) };
    }
  }
  return { nodeId: null, offset: 0 };
};

export const captureSelectionOf = (selection: Selection): SavedSelection => {
  const anchor = selectionNodeOf(selection, "from");
  const head = selectionNodeOf(selection, "to");
  return { anchorNodeId: anchor.nodeId, anchorOffset: anchor.offset, headNodeId: head.nodeId, headOffset: head.offset };
};

export const captureSelection = (editor: Editor | null): SavedSelection | null => {
  if (editor === null || editor.isDestroyed) return null;
  return captureSelectionOf(editor.state.selection);
};

export const positionOfNodeId = (
  editor: Editor,
  nodeId: string,
): { pos: number; node: { nodeSize: number; isTextblock: boolean } } | null => {
  let found: { pos: number; node: { nodeSize: number; isTextblock: boolean } } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) {
      found = { pos, node: { nodeSize: node.nodeSize, isTextblock: node.isTextblock } };
      return false;
    }
    return true;
  });
  return found;
};

export const restoreSelection = (editor: Editor, saved: SavedSelection | null): void => {
  if (saved === null || editor.isDestroyed) return;
  const anchorPos = saved.anchorNodeId === null ? null : positionOfNodeId(editor, saved.anchorNodeId);
  if (anchorPos === null) return;
  const maxOffset = Math.max(0, anchorPos.node.nodeSize - 2);
  if (anchorPos.node.isTextblock) {
    const from = anchorPos.pos + 1 + Math.min(saved.anchorOffset, maxOffset);
    const headPos = saved.headNodeId === null ? null : positionOfNodeId(editor, saved.headNodeId);
    const to =
      headPos !== null && headPos.node.isTextblock
        ? headPos.pos + 1 + Math.min(saved.headOffset, Math.max(0, headPos.node.nodeSize - 2))
        : from;
    try {
      editor.commands.setTextSelection({ from, to });
    } catch {
      return;
    }
  }
};

export const mappedSelectionKept = (editor: Editor, saved: SavedSelection | null): boolean => {
  if (saved === null) return true;
  const selection = editor.state.selection;
  const anchor = selectionNodeOf(selection, "from");
  const head = selectionNodeOf(selection, "to");
  if (saved.anchorNodeId === null || anchor.nodeId !== saved.anchorNodeId) return false;
  if (saved.headNodeId === null || head.nodeId !== saved.headNodeId) return false;
  if (saved.anchorOffset === saved.headOffset) return selection.empty;
  return !selection.empty;
};

export const isIndexBlockNode = (node: ProseMirrorNode): boolean =>
  node.type.name === "bulletList" && node.attrs.index !== null && node.attrs.index !== undefined;

export const indexSpansOf = (doc: ProseMirrorNode): { from: number; to: number }[] => {
  const spans: { from: number; to: number }[] = [];
  doc.forEach((node, offset) => {
    if (isIndexBlockNode(node)) spans.push({ from: offset, to: offset + node.nodeSize });
  });
  return spans;
};

export const insideIndexSpan = (spans: readonly { from: number; to: number }[], pos: number): boolean =>
  spans.some((span) => pos >= span.from && pos < span.to);

export const nearestEditableTextblock = (
  doc: ProseMirrorNode,
  spans: readonly { from: number; to: number }[],
  before: number,
  after: number,
): number | null => {
  let next: number | null = null;
  let previous: number | null = null;
  doc.descendants((child, pos) => {
    if (!child.isTextblock || insideIndexSpan(spans, pos)) return true;
    if (pos >= after && next === null) {
      next = pos + 1;
      return false;
    }
    if (pos < before) previous = pos + 1;
    return true;
  });
  return next ?? previous;
};

export const focusBlockById = (editor: Editor, nodeId: string): boolean => {
  const found = positionOfNodeId(editor, nodeId);
  if (found === null) return false;
  const node = editor.state.doc.nodeAt(found.pos);
  if (node === null) return false;
  const spans = indexSpansOf(editor.state.doc);
  let targetPos: number | null = null;
  if (node.isTextblock && !insideIndexSpan(spans, found.pos)) targetPos = found.pos + 1;
  else if (!isIndexBlockNode(node)) {
    const start = found.pos;
    const end = found.pos + found.node.nodeSize;
    editor.state.doc.descendants((child, pos) => {
      if (targetPos !== null) return false;
      if (pos > start && pos < end && child.isTextblock && !insideIndexSpan(spans, pos)) {
        targetPos = pos + 1;
        return false;
      }
      return true;
    });
  }
  if (targetPos !== null) editor.commands.setTextSelection(targetPos);
  else if (
    (node.type.name === "mermaidBlock" || node.type.name === "mathBlock") &&
    focusSourceBlockById(editor, nodeId)
  )
    return true;
  else if (isIndexBlockNode(node) || insideIndexSpan(spans, found.pos)) {
    const nearby = nearestEditableTextblock(editor.state.doc, spans, found.pos, found.pos + found.node.nodeSize);
    if (nearby === null) return false;
    editor.commands.setTextSelection(nearby);
  } else editor.commands.setNodeSelection(found.pos);
  editor.view.focus();
  return true;
};
