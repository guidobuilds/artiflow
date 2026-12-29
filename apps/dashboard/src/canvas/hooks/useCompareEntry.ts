import { useEffect, useRef } from "react";

import type { CanvasView } from "./useCanvasView.ts";
import type { InteriorSession } from "./useInteriorSession.ts";

export function useCompareEntry({
  comparing,
  setInteraction,
  clearInteriorSelection,
  setSelected,
  setArtboardSelected,
}: {
  comparing: boolean;
  setInteraction: CanvasView["setInteraction"];
  clearInteriorSelection: InteriorSession["clearInteriorSelection"];
  setSelected: CanvasView["setSelected"];
  setArtboardSelected: CanvasView["setArtboardSelected"];
}): void {
  const wasComparing = useRef(false);
  useEffect(() => {
    if (!comparing) {
      wasComparing.current = false;
      return;
    }
    if (wasComparing.current) return;
    wasComparing.current = true;
    setInteraction(null);
    clearInteriorSelection();
    setSelected([]);
    setArtboardSelected(null);
  }, [comparing, clearInteriorSelection, setArtboardSelected, setInteraction, setSelected]);
}
