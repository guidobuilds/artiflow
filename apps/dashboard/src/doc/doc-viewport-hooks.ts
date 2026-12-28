import { useEffect, useState } from "react";

const TOUCH_INPUT_QUERY = "(hover: none), (pointer: coarse)";

export const useTouchInput = (): boolean => {
  const [touch, setTouch] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const coarse = typeof window.matchMedia === "function" ? window.matchMedia(TOUCH_INPUT_QUERY).matches : false;
    const points =
      typeof navigator !== "undefined" && typeof navigator.maxTouchPoints === "number"
        ? navigator.maxTouchPoints > 0
        : false;
    return coarse || points;
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(TOUCH_INPUT_QUERY);
    const update = (): void => {
      const points =
        typeof navigator !== "undefined" && typeof navigator.maxTouchPoints === "number"
          ? navigator.maxTouchPoints > 0
          : false;
      setTouch(media.matches || points);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return touch;
};

export const useNarrowViewport = (query = "(max-width: 900px)"): boolean => {
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = (): void => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return narrow;
};
