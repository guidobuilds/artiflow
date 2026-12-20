import type { Editor } from "@tiptap/react";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";

import type { DocV2State } from "@artiflow/domain/doc-v2";
import { docV2NodeText, validateDocV2CommentAnchor, type DocV2CommentAnchor } from "@artiflow/domain/doc-v2-comments";

export type DocV2AnchorContext = {
  anchor: DocV2CommentAnchor;
  label: string;
  targetLabel: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nodeIdOf = (node: ProseMirrorNode): string | null => {
  const nodeId = node.attrs.nodeId;
  return typeof nodeId === "string" && nodeId.length > 0 ? nodeId : null;
};

const findStateNode = (state: DocV2State, nodeId: string): Record<string, unknown> | null => {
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

const quoteOfStateNode = (state: DocV2State, nodeId: string): string => {
  const node = findStateNode(state, nodeId);
  return node === null ? "" : docV2NodeText(node);
};

const blockAnchor = (
  state: DocV2State,
  tabId: string,
  nodeId: string,
  targetKind: "cell" | "image" | "block",
  region?: DocV2CommentAnchor["region"],
): DocV2AnchorContext | null => {
  const candidate: DocV2CommentAnchor = {
    kind: "doc-v2",
    tabId,
    nodeId,
    targetKind,
    ...(region === undefined ? {} : { region }),
    quotedText: quoteOfStateNode(state, nodeId),
  };
  const validation = validateDocV2CommentAnchor(state, candidate);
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

export function docV2ImageRegionAnchor(input: {
  state: DocV2State;
  tabId: string;
  nodeId: string;
  region: NonNullable<DocV2CommentAnchor["region"]>;
}): DocV2AnchorContext | null {
  return blockAnchor(input.state, input.tabId, input.nodeId, "image", input.region);
}

export function docV2ImageAssetOf(state: DocV2State, nodeId: string): { sha256: string; alt: string } | null {
  const node = findStateNode(state, nodeId);
  if (node === null || node.type !== "image") return null;
  const attrs = node.attrs;
  if (!isRecord(attrs)) return null;
  const sha256 = typeof attrs.sha256 === "string" ? attrs.sha256 : "";
  const alt = typeof attrs.alt === "string" ? attrs.alt : "";
  return { sha256, alt };
}

const lineAnchor = (state: DocV2State, tabId: string, nodeId: string, line: number): DocV2AnchorContext | null => {
  const node = findStateNode(state, nodeId);
  if (node === null) return null;
  const text = docV2NodeText(node);
  const lineText = text.split("\n")[line - 1];
  if (lineText === undefined || lineText.length === 0) return blockAnchor(state, tabId, nodeId, "block");
  const candidate: DocV2CommentAnchor = {
    kind: "doc-v2",
    tabId,
    nodeId,
    targetKind: "line",
    line,
    start: 0,
    end: lineText.length,
    quotedText: lineText,
  };
  const validation = validateDocV2CommentAnchor(state, candidate);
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

const cellOrImageContext = (state: DocV2State, tabId: string, $pos: ResolvedPos): DocV2AnchorContext | null => {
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

export function docV2AnchorAtSelection(input: {
  editor: Editor | null;
  state: DocV2State;
  tabId: string;
}): DocV2AnchorContext | null {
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
        const candidate: DocV2CommentAnchor = {
          kind: "doc-v2",
          tabId,
          nodeId,
          targetKind: "text",
          start,
          end,
          quotedText,
        };
        const validation = validateDocV2CommentAnchor(state, candidate);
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

export const docV2AnchorTargetLabel = (anchor: DocV2CommentAnchor): string => {
  if (anchor.targetKind === "text") return "Text";
  if (anchor.targetKind === "line") return anchor.line === undefined ? "Code line" : `Line ${anchor.line}`;
  if (anchor.targetKind === "cell") return "Table cell";
  if (anchor.targetKind === "image") return anchor.region === undefined ? "Image" : "Image region";
  return "Block";
};
