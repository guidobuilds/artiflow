import { useEffect, useRef } from "react";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

import type { CanvasView } from "./useCanvasView.ts";
import type { StageGestures } from "./useStageGestures.ts";

export function usePickingEntry({
  picking,
  interaction,
  setInteraction,
  tool,
  setTool,
  panel,
}: {
  picking: boolean;
  interaction: CanvasView["interaction"];
  setInteraction: CanvasView["setInteraction"];
  tool: StageGestures["tool"];
  setTool: StageGestures["setTool"];
  panel: ArtifactPanelController;
}): void {
  const wasPicking = useRef(false);
  useEffect(() => {
    const started = picking && !wasPicking.current;
    wasPicking.current = picking;
    if (!started) return;
    if (interaction !== null) setInteraction(null);
    if (tool !== "select") setTool("select");
    if (panel.panel !== null && panel.panel !== "inspector") panel.close();
  }, [picking]);
}
