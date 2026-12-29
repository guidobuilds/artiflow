import type { Editor } from "@tiptap/react";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";

import type { DocState } from "@artiflow/domain/doc";
import { docNodeText, validateDocCommentAnchor, type DocCommentAnchor } from "@artiflow/domain/doc-comments";

export type DocAnchorContext = {
  anchor: DocCommentAnchor;
  label: string;
  targetLabel: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nodeIdOf = (node: ProseMirrorNode): string | null => {
  const nodeId = node.attrs.nodeId;
  return typeof nodeId === "string" && nodeId.length > 0 ? nodeId : null;
};

const findStateNode = (state: DocState, nodeId: string): Record<string, unknown> | null => {
  const visit = (value: unknown): Record<string, unknown> | null => {
    if (!isRecord(value)) return null;
    const attrs = value.attrs;
    if (isRecord(attrs) && attrs.nodeId === nodeId) return value;
    const content = value.content;
    if (!Array.isArray(content)) return null;
    for (const child of content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc);
};

const quoteOfStateNode = (state: DocState, nodeId: string): string => {
  const node = findStateNode(state, nodeId);
  return node === null ? "" : docNodeText(node);
};

const blockAnchor = (
  state: DocState,
  tabId: string,
  nodeId: string,
  targetKind: "cell" | "image" | "block",
  region?: DocCommentAnchor["region"],
): DocAnchorContext | null => {
  const candidate: DocCommentAnchor = {
    kind: "doc",
    tabId,
    nodeId,
    targetKind,
    ...(region === undefined ? {} : { region }),
    quotedText: quoteOfStateNode(state, nodeId),
  };
  const validation = validateDocCommentAnchor(state, candidate);
  if (!validation.ok) return null;
  const targetLabel =
    targetKind === "cell"
      ? "Table cell"
      : targetKind === "image"
        ? region === undefined
          ? "Image"
          : "Image region"
        : "Block";
  return { anchor: validation.value, label: `Comment on ${targetLabel.toLowerCase()}`, targetLabel };
};

export function docImageRegionAnchor(input: {
  state: DocState;
  tabId: string;
  nodeId: string;
  region: NonNullable<DocCommentAnchor["region"]>;
}): DocAnchorContext | null {
  return blockAnchor(input.state, input.tabId, input.nodeId, "image", input.region);
}

export function docImageAssetOf(state: DocState, nodeId: string): { sha256: string; alt: string } | null {
  const node = findStateNode(state, nodeId);
  if (node === null || node.type !== "image") return null;
  const attrs = node.attrs;
  if (!isRecord(attrs)) return null;
  const sha256 = typeof attrs.sha256 === "string" ? attrs.sha256 : "";
  const alt = typeof attrs.alt === "string" ? attrs.alt : "";
  return { sha256, alt };
}

const lineAnchor = (state: DocState, tabId: string, nodeId: string, line: number): DocAnchorContext | null => {
  const node = findStateNode(state, nodeId);
  if (node === null) return null;
  const text = docNodeText(node);
  const lineText = text.split("\n")[line - 1];
  if (lineText === undefined || lineText.length === 0) return blockAnchor(state, tabId, nodeId, "block");
  const candidate: DocCommentAnchor = {
    kind: "doc",
    tabId,
    nodeId,
    targetKind: "line",
    line,
    start: 0,
    end: lineText.length,
    quotedText: lineText,
  };
  const validation = validateDocCommentAnchor(state, candidate);
  if (!validation.ok) return null;
  return { anchor: validation.value, label: `Comment on line ${line}`, targetLabel: "Code line" };
};

const deepestBlockWithId = ($pos: ResolvedPos): { node: ProseMirrorNode; nodeId: string } | null => {
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    const nodeId = nodeIdOf(node);
    if (nodeId !== null) return { node, nodeId };
  }
  return null;
};

const cellOrImageContext = (state: DocState, tabId: string, $pos: ResolvedPos): DocAnchorContext | null => {
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    const node = $pos.node(depth);
    const nodeId = nodeIdOf(node);
    if (nodeId === null) continue;
    if (node.type.name === "tableCell" || node.type.name === "tableHeader")
      return blockAnchor(state, tabId, nodeId, "cell");
    if (node.type.name === "image") return blockAnchor(state, tabId, nodeId, "image");
  }
  return null;
};

export function docAnchorAtSelection(input: {
  editor: Editor | null;
  state: DocState;
  tabId: string;
}): DocAnchorContext | null {
  const { editor, state, tabId } = input;
  if (editor === null || editor.isDestroyed) return null;
  const selection = editor.state.selection;
  const selectedNode = (selection as { node?: ProseMirrorNode }).node;
  if (selectedNode !== undefined && selectedNode.type.name === "image") {
    const nodeId = nodeIdOf(selectedNode);
    if (nodeId !== null) return blockAnchor(state, tabId, nodeId, "image");
  }
  const $from = selection.$from;
  const $to = selection.$to;
  if (selection.from < selection.to && $from.sameParent($to)) {
    const parent = $from.parent;
    if (parent.type.name === "paragraph" || parent.type.name === "heading") {
      const nodeId = nodeIdOf(parent);
      if (nodeId !== null) {
        const start = $from.parentOffset;
        const end = $to.parentOffset;
        const quotedText = parent.textBetween(start, end, undefined, "\uFFFC");
        const candidate: DocCommentAnchor = {
          kind: "doc",
          tabId,
          nodeId,
          targetKind: "text",
          start,
          end,
          quotedText,
        };
        const validation = validateDocCommentAnchor(state, candidate);
        if (validation.ok) return { anchor: validation.value, label: "Comment on selection", targetLabel: "Text" };
      }
    }
  }
  const inCellOrImage = cellOrImageContext(state, tabId, $from);
  if (inCellOrImage !== null) return inCellOrImage;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    const nodeId = nodeIdOf(node);
    if (nodeId === null) continue;
    if (node.type.name === "codeBlock") {
      const before = node.textBetween(0, $from.parentOffset, undefined, "\uFFFC");
      const line = before.split("\n").length;
      const context = lineAnchor(state, tabId, nodeId, line);
      if (context !== null) return context;
    }
    if (node.type.name === "mermaidBlock" || node.type.name === "mathBlock") {
      const source = typeof node.attrs.source === "string" ? node.attrs.source : "";
      const line = source.split("\n")[0] ?? "";
      if (line.length > 0) return lineAnchor(state, tabId, nodeId, 1);
      return blockAnchor(state, tabId, nodeId, "block");
    }
  }
  const deepest = deepestBlockWithId($from);
  if (deepest === null) return null;
  if (deepest.node.type.name === "tableCell" || deepest.node.type.name === "tableHeader")
    return blockAnchor(state, tabId, deepest.nodeId, "cell");
  if (deepest.node.type.name === "image") return blockAnchor(state, tabId, deepest.nodeId, "image");
  return blockAnchor(state, tabId, deepest.nodeId, "block");
}

const BLOCK_NAMES: Record<string, string> = {
  paragraph: "paragraph",
  heading: "heading",
  image: "image",
  table: "table",
  tableCell: "table",
  tableHeader: "table",
  codeBlock: "code",
  mermaidBlock: "diagram",
  mathBlock: "formula",
  callout: "callout",
};

export const docAnchorTargetName = (state: DocState, anchor: DocCommentAnchor): string => {
  if (anchor.targetKind === "text") return "text";
  if (anchor.targetKind === "image") return "image";
  if (anchor.targetKind === "cell") return "table";
  if (anchor.targetKind === "line") return "code";
  const type = findStateNode(state, anchor.nodeId)?.type;
  return (typeof type === "string" ? BLOCK_NAMES[type] : undefined) ?? "block";
};

export const docAnchorQuote = (state: DocState, anchor: DocCommentAnchor): string => {
  if (anchor.targetKind === "image") {
    const alt = docImageAssetOf(state, anchor.nodeId)?.alt.trim() ?? "";
    return alt !== "" ? alt : anchor.quotedText.trim() !== "" ? anchor.quotedText : "Image without a description";
  }
  const quote = anchor.quotedText.replaceAll("\uFFFC", "").trim();
  if (quote !== "") return quote;
  const name = docAnchorTargetName(state, anchor);
  return `Empty ${name === "table" ? "cell" : name}`;
};
