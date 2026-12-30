import type { ReactNode } from "react";

import type { InteriorMoveFailure, InteriorMoveRequest } from "@artiflow/domain/interior-move";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { Icon } from "@/components/ui/icon.tsx";

import { InteriorLayers } from "../interior-layers.ts";
import {
  interiorInsertedSelectionOf,
  interiorMoveRefusalOf,
  type InteriorSelection,
  type InteriorView,
} from "../interior-selection.ts";

type LayerRow = { id: string; label: string };

export function LayersPanel({
  layerDrag = false,
  layerRowList,
  looseRowList,
  layerRow,
  artboard = null,
  interiorMoveRefusal,
  interiorLayersShown,
  interiorKey,
  interiorSnapshot,
  interiorSelection,
  interiorView,
  artboardName,
  artboardSelected,
  narrow,
  onSelectArtboard,
  requestInteriorMove,
  setInteriorMoveRefusal,
  setInteriorSelection,
}: {
  layerDrag?: boolean;
  layerRowList: readonly LayerRow[];
  looseRowList: readonly LayerRow[];
  layerRow: (row: LayerRow) => ReactNode;
  artboard?: {
    readonly id: string;
    readonly name: string;
    readonly selected: boolean;
    readonly onSelect: () => void;
  } | null;
  interiorMoveRefusal: string | null;
  interiorLayersShown: boolean;
  interiorKey: string | null;
  interiorSnapshot: InteriorSnapshot | null;
  interiorSelection: InteriorSelection | null;
  interiorView: { readonly current: InteriorView };
  artboardName?: string;
  artboardSelected?: boolean;
  readonly narrow?: boolean;
  onSelectArtboard?: () => void;
  requestInteriorMove: (request: InteriorMoveRequest) => void;
  setInteriorMoveRefusal: (reason: string | null) => void;
  setInteriorSelection: (selection: InteriorSelection | null) => void;
}) {
  const showArtboard = artboard !== null || layerRowList.length > 0;
  return (
    <>
      {!showArtboard ? null : (
        <div role="group" aria-label="Artboard layers" className="canvas-layers-list">
          {artboard === null ? null : (
            <button
              type="button"
              aria-label={`Select ${artboard.name}`}
              aria-pressed={artboard.selected}
              className={`canvas-layer-row${artboard.selected ? " canvas-layer-row-selected" : ""} w-full border-0 bg-transparent text-left`}
              onClick={artboard.onSelect}
            >
              <Icon name="artboard" className="size-3.5 shrink-0" />
              <span>{artboard.name}</span>
            </button>
          )}
          {layerRowList.map(layerRow)}
        </div>
      )}
      {looseRowList.length === 0 ? null : (
        <div role="group" aria-label="Canvas layers" className="canvas-layers-list canvas-layers-loose">
          <p className="canvas-layers-heading">Canvas</p>
          {looseRowList.map(layerRow)}
        </div>
      )}
      {interiorMoveRefusal === null ? null : (
        <p role="status" className="canvas-interior-notice">
          {interiorMoveRefusal}
        </p>
      )}
      {!interiorLayersShown ? null : (
        <InteriorLayers
          key={interiorKey}
          snapshot={interiorSnapshot}
          selectedNodeId={interiorSelection === null ? null : interiorSelection.hit.id}
          artboardName={artboardName}
          artboardSelected={artboardSelected}
          narrow={narrow}
          onSelectArtboard={onSelectArtboard}
          onMoveNode={layerDrag ? requestInteriorMove : undefined}
          onMoveRefusal={(failure: InteriorMoveFailure) => setInteriorMoveRefusal(interiorMoveRefusalOf(failure))}
          onSelectNode={(id) => {
            const selection = interiorInsertedSelectionOf({
              snapshot: interiorSnapshot,
              nodeId: id,
              view: interiorView.current,
            });
            if (selection !== null) setInteriorSelection(selection);
          }}
        />
      )}
    </>
  );
}
