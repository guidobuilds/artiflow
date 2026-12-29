import { useEffect } from "react";

import { dismissStack } from "@/components/ui/dismiss-stack.ts";

import { navigationShortcutOf } from "../canvas-navigation.ts";
import { canvasPlayKeyActionOf } from "../canvas-tools.ts";

export const editableTarget = (target: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" &&
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [role="combobox"]') !== null);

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

export const canvasFocused = (target: EventTarget | null): boolean => {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return true;
  if (target === document.body || target.closest(".canvas-stage") !== null) return true;
  if (target.closest("[data-artifact-bar], [data-artifact-floating-panel], aside") !== null) return false;
  return target.closest("[data-artifact-frame]") !== null;
};

export function useCanvasPlayShortcuts({
  enabled,
  previous,
  next,
  full,
  comment,
  onStep,
  onFullToggle,
  onComment,
}: {
  enabled: boolean;
  previous: boolean;
  next: boolean;
  full: boolean;
  comment: boolean;
  onStep: (delta: -1 | 1) => void;
  onFullToggle: () => void;
  onComment: () => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (shortcutBlocked(event.target)) return;
      const action = canvasPlayKeyActionOf(event, { previous, next, full, comment });
      if (action === null) return;
      if (action.kind === "step" && chromeTarget(event.target)) return;
      event.preventDefault();
      if (action.kind === "step") onStep(action.delta);
      else if (action.kind === "full") onFullToggle();
      else onComment();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [comment, enabled, full, next, onComment, onFullToggle, onStep, previous]);
}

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
