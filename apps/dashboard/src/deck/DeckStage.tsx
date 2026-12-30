import { useMemo, useRef, type RefObject } from "react";

import { frameNodesOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import { ArtboardCard } from "../canvas/artboard-frame.tsx";
import { FrameScenePins } from "../canvas/scene-frame-pins.tsx";
import { canvasControlsOf } from "../canvas/canvas-access.ts";
import { frameCarriesInlineArtboard } from "../canvas/scene-api.ts";
import type { StageGestures } from "../canvas/hooks/useStageGestures.ts";
import { useNodeRenderers } from "../canvas/stage/useNodeRenderers.tsx";

const quiet = (): void => {};

export function quietGestures(dragged: RefObject<boolean>): StageGestures {
  return {
    tool: "select",
    setTool: quiet,
    dragging: false,
    noteEdit: null,
    beginNoteEdit: quiet,
    endNoteEdit: quiet,
    artboardBox: null,
    strokePreview: null,
    claimPage: quiet,
    marqueeStart: { current: null },
    marqueeDragged: dragged,
    nodeDragged: dragged,
    layerDragged: dragged,
    startDrag: quiet,
    onPointerMove: quiet,
    endDrag: quiet,
    startLayerDrag: quiet,
    onLayerDragMove: quiet,
    endLayerDrag: quiet,
    cancelLayerDrag: quiet,
    startStageGesture: quiet,
    onStagePointerMove: quiet,
    onStagePointerUp: quiet,
    onStagePointerCancel: quiet,
    clearInteriorHover: quiet,
    startTextEditAt: quiet,
    applyTextFormat: quiet,
    stopTextEdit: quiet,
    startFrameDrag: quiet,
    onFramePointerMove: quiet,
    onFramePointerUp: quiet,
    onFramePointerCancel: quiet,
    claimTool: quiet,
  };
}

export function DeckSlide({
  scene,
  frame,
  designId,
  systemSignature,
  publishedRevision = null,
}: {
  scene: Scene;
  frame: SceneFrame;
  designId: string;
  systemSignature: string;
  publishedRevision?: string | null;
}) {
  const dragged = useRef(false);
  const gestures = useMemo(() => quietGestures(dragged), [dragged]);
  const controls = canvasControlsOf({ access: "view", readOnly: true });
  const { nodeMarkup } = useNodeRenderers({
    scene,
    isSelected: () => false,
    toggle: quiet,
    setSelected: quiet,
    selectedNode: null,
    gestures,
    controls,
  });
  return (
    <div className="deck-slide" style={{ width: frame.w, height: frame.h }} aria-label={frame.name}>
      {frameNodesOf(frame).map((node) => nodeMarkup(node, true))}
      {frameCarriesInlineArtboard(frame) ? (
        <ArtboardCard
          designId={designId}
          frame={frame}
          systemSignature={systemSignature}
          interactive
          textEditing={false}
          published
          publishedRevision={publishedRevision}
        />
      ) : null}
      <FrameScenePins frame={frame} />
    </div>
  );
}
