import { useEffect, useState } from "react";

import { keyboardInsetOf } from "./artifact-panel.tsx";

export function useKeyboardInset(active = true): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    if (!active) {
      setInset(0);
      return;
    }
    const viewport = window.visualViewport;
    if (viewport === null || viewport === undefined) return;
    const update = () => {
      const covered = keyboardInsetOf(window.innerHeight, viewport.height, viewport.offsetTop, viewport.scale);
      setInset(covered > 80 ? covered : 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return active ? inset : 0;
}
