import type { ElementAnchor } from "@artiflow/domain/comment-anchors";
import type { BridgePin } from "@artiflow/domain/html-bridge";
import { quoteDigest } from "@artiflow/domain/html-locator";

export type FramePinRow = { readonly id: string; readonly resolvedAt: string | null };

export const DRAFT_PIN_ID = "artiflow-draft-comment";

export type DraftPinSource = { readonly anchor: ElementAnchor };

export const draftPinOf = (draft: DraftPinSource | null, number: number): BridgePin | null => {
  if (draft === null) return null;
  const anchor = draft.anchor;
  const range = anchor.range;
  return {
    id: DRAFT_PIN_ID,
    number,
    selector: anchor.selector,
    textHint: anchor.textHint,
    x: anchor.point?.x ?? 0.5,
    y: anchor.point?.y ?? 0.5,
    stale: false,
    ...(range === undefined
      ? {}
      : { range: { start: range.start, end: range.end, digest: quoteDigest(range.quotedText) } }),
  };
};

export const openPins = (
  pins: readonly BridgePin[],
  rows: readonly FramePinRow[],
  showResolved: boolean,
): BridgePin[] => {
  if (showResolved) return [...pins];
  const open = new Set(rows.filter((row) => row.resolvedAt === null).map((row) => row.id));
  return pins.filter((pin) => open.has(pin.id));
};
