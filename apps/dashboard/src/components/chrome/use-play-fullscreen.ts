import { useCallback, useEffect, useState } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

const frameRoot = (): HTMLElement | null =>
  typeof document === "undefined" ? null : document.querySelector<HTMLElement>("section[data-artifact-frame]");

const fullscreenElement = (): Element | null =>
  typeof document === "undefined" ? null : (document.fullscreenElement ?? null);

export type PlayFullscreen = {
  readonly full: boolean;
  readonly native: boolean;
  readonly toggle: () => void;
};

export function usePlayFullscreen({ active }: { readonly active: boolean }): PlayFullscreen {
  const [native, setNative] = useState(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setNative(fullscreenElement() !== null && fullscreenElement() === frameRoot());
    document.addEventListener("fullscreenchange", sync);
    sync();
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [active]);
  useEffect(() => {
    if (active) return;
    setFallback(false);
    if (fullscreenElement() !== null && fullscreenElement() === frameRoot()) void document.exitFullscreen();
  }, [active]);
  const toggle = useCallback(() => {
    if (!active) return;
    if (native || fallback) {
      if (fullscreenElement() !== null) {
        void document.exitFullscreen();
        return;
      }
      setFallback(false);
      return;
    }
    const node = frameRoot();
    if (node === null || typeof node.requestFullscreen !== "function") {
      setFallback(true);
      return;
    }
    try {
      void node
        .requestFullscreen()
        .then(() => setNative(true))
        .catch(() => setFallback(true));
    } catch {
      setFallback(true);
    }
  }, [active, fallback, native]);
  const exitFallback = useCallback(() => setFallback(false), []);
  useDismissLayer(active && fallback, exitFallback, DISMISS_LEVEL.fullScreen);
  return { full: active && (native || fallback), native: active && native, toggle };
}
