import type { InteriorSession } from "./useInteriorSession.ts";
import type { PanDrag, Point } from "./useViewport.ts";
import { useLayerDrag } from "./useLayerDrag.ts";
import {
  type SceneCanvasNode,
  type SurfaceLayout,
  type SurfacePlacement,
  type Scene,
  type SceneFrame,
  type SceneNode,
} from "@artiflow/domain/scene";
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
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
  frameIsLocked,
  insideBounds,
  locateNode,
  lockedArtboardHolds,
  moveFrame,
  moveNode,
  moveNodes,
  resizeNode,
  selectNodesInRect,
  selectionBounds,
  addArtboardFrame,
  nextArtboardName,
  noteNode,
  type SceneRect,
} from "../scene-api.ts";
import { SceneAutosave } from "../scene-autosave.ts";
import { SceneGesture, type GesturePaint } from "../scene-gesture.ts";
import {
  STROKE_COLOR,
  STROKE_MAX_POINTS,
  STROKE_MIN_LENGTH,
  STROKE_TOLERANCE,
  STROKE_WIDTH,
  addCanvasNode,
  simplifyStroke,
  strokeLength,
  strokeNode,
  type StrokePoint,
} from "../pencil.ts";
import {
  ARTBOARD_CLICK_SLOP,
  ARTBOARD_DEFAULT_SIZE,
  IDLE_TOOL_HANDLERS,
  screenToScene,
  toolHandlersOf,
  type CanvasTool,
  type CanvasToolHandlers,
  type SurfaceFrame,
} from "../canvas-tools.ts";

type StagePointerEvent = ReactPointerEvent<HTMLDivElement>;

type GestureTargets = {
  readonly restore: () => void;
  readonly restoreOffsets: () => void;
};

const attributeValue = (id: string): string => id.replace(/["\\]/g, "\\$&");

const targetsOf = (elements: HTMLElement[]): GestureTargets => {
  const saved = elements.map((element) => ({
    element,
    transform: element.style.transform,
    width: element.style.width,
    height: element.style.height,
  }));
  return {
    restore: () => {
      for (const entry of saved) {
        entry.element.style.transform = entry.transform;
        entry.element.style.width = entry.width;
        entry.element.style.height = entry.height;
      }
    },
    restoreOffsets: () => {
      for (const entry of saved) entry.element.style.transform = entry.transform;
    },
  };
};

const paintTargets =
  (targets: HTMLElement[]) =>
  (frame: GesturePaint): void => {
    for (const element of targets) {
      if (frame.size === null) {
        element.style.transform = `translate(${frame.offset.x}px, ${frame.offset.y}px)`;
        continue;
      }
      element.style.width = `${frame.size.w}px`;
      element.style.height = `${frame.size.h}px`;
    }
  };

export function useStageGestures({
  stage,
  scale,
  placementOf,
  view,
  layout,
  visibleNotes,
  frame,
  readOnly,
  allowEdits = true,
  sceneWrites = true,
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
  artboardSelected = null,
  selectArtboard,
  interaction,
  setInteraction,
  showFrame,
  freezeView,
  interior,
  onLockedAttempt,
}: {
  stage: React.RefObject<HTMLDivElement | null>;
  scale: number;
  placementOf: (id: string) => SurfacePlacement;
  view: { x: number; y: number };
  layout: SurfaceLayout;
  visibleNotes: SceneCanvasNode[];
  frame: SceneFrame | null;
  readOnly: boolean;
  allowEdits?: boolean;
  sceneWrites?: boolean;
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
  artboardSelected?: string | null;
  selectArtboard: (id: string) => void;
  interaction: ArtboardInteraction | null;
  setInteraction: React.Dispatch<React.SetStateAction<ArtboardInteraction | null>>;
  showFrame: (id: string) => void;
  freezeView: () => void;
  interior: InteriorSession;
  onLockedAttempt?: () => void;
}) {
  const { clearInteriorSelection } = interior;
  const currentScene = (): Scene => session.current?.state.scene ?? scene;
  const lockedFrameOf = (frameId: string): boolean =>
    frameIsLocked(currentScene().frames.find((entry) => entry.id === frameId) ?? null);
  const drag = useRef<Drag | null>(null);
  const frameDrag = useRef<FrameDrag | null>(null);
  const frameDragged = useRef(false);
  const marqueeStart = useRef<{ clientX: number; clientY: number } | null>(null);
  const marqueeDragged = useRef(false);
  const nodeDragged = useRef(false);
  const [tool, setTool] = useState<CanvasTool>("select");
  const [dragging, setDragging] = useState(false);
  const [noteEdit, setNoteEdit] = useState<string | null>(null);
  const beginNoteEdit = useCallback((id: string) => setNoteEdit(id), []);
  const endNoteEdit = useCallback(() => setNoteEdit(null), []);
  const [artboardBox, setArtboardBox] = useState<SelectionBox | null>(null);
  const artboardDrag = useRef<{ pointerId: number; clientX: number; clientY: number } | null>(null);
  const activePage = useRef<string | null>(null);
  const claimPage = useCallback((pageId: string | null) => {
    activePage.current = pageId;
  }, []);
  const activeGesture = useRef<{ gesture: SceneGesture; targets: GestureTargets } | null>(null);
  const elementsOf = (ids: string[], attribute: "data-node-id" | "data-frame-id"): HTMLElement[] => {
    const root = stage.current;
    if (root === null) return [];
    const found: HTMLElement[] = [];
    for (const id of ids) {
      const element = root.querySelector<HTMLElement>(`[${attribute}="${attributeValue(id)}"]`);
      if (element !== null) found.push(element);
    }
    return found;
  };
  const openGesture = (before: Scene, ids: string[], attribute: "data-node-id" | "data-frame-id"): void => {
    const targets = targetsOf(elementsOf(ids, attribute));
    activeGesture.current = {
      targets,
      gesture: new SceneGesture({
        scene: before,
        writer: {
          hold: () => session.current?.hold(),
          release: () => session.current?.release(),
          change: (next) => update(next),
        },
        paint: paintTargets(elementsOf(ids, attribute)),
      }),
    };
  };
  const gestureOf = (): SceneGesture | null => activeGesture.current?.gesture ?? null;
  const settleGesture = (): void => {
    setDragging(false);
    const active = activeGesture.current;
    activeGesture.current = null;
    if (active === null) return;
    const outcome = active.gesture.settle();
    if (outcome.changed) commitEdit(outcome.before);
    active.targets.restoreOffsets();
  };
  const cancelGesture = (): void => {
    setDragging(false);
    const active = activeGesture.current;
    activeGesture.current = null;
    if (active === null) return;
    active.gesture.cancel();
    active.targets.restore();
  };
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
    if (noteEdit === node.id) {
      event.stopPropagation();
      return;
    }
    if (readOnly || !allowEdits) {
      if (event.button === 1 || (event.button === 0 && spaceHeld.current)) return;
      if (event.button !== 0) return;
      event.stopPropagation();
      nodeDragged.current = false;
      frameDragged.current = false;
      if (event.shiftKey) {
        event.preventDefault();
        return;
      }
      setSelected([node.id]);
      return;
    }
    if (event.button !== 0) return;
    event.stopPropagation();
    nodeDragged.current = false;
    frameDragged.current = false;
    endTextEdit();
    if (event.shiftKey) {
      event.preventDefault();
      return;
    }
    const group = mode === "move" && isSelected(node.id) && selected.length > 1;
    const base = currentScene();
    const locked = lockedArtboardHolds(base, node.id);
    if (!group || locked) setSelected([node.id]);
    if (!locked && !sceneWrites) return;
    const ids = group ? selected : [node.id];
    const snapshot = base;
    drag.current = {
      nodeId: node.id,
      ids,
      mode: group ? "group" : mode,
      startX: event.clientX,
      startY: event.clientY,
      snapshot,
      origin: { x: node.x, y: node.y, w: node.w, h: node.h },
      ...(locked ? { locked: true } : {}),
    };
    if (!locked) openGesture(snapshot, ids, "data-node-id");
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current === null) return;
    const gesture = gestureOf();
    if (gesture === null && current.locked !== true) return;
    const unit = scale === 0 ? 1 : scale;
    const dx = (event.clientX - current.startX) / unit;
    const dy = (event.clientY - current.startY) / unit;
    if (!nodeDragged.current && (Math.abs(dx) >= DRAG_THRESHOLD || Math.abs(dy) >= DRAG_THRESHOLD)) {
      nodeDragged.current = true;
      setDragging(true);
      freezeView();
      if (current.locked === true) {
        onLockedAttempt?.();
        return;
      }
    }
    if (current.locked === true) return;
    if (gesture === null) return;
    if (current.mode === "group") {
      if (!nodeDragged.current) return;
      gesture.move(moveNodes(current.snapshot, current.ids, dx, dy), { x: dx, y: dy });
      return;
    }
    if (current.mode === "move") {
      if (!nodeDragged.current) return;
      gesture.move(moveNode(current.snapshot, current.nodeId, dx, dy), { x: dx, y: dy });
      return;
    }
    const next = resizeNode(
      current.snapshot,
      current.nodeId,
      current.mode === "height" ? current.origin.w : current.origin.w + dx,
      current.mode === "width" ? current.origin.h : current.origin.h + dy,
    );
    const node = locateNode(next, current.nodeId)?.node ?? null;
    gesture.move(next, { x: dx, y: dy }, node === null ? null : { w: node.w, h: node.h });
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag.current === null) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    settleGesture();
  };
  const { layerDragged, startLayerDrag, onLayerDragMove, endLayerDrag, cancelLayerDrag } = useLayerDrag({
    readOnly,
    scene,
    visibleNotes,
    session,
    commitEdit,
    update,
    onLockedAttempt,
  });
  const activeTool = useRef<CanvasTool>("select");
  const claimTool = useCallback((tool: CanvasTool) => {
    if (tool !== activeTool.current) {
      artboardDrag.current = null;
      setArtboardBox(null);
      stroke.current = null;
      setStrokePreview(null);
    }
    activeTool.current = tool;
  }, []);
  const stroke = useRef<{ pointerId: number; points: StrokePoint[] } | null>(null);
  const [strokePreview, setStrokePreview] = useState<StrokePoint[] | null>(null);
  const strokePage = (): string | null => ((scene.pages ?? []).length === 0 ? null : activePage.current);
  const pencilPress = (event: StagePointerEvent) => {
    if (event.button !== 0 || readOnly || !allowEdits || !sceneWrites) return;
    event.stopPropagation();
    event.preventDefault();
    endTextEdit();
    const point = stagePointOf(event.clientX, event.clientY);
    stroke.current = { pointerId: event.pointerId, points: [point] };
    setStrokePreview([point]);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pencilMove = (event: StagePointerEvent) => {
    const current = stroke.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    const point = stagePointOf(event.clientX, event.clientY);
    const last = current.points[current.points.length - 1];
    if (last !== undefined && Math.hypot(point.x - last.x, point.y - last.y) < 1) return;
    if (current.points.length >= STROKE_MAX_POINTS) current.points[current.points.length - 1] = point;
    else current.points.push(point);
    setStrokePreview([...current.points]);
  };
  const releaseStroke = (event: StagePointerEvent): StrokePoint[] | null => {
    const current = stroke.current;
    stroke.current = null;
    setStrokePreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    return current === null || current.pointerId !== event.pointerId ? null : current.points;
  };
  const pencilRelease = (event: StagePointerEvent) => {
    const points = releaseStroke(event);
    if (points === null || !sceneWrites || strokeLength(points) < STROKE_MIN_LENGTH) return;
    const unit = scale === 0 ? 1 : scale;
    const scenePoints = points.map((point) => screenToScene(point, { view, scale, origin: layout.origin }));
    const simplified = simplifyStroke(scenePoints, STROKE_TOLERANCE / unit);
    if (simplified.length < 2) return;
    const node = strokeNode(simplified, {
      id: crypto.randomUUID(),
      stroke: STROKE_COLOR,
      strokeWidth: STROKE_WIDTH,
      page: strokePage(),
    });
    const before = session.current?.state.scene ?? scene;
    const next = addCanvasNode(before, node);
    if (next === before) return;
    commitEdit(before);
    update(next);
  };
  const pencilCancel = (event: StagePointerEvent) => {
    releaseStroke(event);
  };
  const handPress = (event: StagePointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    startPan(event);
  };
  const placeNote = (event: StagePointerEvent): void => {
    if (readOnly || !sceneWrites || event.button !== 0) return;
    event.preventDefault();
    endTextEdit();
    const at = screenToScene(stagePointOf(event.clientX, event.clientY), surfaceFrame());
    const before = session.current?.state.scene ?? scene;
    const id = crypto.randomUUID();
    const next = addCanvasNode(before, noteNode(id, at, strokePage()));
    if (next === before) return;
    commitEdit(before);
    update(next);
    setSelected([id]);
    setTool("select");
    beginNoteEdit(id);
  };
  const notePress = (event: StagePointerEvent): CanvasToolHandlers => ({
    ...IDLE_TOOL_HANDLERS,
    onPointerDown: () => {
      event.stopPropagation();
      if (!allowEdits) return;
      placeNote(event);
    },
  });
  const stagePointOf = (clientX: number, clientY: number): { x: number; y: number } => {
    const bounds = stage.current?.getBoundingClientRect();
    return { x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) };
  };
  const surfaceFrame = (): SurfaceFrame => ({ view, scale, origin: layout.origin });
  const artboardMoved = (pending: { clientX: number; clientY: number }, event: StagePointerEvent): boolean =>
    Math.abs(event.clientX - pending.clientX) >= ARTBOARD_CLICK_SLOP ||
    Math.abs(event.clientY - pending.clientY) >= ARTBOARD_CLICK_SLOP;
  const artboardPreviewOf = (pending: { clientX: number; clientY: number }, event: StagePointerEvent): SelectionBox => {
    const bounds = stage.current?.getBoundingClientRect();
    return {
      x: Math.min(pending.clientX, event.clientX) - (bounds?.left ?? 0),
      y: Math.min(pending.clientY, event.clientY) - (bounds?.top ?? 0),
      w: Math.abs(event.clientX - pending.clientX),
      h: Math.abs(event.clientY - pending.clientY),
    };
  };
  const artboardDrawnRect = (pending: { clientX: number; clientY: number }, event: StagePointerEvent): SceneRect => {
    const surface = surfaceFrame();
    const start = screenToScene(stagePointOf(pending.clientX, pending.clientY), surface);
    const end = screenToScene(stagePointOf(event.clientX, event.clientY), surface);
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x),
      h: Math.abs(end.y - start.y),
    };
  };
  const artboardClickedRect = (event: StagePointerEvent): SceneRect => {
    const at = screenToScene(stagePointOf(event.clientX, event.clientY), surfaceFrame());
    return {
      x: at.x - ARTBOARD_DEFAULT_SIZE.w / 2,
      y: at.y - ARTBOARD_DEFAULT_SIZE.h / 2,
      w: ARTBOARD_DEFAULT_SIZE.w,
      h: ARTBOARD_DEFAULT_SIZE.h,
    };
  };
  const createArtboard = (rect: SceneRect): void => {
    if (!sceneWrites) return;
    const current = session.current?.state.scene ?? scene;
    const id = crypto.randomUUID();
    const next = addArtboardFrame(current, {
      id,
      name: nextArtboardName(current),
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      page: activePage.current,
    });
    if (next === current) return;
    commitEdit(current);
    update(next);
    setArtboardSelected(id);
    showFrame(id);
    setTool("select");
  };
  const artboardPress = (event: StagePointerEvent): CanvasToolHandlers => ({
    ...IDLE_TOOL_HANDLERS,
    onPointerDown: () => {
      event.stopPropagation();
      if (!allowEdits || readOnly || event.button !== 0 || !sceneWrites) return;
      endTextEdit();
      artboardDrag.current = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
      setArtboardBox(null);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: () => {
      const pending = artboardDrag.current;
      if (pending === null || pending.pointerId !== event.pointerId) return;
      setArtboardBox(artboardMoved(pending, event) ? artboardPreviewOf(pending, event) : null);
    },
    onPointerUp: () => {
      const pending = artboardDrag.current;
      artboardDrag.current = null;
      setArtboardBox(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      if (pending === null || pending.pointerId !== event.pointerId) return;
      createArtboard(artboardMoved(pending, event) ? artboardDrawnRect(pending, event) : artboardClickedRect(event));
    },
    onPointerCancel: () => {
      artboardDrag.current = null;
      setArtboardBox(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
    },
  });
  const toolHandlers = (event: StagePointerEvent): Record<CanvasTool, CanvasToolHandlers> => ({
    select: IDLE_TOOL_HANDLERS,
    hand: {
      onPointerDown: () => handPress(event),
      onPointerMove: () => onPanMove(event),
      onPointerUp: () => endPan(event),
      onPointerCancel: () => endPan(event),
    },
    artboard: artboardPress(event),
    note: notePress(event),
    pencil: {
      onPointerDown: () => pencilPress(event),
      onPointerMove: () => pencilMove(event),
      onPointerUp: () => pencilRelease(event),
      onPointerCancel: () => pencilCancel(event),
    },
  });
  const delegateTool = (phase: keyof CanvasToolHandlers, event: StagePointerEvent): boolean => {
    if (activeTool.current === "select") return false;
    toolHandlersOf(toolHandlers(event), activeTool.current)[phase]();
    return true;
  };
  const startStageGesture = (event: StagePointerEvent) => {
    nodeDragged.current = false;
    frameDragged.current = false;
    if (event.button === 1 || (event.button === 0 && spaceHeld.current)) {
      event.preventDefault();
      startPan(event);
      return;
    }
    if (delegateTool("onPointerDown", event)) return;
    if (allowEdits && !readOnly && frame !== null && startGroupDrag(event, frame)) {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    startMarquee(event);
  };
  const onStagePointerMove = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      onPanMove(event);
      return;
    }
    if (delegateTool("onPointerMove", event)) return;
    if (drag.current !== null) {
      onPointerMove(event);
      return;
    }
    onMarqueeMove(event);
  };
  const onStagePointerUp = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    if (delegateTool("onPointerUp", event)) return;
    if (drag.current !== null) {
      endDrag(event);
      return;
    }
    endMarquee(event);
  };
  const onStagePointerCancel = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    if (delegateTool("onPointerCancel", event)) return;
    if (drag.current !== null) {
      drag.current = null;
      nodeDragged.current = false;
      cancelGesture();
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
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
    if (!sceneWrites) return false;
    if (entry.id !== frame?.id || selected.length < 2) return false;
    const bounds = selectionBounds(entry, selected);
    const point = framePoint(event.clientX, event.clientY, entry.id);
    if (bounds === null || !insideBounds(bounds, point)) return false;
    const snapshot = session.current?.state.scene ?? scene;
    const currentFrame = snapshot.frames.find((candidate) => candidate.id === entry.id) ?? entry;
    const locked = frameIsLocked(currentFrame);
    if (locked) {
      const nodes = (currentFrame.nodes ?? []) as SceneNode[];
      const under = [...nodes]
        .reverse()
        .find(
          (node) => point.x >= node.x && point.x <= node.x + node.w && point.y >= node.y && point.y <= node.y + node.h,
        );
      if (under !== undefined) setSelected([under.id]);
      event.stopPropagation();
      nodeDragged.current = false;
      drag.current = {
        nodeId: under?.id ?? selected[0] ?? "",
        ids: selected,
        mode: "group",
        startX: event.clientX,
        startY: event.clientY,
        snapshot,
        origin: bounds,
        locked: true,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return true;
    }
    endTextEdit();
    nodeDragged.current = false;
    drag.current = {
      nodeId: selected[0] ?? "",
      ids: selected,
      mode: "group",
      startX: event.clientX,
      startY: event.clientY,
      snapshot,
      origin: bounds,
    };
    openGesture(snapshot, selected, "data-node-id");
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
    sceneWrites,
    scale,
    interior,
    lockedFrameOf,
    onLockedAttempt,
  });
  const startFrameDrag = (event: StagePointerEvent, entry: SceneFrame, blockSelection = false) => {
    nodeDragged.current = false;
    frameDragged.current = false;
    if (event.button === 1 || (event.button === 0 && spaceHeld.current)) {
      event.stopPropagation();
      event.preventDefault();
      startPan(event);
      return;
    }
    if (delegateTool("onPointerDown", event)) return;
    if (event.button !== 0) return;
    if (blockSelection) {
      event.stopPropagation();
      return;
    }
    const interiorHere = entry.id === frame?.id && entry.id === artboardSelected;
    if (!allowEdits || readOnly) {
      event.stopPropagation();
      if (interiorHere) {
        startInteriorPress(event, entry);
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      selectArtboard(entry.id);
      return;
    }
    event.stopPropagation();
    if (!sceneWrites) {
      endTextEdit();
      if (interiorHere) {
        startInteriorPress(event, entry);
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      selectArtboard(entry.id);
      return;
    }
    const snapshot = session.current?.state.scene ?? scene;
    const currentFrame = snapshot.frames.find((candidate) => candidate.id === entry.id) ?? entry;
    if (interiorHere) startInteriorPress(event, entry);
    if (frameIsLocked(currentFrame)) {
      if (startGroupDrag(event, entry)) return;
      if (interiorHere) {
        if (startInteriorElementDrag(event, entry)) return;
      } else {
        selectArtboard(entry.id);
      }
      if (selectionLeavesInteraction(interaction, entry.id)) setInteraction(null);
      frameDragged.current = false;
      frameDrag.current = {
        frameId: entry.id,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        unit: scale === 0 ? 1 : scale,
        snapshot,
        locked: true,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (startGroupDrag(event, entry)) {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (interiorHere) {
      if (startInteriorElementDrag(event, entry)) return;
    } else {
      selectArtboard(entry.id);
    }
    if (selectionLeavesInteraction(interaction, entry.id)) setInteraction(null);
    frameDragged.current = false;
    frameDrag.current = {
      frameId: entry.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      unit: scale === 0 ? 1 : scale,
      snapshot,
    };
    openGesture(snapshot, [entry.id], "data-frame-id");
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
      setDragging(true);
      freezeView();
      if (pending.locked === true) {
        onLockedAttempt?.();
        return;
      }
    }
    if (pending.locked === true) return;
    const placements = layout.placements.map((placement) => ({
      ...placement,
      x: placement.x + layout.origin.x,
      y: placement.y + layout.origin.y,
    }));
    gestureOf()?.move(moveFrame(pending.snapshot, placements, pending.frameId, dx, dy), { x: dx, y: dy });
  };
  const endFrameDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = frameDrag.current;
    if (pending === null) return;
    frameDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    settleGesture();
  };
  const cancelFrameDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    frameDrag.current = null;
    frameDragged.current = false;
    cancelGesture();
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onFramePointerMove = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      onPanMove(event);
      return;
    }
    if (delegateTool("onPointerMove", event)) return;
    if (moveInteriorElement(event)) return;
    hoverInterior(event);
    if (drag.current !== null) {
      onPointerMove(event);
      return;
    }
    onFrameDragMove(event);
  };
  const onFramePointerUp = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    if (delegateTool("onPointerUp", event)) return;
    if (endInteriorElementDrag(event)) return;
    if (drag.current !== null) {
      endDrag(event);
      return;
    }
    endFrameDrag(event);
    selectInteriorAtPress();
  };
  const onFramePointerCancel = (event: StagePointerEvent) => {
    if (panDrag.current !== null) {
      endPan(event);
      return;
    }
    if (delegateTool("onPointerCancel", event)) return;
    if (drag.current !== null) {
      drag.current = null;
      nodeDragged.current = false;
      cancelGesture();
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    cancelFrameDrag(event);
  };

  return {
    tool,
    setTool,
    dragging,
    noteEdit,
    beginNoteEdit,
    endNoteEdit,
    artboardBox,
    strokePreview,
    claimPage,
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
    claimTool,
  };
}

export type StageGestures = ReturnType<typeof useStageGestures>;
