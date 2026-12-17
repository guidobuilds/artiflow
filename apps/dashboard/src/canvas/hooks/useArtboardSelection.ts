import { useCallback } from "react";

import type { Scene } from "@artiflow/domain/scene";

import { frameCarriesInlineArtboard } from "../scene-api.ts";

export type ArtboardSelectionDeps = {
  readonly scene: Scene;
  readonly showFrame: (id: string) => void;
  readonly clearInteriorSelection: () => void;
  readonly stopInteriorText: () => void;
  readonly setArtboardSelected: (id: string) => void;
  readonly setInspectorClosedFor: (value: null) => void;
  readonly setInteraction: (value: null) => void;
  readonly freezeView: () => void;
  readonly openInspector: () => void;
};

export const artboardSelectionCommandOf =
  (deps: ArtboardSelectionDeps): ((id: string) => void) =>
  (id) => {
    const target = deps.scene.frames.find((entry) => entry.id === id) ?? null;
    deps.showFrame(id);
    deps.clearInteriorSelection();
    deps.stopInteriorText();
    deps.setArtboardSelected(id);
    deps.setInspectorClosedFor(null);
    deps.setInteraction(null);
    deps.freezeView();
    if (target !== null && frameCarriesInlineArtboard(target)) deps.openInspector();
  };

export function useArtboardSelection(deps: ArtboardSelectionDeps): (id: string) => void {
  const {
    scene,
    showFrame,
    clearInteriorSelection,
    stopInteriorText,
    setArtboardSelected,
    setInspectorClosedFor,
    setInteraction,
    freezeView,
    openInspector,
  } = deps;
  return useCallback(
    (id: string) => {
      artboardSelectionCommandOf({
        scene,
        showFrame,
        clearInteriorSelection,
        stopInteriorText,
        setArtboardSelected,
        setInspectorClosedFor,
        setInteraction,
        freezeView,
        openInspector,
      })(id);
    },
    [
      clearInteriorSelection,
      freezeView,
      openInspector,
      scene,
      setArtboardSelected,
      setInspectorClosedFor,
      setInteraction,
      showFrame,
      stopInteriorText,
    ],
  );
}
