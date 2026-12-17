export type DeckSize = { readonly w: number; readonly h: number };

export type DeckStageLayout = {
  readonly fit: number;
  readonly scale: number;
  readonly frameW: number;
  readonly frameH: number;
  readonly canvasW: number;
  readonly canvasH: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly narrow: boolean;
};

export const DECK_BOTTOM_RESERVE = 64;
export const DECK_MAX_WIDTH = 980;
export const DECK_WIDE_RATIO = 0.84;
export const DECK_NARROW_RATIO = 0.92;
export const DECK_NARROW_FRAME = 680;
export const DECK_LOADING_SLIDE: DeckSize = { w: 1600, h: 1000 };

export const DECK_ZOOM_MIN = 50;
export const DECK_ZOOM_MAX = 150;
export const DECK_ZOOM_STEP = 10;
export const DECK_ZOOM_DEFAULT = 100;
export const DECK_ZOOM_OUT_BLOCKED = "This is the smallest size";
export const DECK_ZOOM_IN_BLOCKED = "This is the largest size";

export const deckNarrow = (frameWidth: number): boolean => frameWidth > 0 && frameWidth <= DECK_NARROW_FRAME;

export const deckFitScale = (stage: DeckSize, slide: DeckSize, frameWidth: number): number | null => {
  if (!(stage.w > 0) || !(stage.h > 0) || !(slide.w > 0) || !(slide.h > 0)) return null;
  const area = stage.h - DECK_BOTTOM_RESERVE;
  if (!(area > 0)) return null;
  const widthCap = deckNarrow(frameWidth)
    ? DECK_NARROW_RATIO * stage.w
    : Math.min(DECK_WIDE_RATIO * stage.w, DECK_MAX_WIDTH);
  const heightCap = DECK_WIDE_RATIO * area;
  const scale = Math.min(widthCap / slide.w, heightCap / slide.h);
  return scale > 0 && Number.isFinite(scale) ? scale : null;
};

export const deckStageLayout = ({
  stage,
  slide,
  frameWidth,
  zoom = DECK_ZOOM_DEFAULT,
}: {
  stage: DeckSize;
  slide: DeckSize;
  frameWidth: number;
  zoom?: number;
}): DeckStageLayout | null => {
  const fit = deckFitScale(stage, slide, frameWidth);
  if (fit === null) return null;
  const scale = fit * (clampDeckZoom(zoom) / 100);
  const frameW = slide.w * scale;
  const frameH = slide.h * scale;
  const area = stage.h - DECK_BOTTOM_RESERVE;
  const canvasW = Math.max(stage.w, frameW);
  const regionH = Math.max(area, frameH);
  return {
    fit,
    scale,
    frameW,
    frameH,
    canvasW,
    canvasH: regionH + DECK_BOTTOM_RESERVE,
    centerX: canvasW / 2,
    centerY: regionH / 2,
    narrow: deckNarrow(frameWidth),
  };
};

export const roundDisplay = (value: number): number => Math.round(value * 100) / 100;

export function clampDeckZoom(value: number): number {
  if (!Number.isFinite(value)) return DECK_ZOOM_DEFAULT;
  const rounded = Math.round(value / DECK_ZOOM_STEP) * DECK_ZOOM_STEP;
  return Math.min(DECK_ZOOM_MAX, Math.max(DECK_ZOOM_MIN, rounded));
}

export const nextDeckZoom = (current: number, direction: -1 | 1): number =>
  clampDeckZoom(clampDeckZoom(current) + direction * DECK_ZOOM_STEP);

export const deckZoomLabel = (zoom: number): string => `${clampDeckZoom(zoom)}%`;

export const deckZoomBlockedReason = (zoom: number, direction: -1 | 1): string | null => {
  if (direction === -1) return clampDeckZoom(zoom) > DECK_ZOOM_MIN ? null : DECK_ZOOM_OUT_BLOCKED;
  return clampDeckZoom(zoom) < DECK_ZOOM_MAX ? null : DECK_ZOOM_IN_BLOCKED;
};
