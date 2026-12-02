import {
  blockAnchorIsCurrent,
  resolveBlockAnchor,
  type BlockAnchor,
  type CommentAnchor,
  type TextRangeAnchor,
} from "@artiflow/domain/comment-anchors";

export type BlockSpan = { blockId: string; line: number; endLine: number };

export type AnchoredRow = { id: string; anchor: unknown };

export type BlockAnchorUpgrade = { id: string; anchor: BlockAnchor };

export type BlockAnchorRefusal = "unknown_block";

export const blockContentOf = (text: string, block: BlockSpan): string =>
  text
    .split("\n")
    .slice(Math.max(block.line - 1, 0), Math.max(block.endLine, block.line))
    .join("\n");

const occurrenceCount = (content: string, needle: string): number => {
  let count = 0;
  for (let at = content.indexOf(needle); at >= 0; at = content.indexOf(needle, at + 1)) count += 1;
  return count;
};

export const resolvedBlockAnchorOf = (
  text: string,
  block: BlockSpan,
  anchor: BlockAnchor,
): CommentAnchor | null => {
  const local = resolveBlockAnchor(blockContentOf(text, block), anchor);
  if (local === null) return null;
  const line = block.line - 1;
  return {
    startLine: local.startLine + line,
    startCol: local.startCol,
    endLine: local.endLine + line,
    endCol: local.endCol,
  };
};

export const blockAnchorRefusalOf = (
  text: string,
  blocks: readonly BlockSpan[],
  anchor: BlockAnchor,
): BlockAnchorRefusal | null => {
  const block = blocks.find((candidate) => candidate.blockId === anchor.blockId);
  if (block === undefined) return "unknown_block";
  return blockAnchorIsCurrent(blockContentOf(text, block), anchor) ? null : "unknown_block";
};

export const blockAnchorUpgradeOf = (
  text: string,
  blocks: readonly BlockSpan[],
  anchor: TextRangeAnchor,
): BlockAnchor | null => {
  if (anchor.quotedText.length === 0) return null;
  const fitting = blocks.flatMap((block) => {
    const content = blockContentOf(text, block);
    if (occurrenceCount(content, anchor.quotedText) !== 1) return [];
    return [{ block, offset: content.indexOf(anchor.quotedText) }];
  });
  const only = fitting[0];
  if (only === undefined || fitting.length !== 1) return null;
  return { kind: "block", blockId: only.block.blockId, offset: only.offset, quotedText: anchor.quotedText };
};

export const blockAnchorUpgradesOf = (
  text: string,
  blocks: readonly BlockSpan[],
  rows: readonly AnchoredRow[],
): BlockAnchorUpgrade[] =>
  rows.flatMap((row) => {
    const anchor = row.anchor;
    if (typeof anchor !== "object" || anchor === null) return [];
    if ((anchor as { kind?: unknown }).kind !== "text-range") return [];
    const upgrade = blockAnchorUpgradeOf(text, blocks, anchor as TextRangeAnchor);
    return upgrade === null ? [] : [{ id: row.id, anchor: upgrade }];
  });
