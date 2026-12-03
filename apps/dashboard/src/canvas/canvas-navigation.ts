export type CanvasNavigationKey = { readonly kind: "step"; readonly delta: number } | { readonly kind: "help" };

export type CanvasNavigationPress = {
  readonly key: string;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
};

export const navigationShortcutOf = (event: CanvasNavigationPress): CanvasNavigationKey | null => {
  if (event.defaultPrevented === true || event.isComposing === true) return null;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return null;
  if (event.key === "?") return { kind: "help" };
  const delta =
    event.key === "ArrowRight" || event.key === "PageDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "PageUp"
        ? -1
        : 0;
  return delta === 0 ? null : { kind: "step", delta };
};
