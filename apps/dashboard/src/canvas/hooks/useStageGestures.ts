import type { InteriorSession } from "./useInteriorSession.ts";
import type { PanDrag, Point } from "./useViewport.ts";
import { useLayerDrag } from "./useLayerDrag.ts";
import {
  type SceneCanvasNode,
  type SurfaceLayout,
  type SurfacePlacement,
  canonicalScene,
  type Scene,
  type SceneFrame,
  type SceneNode,
} from "@artiflow/domain/scene";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { selectionLeavesInteraction, type ArtboardInteraction } from "../artboard-interaction.ts";
import {
  DRAG_THRESHOLD,
  MARQUEE_THRESHOLD,
  type Drag,
  type FrameDrag,
  type Mode,
  type SelectionBox,
} from "../stage/canvas-model.ts";
import { useInteriorPointer } from "./useInteriorPointer.ts";
import {
  insideBounds,
  moveFrame,
  moveNode,
  moveNodes,
  resizeNode,
  selectNodesInRect,
  selectionBounds,
  type SceneRect,
} from "../scene-api.ts";
import { SceneAutosave } from "../scene-autosave.ts";

export function useStageGestures({
  stage,
  scale,
  placementOf,
  view,
  layout,
  visibleNotes,
  frame,
  readOnly,
  endTextEdit,
  isSelected,
  selected,
  setSelected,
  session,
  scene,
  update,
  commitEdit,
  spaceHeld,
  startPan,
  panDrag,
  onPanMove,
  endPan,
  setMarquee,
  setArtboardSelected,
  interaction,
  setInteraction,
  showFrame,
  freezeView,
  interior,
}: {
  stage: React.RefObject<HTMLDivElement | null>;
  scale: number;
  placementOf: (id: string) => SurfacePlacement;
  view: { x: number; y: number };
  layout: SurfaceLayout;
  visibleNotes: SceneCanvasNode[];
  frame: SceneFrame | null;
  readOnly: boolean;
  endTextEdit: () => void;
  isSelected: (id: string) => boolean;
  selected: string[];
  setSelected: React.Dispatch<React.SetStateAction<string[]>>;
  session: React.RefObject<SceneAutosave | null>;
  scene: Scene;
  update: (next: Scene) => void;
  commitEdit: (before: Scene) => void;
  spaceHeld: React.RefObject<boolean>;
  startPan: (event: ReactPointerEvent<HTMLDivElement>) => void;
  panDrag: React.RefObject<PanDrag | null>;
  onPanMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  endPan: (event: ReactPointerEvent<HTMLDivElement>) => void;
  setMarquee: React.Dispatch<React.SetStateAction<SelectionBox | null>>;
  setArtboardSelected: React.Dispatch<React.SetStateAction<string | null>>;
  interaction: ArtboardInteraction | null;
  setInteraction: React.Dispatch<React.SetStateAction<ArtboardInteraction | null>>;
  showFrame: (id: string) => void;
  freezeView: () => void;
  interior: InteriorSession;
}) {
  const { clearInteriorSelection } = interior;
  const drag = useRef<Drag | null>(null);
  const frameDrag = useRef<FrameDrag | null>(null);
  const frameDragged = useRef(false);
  const marqueeStart = useRef<{ clientX: number; clientY: number } | null>(null);
  const marqueeDragged = useRef(false);
  const nodeDragged = useRef(false);
  const framePoint = (clientX: number, clientY: number, frameId: string): Point => {
    const bounds = stage.current?.getBoundingClientRect();
    const unit = scale === 0 ? 1 : scale;
    const at = placementOf(frameId);
    return {
      x: (clientX - (bounds?.left ?? 0) - view.x) / unit - at.x,
      y: (clientY - (bounds?.top ?? 0) - view.y) / unit - at.y,
    };
  };
  const marqueeSelection = (rect: SceneRect): string[] => {
    const offset = layout.origin;
    const loose = selectNodesInRect(visibleNotes, {
      x: rect.x + offset.x,
      y: rect.y + offset.y,
      w: rect.w,
      h: rect.h,
    });
    if (frame === null) return loose;
    const at = placementOf(frame.id);
    const inside = selectNodesInRect(frame, { x: rect.x - at.x, y: rect.y - at.y, w: rect.w, h: rect.h });
    return [...inside, ...loose];
  };
  const startDrag = (event: ReactPointerEvent<HTMLElement>, node: SceneNode, mode: Mode) => {
    if (readOnly || event.button !== 0) return;
    event.stopPropagation();
    nodeDragged.current = false;
    endTextEdit();
    if (event.shiftKey) {
      event.preventDefault();
      return;
    }
    const group = mode === "move" && isSelected(node.id) && selected.length > 1;
    if (!group) setSelected([node.id]);
    drag.current = {
      nodeId: node.id,
      ids: group ? selected : [node.id],
      mode: group ? "group" : mode,
      startX: event.clientX,
      startY: event.clientY,
      snapshot: session.current?.state.scene ?? scene,
      origin: { x: node.x, y: node.y, w: node.w, h: node.h },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current === null) return;
    const unit = scale === 0 ? 1 : scale;
    const dx = (event.clientX - current.startX) / unit;
    const dy = (event.clientY - current.startY) / unit;
    nodeDragged.current = nodeDragged.current || Math.abs(dx) >= DRAG_THRESHOLD || Math.abs(dy) >= DRAG_THRESHOLD;
    if (current.mode === "group") {
      if (!nodeDragged.current) return;
      update(moveNodes(current.snapshot, current.ids, dx, dy));
      return;
    }
    const next =
      current.mode === "move"
        ? moveNode(current.snapshot, current.nodeId, dx, dy)
        : resizeNode(
            current.snapshot,
            current.nodeId,
            current.mode === "height" ? current.origin.w : current.origin.w + dx,
            current.mode === "width" ? current.origin.h : current.origin.h + dy,
          );
    update(next);
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current === null) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!nodeDragged.current) return;
    if (canonicalScene(current.snapshot) === canonicalScene(session.current?.state.scene ?? scene)) return;
    commitEdit(current.snapshot);
  };
  const { layerDragged, startLayerDrag, onLayerDragMove, endLayerDrag, cancelLayerDrag } = useLayerDrag({
    readOnly,
    scene,
    visibleNotes,
    session,
    commitEdit,
    update,
  });
  const startStageGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || (event.button === 0 && spaceHeld.current)) {
      event.preventDefault();
      startPan(event);
      return;
    }
    if (!readOnly && frame !== null && startGroupDrag(event, frame)) {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    startMarquee(event);
  };
  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== null) {
      onPointerMove(event);
      return;
    }
    if (panDrag.current !== null) {
      onPanMove(event);
      return;
    }
    onMarqueeMove(event);
  };
  const onStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== null) {
      endDrag(event);
      return;
    }
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    endMarquee(event);
  };
  const onStagePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== null) {
      drag.current = null;
      nodeDragged.current = false;
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    cancelMarquee(event);
  };
  const startMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    marqueeStart.current = { clientX: event.clientX, clientY: event.clientY };
    marqueeDragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onMarqueeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = marqueeStart.current;
    if (start === null) return;
    const w = Math.abs(event.clientX - start.clientX);
    const h = Math.abs(event.clientY - start.clientY);
    if (!marqueeDragged.current && w < MARQUEE_THRESHOLD && h < MARQUEE_THRESHOLD) return;
    marqueeDragged.current = true;
    const bounds = stage.current?.getBoundingClientRect();
    setMarquee({
      x: Math.min(start.clientX, event.clientX) - (bounds?.left ?? 0),
      y: Math.min(start.clientY, event.clientY) - (bounds?.top ?? 0),
      w,
      h,
    });
  };
  const endMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    endTextEdit();
    const start = marqueeStart.current;
    const dragged = marqueeDragged.current;
    marqueeStart.current = null;
    marqueeDragged.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    setMarquee(null);
    if (start === null) return;
    if (!dragged) {
      setSelected([]);
      setArtboardSelected(null);
      clearInteriorSelection();
      return;
    }
    const unit = scale === 0 ? 1 : scale;
    const bounds = stage.current?.getBoundingClientRect();
    setSelected(
      marqueeSelection({
        x: (Math.min(start.clientX, event.clientX) - (bounds?.left ?? 0) - view.x) / unit,
        y: (Math.min(start.clientY, event.clientY) - (bounds?.top ?? 0) - view.y) / unit,
        w: Math.abs(event.clientX - start.clientX) / unit,
        h: Math.abs(event.clientY - start.clientY) / unit,
      }),
    );
  };
  const cancelMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    marqueeStart.current = null;
    marqueeDragged.current = false;
    setMarquee(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const startGroupDrag = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame): boolean => {
    if (entry.id !== frame?.id || selected.length < 2) return false;
    const bounds = selectionBounds(entry, selected);
    const point = framePoint(event.clientX, event.clientY, entry.id);
    if (bounds === null || !insideBounds(bounds, point)) return false;
    endTextEdit();
    nodeDragged.current = false;
    drag.current = {
      nodeId: selected[0] ?? "",
      ids: selected,
      mode: "group",
      startX: event.clientX,
      startY: event.clientY,
      snapshot: session.current?.state.scene ?? scene,
      origin: bounds,
    };
    return true;
  };
  const {
    clearInteriorHover,
    hoverInterior,
    startInteriorPress,
    selectInteriorAtPress,
    startTextEditAt,
    applyTextFormat,
    stopTextEdit,
    startInteriorElementDrag,
    moveInteriorElement,
    endInteriorElementDrag,
  } = useInteriorPointer({
    drag,
    frameDrag,
    panDrag,
    spaceHeld,
    frameDragged,
    nodeDragged,
    readOnly,
    scale,
    interior,
  });
  const startFrameDrag = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame) => {
    if (readOnly || event.button !== 0 || spaceHeld.current) return;
    event.stopPropagation();
    startInteriorPress(event, entry);
    if (startInteriorElementDrag(event, entry)) return;
    if (selectionLeavesInteraction(interaction, entry.id)) setInteraction(null);
    frameDragged.current = false;
    if (startGroupDrag(event, entry)) {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    showFrame(entry.id);
    setArtboardSelected(entry.id);
    frameDrag.current = {
      frameId: entry.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      unit: scale === 0 ? 1 : scale,
      snapshot: session.current?.state.scene ?? scene,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onFrameDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = frameDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    const dx = (event.clientX - pending.startX) / pending.unit;
    const dy = (event.clientY - pending.startY) / pending.unit;
    if (!frameDragged.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      frameDragged.current = true;
      freezeView();
    }
    update(moveFrame(pending.snapshot, layout.placements, pending.frameId, dx, dy));
  };
  const endFrameDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = frameDrag.current;
    if (pending === null) return;
    frameDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!frameDragged.current) return;
    if (canonicalScene(pending.snapshot) === canonicalScene(session.current?.state.scene ?? scene)) return;
    commitEdit(pending.snapshot);
  };
  const cancelFrameDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    frameDrag.current = null;
    frameDragged.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onFramePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (moveInteriorElement(event)) return;
    hoverInterior(event);
    if (drag.current !== null) {
      onPointerMove(event);
      return;
    }
    onFrameDragMove(event);
  };
  const onFramePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (endInteriorElementDrag(event)) return;
    if (drag.current !== null) {
      endDrag(event);
      return;
    }
    endFrameDrag(event);
    selectInteriorAtPress();
  };
  const onFramePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current !== null) {
      drag.current = null;
      nodeDragged.current = false;
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    cancelFrameDrag(event);
  };

  return {
    marqueeStart,
    marqueeDragged,
    nodeDragged,
    layerDragged,
    startDrag,
    onPointerMove,
    endDrag,
    startLayerDrag,
    onLayerDragMove,
    endLayerDrag,
    cancelLayerDrag,
    startStageGesture,
    onStagePointerMove,
    onStagePointerUp,
    onStagePointerCancel,
    clearInteriorHover,
    startTextEditAt,
    applyTextFormat,
    stopTextEdit,
    startFrameDrag,
    onFramePointerMove,
    onFramePointerUp,
    onFramePointerCancel,
  };
}

export type StageGestures = ReturnType<typeof useStageGestures>;
