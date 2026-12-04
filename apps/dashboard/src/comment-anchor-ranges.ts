import {
  anchorFromOffsets,
  anchorIsStale,
  blockAnchorIsCurrent,
  type AnyCommentAnchor,
  type BlockAnchor,
  type TextRangeAnchor,
} from "@artiflow/domain/comment-anchors";
import { textRangeAnchorOf, type CommentThread } from "./comments-api.ts";

export type CommentBlockSpan = { blockId: string; line: number; endLine: number };
export type CommentSourceSpan = { start: number; end: number };
export type PlaceableThread = CommentThread & { anchor: TextRangeAnchor };

const PLACEABLE_KINDS = new Set(["text-range", "block"]);

const lineStartsOf = (source: string): number[] => {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) if (source[index] === "\n") starts.push(index + 1);
  return starts;
};

export const blockContentOf = (source: string, block: CommentBlockSpan): string =>
  source
    .split("\n")
    .slice(Math.max(block.line - 1, 0), Math.max(block.endLine, block.line))
    .join("\n");

export function blockAnchorOffsets(
  source: string,
  blocks: readonly CommentBlockSpan[],
  anchor: BlockAnchor,
): CommentSourceSpan | null {
  const block = blocks.find((candidate) => candidate.blockId === anchor.blockId);
  if (block === undefined) return null;
  if (!blockAnchorIsCurrent(blockContentOf(source, block), anchor)) return null;
  const start = (lineStartsOf(source)[block.line - 1] ?? 0) + anchor.offset;
  const end = start + anchor.quotedText.length;
  return end > source.length ? null : { start, end };
}

const coordinateOffsets = (source: string, anchor: TextRangeAnchor): CommentSourceSpan | null => {
  const starts = lineStartsOf(source);
  const lineStart = starts[anchor.startLine - 1];
  const lineEnd = starts[anchor.endLine - 1];
  if (lineStart === undefined || lineEnd === undefined) return null;
  const span = { start: lineStart + anchor.startCol - 1, end: lineEnd + anchor.endCol - 1 };
  return span.end <= span.start ? null : span;
};

const textRangeOf = (source: string, span: CommentSourceSpan, quotedText: string): TextRangeAnchor | null => {
  const coordinates = anchorFromOffsets(source, span.start, span.end);
  return coordinates === null ? null : { kind: "text-range", ...coordinates, quotedText };
};

export function commentAnchorRange(
  source: string,
  blocks: readonly CommentBlockSpan[],
  anchor: AnyCommentAnchor | null,
): TextRangeAnchor | null {
  if (anchor === null || !PLACEABLE_KINDS.has(anchor.kind)) return null;
  if (anchor.kind === "text-range") return anchor;
  const offsets = blockAnchorOffsets(source, blocks, anchor as BlockAnchor);
  if (offsets !== null) return textRangeOf(source, offsets, (anchor as BlockAnchor).quotedText);
  const resolved = textRangeAnchorOf(anchor);
  const span = resolved === null ? null : coordinateOffsets(source, resolved);
  return resolved === null || span === null ? null : textRangeOf(source, span, resolved.quotedText);
}

export function commentThreadIsStale(
  source: string,
  blocks: readonly CommentBlockSpan[],
  anchor: AnyCommentAnchor | null,
  quotedText: string,
): boolean {
  if (anchor === null || !PLACEABLE_KINDS.has(anchor.kind)) return false;
  if (anchor.kind === "block") return commentAnchorRange(source, blocks, anchor) === null;
  const range = textRangeAnchorOf(anchor);
  return range === null ? false : anchorIsStale(source, range, quotedText);
}

export const placeableThreadsOf = (
  source: string,
  blocks: readonly CommentBlockSpan[],
  threads: readonly CommentThread[],
): PlaceableThread[] =>
  threads.flatMap((thread) => {
    const range = commentAnchorRange(source, blocks, thread.anchor);
    return range === null ? [] : [{ ...thread, anchor: range }];
  });
