import { clamp, type DocImageRect, type DocImageSize } from "./doc-image-bar-layout.ts";

export type DocLinkPanelSide = "below" | "above" | "pinned";

export type DocLinkPanelPlacement = {
  side: DocLinkPanelSide;
  left: number;
  top: number;
};

export const DOC_LINK_PANEL_GAP = 8;
export const DOC_LINK_PANEL_INSET = 8;

type PlaceInput = {
  visible: DocImageRect;
  first: DocImageRect;
  last: DocImageRect;
  panel: DocImageSize;
  previousSide?: DocLinkPanelSide | null;
};

const placePanelIn = ({ visible, first, last, panel, previousSide }: PlaceInput): DocLinkPanelPlacement => {
  const minLeft = visible.left + DOC_LINK_PANEL_INSET;
  const maxLeft = Math.max(minLeft, visible.right - DOC_LINK_PANEL_INSET - panel.width);
  const minTop = visible.top + DOC_LINK_PANEL_INSET;
  const maxTop = Math.max(minTop, visible.bottom - DOC_LINK_PANEL_INSET - panel.height);
  const maxBottom = visible.bottom - DOC_LINK_PANEL_INSET;
  const fitsHeight = panel.height <= maxBottom - minTop;
  const belowTop = last.bottom + DOC_LINK_PANEL_GAP;
  const aboveTop = first.top - DOC_LINK_PANEL_GAP - panel.height;
  const pinnedTop = visible.bottom - DOC_LINK_PANEL_INSET - panel.height;
  const fits: Record<DocLinkPanelSide, boolean> = {
    below: fitsHeight && belowTop + panel.height <= maxBottom,
    above: fitsHeight && aboveTop >= minTop,
    pinned: fitsHeight,
  };
  const order: DocLinkPanelSide[] = [];
  if (previousSide === "below" || previousSide === "above") order.push(previousSide);
  for (const side of ["below", "above", "pinned"] as const) {
    if (!order.includes(side)) order.push(side);
  }
  let chosen: DocLinkPanelSide = "pinned";
  for (const side of order) {
    if (fits[side]) {
      chosen = side;
      break;
    }
  }
  const desiredLeft = chosen === "above" ? first.left : last.left;
  const desiredTop = chosen === "below" ? belowTop : chosen === "above" ? aboveTop : pinnedTop;
  return {
    side: chosen,
    left: clamp(desiredLeft, minLeft, maxLeft),
    top: clamp(desiredTop, minTop, maxTop),
  };
};

const panelRect = (placement: DocLinkPanelPlacement, panel: DocImageSize): DocImageRect => ({
  left: placement.left,
  top: placement.top,
  right: placement.left + panel.width,
  bottom: placement.top + panel.height,
});

const expandRect = (rect: DocImageRect, gap: number): DocImageRect => ({
  left: rect.left - gap,
  top: rect.top - gap,
  right: rect.right + gap,
  bottom: rect.bottom + gap,
});

const intersects = (left: DocImageRect, right: DocImageRect): boolean =>
  left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top;

const fitsIn = (placement: DocLinkPanelPlacement, panel: DocImageSize, area: DocImageRect): boolean =>
  placement.left >= area.left + DOC_LINK_PANEL_INSET - 0.01 &&
  placement.top >= area.top + DOC_LINK_PANEL_INSET - 0.01 &&
  placement.left + panel.width <= area.right - DOC_LINK_PANEL_INSET + 0.01 &&
  placement.top + panel.height <= area.bottom - DOC_LINK_PANEL_INSET + 0.01;

const overlapArea = (left: DocImageRect, right: DocImageRect): number => {
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  return width > 0 && height > 0 ? width * height : 0;
};

export function placeDocLinkPanel(input: PlaceInput & { obstacle?: DocImageRect | null }): DocLinkPanelPlacement {
  const { visible, first, last, panel, previousSide, obstacle } = input;
  const baseline = placePanelIn({ visible, first, last, panel, previousSide });
  if (obstacle === undefined || obstacle === null) return baseline;
  const blocked = expandRect(obstacle, DOC_LINK_PANEL_GAP);
  if (!intersects(panelRect(baseline, panel), blocked)) return baseline;
  const aboveVisible: DocImageRect = { ...visible, bottom: Math.min(visible.bottom, obstacle.top) };
  const abovePlacement = placePanelIn({ visible: aboveVisible, first, last, panel, previousSide });
  if (fitsIn(abovePlacement, panel, aboveVisible)) return abovePlacement;
  const underVisible: DocImageRect = { ...visible, top: Math.max(visible.top, obstacle.bottom) };
  const underPlacement = placePanelIn({ visible: underVisible, first, last, panel, previousSide });
  if (fitsIn(underPlacement, panel, underVisible)) return underPlacement;
  const candidates = [abovePlacement, underPlacement, baseline];
  let best = candidates[0] as DocLinkPanelPlacement;
  let bestOverlap = overlapArea(panelRect(best, panel), blocked);
  for (const candidate of candidates.slice(1)) {
    const overlap = overlapArea(panelRect(candidate, panel), blocked);
    if (overlap < bestOverlap) {
      best = candidate;
      bestOverlap = overlap;
    }
  }
  return best;
}
