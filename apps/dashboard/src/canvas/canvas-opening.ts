import type { CanvasAccess } from "./canvas-access.ts";
import type { PublishedScene } from "./scene-api.ts";

export type PublishedAnswer =
  { readonly ok: true; readonly value: PublishedScene } | { readonly ok: false; readonly code: string };

export type CanvasOpening =
  | { readonly kind: "edit" }
  | { readonly kind: "read"; readonly access: Exclude<CanvasAccess, "edit">; readonly published: PublishedScene }
  | { readonly kind: "missing" }
  | { readonly kind: "wrong_kind" }
  | { readonly kind: "failed"; readonly code: string };

export const canvasOpeningIsMissing = (code: string): boolean => code === "not_found";

export function canvasOpeningOf(answer: PublishedAnswer): CanvasOpening {
  if (answer.ok) {
    return answer.value.access === "edit"
      ? { kind: "edit" }
      : { kind: "read", access: answer.value.access, published: answer.value };
  }
  if (answer.code === "wrong_kind") return { kind: "wrong_kind" };
  if (canvasOpeningIsMissing(answer.code)) return { kind: "missing" };
  if (answer.code === "no_current_revision") return { kind: "edit" };
  return { kind: "failed", code: answer.code };
}

export function nextCanvasOpening(previous: CanvasOpening | null, answer: PublishedAnswer): CanvasOpening {
  if (previous === null || (previous.kind !== "edit" && previous.kind !== "read")) return canvasOpeningOf(answer);
  if (previous.kind === "edit") return previous;
  if (!answer.ok) return canvasOpeningIsMissing(answer.code) ? { kind: "missing" } : previous;
  return answer.value.access === "edit"
    ? previous
    : { kind: "read", access: answer.value.access, published: answer.value };
}
