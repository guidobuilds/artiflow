import type { ReactNode } from "react";

import type { InteriorMoveFailure, InteriorMoveRequest } from "@artiflow/domain/interior-move";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import { InteriorLayers } from "../interior-layers.ts";
import type { CanvasControls } from "../canvas-access.ts";
import {
  interiorInsertedSelectionOf,
  interiorMoveRefusalOf,
  type InteriorSelection,
  type InteriorView,
} from "../interior-selection.ts";

type LayerRow = { id: string; label: string };

export function LayersPanel({
  controls,
  layerRowList,
  looseRowList,
  layerRow,
  interiorMoveRefusal,
  interiorLayersShown,
  interiorKey,
  interiorSnapshot,
  interiorSelection,
  interiorView,
  requestInteriorMove,
  setInteriorMoveRefusal,
  setInteriorSelection,
}: {
  controls: CanvasControls;
  layerRowList: readonly LayerRow[];
  looseRowList: readonly LayerRow[];
  layerRow: (row: LayerRow) => ReactNode;
  interiorMoveRefusal: string | null;
  interiorLayersShown: boolean;
  interiorKey: string | null;
  interiorSnapshot: InteriorSnapshot | null;
  interiorSelection: InteriorSelection | null;
  interiorView: { readonly current: InteriorView };
  requestInteriorMove: (request: InteriorMoveRequest) => void;
  setInteriorMoveRefusal: (reason: string | null) => void;
  setInteriorSelection: (selection: InteriorSelection | null) => void;
}) {
  return (
    <>
      {layerRowList.length === 0 ? null : (
        <div role="group" aria-label="Artboard layers" className="canvas-layers-list">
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
          onMoveNode={controls.layerReorder ? requestInteriorMove : undefined}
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
