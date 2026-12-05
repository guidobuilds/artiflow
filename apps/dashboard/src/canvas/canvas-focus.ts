import type { ArtboardViewportWidth } from "@artiflow/domain/scene";

export type CanvasFocusRoute = {
  readonly frame: string;
  readonly width: ArtboardViewportWidth;
};

export type FocusPlan =
  | { readonly kind: "canvas" }
  | { readonly kind: "focus"; readonly frameId: string; readonly width: ArtboardViewportWidth };

export function focusPlanOf(frames: readonly { readonly id: string }[], focus: CanvasFocusRoute | null): FocusPlan {
  if (focus === null) return { kind: "canvas" };
  if (!frames.some((frame) => frame.id === focus.frame)) return { kind: "canvas" };
  return { kind: "focus", frameId: focus.frame, width: focus.width };
}
