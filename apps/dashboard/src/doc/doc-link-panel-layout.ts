import { clamp, type DocImageRect, type DocImageSize } from "./doc-image-bar-layout.ts";

export type DocLinkPanelSide = "below" | "above" | "pinned";

export type DocLinkPanelPlacement = {
  side: DocLinkPanelSide;
  left: number;
  top: number;
};

export const DOC_LINK_PANEL_GAP = 8;
export const DOC_LINK_PANEL_INSET = 8;

export function placeDocLinkPanel(input: {
  visible: DocImageRect;
  first: DocImageRect;
  last: DocImageRect;
  panel: DocImageSize;
  previousSide?: DocLinkPanelSide | null;
}): DocLinkPanelPlacement {
  const { visible, first, last, panel, previousSide } = input;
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
}
