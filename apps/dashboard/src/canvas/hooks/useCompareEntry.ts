import { useEffect, useRef } from "react";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

import type { CanvasView } from "./useCanvasView.ts";
import type { InteriorSession } from "./useInteriorSession.ts";

export function useCompareEntry({
  comparing,
  setInteraction,
  clearInteriorSelection,
  setSelected,
  setArtboardSelected,
  setInspectorClosedFor,
  forgetInspectorTarget,
  panel,
}: {
  comparing: boolean;
  setInteraction: CanvasView["setInteraction"];
  clearInteriorSelection: InteriorSession["clearInteriorSelection"];
  setSelected: CanvasView["setSelected"];
  setArtboardSelected: CanvasView["setArtboardSelected"];
  setInspectorClosedFor: CanvasView["setInspectorClosedFor"];
  forgetInspectorTarget: () => void;
  panel: ArtifactPanelController;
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
    setInspectorClosedFor(null);
    forgetInspectorTarget();
    if (panel.panel === "inspector") panel.close();
  }, [
    comparing,
    clearInteriorSelection,
    forgetInspectorTarget,
    panel,
    setArtboardSelected,
    setInspectorClosedFor,
    setSelected,
  ]);
}
