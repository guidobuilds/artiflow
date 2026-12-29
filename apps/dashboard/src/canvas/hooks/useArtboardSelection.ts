import { useCallback } from "react";

export type ArtboardSelectionDeps = {
  readonly showFrame: (id: string) => void;
  readonly clearInteriorSelection: () => void;
  readonly stopInteriorText: () => void;
  readonly setArtboardSelected: (id: string) => void;
  readonly setInteraction: (value: null) => void;
};

export const artboardSelectionCommandOf =
  (deps: ArtboardSelectionDeps): ((id: string) => void) =>
  (id) => {
    deps.showFrame(id);
    deps.clearInteriorSelection();
    deps.stopInteriorText();
    deps.setArtboardSelected(id);
    deps.setInteraction(null);
  };

export function useArtboardSelection({
  showFrame,
  clearInteriorSelection,
  stopInteriorText,
  setArtboardSelected,
  setInteraction,
}: ArtboardSelectionDeps): (id: string) => void {
  return useCallback(
    (id: string) => {
      artboardSelectionCommandOf({
        showFrame,
        clearInteriorSelection,
        stopInteriorText,
        setArtboardSelected,
        setInteraction,
      })(id);
    },
    [clearInteriorSelection, setArtboardSelected, setInteraction, showFrame, stopInteriorText],
  );
}
