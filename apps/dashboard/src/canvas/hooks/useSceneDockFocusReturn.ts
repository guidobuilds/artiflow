import { useEffect, useRef } from "react";

export function useSceneDockFocusReturn({
  composing,
  commentsOpen,
}: {
  composing: boolean;
  commentsOpen: boolean;
}): void {
  const hadComposing = useRef(false);
  const pendingTriggerReturn = useRef(false);
  useEffect(() => {
    const had = hadComposing.current;
    hadComposing.current = composing;
    if (!had || composing || typeof document === "undefined") return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const trigger = document.querySelector<HTMLElement>("[data-scene-comment-toggle]");
    if (trigger !== null && trigger.closest("[inert]") === null) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const panel = document.querySelector<HTMLElement>("#document-comments");
    if (panel === null) return;
    if (!panel.hasAttribute("tabindex")) {
      panel.setAttribute("tabindex", "-1");
      panel.setAttribute("data-design-panel-focus", "");
    }
    panel.focus({ preventScroll: true });
    pendingTriggerReturn.current = true;
  }, [composing]);
  useEffect(() => {
    if (!pendingTriggerReturn.current || commentsOpen) return;
    pendingTriggerReturn.current = false;
    if (typeof document === "undefined") return;
    const panel = document.querySelector<HTMLElement>("#document-comments[data-design-panel-focus]");
    if (panel !== null) {
      panel.removeAttribute("data-design-panel-focus");
      panel.removeAttribute("tabindex");
    }
    const trigger = document.querySelector<HTMLElement>("[data-scene-comment-toggle]");
    if (trigger !== null && trigger.closest("[inert]") === null) trigger.focus({ preventScroll: true });
  }, [commentsOpen]);
}
