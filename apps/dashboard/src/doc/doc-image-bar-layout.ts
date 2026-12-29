export type DocImageRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type DocImageSize = {
  width: number;
  height: number;
};

export type DocImagePlacementMode = "above" | "below" | "pinned";

export type DocImageBarPlacement = {
  hidden: boolean;
  mode: DocImagePlacementMode;
  left: number;
  top: number;
};

export type DocImageDetailsSide = "right" | "bottom" | "top";

export type DocImageDetailsPlacement = {
  side: DocImageDetailsSide;
  left: number;
  top: number;
  maxHeight: number | null;
  scrolls: boolean;
  overImage: boolean;
};

export const DOC_IMAGE_BAR_INSET = 8;
export const DOC_IMAGE_BAR_GAP = 12;
export const DOC_IMAGE_DETAILS_GAP = 6;
export const DOC_IMAGE_DETAILS_MIN_HEIGHT = 160;

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export function intersectDocImageRects(first: DocImageRect, second: DocImageRect): DocImageRect {
  const left = Math.max(first.left, second.left);
  const top = Math.max(first.top, second.top);
  const right = Math.max(left, Math.min(first.right, second.right));
  const bottom = Math.max(top, Math.min(first.bottom, second.bottom));
  return { left, top, right, bottom };
}

export function placeDocImageBar(input: {
  scroller: DocImageRect;
  frame: DocImageRect;
  figure: DocImageRect;
  bar: DocImageSize;
  keepVisible: boolean;
}): DocImageBarPlacement {
  const { scroller, frame, figure, bar, keepVisible } = input;
  const minLeft = scroller.left + DOC_IMAGE_BAR_INSET;
  const maxLeft = Math.max(minLeft, scroller.right - DOC_IMAGE_BAR_INSET - bar.width);
  const left = clamp(frame.left, minLeft, maxLeft);
  const minTop = scroller.top + DOC_IMAGE_BAR_INSET;
  const maxTop = Math.max(minTop, scroller.bottom - DOC_IMAGE_BAR_INSET - bar.height);
  const fullyOutside = frame.bottom <= scroller.top || frame.top >= scroller.bottom;
  if (fullyOutside && !keepVisible) return { hidden: true, mode: "pinned", left, top: minTop };
  const aboveTop = frame.top - DOC_IMAGE_BAR_GAP - bar.height;
  const belowTop = figure.bottom + DOC_IMAGE_BAR_GAP;
  if (aboveTop >= minTop) return { hidden: false, mode: "above", left, top: Math.min(aboveTop, maxTop) };
  if (belowTop + bar.height <= scroller.bottom - DOC_IMAGE_BAR_INSET && belowTop >= minTop) {
    return { hidden: false, mode: "below", left, top: Math.min(belowTop, maxTop) };
  }
  return { hidden: false, mode: "pinned", left, top: minTop };
}

const overlapsFrame = (left: number, top: number, width: number, height: number, frame: DocImageRect): boolean =>
  left < frame.right && left + width > frame.left && top < frame.bottom && top + height > frame.top;

export function placeDocImageDetails(input: {
  scroller: DocImageRect;
  frame: DocImageRect;
  figure: DocImageRect;
  bar: { mode: DocImagePlacementMode; top: number; height: number };
  panel: DocImageSize;
}): DocImageDetailsPlacement {
  const { scroller, frame, figure, bar, panel } = input;
  const floor = scroller.top + DOC_IMAGE_BAR_INSET;
  const ceiling = scroller.bottom - DOC_IMAGE_BAR_INSET;
  const innerLeft = scroller.left + DOC_IMAGE_BAR_INSET;
  const innerRight = scroller.right - DOC_IMAGE_BAR_INSET;
  const viewportHeight = Math.max(0, ceiling - floor);
  const availableWidth = Math.max(0, innerRight - innerLeft);
  const width = Math.min(panel.width, availableWidth);
  const height = Math.min(panel.height, viewportHeight);
  const xFor = (desired: number): number => clamp(desired, innerLeft, Math.max(innerLeft, innerRight - width));
  const yFor = (desired: number): number => clamp(desired, floor, Math.max(floor, ceiling - height));
  const rightLeft = frame.right + DOC_IMAGE_BAR_GAP;
  const belowTop =
    bar.mode === "below" ? bar.top + bar.height + DOC_IMAGE_DETAILS_GAP : figure.bottom + DOC_IMAGE_BAR_GAP;
  const aboveBottom = bar.mode === "above" ? bar.top - DOC_IMAGE_DETAILS_GAP : frame.top - DOC_IMAGE_BAR_GAP;
  if (rightLeft + width <= innerRight) {
    const top = yFor(frame.top);
    const constrained = panel.height > viewportHeight;
    return {
      side: "right",
      left: rightLeft,
      top,
      maxHeight: constrained ? viewportHeight : null,
      scrolls: constrained,
      overImage: overlapsFrame(rightLeft, top, width, height, frame),
    };
  }
  if (belowTop >= floor && belowTop + height <= ceiling) {
    const left = xFor(frame.left);
    return {
      side: "bottom",
      left,
      top: belowTop,
      maxHeight: null,
      scrolls: false,
      overImage: overlapsFrame(left, belowTop, width, height, frame),
    };
  }
  const aboveTop = aboveBottom - height;
  if (aboveTop >= floor) {
    const left = xFor(frame.left);
    return {
      side: "top",
      left,
      top: aboveTop,
      maxHeight: null,
      scrolls: false,
      overImage: overlapsFrame(left, aboveTop, width, height, frame),
    };
  }
  const belowSpace = ceiling - Math.max(belowTop, floor);
  const aboveSpace = Math.max(0, aboveBottom - floor);
  if (belowSpace >= DOC_IMAGE_DETAILS_MIN_HEIGHT && belowSpace >= aboveSpace) {
    const left = xFor(frame.left);
    const top = Math.max(belowTop, floor);
    const maxHeight = Math.max(0, ceiling - top);
    return {
      side: "bottom",
      left,
      top,
      maxHeight,
      scrolls: panel.height > maxHeight,
      overImage: overlapsFrame(left, top, width, Math.min(height, maxHeight), frame),
    };
  }
  if (aboveSpace >= DOC_IMAGE_DETAILS_MIN_HEIGHT) {
    const left = xFor(frame.left);
    const maxHeight = aboveSpace;
    const renderedHeight = Math.min(panel.height, maxHeight);
    const top = aboveBottom - renderedHeight;
    return {
      side: "top",
      left,
      top,
      maxHeight,
      scrolls: panel.height > maxHeight,
      overImage: overlapsFrame(left, top, width, renderedHeight, frame),
    };
  }
  const spaceAboveBar = bar.top - DOC_IMAGE_DETAILS_GAP - floor;
  const spaceBelowBar = ceiling - (bar.top + bar.height) - DOC_IMAGE_DETAILS_GAP;
  const left = xFor(frame.left);
  if (spaceAboveBar >= spaceBelowBar && spaceAboveBar > 0) {
    const maxHeight = spaceAboveBar;
    const renderedHeight = Math.min(panel.height, maxHeight);
    const top = bar.top - DOC_IMAGE_DETAILS_GAP - renderedHeight;
    return {
      side: "top",
      left,
      top,
      maxHeight,
      scrolls: panel.height > maxHeight,
      overImage: overlapsFrame(left, top, width, renderedHeight, frame),
    };
  }
  const top = Math.min(Math.max(bar.top + bar.height + DOC_IMAGE_DETAILS_GAP, floor), Math.max(floor, ceiling - 1));
  const maxHeight = Math.max(0, ceiling - top);
  return {
    side: "bottom",
    left,
    top,
    maxHeight,
    scrolls: panel.height > maxHeight,
    overImage: overlapsFrame(left, top, width, Math.min(height, maxHeight), frame),
  };
}
