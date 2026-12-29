import { useEffect, useState } from "react";

export const SELECT_GROUP_HEADING = "px-2 pt-2 pb-1 text-[11.5px] leading-[1.3] font-medium text-fg-muted";

export const selectRowClass = (narrow: boolean): string =>
  narrow
    ? "flex h-11 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[10px] px-3 text-[13px] outline-none select-none"
    : "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[7px] px-2 text-[13px] outline-none select-none";

export const useNarrowSelect = (): boolean => {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 680px)");
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
};
