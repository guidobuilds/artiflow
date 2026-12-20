import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const PENDING_MARKER = "[!pending]";

export const docV2ReservationKey = new PluginKey("docV2Reservations");
export const DOC_V2_RESERVATION_REFRESH_META = "af-doc-v2-reservation-refresh";
const RESERVATION_REWRITE_META = "af-doc-v2-reservation-rewrite";

export type DocV2ReservationInfo = {
  id: string;
  label: string;
  state: "pending" | "completed" | "withdrawn";
};

export type DocV2ReservationOptions = {
  reservations: () => readonly DocV2ReservationInfo[];
  activeReservationId?: () => string | null;
  editable?: () => boolean;
  applying?: () => boolean;
};

export type DocV2PendingReservationBlock = {
  id: string;
  label: string;
  from: number;
  to: number;
  source: boolean;
  placeholderFrom: number | null;
  placeholderTo: number | null;
};

const placeholderTextOf = (label: string): string => `${PENDING_MARKER} ${label}`;

const topLevelNodeById = (doc: ProseMirrorNode, nodeId: string): { node: ProseMirrorNode; pos: number } | null => {
  let found: { node: ProseMirrorNode; pos: number } | null = null;
  doc.forEach((node, offset) => {
    if (found !== null) return;
    if (typeof node.attrs.nodeId === "string" && node.attrs.nodeId === nodeId) found = { node, pos: offset };
  });
  return found;
};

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

export function docV2PendingReservationBlocks(
  doc: ProseMirrorNode,
  reservations: readonly DocV2ReservationInfo[],
): DocV2PendingReservationBlock[] {
  const pending = new Map(
    reservations.filter((entry) => entry.state === "pending").map((entry) => [entry.id, entry] as const),
  );
  if (pending.size === 0) return [];
  const blocks: DocV2PendingReservationBlock[] = [];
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

const createBadgeDom = (label: string, active: boolean): HTMLElement => {
  const badge = document.createElement("span");
  badge.className = "docv2-reservation-badge";
  badge.setAttribute("contenteditable", "false");
  badge.setAttribute("role", "note");
  badge.setAttribute("data-reservation-state", "pending");
  if (active) badge.setAttribute("data-reservation-active", "true");
  badge.textContent = `${active ? "Agent is writing" : "Agent is working"}: ${label}`;
  return badge;
};

const sliceTextOf = (slice: Slice): string => slice.content.textBetween(0, slice.content.size, "\n", "");

export function docV2PendingReservationDecorations(
  doc: ProseMirrorNode,
  reservations: readonly DocV2ReservationInfo[],
  activeId: string | null = null,
): DecorationSet {
  const blocks = docV2PendingReservationBlocks(doc, reservations);
  if (blocks.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const block of blocks) {
    const active = block.id === activeId;
    const nodeAttrs: Record<string, string> = {
      class: `docv2-reservation docv2-reservation-pending${active ? " docv2-reservation-active" : ""}${block.source ? " docv2-reservation-source" : ""}`,
      "data-reservation-id": block.id,
      "data-reservation-state": "pending",
      "data-reservation-label": block.label,
    };
    if (active) nodeAttrs["data-reservation-active"] = "true";
    decorations.push(Decoration.node(block.from, block.to, nodeAttrs));
    if (block.source || block.placeholderFrom === null || block.placeholderTo === null) {
      decorations.push(
        Decoration.widget(block.from, () => createBadgeDom(block.label, active), {
          key: `docv2-reservation-badge-${block.id}-${block.label}-${active ? "active" : "idle"}`,
          side: -1,
          ignoreSelection: true,
        }),
      );
      continue;
    }
    decorations.push(
      Decoration.inline(block.placeholderFrom, block.placeholderTo, {
        class: "docv2-reservation-placeholder",
        "aria-hidden": "true",
      }),
    );
    decorations.push(
      Decoration.widget(block.placeholderFrom, () => createBadgeDom(block.label, active), {
        key: `docv2-reservation-badge-${block.id}-${block.label}-${active ? "active" : "idle"}`,
        side: -1,
        ignoreSelection: true,
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

type RangeState = { id: string; from: number; to: number; touched: boolean; inserted: string };

export const docV2ReservationPlugin = (options: DocV2ReservationOptions): Plugin =>
  new Plugin({
    key: docV2ReservationKey,
    props: {
      decorations: (state) =>
        docV2PendingReservationDecorations(state.doc, options.reservations(), options.activeReservationId?.() ?? null),
    },
    appendTransaction: (transactions, oldState, newState) => {
      if (options.applying?.() === true || options.editable?.() === false) return null;
      if (transactions.some((transaction) => transaction.getMeta(RESERVATION_REWRITE_META) === true)) return null;
      const pendingBlocks = docV2PendingReservationBlocks(oldState.doc, options.reservations());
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

export const docV2ReservationExtension = (options: DocV2ReservationOptions): Extension =>
  Extension.create({
    name: "docV2Reservations",
    addProseMirrorPlugins() {
      return [docV2ReservationPlugin(options)];
    },
  });
