export type CanvasZoomTarget = "fit" | "selection" | "actual" | "in" | "out";

export type CanvasNavigationKey =
  { readonly kind: "step"; readonly delta: number } | { readonly kind: "zoom"; readonly target: CanvasZoomTarget };

export type CanvasNavigationPress = {
  readonly key: string;
  readonly code?: string;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
};

export const navigationShortcutOf = (event: CanvasNavigationPress): CanvasNavigationKey | null => {
  if (event.defaultPrevented === true || event.isComposing === true) return null;
  if (event.altKey === true) return null;
  if (event.metaKey === true || event.ctrlKey === true) {
    if (event.shiftKey === true) return null;
    if (event.code === "Digit0") return { kind: "zoom", target: "actual" };
    if (event.key === "-" || event.code === "Minus" || event.code === "NumpadSubtract") {
      return { kind: "zoom", target: "out" };
    }
    if (event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd") {
      return { kind: "zoom", target: "in" };
    }
    return null;
  }
  if (event.shiftKey === true) {
    if (event.code === "Digit1") return { kind: "zoom", target: "fit" };
    if (event.code === "Digit2") return { kind: "zoom", target: "selection" };
    return null;
  }
  if (event.key === "1" || event.code === "Digit1") return { kind: "zoom", target: "fit" };
  const delta =
    event.key === "ArrowRight" || event.key === "PageDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "PageUp"
        ? -1
        : 0;
  return delta === 0 ? null : { kind: "step", delta };
};
