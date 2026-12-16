import { useEffect, type Dispatch, type SetStateAction } from "react";

import { navigationShortcutOf } from "../canvas-navigation.ts";
import type { CanvasUtility } from "../chrome/UtilityDock.tsx";

export const editableTarget = (target: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" &&
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select") !== null);

export function useCanvasNavigationShortcuts({
  enabled = true,
  stepFrame,
  setUtility,
}: {
  enabled?: boolean;
  stepFrame: (delta: number) => void;
  setUtility: Dispatch<SetStateAction<CanvasUtility | null>>;
}) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (editableTarget(event.target)) return;
      const intent = navigationShortcutOf(event);
      if (intent === null || intent.kind === "zoom") return;
      event.preventDefault();
      if (intent.kind === "help") setUtility((open) => (open === "shortcuts" ? null : "shortcuts"));
      else stepFrame(intent.delta);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, stepFrame, setUtility]);
}
