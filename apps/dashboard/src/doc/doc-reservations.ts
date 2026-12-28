import { Extension } from "@tiptap/core";
import type { DocState } from "@artiflow/domain/doc";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

const PENDING_MARKER = "[!pending]";

export const docReservationKey = new PluginKey("docReservations");
export const DOC_RESERVATION_REFRESH_META = "af-doc-reservation-refresh";
const RESERVATION_REWRITE_META = "af-doc-reservation-rewrite";

export type DocReservationInfo = {
  id: string;
  label: string;
  state: "pending" | "completed" | "withdrawn";
  withdrawnExplicitly?: boolean;
};

export type DocReservationOptions = {
  reservations: () => readonly DocReservationInfo[];
  activeReservationId?: () => string | null;
  generationActive?: () => boolean;
  editable?: () => boolean;
  applying?: () => boolean;
};

export type DocPendingReservationBlock = {
  id: string;
  label: string;
  from: number;
  to: number;
  source: boolean;
  placeholderFrom: number | null;
  placeholderTo: number | null;
};

const placeholderTextOf = (label: string): string => `${PENDING_MARKER} ${label}`;

export const docOutlineWithReservationLabels = <Entry extends { nodeId: string; title: string }>(
  entries: readonly Entry[],
  pending: readonly DocReservationInfo[],
): Entry[] =>
  entries.map((entry) => {
    const reservation = pending.find((candidate) => candidate.id === entry.nodeId);
    return reservation !== undefined && entry.title === placeholderTextOf(reservation.label)
      ? { ...entry, title: reservation.label }
      : entry;
  });

const topLevelNodeById = (doc: ProseMirrorNode, nodeId: string): { node: ProseMirrorNode; pos: number } | null => {
  let found: { node: ProseMirrorNode; pos: number } | null = null;
  doc.forEach((node, offset) => {
    if (found !== null) return;
    if (typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) found = { node, pos: offset };
  });
  return found;
};

type LooseDocNode = Record<string, unknown> & { attrs?: Record<string, unknown>; content?: unknown[] };

const looseDocNodes = (value: unknown): LooseDocNode[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is LooseDocNode => typeof entry === "object" && entry !== null)
    : [];

const docNodeText = (node: LooseDocNode): string => {
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  return looseDocNodes(node.content).map(docNodeText).join("");
};

const JSON_TEXTBLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock"]);

const docNodeHoldsPlaceholder = (node: LooseDocNode, placeholder: string): boolean => {
  const attrs = node.attrs ?? {};
  if (typeof attrs.source === "string" && attrs.source === placeholder) return true;
  if (typeof node.type === "string" && JSON_TEXTBLOCK_TYPES.has(node.type) && docNodeText(node) === placeholder)
    return true;
  return looseDocNodes(node.content).some((child) => docNodeHoldsPlaceholder(child, placeholder));
};

const canonicalPlaceholderTextBlock = (node: LooseDocNode, placeholder: string): LooseDocNode | null => {
  if (typeof node.type === "string" && JSON_TEXTBLOCK_TYPES.has(node.type)) {
    if (docNodeText(node) !== placeholder) return null;
    const content = [{ type: "text", text: placeholder }];
    const current = node.content;
    if (Array.isArray(current) && current.length === 1) {
      const only = current[0] as { type?: unknown; text?: unknown } | undefined;
      if (only?.type === "text" && only.text === placeholder) return null;
    }
    return { ...node, content };
  }
  if (!Array.isArray(node.content)) return null;
  let changed = false;
  const content = node.content.map((child) => {
    if (typeof child !== "object" || child === null) return child;
    const normalized = canonicalPlaceholderTextBlock(child as LooseDocNode, placeholder);
    if (normalized === null) return child;
    changed = true;
    return normalized;
  });
  return changed ? { ...node, content } : null;
};

const blockHoldsPlaceholder = (doc: ProseMirrorNode, nodeId: string, label: string): boolean => {
  const found = topLevelNodeById(doc, nodeId);
  if (found === null) return false;
  const placeholder = placeholderTextOf(label);
  if (typeof found.node.attrs.source === "string" && found.node.attrs.source === placeholder) return true;
  if (found.node.isTextblock && found.node.textContent === placeholder) return true;
  let matches = false;
  found.node.descendants((node) => {
    if (matches) return false;
    if (node.isTextblock && node.textContent === placeholder) {
      matches = true;
      return false;
    }
    return true;
  });
  return matches;
};

export function docEffectivePendingReservations(
  doc: ProseMirrorNode,
  reservations: readonly DocReservationInfo[],
  generationActive: boolean,
): DocReservationInfo[] {
  const effective: DocReservationInfo[] = [];
  for (const reservation of reservations) {
    if (reservation.state === "pending") {
      effective.push(reservation);
      continue;
    }
    if (reservation.state !== "withdrawn" || !generationActive || reservation.withdrawnExplicitly === true) continue;
    if (blockHoldsPlaceholder(doc, reservation.id, reservation.label)) {
      effective.push({ id: reservation.id, label: reservation.label, state: "pending" });
    }
  }
  return effective;
}

export function docStateBlockHoldsPlaceholder(state: DocState, reservationId: string, label: string): boolean {
  const block = looseDocNodes(state.doc.content).find((node) => node.attrs?.nodeId === reservationId);
  return block !== undefined && docNodeHoldsPlaceholder(block, placeholderTextOf(label));
}

export function docSanitizeReservationUndoTarget(input: {
  current: DocState;
  target: DocState;
  reservations: readonly DocReservationInfo[];
  generationActive: boolean;
  lockedCompletedId?: string | null;
}): DocState {
  const byId = new Map(input.reservations.map((reservation) => [reservation.id, reservation] as const));
  const currentContent = looseDocNodes(input.current.doc.content);
  const currentById = new Map<string, LooseDocNode>();
  for (const node of currentContent) {
    const id = node.attrs?.nodeId;
    if (typeof id === "string") currentById.set(id, node);
  }
  const lockedReservation =
    input.lockedCompletedId === undefined || input.lockedCompletedId === null
      ? undefined
      : byId.get(input.lockedCompletedId);
  const lockedId = lockedReservation?.state === "completed" ? lockedReservation.id : null;
  let changed = false;
  const nextContent: LooseDocNode[] = [];
  for (const node of looseDocNodes(input.target.doc.content)) {
    const id = node.attrs?.nodeId;
    const nodeId = typeof id === "string" ? id : null;
    const reservation = nodeId === null ? undefined : byId.get(nodeId);
    if (nodeId !== null && nodeId === lockedId) {
      const lockedCurrent = currentById.get(nodeId);
      if (lockedCurrent === undefined) {
        changed = true;
        continue;
      }
      if (JSON.stringify(lockedCurrent) !== JSON.stringify(node)) {
        changed = true;
        nextContent.push(lockedCurrent);
        continue;
      }
    }
    if (reservation !== undefined && nodeId !== null) {
      const placeholder = placeholderTextOf(reservation.label);
      const targetHoldsPlaceholder = docNodeHoldsPlaceholder(node, placeholder);
      if (reservation.id === input.lockedCompletedId && !targetHoldsPlaceholder) {
        const lockedCurrent = currentById.get(nodeId);
        if (
          lockedCurrent !== undefined &&
          !docNodeHoldsPlaceholder(lockedCurrent, placeholder) &&
          JSON.stringify(lockedCurrent) !== JSON.stringify(node)
        ) {
          changed = true;
          nextContent.push(lockedCurrent);
          continue;
        }
      }
      if (targetHoldsPlaceholder) {
        const revivable =
          reservation.state === "pending" ||
          (reservation.state === "withdrawn" && input.generationActive && reservation.withdrawnExplicitly !== true);
        if (!revivable) {
          changed = true;
          const current = currentById.get(reservation.id);
          if (current !== undefined) nextContent.push(current);
          continue;
        }
        const canonical = canonicalPlaceholderTextBlock(node, placeholder);
        if (canonical !== null) {
          changed = true;
          nextContent.push(canonical);
          continue;
        }
      }
    }
    nextContent.push(node);
  }
  if (!changed) return input.target;
  const content = nextContent as DocState["doc"]["content"];
  return { ...input.target, doc: { ...input.target.doc, content } };
}

const placeholderRangeIn = (
  doc: ProseMirrorNode,
  from: number,
  to: number,
  placeholder: string,
): { from: number; to: number } | null => {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (pos >= to) return false;
    if (!node.isTextblock) return true;
    if (pos < from || pos + node.nodeSize > to) return false;
    const index = node.textContent.indexOf(placeholder);
    if (index < 0) return false;
    found = { from: pos + 1 + index, to: pos + 1 + index + placeholder.length };
    return false;
  });
  return found;
};

export function docPendingReservationBlocks(
  doc: ProseMirrorNode,
  reservations: readonly DocReservationInfo[],
): DocPendingReservationBlock[] {
  const pending = new Map(
    reservations.filter((entry) => entry.state === "pending").map((entry) => [entry.id, entry] as const),
  );
  if (pending.size === 0) return [];
  const blocks: DocPendingReservationBlock[] = [];
  doc.forEach((node, offset) => {
    const id = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
    if (id === null) return;
    const reservation = pending.get(id);
    if (reservation === undefined) return;
    const placeholder = placeholderTextOf(reservation.label);
    const to = offset + node.nodeSize;
    if (typeof node.attrs.source === "string" && node.attrs.source === placeholder) {
      blocks.push({
        id,
        label: reservation.label,
        from: offset,
        to,
        source: true,
        placeholderFrom: null,
        placeholderTo: null,
      });
      return;
    }
    const range = placeholderRangeIn(doc, offset, to, placeholder);
    if (range === null) return;
    blocks.push({
      id,
      label: reservation.label,
      from: offset,
      to,
      source: false,
      placeholderFrom: range.from,
      placeholderTo: range.to,
    });
  });
  return blocks;
}

const createBadgeDom = (id: string, label: string, active: boolean): HTMLElement => {
  const badge = document.createElement("span");
  badge.className = "doc-reservation-badge";
  badge.setAttribute("contenteditable", "false");
  badge.setAttribute("role", "note");
  badge.setAttribute("data-reservation-state", "pending");
  badge.setAttribute("data-reservation-id", id);
  badge.setAttribute("data-reservation-label", label);
  if (active) badge.setAttribute("data-reservation-active", "true");
  badge.textContent = `${active ? "Agent is writing" : "Planned"}: ${label}`;
  return badge;
};

const badgeReservationId = (target: EventTarget | null): string | null => {
  if (typeof Element === "undefined" || !(target instanceof Element)) return null;
  const badge = target.closest(".doc-reservation-badge");
  if (badge === null) return null;
  const id =
    badge.getAttribute("data-reservation-id") ??
    badge.closest("[data-reservation-id]")?.getAttribute("data-reservation-id") ??
    null;
  return id !== null && id.length > 0 ? id : null;
};

export function docReservationCaretPosition(doc: ProseMirrorNode, reservationId: string): number | null {
  const found = topLevelNodeById(doc, reservationId);
  if (found === null) return null;
  if (found.node.isTextblock) return found.pos + 1 + found.node.content.size;
  const blockEnd = found.pos + found.node.nodeSize;
  let caret: number | null = null;
  doc.descendants((node, pos) => {
    if (caret !== null) return false;
    if (pos <= found.pos) return true;
    if (pos >= blockEnd) return false;
    if (!node.isTextblock) return true;
    caret = pos + 1 + node.content.size;
    return false;
  });
  return caret;
}

const focusReservationFromBadge = (view: EditorView, event: Event, options: DocReservationOptions): boolean => {
  if (options.editable?.() === false) return false;
  const reservationId = badgeReservationId(event.target);
  if (reservationId === null) return false;
  const caret = docReservationCaretPosition(view.state.doc, reservationId);
  if (caret === null) return false;
  event.preventDefault();
  if (!view.hasFocus()) view.focus();
  const selection = TextSelection.create(view.state.doc, caret);
  if (!view.state.selection.eq(selection)) {
    view.dispatch(view.state.tr.setSelection(selection).setMeta("pointer", true));
  }
  return true;
};

const sliceTextOf = (slice: Slice): string => slice.content.textBetween(0, slice.content.size, "\n", "");

export function docPendingReservationDecorations(
  doc: ProseMirrorNode,
  reservations: readonly DocReservationInfo[],
  activeId: string | null = null,
): DecorationSet {
  const blocks = docPendingReservationBlocks(doc, reservations);
  if (blocks.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const block of blocks) {
    const active = block.id === activeId;
    const nodeAttrs: Record<string, string> = {
      class: `doc-reservation doc-reservation-pending${active ? " doc-reservation-active" : ""}${block.source ? " doc-reservation-source" : ""}`,
      "data-reservation-id": block.id,
      "data-reservation-state": "pending",
      "data-reservation-label": block.label,
    };
    if (active) {
      nodeAttrs["data-reservation-active"] = "true";
      nodeAttrs["data-agent-target"] = "true";
    }
    decorations.push(Decoration.node(block.from, block.to, nodeAttrs));
    if (block.source || block.placeholderFrom === null || block.placeholderTo === null) {
      decorations.push(
        Decoration.widget(block.from, () => createBadgeDom(block.id, block.label, active), {
          key: `doc-reservation-badge-${block.id}-${block.label}-${active ? "active" : "idle"}`,
          side: -1,
          ignoreSelection: true,
        }),
      );
      continue;
    }
    decorations.push(
      Decoration.inline(block.placeholderFrom, block.placeholderTo, {
        class: "doc-reservation-placeholder",
        "aria-hidden": "true",
      }),
    );
    decorations.push(
      Decoration.widget(block.placeholderFrom, () => createBadgeDom(block.id, block.label, active), {
        key: `doc-reservation-badge-${block.id}-${block.label}-${active ? "active" : "idle"}`,
        side: -1,
        ignoreSelection: true,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

type RangeState = { id: string; from: number; to: number; touched: boolean; inserted: string };

export const docReservationPlugin = (options: DocReservationOptions): Plugin =>
  new Plugin({
    key: docReservationKey,
    props: {
      decorations: (state) =>
        docPendingReservationDecorations(
          state.doc,
          docEffectivePendingReservations(state.doc, options.reservations(), options.generationActive?.() ?? true),
          options.activeReservationId?.() ?? null,
        ),
      handleDOMEvents: {
        pointerdown: (view, event) => focusReservationFromBadge(view, event, options),
        mousedown: (view, event) => focusReservationFromBadge(view, event, options),
      },
    },
    appendTransaction: (transactions, oldState, newState) => {
      if (options.applying?.() === true || options.editable?.() === false) return null;
      if (transactions.some((transaction) => transaction.getMeta(RESERVATION_REWRITE_META) === true)) return null;
      const pendingBlocks = docPendingReservationBlocks(
        oldState.doc,
        docEffectivePendingReservations(oldState.doc, options.reservations(), options.generationActive?.() ?? true),
      );
      if (pendingBlocks.length === 0) return null;
      const pendingById = new Map(pendingBlocks.map((block) => [block.id, block] as const));
      const ranges: RangeState[] = pendingBlocks.map((block) => ({
        id: block.id,
        from: block.from,
        to: block.to,
        touched: false,
        inserted: "",
      }));
      let changed = false;
      for (const transaction of transactions) {
        if (!transaction.docChanged) continue;
        for (const step of transaction.steps) {
          if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
            for (const range of ranges) {
              if (!(step.from < range.to && step.to > range.from)) continue;
              range.inserted += sliceTextOf(step.slice);
              range.touched = true;
              changed = true;
            }
          }
          const map = step.getMap();
          for (const range of ranges) {
            range.from = map.map(range.from, -1);
            range.to = map.map(range.to, 1);
          }
        }
      }
      if (!changed) return null;
      const transaction = newState.tr;
      let selectionPosition: number | null = null;
      for (const range of ranges) {
        if (!range.touched || !pendingById.has(range.id)) continue;
        const found = topLevelNodeById(newState.doc, range.id);
        if (found === null) continue;
        const humanText = range.inserted;
        const inline: ProseMirrorNode[] = humanText.length > 0 ? [newState.schema.text(humanText)] : [];
        if (found.node.isTextblock) {
          const replacement = found.node.type.create(found.node.attrs, inline, found.node.marks);
          transaction.replaceWith(found.pos, found.pos + found.node.nodeSize, replacement);
          selectionPosition = found.pos + 1 + humanText.length;
          continue;
        }
        if (typeof found.node.attrs.source === "string") {
          transaction.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, source: humanText });
          continue;
        }
        let target: { node: ProseMirrorNode; pos: number } | null = null;
        newState.doc.descendants((node, pos) => {
          if (target !== null) return false;
          if (pos >= found.pos + found.node.nodeSize) return false;
          if (!node.isTextblock || pos < found.pos) return true;
          target = { node, pos };
          return false;
        });
        if (target === null) continue;
        const selected: { node: ProseMirrorNode; pos: number } = target;
        transaction.replaceWith(selected.pos + 1, selected.pos + selected.node.nodeSize - 1, inline);
        selectionPosition = selected.pos + 1 + humanText.length;
      }
      if (selectionPosition !== null) {
        try {
          transaction.setSelection(TextSelection.create(transaction.doc, selectionPosition));
        } catch {
          return null;
        }
      }
      transaction.setMeta(RESERVATION_REWRITE_META, true);
      return transaction;
    },
  });

export const docReservationExtension = (options: DocReservationOptions): Extension =>
  Extension.create({
    name: "docReservations",
    addProseMirrorPlugins() {
      return [docReservationPlugin(options)];
    },
  });
