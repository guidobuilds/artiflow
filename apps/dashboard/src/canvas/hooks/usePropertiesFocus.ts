import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

const activeElement = (): HTMLElement | null => {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
};

const unusable = (element: HTMLElement): boolean =>
  !element.isConnected || (element as HTMLElement & { disabled?: boolean }).disabled === true;

export function usePropertiesFocus({
  contentKey,
  targetGone,
  panelRef,
  toggleRef,
  stage,
  close,
}: {
  contentKey: string;
  targetGone: boolean;
  panelRef: RefObject<HTMLElement | null>;
  toggleRef: RefObject<HTMLButtonElement | null>;
  stage: RefObject<HTMLDivElement | null>;
  close: () => void;
}) {
  const before = activeElement();
  const beforeInside = before !== null && panelRef.current?.contains(before) === true;
  const shownKey = useRef(contentKey);
  const focusCanvas = useCallback(() => stage.current?.focus({ preventScroll: true }), [stage]);
  useLayoutEffect(() => {
    if (shownKey.current === contentKey) return;
    shownKey.current = contentKey;
    if (before === null || !unusable(before)) return;
    const next = activeElement();
    if (next !== null && !unusable(next)) return;
    if (beforeInside && !targetGone && panelRef.current !== null) panelRef.current.focus({ preventScroll: true });
    else focusCanvas();
  });
  const closeProperties = useCallback(() => {
    const active = activeElement();
    const inside = active !== null && panelRef.current?.contains(active) === true;
    close();
    if (!inside) return;
    const toggle = toggleRef.current;
    if (toggle !== null && toggle.isConnected && toggle.closest("[inert]") === null) {
      toggle.focus({ preventScroll: true });
      return;
    }
    focusCanvas();
  }, [close, focusCanvas, panelRef, toggleRef]);
  return { closeProperties, focusCanvas };
}
