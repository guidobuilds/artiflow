import { useEffect, useState } from "react";

import { keyboardInsetOf } from "./artifact-panel.tsx";

export type KeyboardViewport = { inset: number; height: number };

export function useKeyboardViewport(active = true): KeyboardViewport {
  const [viewportState, setViewportState] = useState<KeyboardViewport>({ inset: 0, height: 0 });
  useEffect(() => {
    if (!active) {
      setViewportState({ inset: 0, height: 0 });
      return;
    }
    const viewport = window.visualViewport;
    if (viewport === null || viewport === undefined) return;
    const update = () => {
      const covered = keyboardInsetOf(window.innerHeight, viewport.height, viewport.offsetTop, viewport.scale);
      const inset = covered > 80 ? covered : 0;
      const height = inset > 0 ? viewport.height : 0;
      setViewportState((current) =>
        current.inset === inset && current.height === height ? current : { inset, height },
      );
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return active ? viewportState : { inset: 0, height: 0 };
}

export function useKeyboardInset(active = true): number {
  return useKeyboardViewport(active).inset;
}
