import type { BridgePin } from "@artiflow/domain/html-bridge";

export type FramePinRow = { readonly id: string; readonly resolvedAt: string | null };

export const openPins = (
  pins: readonly BridgePin[],
  rows: readonly FramePinRow[],
  showResolved: boolean,
): BridgePin[] => {
  if (showResolved) return [...pins];
  const open = new Set(rows.filter((row) => row.resolvedAt === null).map((row) => row.id));
  return pins.filter((pin) => open.has(pin.id));
};
