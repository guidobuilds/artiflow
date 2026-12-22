import { DOC_NODE_ID_PATTERN, type DocState } from "../doc/doc.ts";
import type { DocAnchor, DocAnchorTarget } from "../doc/doc-operations-types.ts";
import { type LocatedNode } from "../doc/doc-nodes.ts";
import { isTextBoundary, isTextBlockNode, locateNode, textOfNode } from "../doc/doc-operations-tree.ts";

export const DOC_COMMENT_ANCHOR_KIND = "doc";
export const DOC_COMMENT_QUOTE_LIMIT = 2000;
export const DOC_COMMENT_TAB_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const DOC_REACTION_EMOJI_LIMIT = 32;

export type DocImageRegion = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type DocCommentTargetKind = "text" | "line" | "cell" | "image" | "block";

export type DocCommentAnchor = {
  readonly kind: typeof DOC_COMMENT_ANCHOR_KIND;
  readonly tabId: string;
  readonly nodeId: string;
  readonly targetKind: DocCommentTargetKind;
  readonly start?: number;
  readonly end?: number;
  readonly line?: number;
  readonly region?: DocImageRegion;
  readonly quotedText: string;
};

export type DocCommentAnchorValidation =
  | { readonly ok: true; readonly value: DocCommentAnchor }
  | { readonly ok: false; readonly reason: "invalid_anchor" | "unknown_node" | "anchor_mismatch" | "too_large" };

export type DocCommentAnchorResolution =
  | { readonly resolved: true; readonly anchor: DocCommentAnchor; readonly orphaned: false }
  | { readonly resolved: false; readonly anchor: DocCommentAnchor; readonly orphaned: true };

const isFiniteRatio = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const failValidation = (
  reason: Extract<DocCommentAnchorValidation, { ok: false }>["reason"],
): DocCommentAnchorValidation => ({
  ok: false,
  reason,
});

export const docCommentTabId = (value: unknown): value is string =>
  typeof value === "string" && DOC_COMMENT_TAB_PATTERN.test(value);

export const docImageRegionIsValid = (value: unknown): value is DocImageRegion => {
  if (!isRecord(value)) return false;
  const { x, y, width, height } = value;
  if (!isFiniteRatio(x) || !isFiniteRatio(y) || !isFiniteRatio(width) || !isFiniteRatio(height)) return false;
  if (width <= 0 || height <= 0) return false;
  return x + width <= 1.000_001 && y + height <= 1.000_001;
};

export const docNodeText = (node: unknown): string => {
  if (!isRecord(node)) return "";
  if (node.type === "codeBlock") {
    const content = Array.isArray(node.content) ? node.content : [];
    const first = content[0];
    return isRecord(first) && typeof first.text === "string" ? first.text : "";
  }
  if (node.type === "mermaidBlock" || node.type === "mathBlock") {
    const attrs = node.attrs;
    return isRecord(attrs) && typeof attrs.source === "string" ? attrs.source : "";
  }
  if (node.type === "tableCell" || node.type === "tableHeader") {
    const content = Array.isArray(node.content) ? node.content : [];
    return content
      .map((child) => docNodeText(child))
      .filter((text) => text.length > 0)
      .join("\n");
  }
  if (node.type === "image") {
    const attrs = node.attrs;
    if (!isRecord(attrs)) return "";
    const caption = typeof attrs.caption === "string" && attrs.caption.trim() !== "" ? attrs.caption : "";
    const alt = typeof attrs.alt === "string" && attrs.alt.trim() !== "" ? attrs.alt : "";
    return caption || alt;
  }
  return textOfNode(node as never);
};

const locate = (state: DocState, nodeId: string): LocatedNode | null => {
  try {
    return locateNode(state, { nodeId });
  } catch {
    return null;
  }
};

const sourceOfLineNode = (node: LocatedNode["node"]): string | null => {
  if (node.type === "codeBlock") return docNodeText(node);
  if (node.type === "mermaidBlock" || node.type === "mathBlock") return docNodeText(node);
  return null;
};

const validateLineAnchor = (state: DocState, anchor: Record<string, unknown>): DocCommentAnchorValidation => {
  const nodeId = anchor.nodeId as string;
  const located = locate(state, nodeId);
  if (located === null) return failValidation("unknown_node");
  const source = sourceOfLineNode(located.node);
  if (source === null) return failValidation("invalid_anchor");
  const quotedText = anchor.quotedText;
  if (typeof quotedText !== "string" || quotedText.length === 0) return failValidation("invalid_anchor");
  if (Array.from(quotedText).length > DOC_COMMENT_QUOTE_LIMIT) return failValidation("too_large");
  const lines = source.split("\n");
  const line = anchor.line;
  if (!isPositiveInteger(line) || line > lines.length) return failValidation("invalid_anchor");
  const lineText = lines[line - 1] as string;
  const start = anchor.start === undefined ? 0 : anchor.start;
  const end = anchor.end === undefined ? lineText.length : anchor.end;
  if (!isNonNegativeInteger(start) || !isNonNegativeInteger(end)) return failValidation("invalid_anchor");
  if (start >= end || end > lineText.length) return failValidation("invalid_anchor");
  if (!isTextBoundary(lineText, start) || !isTextBoundary(lineText, end)) return failValidation("invalid_anchor");
  if (lineText.slice(start, end) !== quotedText) return failValidation("anchor_mismatch");
  return {
    ok: true,
    value: {
      kind: DOC_COMMENT_ANCHOR_KIND,
      tabId: anchor.tabId as string,
      nodeId,
      targetKind: "line",
      line,
      start,
      end,
      quotedText,
    },
  };
};

export function validateDocCommentAnchor(state: DocState, input: unknown): DocCommentAnchorValidation {
  if (!isRecord(input)) return failValidation("invalid_anchor");
  if (input.kind !== DOC_COMMENT_ANCHOR_KIND) return failValidation("invalid_anchor");
  if (!docCommentTabId(input.tabId)) return failValidation("invalid_anchor");
  const nodeId = input.nodeId;
  if (typeof nodeId !== "string" || !DOC_NODE_ID_PATTERN.test(nodeId)) return failValidation("invalid_anchor");
  const targetKind = input.targetKind;
  if (
    targetKind !== "text" &&
    targetKind !== "line" &&
    targetKind !== "cell" &&
    targetKind !== "image" &&
    targetKind !== "block"
  )
    return failValidation("invalid_anchor");
  if (typeof input.quotedText !== "string") return failValidation("invalid_anchor");
  if (Array.from(input.quotedText).length > DOC_COMMENT_QUOTE_LIMIT) return failValidation("too_large");
  if (targetKind === "line") return validateLineAnchor(state, input);
  const located = locate(state, nodeId);
  if (located === null) return failValidation("unknown_node");
  if (targetKind === "text") {
    if (!isTextBlockNode(located.node)) {
      return failValidation("invalid_anchor");
    }
    const text = textOfNode(located.node);
    const start = input.start;
    const end = input.end;
    if (!isNonNegativeInteger(start) || !isNonNegativeInteger(end)) return failValidation("invalid_anchor");
    if (start >= end || end > text.length) return failValidation("invalid_anchor");
    if (!isTextBoundary(text, start) || !isTextBoundary(text, end)) return failValidation("invalid_anchor");
    if (text.slice(start, end) !== input.quotedText) return failValidation("anchor_mismatch");
    return {
      ok: true,
      value: {
        kind: DOC_COMMENT_ANCHOR_KIND,
        tabId: input.tabId as string,
        nodeId,
        targetKind: "text",
        start,
        end,
        quotedText: input.quotedText,
      },
    };
  }
  if (targetKind === "cell") {
    if (located.node.type !== "tableCell" && located.node.type !== "tableHeader") {
      return failValidation("invalid_anchor");
    }
    return {
      ok: true,
      value: {
        kind: DOC_COMMENT_ANCHOR_KIND,
        tabId: input.tabId as string,
        nodeId,
        targetKind: "cell",
        quotedText: input.quotedText,
      },
    };
  }
  if (targetKind === "image") {
    if (located.node.type !== "image") return failValidation("invalid_anchor");
    if (input.region !== undefined && !docImageRegionIsValid(input.region)) return failValidation("invalid_anchor");
    return {
      ok: true,
      value: {
        kind: DOC_COMMENT_ANCHOR_KIND,
        tabId: input.tabId as string,
        nodeId,
        targetKind: "image",
        ...(input.region === undefined
          ? {}
          : {
              region: {
                x: input.region.x,
                y: input.region.y,
                width: input.region.width,
                height: input.region.height,
              },
            }),
        quotedText: input.quotedText,
      },
    };
  }
  if (located.nodeId !== nodeId) return failValidation("invalid_anchor");
  return {
    ok: true,
    value: {
      kind: DOC_COMMENT_ANCHOR_KIND,
      tabId: input.tabId as string,
      nodeId,
      targetKind: "block",
      quotedText: input.quotedText,
    },
  };
}

export const docAnchorTargetOf = (anchor: DocCommentAnchor): DocAnchorTarget => {
  if (anchor.targetKind === "text" && anchor.start !== undefined && anchor.end !== undefined) {
    return { kind: "text", nodeId: anchor.nodeId, start: anchor.start, end: anchor.end };
  }
  return { kind: "node", nodeId: anchor.nodeId };
};

export const docDocAnchorOf = (input: {
  id: string;
  tabId: string;
  anchor: DocCommentAnchor;
  resolved?: boolean;
}): DocAnchor => ({
  id: input.id,
  type: "comment",
  tabId: input.tabId,
  target: docAnchorTargetOf(input.anchor),
  ...(input.resolved === undefined ? {} : { resolved: input.resolved }),
});

const lineResolution = (
  anchor: DocCommentAnchor,
  node: unknown,
): { ok: true; anchor: DocCommentAnchor } | { ok: false } => {
  const source = sourceOfLineNode(node as never);
  if (source === null) return { ok: false };
  const lines = source.split("\n");
  const line = anchor.line;
  if (line === undefined) return { ok: false };
  const current = lines[line - 1];
  const start = anchor.start ?? 0;
  const end = anchor.end ?? (current === undefined ? -1 : current.length);
  if (current !== undefined && start >= 0 && end <= current.length && current.slice(start, end) === anchor.quotedText) {
    return { ok: true, anchor };
  }
  const matches: { line: number; start: number; end: number }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index] as string;
    let from = 0;
    while (from <= text.length) {
      const found = text.indexOf(anchor.quotedText, from);
      if (found < 0) break;
      if (isTextBoundary(text, found) && isTextBoundary(text, found + anchor.quotedText.length)) {
        matches.push({ line: index + 1, start: found, end: found + anchor.quotedText.length });
      }
      from = found + 1;
    }
  }
  if (matches.length !== 1) return { ok: false };
  const only = matches[0] as { line: number; start: number; end: number };
  return { ok: true, anchor: { ...anchor, line: only.line, start: only.start, end: only.end } };
};

export function resolveDocCommentAnchor(input: {
  state: DocState;
  anchor: DocCommentAnchor;
  docAnchor?: DocAnchor | null;
}): DocCommentAnchorResolution {
  const stored = input.anchor;
  if (stored.kind !== DOC_COMMENT_ANCHOR_KIND) {
    return { resolved: false, anchor: stored, orphaned: true };
  }
  const docAnchor = input.docAnchor ?? null;
  let nodeId = stored.nodeId;
  let start = stored.start;
  let end = stored.end;
  if (docAnchor !== null) {
    nodeId = docAnchor.target.nodeId;
    if (stored.targetKind === "text" && docAnchor.target.kind === "text") {
      start = docAnchor.target.start;
      end = docAnchor.target.end;
    }
  }
  let candidate: DocCommentAnchor = {
    ...stored,
    nodeId,
    ...(stored.targetKind === "text" && start !== undefined && end !== undefined ? { start, end } : {}),
  };
  if (stored.targetKind === "text") {
    const located = locate(input.state, nodeId);
    if (located === null) return { resolved: false, anchor: candidate, orphaned: true };
    if (!isTextBlockNode(located.node)) return { resolved: false, anchor: candidate, orphaned: true };
    const text = textOfNode(located.node);
    if (start === undefined || end === undefined || start < 0 || start >= end || end > text.length) {
      return { resolved: false, anchor: candidate, orphaned: true };
    }
    if (!isTextBoundary(text, start) || !isTextBoundary(text, end)) {
      return { resolved: false, anchor: candidate, orphaned: true };
    }
    const currentText = text.slice(start, end);
    if (currentText !== stored.quotedText) {
      return { resolved: false, anchor: candidate, orphaned: true };
    }
    return { resolved: true, anchor: { ...candidate, quotedText: currentText }, orphaned: false };
  }
  const located = locate(input.state, nodeId);
  if (located === null) return { resolved: false, anchor: candidate, orphaned: true };
  if (stored.targetKind === "line") {
    const line = lineResolution(candidate, located.node);
    return line.ok
      ? { resolved: true, anchor: line.anchor, orphaned: false }
      : { resolved: false, anchor: candidate, orphaned: true };
  }
  if (stored.targetKind === "cell") {
    if (located.node.type !== "tableCell" && located.node.type !== "tableHeader") {
      return { resolved: false, anchor: candidate, orphaned: true };
    }
    if (candidate.quotedText === "") {
      candidate = { ...candidate, quotedText: docNodeText(located.node) };
    }
    return { resolved: true, anchor: candidate, orphaned: false };
  }
  if (stored.targetKind === "image") {
    if (located.node.type !== "image") return { resolved: false, anchor: candidate, orphaned: true };
    if (candidate.quotedText === "") candidate = { ...candidate, quotedText: docNodeText(located.node) };
    return { resolved: true, anchor: candidate, orphaned: false };
  }
  if (located.nodeId !== nodeId) return { resolved: false, anchor: candidate, orphaned: true };
  return { resolved: true, anchor: candidate, orphaned: false };
}

export const docTextAnchorFromSelection = (input: {
  state: DocState;
  tabId: string;
  nodeId: string;
  start: number;
  end: number;
}): DocCommentAnchorValidation => {
  const located = locate(input.state, input.nodeId);
  if (located === null) return failValidation("unknown_node");
  if (!isTextBlockNode(located.node)) return failValidation("invalid_anchor");
  const text = textOfNode(located.node);
  return validateDocCommentAnchor(input.state, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: input.tabId,
    nodeId: input.nodeId,
    targetKind: "text",
    start: input.start,
    end: input.end,
    quotedText: text.slice(input.start, input.end),
  });
};

export const docLineAnchorFromSelection = (input: {
  state: DocState;
  tabId: string;
  nodeId: string;
  line: number;
  start?: number;
  end?: number;
}): DocCommentAnchorValidation => {
  const located = locate(input.state, input.nodeId);
  if (located === null) return failValidation("unknown_node");
  const source = sourceOfLineNode(located.node);
  if (source === null) return failValidation("invalid_anchor");
  const lines = source.split("\n");
  const text = lines[input.line - 1];
  if (text === undefined) return failValidation("invalid_anchor");
  const start = input.start ?? 0;
  const end = input.end ?? text.length;
  return validateDocCommentAnchor(input.state, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: input.tabId,
    nodeId: input.nodeId,
    targetKind: "line",
    line: input.line,
    start,
    end,
    quotedText: text.slice(start, end),
  });
};

export const docNodeAnchorOf = (input: {
  state: DocState;
  tabId: string;
  nodeId: string;
  targetKind: "cell" | "image" | "block";
  region?: DocImageRegion;
}): DocCommentAnchorValidation => {
  const located = locate(input.state, input.nodeId);
  if (located === null) return failValidation("unknown_node");
  return validateDocCommentAnchor(input.state, {
    kind: DOC_COMMENT_ANCHOR_KIND,
    tabId: input.tabId,
    nodeId: input.nodeId,
    targetKind: input.targetKind,
    ...(input.region === undefined ? {} : { region: input.region }),
    quotedText: docNodeText(located.node),
  });
};

export type DocReaction = {
  readonly emoji: string;
  readonly userId: string;
  readonly createdAt?: string;
};

const isForbiddenReactionCharacter = (character: string): boolean => {
  const code = character.codePointAt(0) ?? 0;
  return code <= 0x1f || code === 0x7f || /\s/u.test(character);
};

export const normalizeReactionEmoji = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const emoji = value.trim();
  if (emoji.length === 0 || Array.from(emoji).length > DOC_REACTION_EMOJI_LIMIT) return null;
  if (Array.from(emoji).some(isForbiddenReactionCharacter)) return null;
  return emoji;
};

export const toggleDocReaction = (
  reactions: readonly DocReaction[],
  input: { emoji: string; userId: string; createdAt?: string },
): DocReaction[] => {
  const existing = reactions.findIndex(
    (reaction) => reaction.userId === input.userId && reaction.emoji === input.emoji,
  );
  if (existing >= 0) return reactions.filter((_, index) => index !== existing);
  return [
    ...reactions,
    {
      emoji: input.emoji,
      userId: input.userId,
      ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
    },
  ];
};

export type DocReactionSummary = {
  readonly emoji: string;
  readonly count: number;
  readonly reacted: boolean;
};

export const summarizeDocReactions = (
  reactions: readonly DocReaction[],
  viewerId: string | null,
): DocReactionSummary[] => {
  const byEmoji = new Map<string, { count: number; reacted: boolean }>();
  for (const reaction of reactions) {
    const entry = byEmoji.get(reaction.emoji) ?? { count: 0, reacted: false };
    entry.count += 1;
    if (viewerId !== null && reaction.userId === viewerId) entry.reacted = true;
    byEmoji.set(reaction.emoji, entry);
  }
  return [...byEmoji.entries()]
    .map(([emoji, entry]) => ({ emoji, count: entry.count, reacted: entry.reacted }))
    .sort((left, right) => left.emoji.localeCompare(right.emoji));
};

export type DocCommentReadReceipt = {
  readonly userId: string;
  readonly readAt: string;
};

export const markDocCommentRead = (
  receipts: readonly DocCommentReadReceipt[],
  input: { userId: string; readAt: string },
): DocCommentReadReceipt[] => {
  const others = receipts.filter((receipt) => receipt.userId !== input.userId);
  return [...others, { userId: input.userId, readAt: input.readAt }].sort((left, right) =>
    left.userId.localeCompare(right.userId),
  );
};

export const docCommentReadAt = (receipts: readonly DocCommentReadReceipt[], userId: string): string | null =>
  receipts.find((receipt) => receipt.userId === userId)?.readAt ?? null;

export const DOC_MENTION_PATTERN = /@\[([^\]]{1,120})\]\(mention:([0-9A-Za-z-]{1,128})\)/g;

export const mentionIdsOfCommentBody = (body: string): string[] => {
  const ids = new Set<string>();
  for (const match of body.matchAll(DOC_MENTION_PATTERN)) {
    const id = match[2];
    if (typeof id === "string" && id.length > 0) ids.add(id);
  }
  return [...ids].sort();
};

export const formatMentionToken = (name: string, userId: string): string =>
  `@[${name.replaceAll("]", "").slice(0, 120)}](mention:${userId})`;
