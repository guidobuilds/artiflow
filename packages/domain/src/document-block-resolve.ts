import type { ResolvedBlockEdit } from "./document-operations.ts";

export type BlockAnchorRow = {
  blockId: string;
  line: number;
  endLine: number;
  hash: string;
  rev: number;
};

export type BlockAnchor = {
  blockId: string;
  start: number;
  end: number;
  hash: string;
  rev: number;
};

export const lineOffsetsOf = (text: string): number[] => {
  const offsets = [0];
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) offsets.push(index + 1);
  return offsets;
};

export const lineOfOffset = (text: string, offset: number): number => {
  const limit = Math.min(Math.max(offset, 0), text.length);
  let line = 1;
  for (let index = 0; index < limit; index += 1) if (text.charCodeAt(index) === 10) line += 1;
  return line;
};

export const blockMarkdown = (markdown: string): string => {
  let start = 0;
  let end = markdown.length;
  while (start < end && markdown.charCodeAt(start) === 10) start += 1;
  while (end > start && markdown.charCodeAt(end - 1) === 10) end -= 1;
  return markdown.slice(start, end);
};

export function nextBlockStartOf(text: string, end: number): number {
  let at = end;
  while (at < text.length) {
    const newline = text.indexOf("\n", at);
    if (newline < 0) return text.length;
    if (text.slice(at, newline).trim() !== "") return at;
    at = newline + 1;
  }
  return text.length;
}

export const endSeparatorOf = (text: string): string => {
  if (text.length === 0 || text.endsWith("\n\n")) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
};

export const blockAnchorsOf = (text: string, rows: readonly BlockAnchorRow[]): Map<string, BlockAnchor> => {
  const offsets = lineOffsetsOf(text);
  const anchors = new Map<string, BlockAnchor>();
  for (const row of rows) {
    const start = offsets[row.line - 1] ?? text.length;
    anchors.set(row.blockId, {
      blockId: row.blockId,
      start,
      end: Math.max(start, offsets[row.endLine] ?? text.length),
      hash: row.hash,
      rev: row.rev,
    });
  }
  return anchors;
};

export const replaceBlockEdit = (text: string, anchor: BlockAnchor, markdown: string): ResolvedBlockEdit => {
  const removed = text.slice(anchor.start, anchor.end);
  const trailing = removed.endsWith("\n") ? "\n" : "";
  return { at: anchor.start, remove: anchor.end - anchor.start, text: `${markdown}${trailing}` };
};

export const removeBlockEdit = (text: string, anchor: BlockAnchor): ResolvedBlockEdit => {
  let start = anchor.start;
  let end = anchor.end;
  if (end < text.length && text[end] === "\n") end += 1;
  else if (end >= text.length && start >= 1 && text[start - 1] === "\n" && (start === 1 || text[start - 2] === "\n"))
    start -= 1;
  return { at: start, remove: end - start, text: "" };
};

export const insertBlocksEdit = (
  text: string,
  anchor: BlockAnchor,
  position: "before" | "after",
  markdown: string,
): ResolvedBlockEdit => {
  const at = position === "before" ? anchor.start : nextBlockStartOf(text, anchor.end);
  const insert = at >= text.length ? `${endSeparatorOf(text)}${markdown}\n` : `${markdown}\n\n`;
  return { at, remove: 0, text: insert };
};

const shiftedOffset = (offset: number, edit: ResolvedBlockEdit): number => {
  const tail = edit.at + edit.remove;
  if (offset >= tail) return offset + edit.text.length - edit.remove;
  return edit.at;
};

const shiftedStart = (start: number, edit: ResolvedBlockEdit): number =>
  start < edit.at ? start : shiftedOffset(start, edit);

const shiftedEnd = (end: number, edit: ResolvedBlockEdit): number => (end <= edit.at ? end : shiftedOffset(end, edit));

export function shiftAnchors(anchors: Map<string, BlockAnchor>, edit: ResolvedBlockEdit): void {
  for (const anchor of anchors.values()) {
    const start = shiftedStart(anchor.start, edit);
    anchor.start = start;
    anchor.end = Math.max(start, shiftedEnd(anchor.end, edit));
  }
}
