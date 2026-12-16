export const STAGE_EDGE = 8;
export const NEW_COMMENT_BELOW = 8;
export const NEW_COMMENT_BOTTOM = 80;

export type StagePoint = { readonly x: number; readonly y: number };

export type FramePointInput = {
  readonly x: number;
  readonly y: number;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoom: number;
  readonly frameLeft: number;
  readonly frameTop: number;
};

export function framePointToStage(input: FramePointInput): StagePoint {
  return {
    x: (input.x - input.scrollX) * input.zoom + input.frameLeft,
    y: (input.y - input.scrollY) * input.zoom + input.frameTop,
  };
}

export function frameLengthToStage(length: number, zoom: number): number {
  return length * zoom;
}

export function frameGeometryTop(y: number, zoom: number): number {
  return Math.round(frameLengthToStage(y, zoom));
}

export type NewCommentBoxInput = {
  readonly pinLeft: number;
  readonly pinTop: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly width: number;
  readonly height: number;
  readonly reserveBottom?: number;
};

export function placeNewCommentBox(input: NewCommentBoxInput): { readonly left: number; readonly top: number } {
  const reserve = input.reserveBottom ?? NEW_COMMENT_BOTTOM;
  const maxLeft = Math.max(STAGE_EDGE, input.stageWidth - input.width - STAGE_EDGE);
  const maxTop = Math.max(STAGE_EDGE, input.stageHeight - reserve - input.height);
  const left = Math.min(Math.max(input.pinLeft, STAGE_EDGE), maxLeft);
  const top = Math.min(Math.max(input.pinTop + NEW_COMMENT_BELOW, STAGE_EDGE), maxTop);
  return { left: Math.round(left), top: Math.round(top) };
}

export type PopoverRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type CommentPopoverPlacementInput = {
  readonly placement: "beside" | "below";
  readonly frameRect: PopoverRect | null;
  readonly frameParentRect: PopoverRect | null;
  readonly popoverParentRect: PopoverRect | null;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly zoom: number;
};

export type CommentPopoverPlacement = {
  readonly stageRect: PopoverRect;
  readonly pin: StagePoint;
  readonly hidden: boolean;
};

export function commentPopoverPlacement(input: CommentPopoverPlacementInput): CommentPopoverPlacement | null {
  const below = input.placement === "below";
  const stageRect = below ? (input.popoverParentRect ?? input.frameParentRect) : input.frameParentRect;
  if (stageRect === null) return null;
  const frameRect = input.frameRect ?? (below ? stageRect : null);
  if (frameRect === null) return null;
  const pin = framePointToStage({
    x: input.anchorX,
    y: input.anchorY,
    scrollX: input.scrollX,
    scrollY: input.scrollY,
    zoom: input.zoom,
    frameLeft: frameRect.left - stageRect.left,
    frameTop: frameRect.top - stageRect.top,
  });
  const hidden = !below && (pin.y < 0 || pin.y > frameRect.height);
  return { stageRect, pin, hidden };
}
