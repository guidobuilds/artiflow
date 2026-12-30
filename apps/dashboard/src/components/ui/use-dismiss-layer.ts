import { createContext, useContext, useEffect, useRef } from "react";

import { DISMISS_LEVEL, dismissStack, type DismissLevel } from "@/components/ui/dismiss-stack.ts";

export const FloatingDismissLevel = createContext<DismissLevel | null>(null);

export const useFloatingDismissLevel = (level: DismissLevel): DismissLevel => useContext(FloatingDismissLevel) ?? level;

let listening = false;

const ensureListener = () => {
  if (listening) return;
  listening = true;
  document.addEventListener("keydown", (event) => dismissStack.handleKey(event), { capture: true });
};

export function useDismissLayer(open: boolean, close: () => void, level: DismissLevel): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  }, [close]);
  useEffect(() => {
    if (!open) return;
    ensureListener();
    return dismissStack.register(level, () => latest.current());
  }, [open, level]);
}

export function useDismissBlock(active: boolean): void {
  const level = useFloatingDismissLevel(DISMISS_LEVEL.dialog);
  useEffect(() => {
    if (!active) return;
    return dismissStack.block(level);
  }, [active, level]);
}

export function DismissBlock(): null {
  useDismissBlock(true);
  return null;
}
