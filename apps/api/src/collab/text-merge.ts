export type TextMergeOutcome = { status: "clean"; text: string } | { status: "conflict"; reason: string };

export const MERGE_MAX_CELLS = 2_000_000;

type Hunk = { baseStart: number; baseEnd: number; lines: string[] };

const sameLines = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((line, index) => line === right[index]);

function lineHunks(base: readonly string[], other: readonly string[], maxCells: number): Hunk[] | null {
  let prefix = 0;
  const limit = Math.min(base.length, other.length);
  while (prefix < limit && base[prefix] === other[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < limit - prefix && base[base.length - 1 - suffix] === other[other.length - 1 - suffix]) suffix += 1;
  const from = prefix;
  const baseMiddle = base.slice(from, base.length - suffix);
  const otherMiddle = other.slice(from, other.length - suffix);
  if (baseMiddle.length === 0 && otherMiddle.length === 0) return [];
  if ((baseMiddle.length + 1) * (otherMiddle.length + 1) > maxCells) return null;
  const cols = otherMiddle.length + 1;
  const lcs = new Uint32Array((baseMiddle.length + 1) * cols);
  for (let i = baseMiddle.length - 1; i >= 0; i -= 1) {
    for (let j = otherMiddle.length - 1; j >= 0; j -= 1) {
      const carried =
        baseMiddle[i] === otherMiddle[j]
          ? (lcs[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * cols + j] ?? 0, lcs[i * cols + j + 1] ?? 0);
      lcs[i * cols + j] = carried;
    }
  }
  const at = (i: number, j: number): number => lcs[i * cols + j] ?? 0;
  const hunks: Hunk[] = [];
  let open: Hunk | null = null;
  const close = (): void => {
    if (open !== null) {
      hunks.push(open);
      open = null;
    }
  };
  let i = 0;
  let j = 0;
  while (i < baseMiddle.length || j < otherMiddle.length) {
    if (i < baseMiddle.length && j < otherMiddle.length && baseMiddle[i] === otherMiddle[j]) {
      close();
      i += 1;
      j += 1;
      continue;
    }
    if (j >= otherMiddle.length || (i < baseMiddle.length && at(i + 1, j) >= at(i, j + 1))) {
      if (open === null) open = { baseStart: from + i, baseEnd: from + i + 1, lines: [] };
      else open.baseEnd = from + i + 1;
      i += 1;
    } else {
      if (open === null) open = { baseStart: from + i, baseEnd: from + i, lines: [] };
      open.lines.push(otherMiddle[j] ?? "");
      j += 1;
    }
  }
  close();
  return hunks;
}

export function mergeDocumentText(input: {
  base: string;
  mine: string;
  theirs: string;
  maxCells?: number;
}): TextMergeOutcome {
  const { base, mine, theirs } = input;
  const maxCells = input.maxCells ?? MERGE_MAX_CELLS;
  if (mine === base) return { status: "clean", text: theirs };
  if (theirs === base || mine === theirs) return { status: "clean", text: mine };
  const baseLines = base.split("\n");
  const mineHunks = lineHunks(baseLines, mine.split("\n"), maxCells);
  if (mineHunks === null) return { status: "conflict", reason: "merge_too_large" };
  const theirsHunks = lineHunks(baseLines, theirs.split("\n"), maxCells);
  if (theirsHunks === null) return { status: "conflict", reason: "merge_too_large" };
  const merged: string[] = [];
  let pos = 0;
  let i = 0;
  let j = 0;
  while (i < mineHunks.length || j < theirsHunks.length) {
    const mineHunk = mineHunks[i];
    const theirsHunk = theirsHunks[j];
    const takeMine = theirsHunk === undefined || (mineHunk !== undefined && mineHunk.baseStart <= theirsHunk.baseStart);
    const hunk = takeMine ? mineHunk : theirsHunk;
    if (hunk === undefined) break;
    const otherHunk = takeMine ? theirsHunk : mineHunk;
    if (hunk.baseStart < pos) return { status: "conflict", reason: "overlapping_changes" };
    if (otherHunk !== undefined && mineHunk !== undefined && theirsHunk !== undefined) {
      const identical =
        mineHunk.baseStart === theirsHunk.baseStart &&
        mineHunk.baseEnd === theirsHunk.baseEnd &&
        sameLines(mineHunk.lines, theirsHunk.lines);
      if (identical) {
        merged.push(...baseLines.slice(pos, hunk.baseStart), ...hunk.lines);
        pos = hunk.baseEnd;
        i += 1;
        j += 1;
        continue;
      }
      const mineEnd = Math.max(mineHunk.baseEnd, mineHunk.baseStart + 1);
      const theirsEnd = Math.max(theirsHunk.baseEnd, theirsHunk.baseStart + 1);
      if (theirsHunk.baseStart < mineEnd && mineHunk.baseStart < theirsEnd)
        return { status: "conflict", reason: "overlapping_changes" };
    }
    merged.push(...baseLines.slice(pos, hunk.baseStart), ...hunk.lines);
    pos = hunk.baseEnd;
    if (takeMine) i += 1;
    else j += 1;
  }
  merged.push(...baseLines.slice(pos));
  return { status: "clean", text: merged.join("\n") };
}
