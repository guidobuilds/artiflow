import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { SceneFrame } from "@artiflow/domain/scene";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

import type { CanvasRoute } from "../../lib/route-search.ts";
import { interactionToggle } from "../artboard-interaction.ts";
import type { ScenePinContextValue } from "../scene-comments.tsx";
import type { CanvasView } from "./useCanvasView.ts";
import type { InteriorSession } from "./useInteriorSession.ts";
import type { useSceneActions } from "./useSceneActions.ts";

export function useInteractionFocus({
  route,
  interaction,
  setInteraction,
  commentDraftOpen,
  sceneComments,
  freezeView,
  clearInteriorSelection,
  interior,
  showFrame,
  setArtboardSelected,
  setInspectorClosedFor,
  panel,
  frames,
  artboardView,
  stage,
}: {
  route: CanvasRoute;
  interaction: CanvasView["interaction"];
  setInteraction: CanvasView["setInteraction"];
  commentDraftOpen: boolean;
  sceneComments: ScenePinContextValue;
  freezeView: () => void;
  clearInteriorSelection: InteriorSession["clearInteriorSelection"];
  interior: InteriorSession;
  showFrame: ReturnType<typeof useSceneActions>["showFrame"];
  setArtboardSelected: CanvasView["setArtboardSelected"];
  setInspectorClosedFor: CanvasView["setInspectorClosedFor"];
  panel: ArtifactPanelController;
  frames: readonly SceneFrame[];
  artboardView: { readonly frameId: string | null; readonly pageId: string | null };
  stage: RefObject<HTMLDivElement | null>;
}) {
  const interactionOpener = useRef<HTMLElement | null>(null);
  const toggleInteraction = (frameId: string) => {
    if (commentDraftOpen) return;
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    if (sceneComments.selecting) sceneComments.setSelecting(false);
    interactionOpener.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    freezeView();
    clearInteriorSelection();
    interior.stopInteriorText();
    showFrame(frameId);
    setArtboardSelected(null);
    setInspectorClosedFor(null);
    if (panel.panel !== null) panel.close();
    const target = frames.find((entry) => entry.id === frameId) ?? null;
    setInteraction((current) => interactionToggle(current, { frameId, pageId: target?.page ?? artboardView.pageId }));
  };
  const closeInteraction = useCallback(() => {
    setInteraction(null);
    const opener = interactionOpener.current;
    interactionOpener.current = null;
    if (typeof document === "undefined") return;
    const fallback = stage.current;
    if (opener !== null && opener.isConnected && opener.closest("[inert]") === null) {
      opener.focus({ preventScroll: true });
      return;
    }
    fallback?.focus({ preventScroll: true });
  }, [stage]);
  useEffect(() => {
    if (route.view === "canvas" || interaction === null) return;
    setInteraction(null);
  }, [interaction, route.view]);
  return { toggleInteraction, closeInteraction };
}
