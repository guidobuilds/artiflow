import { useEffect, useState } from "react";

export const usePointerHold = (): boolean => {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const start = (event: PointerEvent) => {
      if (event.button === 0 || event.button === 1) setHeld(true);
    };
    const stop = () => setHeld(false);
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
      window.removeEventListener("blur", stop);
    };
  }, []);
  return held;
};
