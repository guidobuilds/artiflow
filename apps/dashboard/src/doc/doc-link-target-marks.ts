import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type DocLinkTargetRange = {
  readonly from: number;
  readonly to: number;
};

export const DOC_LINK_TARGET_MARKS_KEY = new PluginKey<DocLinkTargetRange | null>("docLinkTargetMarks");

const LEAF = "\uFFFC";

export const getDocLinkTarget = (state: EditorState): DocLinkTargetRange | null =>
  DOC_LINK_TARGET_MARKS_KEY.getState(state) ?? null;

export const setDocLinkTarget = (transaction: Transaction, range: DocLinkTargetRange): Transaction =>
  transaction.setMeta(DOC_LINK_TARGET_MARKS_KEY, { from: range.from, to: range.to }).setMeta("addToHistory", false);

export const clearDocLinkTarget = (transaction: Transaction): Transaction =>
  transaction.setMeta(DOC_LINK_TARGET_MARKS_KEY, null).setMeta("addToHistory", false);

const findTextblockById = (doc: ProseMirrorNode, nodeId: string): { pos: number; node: ProseMirrorNode } | null => {
  let found: { pos: number; node: ProseMirrorNode } | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.isTextblock && typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) {
      found = { pos, node };
      return false;
    }
    return true;
  });
  return found;
};

const occurrencesOf = (text: string, needle: string): number[] => {
  const indices: number[] = [];
  if (needle === "") return indices;
  let from = 0;
  while (from <= text.length - needle.length) {
    const index = text.indexOf(needle, from);
    if (index === -1) break;
    indices.push(index);
    from = index + 1;
  }
  return indices;
};

const reanchor = (
  previous: DocLinkTargetRange,
  transaction: Transaction,
  oldState: EditorState,
  newState: EditorState,
): DocLinkTargetRange | null => {
  const fromResolved = oldState.doc.resolve(previous.from);
  const toResolved = oldState.doc.resolve(previous.to);
  if (!fromResolved.parent.isTextblock || !fromResolved.sameParent(toResolved)) return null;
  const nodeId = typeof fromResolved.parent.attrs.nodeId === "string" ? fromResolved.parent.attrs.nodeId : "";
  if (nodeId === "") return null;
  const previousText = oldState.doc.textBetween(previous.from, previous.to, "", LEAF);
  if (previousText === "") return null;
  const previousOffset = previous.from - fromResolved.start(fromResolved.depth);
  const block = findTextblockById(newState.doc, nodeId);
  if (block === null) return null;
  const contentStart = block.pos + 1;
  const contentEnd = contentStart + block.node.content.size;
  const newText = newState.doc.textBetween(contentStart, contentEnd, "", LEAF);
  const oldBlockPos = fromResolved.before(fromResolved.depth);
  const moved = transaction.mapping.mapResult(oldBlockPos, 1).deleted;
  if (moved) {
    const atOffset = contentStart + previousOffset;
    if (newText.slice(previousOffset, previousOffset + previousText.length) === previousText) {
      return { from: atOffset, to: atOffset + previousText.length };
    }
    const occurrences = occurrencesOf(newText, previousText);
    if (occurrences.length !== 1) return null;
    const index = occurrences[0] as number;
    return { from: contentStart + index, to: contentStart + index + previousText.length };
  }
  const regionFrom = transaction.mapping.map(previous.from, -1);
  const regionTo = transaction.mapping.map(previous.to, 1);
  if (regionFrom >= regionTo) return null;
  const candidates = occurrencesOf(newText, previousText)
    .map((index) => ({
      from: contentStart + index,
      to: contentStart + index + previousText.length,
    }))
    .filter((candidate) => candidate.from >= regionFrom && candidate.to <= regionTo);
  if (candidates.length !== 1) return null;
  const candidate = candidates[0] as DocLinkTargetRange;
  return candidate;
};

const replacedWholeTarget = (previous: DocLinkTargetRange, transaction: Transaction): boolean => {
  let from = previous.from;
  let to = previous.to;
  for (const step of transaction.steps) {
    const map = step.getMap();
    let covers = false;
    map.forEach((oldStart, oldEnd) => {
      if (oldEnd > oldStart && oldStart <= from && to <= oldEnd) covers = true;
    });
    if (covers) return true;
    const nextFrom = map.map(from, 1);
    const nextTo = map.map(to, -1);
    if (nextFrom > nextTo) return false;
    from = nextFrom;
    to = nextTo;
  }
  return false;
};

const mapTarget = (
  previous: DocLinkTargetRange,
  transaction: Transaction,
  oldState: EditorState,
  newState: EditorState,
): DocLinkTargetRange | null => {
  const mappedFrom = transaction.mapping.map(previous.from, 1);
  const mappedTo = transaction.mapping.map(previous.to, -1);
  const collapsed = mappedFrom >= mappedTo;
  const mappedText = collapsed ? "" : newState.doc.textBetween(mappedFrom, mappedTo, "", LEAF);
  const previousText = oldState.doc.textBetween(previous.from, previous.to, "", LEAF);
  if (transaction.getMeta("docSyncPatch") === true && (collapsed || mappedText !== previousText)) {
    const anchored = reanchor(previous, transaction, oldState, newState);
    if (anchored !== null) return anchored;
    if (replacedWholeTarget(previous, transaction)) return null;
  }
  if (collapsed) return null;
  if (mappedFrom < 0 || mappedTo > newState.doc.content.size) return null;
  return { from: mappedFrom, to: mappedTo };
};

const buildDecorations = (state: EditorState, range: DocLinkTargetRange | null): DecorationSet => {
  if (range === null || range.from >= range.to) return DecorationSet.empty;
  const size = state.doc.content.size;
  const from = Math.max(0, Math.min(range.from, size));
  const to = Math.max(from, Math.min(range.to, size));
  if (from >= to) return DecorationSet.empty;
  return DecorationSet.create(state.doc, [Decoration.inline(from, to, { class: "doc-link-target" })]);
};

export const createDocLinkTargetMarksPlugin = (): Plugin<DocLinkTargetRange | null> =>
  new Plugin<DocLinkTargetRange | null>({
    key: DOC_LINK_TARGET_MARKS_KEY,
    state: {
      init: () => null,
      apply: (transaction, previous, oldState, newState) => {
        const meta = transaction.getMeta(DOC_LINK_TARGET_MARKS_KEY) as DocLinkTargetRange | null | undefined;
        if (meta !== undefined) {
          if (meta === null) return null;
          return { from: meta.from, to: meta.to };
        }
        if (previous === null || !transaction.docChanged) return previous;
        return mapTarget(previous, transaction, oldState, newState);
      },
    },
    props: {
      decorations: (state) => buildDecorations(state, DOC_LINK_TARGET_MARKS_KEY.getState(state) ?? null),
    },
  });
