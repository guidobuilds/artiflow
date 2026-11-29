import { useEffect, useRef } from "react";

import { dismissStack, type DismissLevel } from "@/components/ui/dismiss-stack.ts";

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
  useEffect(() => {
    if (!active) return;
    return dismissStack.block();
  }, [active]);
}

export function DismissBlock(): null {
  useDismissBlock(true);
  return null;
}
