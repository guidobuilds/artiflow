import { useEffect } from "react";

import { dismissStack } from "@/components/ui/dismiss-stack.ts";

import { navigationShortcutOf } from "../canvas-navigation.ts";

export const editableTarget = (target: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" &&
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select") !== null);

export const chromeTarget = (target: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" &&
  target instanceof HTMLElement &&
  target.closest('[role="toolbar"], [role="listbox"], [role="menu"], [role="dialog"]') !== null;

export const shortcutBlocked = (target: EventTarget | null): boolean => {
  if (editableTarget(target)) return true;
  if (dismissStack.blocked()) return true;
  if (
    typeof HTMLElement !== "undefined" &&
    target instanceof HTMLElement &&
    target.closest('iframe, [role="dialog"], [role="alertdialog"], [role="menu"]') !== null
  )
    return true;
  return (
    typeof HTMLIFrameElement !== "undefined" &&
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLIFrameElement
  );
};

export function useCanvasNavigationShortcuts({
  enabled = true,
  stepFrame,
}: {
  enabled?: boolean;
  stepFrame: (delta: number) => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (shortcutBlocked(event.target)) return;
      const intent = navigationShortcutOf(event);
      if (intent === null || intent.kind !== "step") return;
      if (chromeTarget(event.target)) return;
      event.preventDefault();
      stepFrame(intent.delta);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, stepFrame]);
}
