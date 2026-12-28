import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

import type { CanvasRoute } from "../../lib/route-search.ts";
import type { CanvasView } from "./useCanvasView.ts";

export function useInspectorFocus({
  route,
  comparing,
  interaction,
  inspectorTarget,
  inspectorShown,
  inspectorClosedFor,
  setInspectorClosedFor,
  panel,
  freezeView,
  stage,
  selectArtboard,
}: {
  route: CanvasRoute;
  comparing: boolean;
  interaction: CanvasView["interaction"];
  inspectorTarget: string | null;
  inspectorShown: boolean;
  inspectorClosedFor: string | null;
  setInspectorClosedFor: CanvasView["setInspectorClosedFor"];
  panel: ArtifactPanelController;
  freezeView: () => void;
  stage: RefObject<HTMLDivElement | null>;
  selectArtboard: (id: string) => void;
}) {
  const previousInspectorTarget = useRef<string | null>(null);
  const inspectorOpener = useRef<HTMLElement | null>(null);
  const freezeViewRef = useRef(freezeView);
  freezeViewRef.current = freezeView;
  const inspectorOpen = panel.panel === "inspector" && inspectorShown;
  const inspectorWasOpen = useRef(false);
  useEffect(() => {
    if (inspectorOpen && !inspectorWasOpen.current && typeof document !== "undefined") {
      const active = document.activeElement;
      inspectorOpener.current =
        active instanceof HTMLElement && active !== document.body && active.closest("#canvas-inspector") === null
          ? active
          : null;
    }
    inspectorWasOpen.current = inspectorOpen;
  }, [inspectorOpen]);
  useEffect(() => {
    if (comparing || route.view === "play" || interaction !== null) return;
    const previous = previousInspectorTarget.current;
    previousInspectorTarget.current = inspectorTarget;
    if (inspectorTarget === null) {
      if (panel.panel === "inspector") {
        freezeViewRef.current();
        panel.close();
      }
      return;
    }
    if (previous === inspectorTarget) return;
    if (inspectorTarget !== inspectorClosedFor) {
      freezeViewRef.current();
      setInspectorClosedFor(null);
      panel.open("inspector");
    }
  }, [comparing, inspectorClosedFor, inspectorTarget, interaction, panel, route.view]);
  const closeInspector = () => {
    const active = typeof document === "undefined" ? null : document.activeElement;
    const inspectorPanel =
      typeof document === "undefined" ? null : document.querySelector<HTMLElement>("#canvas-inspector");
    const inside =
      inspectorPanel !== null && active !== null && active instanceof Node && inspectorPanel.contains(active);
    const unowned = active === null || active === document.body;
    const restore = inside || unowned;
    const opener = inspectorOpener.current;
    inspectorOpener.current = null;
    freezeView();
    setInspectorClosedFor(inspectorTarget);
    if (panel.panel === "inspector") panel.close();
    if (!restore) return;
    if (opener !== null && opener.isConnected && opener.closest("[inert]") === null) {
      opener.focus({ preventScroll: true });
      return;
    }
    stage.current?.focus({ preventScroll: true });
  };
  const selectArtboardFromHeader = useCallback(
    (id: string) => {
      if (typeof document !== "undefined") {
        const active = document.activeElement;
        inspectorOpener.current =
          active instanceof HTMLElement && active !== document.body && active.closest("#canvas-inspector") === null
            ? active
            : null;
      }
      selectArtboard(id);
    },
    [selectArtboard],
  );
  const forgetInspectorTarget = useCallback(() => {
    previousInspectorTarget.current = null;
  }, []);
  return { forgetInspectorTarget, closeInspector, selectArtboardFromHeader };
}
