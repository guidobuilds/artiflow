import type { SceneFrame } from "@artiflow/domain/scene";

export const PRESENT_PADDING = 32;

export type PresentBox = { readonly w: number; readonly h: number };

export function presentFrameOf(frames: readonly SceneFrame[], present: string | null): SceneFrame | null {
  if (present === null) return null;
  return frames.find((entry) => entry.id === present) ?? null;
}

export function presentPageFramesOf(
  frames: readonly SceneFrame[],
  present: string | null,
  homePage: string | null,
): readonly SceneFrame[] {
  const frame = presentFrameOf(frames, present);
  if (frame === null) return [];
  const pageId = frame.page ?? homePage;
  return frames.filter((entry) => (entry.page ?? homePage) === pageId);
}

export function presentStepOf(frames: readonly SceneFrame[], present: string | null, delta: number): string | null {
  const index = present === null ? -1 : frames.findIndex((entry) => entry.id === present);
  if (index < 0) return null;
  const target = frames[index + (delta < 0 ? -1 : 1)];
  return target?.id ?? null;
}

export function presentScaleOf(box: PresentBox, frame: PresentBox): number {
  if (box.w <= 0 || box.h <= 0 || frame.w <= 0 || frame.h <= 0) return 1;
  const scale = Math.min((box.w - 2 * PRESENT_PADDING) / frame.w, (box.h - 2 * PRESENT_PADDING) / frame.h);
  return scale > 0 && scale < 1 ? scale : 1;
}
