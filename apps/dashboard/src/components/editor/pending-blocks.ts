import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection,
  type Transaction,
} from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import type { DocumentViewBlock } from "../../suggestions-api.ts";
import { PENDING_MARKER, pendingIntentOf } from "../../viewer-blocks.ts";

export const pendingBlocksKey = new PluginKey<PendingState>("pendingBlocks");
export const PENDING_REMOVE_META = "af-pending-remove";

const VIEW_MARKER = /^\s*>\s*(?:\\\[!pending\\\]|\[!pending\])/;

export type PendingAgentPresence = { reservationId: string; label: string };

export type PendingEditAnnouncement =
  { kind: "insert-block"; afterBlockId?: string } | { kind: "replace-block"; blockId: string };

export type PendingBlocksOptions = {
  blocks: () => readonly DocumentViewBlock[] | null;
  fragment?: () => Y.XmlFragment | null;
  onRemove?: (id: string | null) => void;
  agent?: () => PendingAgentPresence | null;
  announcement?: () => PendingEditAnnouncement | null;
  source?: () => string;
  readOnly?: () => boolean;
};

export const PENDING_PRESENCE_META = "af-pending-presence";

export type PendingReservation = {
  from: number;
  to: number;
  node: ProseMirrorNode;
  id: string | null;
  intent: string | undefined;
};

type ReservationSpan = {
  from: number;
  to: number;
  id: string | null;
};

type PendingState = {
  blocks: readonly DocumentViewBlock[] | null;
  spans: ReservationSpan[];
};

type TextblockInfo = {
  start: number;
  end: number;
  text: string;
  topIndex: number;
  ordinal: number;
  marker: boolean;
  inPending: boolean;
};

type Anchor = {
  text: string;
  offset: number;
  occurrence: number;
};

type SelectionMeta = {
  isChangeOrigin?: boolean;
  isUndoRedoOperation?: boolean;
};

const markerBlockquotes = (doc: ProseMirrorNode): { from: number; to: number; node: ProseMirrorNode }[] => {
  const found: { from: number; to: number; node: ProseMirrorNode }[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name !== "blockquote") return;
    if (!node.textContent.trimStart().startsWith(PENDING_MARKER)) return;
    found.push({ node, from: offset, to: offset + node.nodeSize });
  });
  return found;
};

const viewMarkerBlocks = (blocks: readonly DocumentViewBlock[]): DocumentViewBlock[] =>
  blocks.filter((block) => block.kind === "pending" || VIEW_MARKER.test(block.text));

const yNodeText = (node: Y.XmlElement | Y.XmlText | Y.XmlHook): string => {
  if (node instanceof Y.XmlText) return node.toString();
  if (node instanceof Y.XmlElement) return node.toArray().map(yNodeText).join("");
  return "";
};

const yMarkerBlockquotes = (fragment: Y.XmlFragment): Y.XmlElement[] =>
  fragment
    .toArray()
    .filter(
      (node): node is Y.XmlElement =>
        node instanceof Y.XmlElement &&
        node.nodeName === "blockquote" &&
        yNodeText(node).trimStart().startsWith(PENDING_MARKER),
    );

const fragmentMatchesDoc = (fragment: Y.XmlFragment, doc: ProseMirrorNode): boolean => {
  if (fragment.length !== doc.childCount) return false;
  const children = fragment.toArray();
  let matches = true;
  let index = 0;
  doc.forEach((node) => {
    const child = children[index];
    index += 1;
    if (!(child instanceof Y.XmlElement) || child.nodeName !== node.type.name) matches = false;
  });
  return matches;
};

const registerMarkers = (
  fragment: Y.XmlFragment,
  known: Set<Y.XmlElement>,
  assignments: Map<Y.XmlElement, string | null>,
): Y.XmlElement[] => {
  const markers = yMarkerBlockquotes(fragment);
  const present = new Set(markers);
  for (const node of Array.from(assignments.keys())) if (!present.has(node)) assignments.delete(node);
  for (const node of Array.from(known)) if (!present.has(node)) known.delete(node);
  for (const node of markers) known.add(node);
  return markers;
};

const reconcileAssignments = (
  fragment: Y.XmlFragment,
  blocks: readonly DocumentViewBlock[] | null,
  assignments: Map<Y.XmlElement, string | null>,
  known: Set<Y.XmlElement>,
  protectNew: boolean,
): void => {
  const markers = yMarkerBlockquotes(fragment);
  const present = new Set(markers);
  for (const node of Array.from(assignments.keys())) if (!present.has(node)) assignments.delete(node);
  for (const node of Array.from(known)) if (!present.has(node)) known.delete(node);
  for (const node of markers) {
    if (known.has(node)) continue;
    known.add(node);
    if (protectNew) assignments.set(node, null);
  }
  if (blocks === null) return;
  const viewMarkers = viewMarkerBlocks(blocks);
  if (viewMarkers.length !== markers.length) return;
  for (const [index, node] of markers.entries()) {
    const marker = viewMarkers[index];
    if (marker === undefined) continue;
    const existing = assignments.get(node);
    if (marker.kind === "pending") {
      if (existing === undefined || existing === null) assignments.set(node, marker.id);
      continue;
    }
    if (existing === null) assignments.delete(node);
  }
};

const spansFromFragment = (
  doc: ProseMirrorNode,
  fragment: Y.XmlFragment,
  assignments: ReadonlyMap<Y.XmlElement, string | null>,
): ReservationSpan[] => {
  if (!fragmentMatchesDoc(fragment, doc)) return [];
  const children = fragment.toArray();
  const spans: ReservationSpan[] = [];
  let index = 0;
  doc.forEach((node, offset) => {
    const child = children[index];
    index += 1;
    if (!(child instanceof Y.XmlElement) || !assignments.has(child)) return;
    if (node.type.name !== "blockquote") return;
    if (!node.textContent.trimStart().startsWith(PENDING_MARKER)) return;
    spans.push({ from: offset, to: offset + node.nodeSize, id: assignments.get(child) ?? null });
  });
  return spans;
};

const keyOfSpan = (span: { from: number; to: number }): string => `${span.from}:${span.to}`;

const spansFromSpans = (doc: ProseMirrorNode, spans: readonly ReservationSpan[]): PendingReservation[] => {
  const reservations: PendingReservation[] = [];
  for (const span of spans) {
    const node = doc.nodeAt(span.from);
    if (node === null || node.type.name !== "blockquote") continue;
    if (!node.textContent.trimStart().startsWith(PENDING_MARKER)) continue;
    if (span.from + node.nodeSize !== span.to) continue;
    reservations.push({
      from: span.from,
      to: span.to,
      node,
      id: span.id,
      intent: pendingIntentOf(node.textContent),
    });
  }
  return reservations;
};

const freshSpans = (doc: ProseMirrorNode, blocks: readonly DocumentViewBlock[] | null): ReservationSpan[] => {
  const quotes = markerBlockquotes(doc);
  if (quotes.length === 0 || blocks === null) return [];
  const markers = viewMarkerBlocks(blocks);
  if (markers.length !== quotes.length) return [];
  const spans: ReservationSpan[] = [];
  for (const [index, quote] of quotes.entries()) {
    const marker = markers[index];
    if (marker === undefined || marker.kind !== "pending") continue;
    spans.push({ from: quote.from, to: quote.to, id: marker.id });
  }
  return spans;
};

const reconcileSpans = (
  doc: ProseMirrorNode,
  blocks: readonly DocumentViewBlock[] | null,
  existing: readonly ReservationSpan[],
): ReservationSpan[] => {
  const quotes = markerBlockquotes(doc);
  if (quotes.length === 0) return [];
  const existingAt = new Map(existing.map((span) => [keyOfSpan(span), span] as const));
  if (blocks === null) {
    return quotes.flatMap((quote) => {
      const prior = existingAt.get(keyOfSpan(quote));
      return prior === undefined ? [] : [{ ...prior }];
    });
  }
  const markers = viewMarkerBlocks(blocks);
  if (markers.length === quotes.length) {
    const spans: ReservationSpan[] = [];
    for (const [index, quote] of quotes.entries()) {
      const marker = markers[index];
      if (marker === undefined) continue;
      const prior = existingAt.get(keyOfSpan(quote));
      if (marker.kind === "pending") {
        spans.push({ from: quote.from, to: quote.to, id: prior?.id ?? marker.id });
        continue;
      }
      if (prior !== undefined && prior.id !== null) spans.push({ ...prior });
    }
    return spans;
  }
  const quoted = new Set(quotes.map(keyOfSpan));
  return existing.filter((span) => quoted.has(keyOfSpan(span))).map((span) => ({ ...span }));
};

const mapSpans = (transaction: Transaction, spans: readonly ReservationSpan[]): ReservationSpan[] => {
  const mapped: ReservationSpan[] = [];
  for (const span of spans) {
    const from = transaction.mapping.map(span.from, 1);
    const to = transaction.mapping.map(span.to, -1);
    if (from < 0 || to < 0 || to > transaction.doc.content.size) continue;
    const node = transaction.doc.nodeAt(from);
    if (node === null || node.type.name !== "blockquote") continue;
    if (!node.textContent.trimStart().startsWith(PENDING_MARKER)) continue;
    if (from + node.nodeSize !== to) continue;
    mapped.push({ from, to, id: span.id });
  }
  return mapped;
};

export function pendingReservations(
  doc: ProseMirrorNode,
  blocks: readonly DocumentViewBlock[] | null,
): PendingReservation[] {
  return spansFromSpans(doc, freshSpans(doc, blocks));
}

export function pendingReservationsOf(state: EditorState): PendingReservation[] {
  const pluginState = pendingBlocksKey.getState(state);
  if (pluginState === undefined) return [];
  return spansFromSpans(state.doc, pluginState.spans);
}

const textblocksOf = (
  doc: ProseMirrorNode,
  ranges: readonly PendingReservation[],
  includePending: boolean,
): TextblockInfo[] => {
  const found: TextblockInfo[] = [];
  let ordinal = 0;
  let topIndex = 0;
  const add = (node: ProseMirrorNode, offset: number): void => {
    const text = node.textContent;
    const marker = text.trimStart().startsWith(PENDING_MARKER);
    const inPending = ranges.some((range) => offset > range.from && offset < range.to);
    const index = marker ? -1 : ordinal;
    if (!marker) ordinal += 1;
    if (!includePending && inPending) return;
    found.push({
      start: offset + 1,
      end: offset + node.nodeSize - 1,
      text,
      topIndex,
      ordinal: index,
      marker,
      inPending,
    });
  };
  const walk = (node: ProseMirrorNode, offset: number): void => {
    if (node.isTextblock) {
      add(node, offset);
      return;
    }
    node.forEach((child, childOffset) => walk(child, offset + 1 + childOffset));
  };
  doc.forEach((top, topOffset) => {
    if (top.isTextblock) add(top, topOffset);
    else top.forEach((child, childOffset) => walk(child, topOffset + 1 + childOffset));
    topIndex += 1;
  });
  return found;
};

const anchorOf = (doc: ProseMirrorNode, position: number): Anchor | null => {
  const blocks = textblocksOf(doc, [], true);
  const index = blocks.findIndex((block) => !block.marker && position >= block.start && position <= block.end);
  if (index < 0) return null;
  const info = blocks[index];
  if (info === undefined) return null;
  const occurrence = blocks.slice(0, index).filter((block) => !block.marker && block.text === info.text).length;
  return { text: info.text, offset: position - info.start, occurrence };
};

const recoverEndpoint = (
  doc: ProseMirrorNode,
  anchor: Anchor,
  ranges: readonly PendingReservation[],
  mappedPosition: number,
): number | null => {
  const candidates = textblocksOf(doc, ranges, false).filter(
    (block) => !block.marker && !block.inPending && block.text === anchor.text,
  );
  if (candidates.length === 0) return null;
  const containing = candidates.find((block) => mappedPosition >= block.start && mappedPosition <= block.end);
  if (containing !== undefined) return Math.min(Math.max(mappedPosition, containing.start), containing.end);
  if (anchor.occurrence >= candidates.length) return null;
  const candidate = candidates[anchor.occurrence] as TextblockInfo;
  return candidate.start + Math.min(Math.max(anchor.offset, 0), candidate.text.length);
};

const mapThroughTransactions = (transactions: readonly Transaction[], position: number): number => {
  let mapped = position;
  for (const transaction of transactions) mapped = transaction.mapping.map(mapped, 1);
  return mapped;
};

const logicalSelectionRecovery = (
  oldDoc: ProseMirrorNode,
  oldSelection: Selection,
  newDoc: ProseMirrorNode,
  transactions: readonly Transaction[],
  ranges: readonly PendingReservation[],
): Selection | null => {
  const remote = transactions.some((transaction) => {
    if (!transaction.docChanged) return false;
    const meta = transaction.getMeta(ySyncPluginKey) as SelectionMeta | undefined;
    return meta?.isChangeOrigin === true && meta.isUndoRedoOperation !== true;
  });
  if (!remote) return null;
  const anchor = anchorOf(oldDoc, oldSelection.anchor);
  const mappedAnchor = mapThroughTransactions(transactions, oldSelection.anchor);
  if (oldSelection.empty) {
    if (anchor === null) return null;
    const position = recoverEndpoint(newDoc, anchor, ranges, mappedAnchor);
    if (position === null) return null;
    return TextSelection.create(newDoc, position);
  }
  const head = anchorOf(oldDoc, oldSelection.head);
  const mappedHead = mapThroughTransactions(transactions, oldSelection.head);
  if (anchor === null || head === null) return null;
  const newAnchor = recoverEndpoint(newDoc, anchor, ranges, mappedAnchor);
  const newHead = recoverEndpoint(newDoc, head, ranges, mappedHead);
  if (newAnchor === null || newHead === null) return null;
  return TextSelection.create(newDoc, newAnchor, newHead);
};

const safePositionBefore = (
  doc: ProseMirrorNode,
  ranges: readonly PendingReservation[],
  boundary: number,
): number | null => {
  let best: number | null = null;
  for (const block of textblocksOf(doc, ranges, false)) {
    if (block.inPending || block.end > boundary) continue;
    if (best === null || block.end > best) best = block.end;
  }
  return best;
};

const safePositionAfter = (
  doc: ProseMirrorNode,
  ranges: readonly PendingReservation[],
  boundary: number,
): number | null => {
  let best: number | null = null;
  for (const block of textblocksOf(doc, ranges, false)) {
    if (block.inPending || block.start < boundary) continue;
    if (best === null || block.start < best) best = block.start;
  }
  return best;
};

const sideForEndpoint = (
  range: PendingReservation,
  position: number,
  oldSelection: Selection | null,
  otherEndpoint: number | null,
): "before" | "after" => {
  if (oldSelection !== null) {
    if (oldSelection.anchor < range.from && oldSelection.head < range.from) return "before";
    if (oldSelection.anchor > range.to && oldSelection.head > range.to) return "after";
  }
  if (otherEndpoint !== null) {
    if (otherEndpoint < range.from) return "before";
    if (otherEndpoint > range.to) return "after";
  }
  return position - range.from <= range.to - position ? "before" : "after";
};

const clampEndpoint = (
  doc: ProseMirrorNode,
  ranges: readonly PendingReservation[],
  position: number,
  oldSelection: Selection | null,
  otherEndpoint: number | null,
): number | null => {
  const range = ranges.find((candidate) => position > candidate.from && position < candidate.to);
  if (range === undefined) return position;
  const side = sideForEndpoint(range, position, oldSelection, otherEndpoint);
  const before = safePositionBefore(doc, ranges, range.from);
  const after = safePositionAfter(doc, ranges, range.to);
  if (side === "before") return before ?? after;
  return after ?? before;
};

const clampSelection = (
  doc: ProseMirrorNode,
  ranges: readonly PendingReservation[],
  selection: Selection,
  oldSelection: Selection,
): Selection => {
  if (ranges.length === 0) return selection;
  const inside = (position: number): boolean => ranges.some((range) => position > range.from && position < range.to);
  const containing = (range: PendingReservation): boolean =>
    inside(selection.anchor)
      ? selection.anchor > range.from && selection.anchor < range.to
      : inside(selection.head)
        ? selection.head > range.from && selection.head < range.to
        : false;
  if (!inside(selection.anchor) && !inside(selection.head)) return selection;
  const anchor = inside(selection.anchor)
    ? clampEndpoint(doc, ranges, selection.anchor, oldSelection, selection.head)
    : selection.anchor;
  const head = inside(selection.head)
    ? clampEndpoint(doc, ranges, selection.head, oldSelection, selection.anchor)
    : selection.head;
  if (anchor === null || head === null) {
    const range = ranges.find(containing) ?? ranges[0];
    if (range === undefined || doc.nodeAt(range.from) === null) return selection;
    return NodeSelection.create(doc, range.from);
  }
  if (anchor === selection.anchor && head === selection.head) return selection;
  const $anchor = doc.resolve(anchor);
  const $head = doc.resolve(head);
  if (!$anchor.parent.inlineContent || !$head.parent.inlineContent) {
    const range = ranges.find(containing) ?? ranges[0];
    if (range === undefined || doc.nodeAt(range.from) === null) return selection;
    return NodeSelection.create(doc, range.from);
  }
  return TextSelection.create(doc, anchor, head);
};

const selectAt = (view: EditorView, position: number): void => {
  const $position = view.state.doc.resolve(position);
  if (!$position.parent.inlineContent) return;
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, position))
      .setMeta("addToHistory", false)
      .setMeta("preventUpdate", true),
  );
};

const ACTIVATION_KEYS = new Set(["Enter", " ", "Spacebar", "Delete", "Backspace"]);
const GAP_KEYS = new Set(["Enter", " ", "Spacebar"]);
const SVG_NS = "http://www.w3.org/2000/svg";

const isActivationKey = (event: Event, keys: ReadonlySet<string>): boolean => {
  const keyboard = event as KeyboardEvent;
  if (keyboard.isComposing === true) return false;
  return keys.has(keyboard.key);
};

const safeTextblockNear = (
  doc: ProseMirrorNode,
  ranges: readonly { from: number; to: number }[],
  position: number,
): number | null => {
  const inside = (at: number): boolean => ranges.some((range) => at > range.from && at < range.to);
  const blocks: { start: number; end: number }[] = [];
  doc.descendants((node, offset) => {
    if (!node.isTextblock) return true;
    const start = offset + 1;
    if (!inside(start)) blocks.push({ start, end: offset + node.nodeSize - 1 });
    return false;
  });
  let before: { start: number; end: number } | null = null;
  let after: { start: number; end: number } | null = null;
  for (const block of blocks) {
    if (block.end <= position && (before === null || block.end > before.end)) before = block;
    if (block.start >= position && (after === null || block.start < after.start)) after = block;
  }
  const $position = doc.resolve(Math.min(Math.max(position, 0), doc.content.size));
  const touchesBefore = before !== null && $position.nodeBefore?.isTextblock === true;
  const touchesAfter = after !== null && $position.nodeAfter?.isTextblock === true;
  if (touchesBefore && before !== null) return before.end;
  if (touchesAfter && after !== null) return after.start;
  if (before === null) return after?.start ?? null;
  if (after === null) return before.end;
  return position - before.end <= after.start - position ? before.end : after.start;
};

const removeReservation = (
  view: EditorView,
  range: PendingReservation,
  onRemove?: (id: string | null) => void,
): void => {
  const others = pendingReservationsOf(view.state).filter(
    (candidate) => candidate.from !== range.from || candidate.to !== range.to,
  );
  const transaction = view.state.tr.delete(range.from, range.to).setMeta(PENDING_REMOVE_META, true);
  const mapped = others.map((candidate) => ({
    from: transaction.mapping.map(candidate.from, 1),
    to: transaction.mapping.map(candidate.to, -1),
  }));
  const at = transaction.mapping.map(range.from, -1);
  let target = safeTextblockNear(transaction.doc, mapped, at);
  if (target === null) {
    const paragraph = view.state.schema.nodes.paragraph;
    if (paragraph !== undefined) {
      transaction.insert(at, paragraph.create());
      target = at + 1;
    }
  }
  if (target !== null) transaction.setSelection(TextSelection.create(transaction.doc, target));
  view.dispatch(transaction.scrollIntoView());
  view.focus();
  onRemove?.(range.id);
};

const crossIcon = (): Element => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M4.5 4.5l7 7M11.5 4.5l-7 7");
  svg.appendChild(path);
  return svg;
};

const removeLabelOf = (intent: string | undefined): string =>
  intent === undefined || intent === "" ? "Remove placeholder" : `Remove placeholder: ${intent}`;

const removeButton = (
  view: EditorView,
  getPos: () => number | undefined,
  intent: string | undefined,
  options: PendingBlocksOptions,
): HTMLElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "af-pending-remove";
  button.setAttribute("aria-label", removeLabelOf(intent));
  button.setAttribute("title", "Remove placeholder");
  button.setAttribute("contenteditable", "false");
  button.appendChild(crossIcon());
  let done = false;
  const remove = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    if (done) return;
    const position = getPos();
    if (typeof position !== "number") return;
    const range = pendingReservationsOf(view.state).find(
      (candidate) => position >= candidate.from && position <= candidate.to,
    );
    if (range === undefined) return;
    done = true;
    removeReservation(view, range, options.onRemove);
  };
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", remove);
  button.addEventListener("keydown", (event) => {
    if (isActivationKey(event, ACTIVATION_KEYS)) remove(event);
  });
  return button;
};

const insertGapParagraph = (view: EditorView, position: number): void => {
  const paragraph = view.state.schema.nodes.paragraph;
  if (paragraph === undefined) return;
  const transaction = view.state.tr.insert(position, paragraph.create());
  transaction.setSelection(TextSelection.create(transaction.doc, position + 1));
  view.dispatch(transaction.scrollIntoView());
  view.focus();
};

const gapControl = (view: EditorView, getPos: () => number | undefined): HTMLElement => {
  const gap = document.createElement("div");
  gap.className = "af-pending-gap";
  gap.setAttribute("contenteditable", "false");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "af-pending-gap-button";
  button.setAttribute("aria-label", "Write a paragraph here");
  button.setAttribute("contenteditable", "false");
  const label = document.createElement("span");
  label.className = "af-pending-gap-label";
  label.textContent = "Write here";
  button.appendChild(label);
  gap.appendChild(button);
  const insert = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    const position = getPos();
    if (typeof position !== "number") return;
    insertGapParagraph(view, position);
  };
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", insert);
  button.addEventListener("keydown", (event) => {
    if (isActivationKey(event, GAP_KEYS)) insert(event);
  });
  return gap;
};

const markerRangeOf = (range: PendingReservation): { from: number; to: number } | null => {
  let textStart: number | null = null;
  let text = "";
  range.node.descendants((child, offset) => {
    if (textStart !== null) return false;
    if (!child.isTextblock) return true;
    textStart = range.from + 1 + offset + 1;
    text = child.textContent;
    return false;
  });
  if (textStart === null) return null;
  const markerAt = text.indexOf(PENDING_MARKER);
  if (markerAt < 0) return null;
  let end = markerAt + PENDING_MARKER.length;
  while (end < text.length && /\s/.test(text.charAt(end))) end += 1;
  return { from: textStart + markerAt, to: textStart + end };
};

type GapSlot = { position: number; key: string };

const gapSlotsOf = (doc: ProseMirrorNode, reservations: readonly PendingReservation[]): GapSlot[] => {
  const byStart = new Map(reservations.map((range) => [range.from, range] as const));
  const slots: GapSlot[] = [];
  const first = byStart.get(0);
  if (first !== undefined) slots.push({ position: 0, key: `start|${first.id ?? "local"}` });
  for (const range of reservations) {
    const next = byStart.get(range.to);
    if (next !== undefined) {
      slots.push({ position: range.to, key: `${range.id ?? range.from}|${next.id ?? next.from}` });
      continue;
    }
    if (range.to === doc.content.size) slots.push({ position: range.to, key: `${range.id ?? range.from}|end` });
  }
  return slots.sort((left, right) => left.position - right.position);
};

const agentCaret = (label: string): HTMLElement => {
  const caret = document.createElement("span");
  caret.className = "af-agent-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.setAttribute("contenteditable", "false");
  const tag = document.createElement("span");
  tag.className = "af-agent-caret-label";
  tag.textContent = label;
  caret.appendChild(tag);
  return caret;
};

const agentPresenceCursor = (kind: PendingEditAnnouncement["kind"] | null, withGap: boolean): HTMLElement => {
  const wrap = document.createElement("span");
  wrap.className = kind === null ? "af-agent-presence-cursor" : "af-agent-announcement";
  wrap.setAttribute("data-agent-cursor", "true");
  if (kind !== null) wrap.setAttribute("data-agent-announcement", kind);
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");
  wrap.setAttribute("aria-label", "Agent");
  wrap.setAttribute("contenteditable", "false");
  if (withGap) {
    const gap = document.createElement("span");
    gap.className = "af-agent-blink-gap";
    gap.setAttribute("aria-hidden", "true");
    gap.setAttribute("data-agent-blink", "true");
    wrap.appendChild(gap);
  }
  wrap.appendChild(agentCaret("Agent"));
  return wrap;
};

const editAnnouncementCursor = (kind: PendingEditAnnouncement["kind"]): HTMLElement =>
  agentPresenceCursor(kind, kind === "insert-block");

type SourceRun = { from: number; start: number; end: number; text: string };

const textRunsOf = (doc: ProseMirrorNode): { from: number; text: string }[] => {
  const runs: { from: number; text: string }[] = [];
  doc.descendants((node, from) => {
    if (node.isText && node.text !== undefined && node.text.length > 0) runs.push({ from, text: node.text });
  });
  return runs;
};

const alignRuns = (doc: ProseMirrorNode, source: string): SourceRun[] => {
  const mask = (text: string) => text.replace(/[^\n]/g, "\0");
  const visible = source
    .replace(/!\[[^\]\n]*\]\((?:\\.|[^)\\])*\)/g, mask)
    .replace(/\]\((?:\\.|[^)\\])*\)/g, mask)
    .replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*/gm, mask)
    .replace(/^(\s*[-+*] )\[[ xX]\]/gm, (text, prefix: string) => prefix + mask(text.slice(prefix.length)));
  let cursor = 0;
  const runs: SourceRun[] = [];
  for (const run of textRunsOf(doc)) {
    const start = visible.indexOf(run.text, cursor);
    if (start < 0) continue;
    cursor = start + run.text.length;
    runs.push({ from: run.from, start, end: cursor, text: run.text });
  }
  return runs;
};

const lineOffsetOf = (source: string, line: number): number => {
  let current = 1;
  for (let index = 0; index < source.length; index += 1) {
    if (current === line) return index;
    if (source[index] === "\n") current += 1;
  }
  return line >= current ? source.length : 0;
};

type DocRange = { from: number; to: number; top: { from: number; to: number } | null };

const topRangesOf = (doc: ProseMirrorNode): { from: number; to: number }[] => {
  const ranges: { from: number; to: number }[] = [];
  doc.forEach((node, offset) => ranges.push({ from: offset, to: offset + node.nodeSize }));
  return ranges;
};

const rangeOfBlock = (
  doc: ProseMirrorNode,
  source: string,
  block: DocumentViewBlock,
  runs: readonly SourceRun[],
  fallbackIndex: number,
): DocRange | null => {
  const start = lineOffsetOf(source, block.line);
  const endLineStart = lineOffsetOf(source, block.endLine + 1);
  const end = endLineStart > start ? endLineStart : source.length;
  const overlapping = runs.filter((run) => run.end > start && run.start < end);
  if (overlapping.length > 0) {
    const first = overlapping[0] as SourceRun;
    const last = overlapping[overlapping.length - 1] as SourceRun;
    const from = first.from + Math.max(start - first.start, 0);
    const to = last.from + Math.min(end - last.start, last.text.length);
    if (to > from) {
      const top = topRangesOf(doc).find((range) => from >= range.from && from < range.to) ?? null;
      return { from, to, top };
    }
  }
  const ranges = topRangesOf(doc);
  if (ranges.length === 0) return null;
  const top = ranges[Math.min(Math.max(fallbackIndex, 0), ranges.length - 1)] as { from: number; to: number };
  return { from: top.from, to: top.to, top };
};

const buildAnnouncementDecorations = (doc: ProseMirrorNode, options: PendingBlocksOptions): Decoration[] => {
  const announcement = options.announcement?.() ?? null;
  if (announcement === null) return [];
  const blocks = options.blocks() ?? [];
  const source = options.source?.() ?? "";
  const runs = alignRuns(doc, source);
  const targetId = announcement.kind === "replace-block" ? announcement.blockId : announcement.afterBlockId;
  const target = targetId === undefined ? undefined : blocks.find((block) => block.id === targetId);
  const decorations: Decoration[] = [];
  if (target === undefined) {
    if (announcement.kind === "replace-block") return [];
    decorations.push(
      Decoration.widget(doc.content.size, () => editAnnouncementCursor("insert-block"), {
        key: `af-agent-announcement-${announcement.kind}`,
        side: 1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
    return decorations;
  }
  const fallbackIndex = blocks.findIndex((block) => block.id === target.id);
  const range = rangeOfBlock(doc, source, target, runs, fallbackIndex);
  if (range === null) return [];
  if (announcement.kind === "replace-block") {
    if (range.top !== null)
      decorations.push(
        Decoration.node(range.top.from, range.top.to, {
          class: "af-agent-blink",
          "data-agent-announcement": "replace-block",
        }),
      );
    decorations.push(
      Decoration.widget(range.to, () => editAnnouncementCursor("replace-block"), {
        key: `af-agent-announcement-${announcement.kind}-${target.id}`,
        side: 1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
    return decorations;
  }
  const insertAt = range.top === null ? range.to : range.top.to;
  decorations.push(
    Decoration.widget(insertAt, () => editAnnouncementCursor("insert-block"), {
      key: `af-agent-announcement-${announcement.kind}-${target.id}`,
      side: 1,
      ignoreSelection: true,
      stopEvent: () => true,
    }),
  );
  return decorations;
};

const intentEndOf = (range: PendingReservation): number | null => {
  let end: number | null = null;
  range.node.forEach((child, offset) => {
    if (child.isTextblock) end = range.from + 1 + offset + child.nodeSize - 1;
  });
  return end;
};

const buildPendingDecorations = (
  doc: ProseMirrorNode,
  reservations: readonly PendingReservation[],
  options: PendingBlocksOptions,
): DecorationSet => {
  const decorations: Decoration[] = [];
  const readOnly = options.readOnly?.() === true;
  const agent = options.agent?.() ?? null;
  const editAnnouncement = options.announcement?.() ?? null;
  for (const range of reservations) {
    const active = editAnnouncement === null && agent !== null && range.id !== null && range.id === agent.reservationId;
    decorations.push(
      Decoration.node(range.from, range.to, {
        class: active ? "af-pending af-pending-agent" : "af-pending",
        ...(range.id === null ? {} : { "data-pending-id": range.id }),
        ...(range.intent === undefined || range.intent === "" ? {} : { "data-intent": range.intent }),
        ...(active ? { "data-agent": "writing" } : {}),
      }),
    );
    const marker = markerRangeOf(range);
    if (marker !== null) decorations.push(Decoration.inline(marker.from, marker.to, { class: "af-pending-marker" }));
    if (active) {
      const end = intentEndOf(range);
      if (end !== null)
        decorations.push(
          Decoration.widget(end, () => agentPresenceCursor(null, false), {
            key: `af-agent-caret-${range.id}`,
            side: 1,
            ignoreSelection: true,
            marks: [],
          }),
        );
    }
    if (readOnly) continue;
    const intent = range.intent;
    decorations.push(
      Decoration.widget(range.from + 1, (view, getPos) => removeButton(view, getPos, intent, options), {
        key: `af-pending-remove-${range.id ?? range.from}-${intent ?? ""}`,
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  }
  if (!readOnly)
    for (const slot of gapSlotsOf(doc, reservations))
      decorations.push(
        Decoration.widget(slot.position, (view, getPos) => gapControl(view, getPos), {
          key: `af-pending-gap-${slot.key}`,
          side: 1,
          ignoreSelection: true,
          stopEvent: () => true,
        }),
      );
  decorations.push(...buildAnnouncementDecorations(doc, options));
  return DecorationSet.create(doc, decorations);
};

export function pendingBlockDecorations(
  doc: ProseMirrorNode,
  blocks: readonly DocumentViewBlock[] | null = null,
): DecorationSet {
  return buildPendingDecorations(doc, pendingReservations(doc, blocks), { blocks: () => blocks });
}

const allowedMutation = (transaction: Transaction): boolean =>
  transaction.getMeta(PENDING_REMOVE_META) === true ||
  transaction.getMeta(ySyncPluginKey) !== undefined ||
  transaction.getMeta("preventUpdate") === true;

const modifiesReservation = (transaction: Transaction, ranges: readonly PendingReservation[]): boolean => {
  let current = ranges.map((range) => ({ from: range.from, to: range.to }));
  for (const step of transaction.steps) {
    if (
      step instanceof ReplaceStep ||
      step instanceof ReplaceAroundStep ||
      step instanceof AddMarkStep ||
      step instanceof RemoveMarkStep
    ) {
      for (const range of current) {
        if (step.from < range.to && step.to > range.from) return true;
      }
    } else if (step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep || step instanceof AttrStep) {
      for (const range of current) {
        if (step.pos >= range.from && step.pos <= range.to) return true;
      }
    }
    const map = step.getMap();
    current = current.map((range) => ({ from: map.map(range.from, 1), to: map.map(range.to, -1) }));
  }
  return false;
};

const pendingBlocksPlugin = (options: PendingBlocksOptions): Plugin<PendingState> => {
  const assignments = new Map<Y.XmlElement, string | null>();
  const knownMarkers = new Set<Y.XmlElement>();
  return new Plugin<PendingState>({
    key: pendingBlocksKey,
    state: {
      init: (_config, state) => {
        const blocks = options.blocks();
        const fragment = options.fragment?.() ?? null;
        if (fragment !== null) {
          reconcileAssignments(fragment, blocks, assignments, knownMarkers, false);
          if (fragmentMatchesDoc(fragment, state.doc))
            return { blocks, spans: spansFromFragment(state.doc, fragment, assignments) };
        }
        return { blocks, spans: freshSpans(state.doc, blocks) };
      },
      apply: (transaction, previous, _oldState, newState) => {
        const blocks = options.blocks();
        const fragment = options.fragment?.() ?? null;
        const ySync = transaction.getMeta(ySyncPluginKey) !== undefined;
        const syncedFragment = fragment !== null && (ySync || !transaction.docChanged) ? fragment : null;
        let spans: ReservationSpan[];
        if (syncedFragment !== null && fragmentMatchesDoc(syncedFragment, newState.doc)) {
          reconcileAssignments(syncedFragment, blocks, assignments, knownMarkers, ySync);
          spans = spansFromFragment(newState.doc, syncedFragment, assignments);
        } else {
          const mapped = transaction.docChanged ? mapSpans(transaction, previous.spans) : previous.spans;
          if (fragment !== null && (ySync || !transaction.docChanged))
            reconcileAssignments(fragment, blocks, assignments, knownMarkers, false);
          if (blocks !== previous.blocks && fragment === null) spans = reconcileSpans(newState.doc, blocks, mapped);
          else spans = mapped;
        }
        if (blocks === previous.blocks && spans === previous.spans) return previous;
        if (
          blocks === previous.blocks &&
          spans.length === previous.spans.length &&
          spans.every(
            (span, index) =>
              span.from === previous.spans[index]?.from &&
              span.to === previous.spans[index]?.to &&
              span.id === previous.spans[index]?.id,
          )
        )
          return previous;
        return { blocks, spans };
      },
    },
    view: () => ({
      update: () => {
        const fragment = options.fragment?.() ?? null;
        if (fragment !== null) registerMarkers(fragment, knownMarkers, assignments);
      },
    }),
    filterTransaction: (transaction, state) => {
      if (!transaction.docChanged) return true;
      if (allowedMutation(transaction)) return true;
      const ranges = pendingReservationsOf(state);
      if (ranges.length === 0) return true;
      return !modifiesReservation(transaction, ranges);
    },
    props: {
      decorations: (state) => buildPendingDecorations(state.doc, pendingReservationsOf(state), options),
      handleKeyDown: (view, event) => {
        if (event.isComposing || !view.editable || options.readOnly?.() === true) return false;
        const ranges = pendingReservationsOf(view.state);
        if (ranges.length === 0) return false;
        const selection = view.state.selection;
        if (selection instanceof NodeSelection && (event.key === "Backspace" || event.key === "Delete")) {
          const range = ranges.find((candidate) => candidate.from === selection.from);
          if (range !== undefined) {
            removeReservation(view, range, options.onRemove);
            return true;
          }
        }
        if (!selection.empty) return false;
        const position = selection.from;
        for (const range of ranges) {
          if (event.key === "ArrowRight" || event.key === "Delete") {
            const before = safePositionBefore(view.state.doc, ranges, range.from);
            if (before !== null && before === position) {
              const after = safePositionAfter(view.state.doc, ranges, range.to);
              if (after !== null) selectAt(view, after);
              return true;
            }
          }
          if (event.key === "ArrowLeft" || event.key === "Backspace") {
            const after = safePositionAfter(view.state.doc, ranges, range.to);
            if (after !== null && after === position) {
              const before = safePositionBefore(view.state.doc, ranges, range.from);
              if (before !== null) selectAt(view, before);
              return true;
            }
          }
        }
        return false;
      },
    },
    appendTransaction: (transactions, oldState, newState) => {
      const ranges = pendingReservationsOf(newState);
      if (ranges.length === 0) return null;
      const recovered = logicalSelectionRecovery(oldState.doc, oldState.selection, newState.doc, transactions, ranges);
      const candidate = recovered ?? newState.selection;
      const repaired = clampSelection(newState.doc, ranges, candidate, oldState.selection);
      if (repaired.eq(newState.selection)) return null;
      return newState.tr.setSelection(repaired).setMeta("addToHistory", false).setMeta("preventUpdate", true);
    },
  });
};

export const PendingBlocks = Extension.create<PendingBlocksOptions>({
  name: "pendingBlocks",
  addOptions: () => ({ blocks: () => null }),
  addProseMirrorPlugins() {
    return [pendingBlocksPlugin(this.options)];
  },
});
