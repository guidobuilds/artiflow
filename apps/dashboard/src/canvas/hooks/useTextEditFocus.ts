import { useEffect, useLayoutEffect, useRef } from "react";

import type { InteriorTextEdit } from "../interior-selection.ts";

const inTextBar = (element: Element | null): boolean =>
  element instanceof HTMLElement && element.closest("[data-text-bar]") !== null;

const frameIdOf = (element: Element | null): string | null => {
  if (!(element instanceof HTMLIFrameElement) || !element.classList.contains("canvas-artboard-preview")) return null;
  return element.closest("[data-frame-id]")?.getAttribute("data-frame-id") ?? null;
};

export function useTextEditFocus({
  text,
  focus,
}: {
  readonly text: InteriorTextEdit | null;
  readonly focus: () => void;
}) {
  const previous = useRef<InteriorTextEdit | null>(text);
  const lastBar = useRef(false);
  const lastFrame = useRef<string | null>(null);

  useEffect(() => {
    const remember = () => {
      const active = document.activeElement;
      lastBar.current = inTextBar(active);
      lastFrame.current = frameIdOf(active);
    };
    document.addEventListener("focusin", remember, true);
    return () => document.removeEventListener("focusin", remember, true);
  }, []);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = text;
    if (before === null || text !== null) return;
    const active = document.activeElement;
    const fellToBody = active === null || active === document.body;
    const stillBar = inTextBar(active) || (fellToBody && lastBar.current);
    const stillFrame = frameIdOf(active) === before.frameId || (fellToBody && lastFrame.current === before.frameId);
    if (!stillBar && !stillFrame) return;
    focus();
  }, [focus, text]);
}
