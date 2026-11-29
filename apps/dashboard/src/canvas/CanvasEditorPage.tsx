import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon, IconAction } from "@/components/ui/icon.tsx";
import { Kbd } from "@/components/ui/kbd.tsx";
import { Logo } from "@/components/ui/logo.tsx";
import { Menu, MenuHead, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import DeleteModal from "../DeleteModal.tsx";
import { DesignSystemPanel } from "./design-system-panel.tsx";
import { ArtboardCard } from "./artboard-frame.tsx";
import { ArtboardInspector } from "./inspector/ArtboardInspector.tsx";
import { ElementInspector } from "./inspector/ElementInspector.tsx";
import { TextInspector } from "./inspector/TextInspector.tsx";
import { artboardExportPngOf } from "./artboard-export-png.ts";
import { ARTBOARD_EXPORT_FAILED, ARTBOARD_EXPORT_UNAVAILABLE } from "./artboard-export.ts";
import { fetchArtboardPick } from "./artboard-source.ts";
import {
  frameIsInteractive,
  interactionHeldOn,
  interactionToggle,
  selectionLeavesInteraction,
  type ArtboardInteraction,
} from "./artboard-interaction.ts";
import ShareModal from "../ShareModal.tsx";
import {
  interiorEditingIn,
  interiorHoverDue,
  interiorInsertRequestOf,
  interiorInsertedSelectionOf,
  interiorMoveRefusalOf,
  interiorMovedSelectionOf,
  interiorOverlayOf,
  interiorPointOf,
  interiorPatchRequestOf,
  interiorRequestIdOf,
  interiorHitSelectsArtboard,
  interiorRequestKindOf,
  interiorElementHasTextOf,
  interiorParentSelectionOf,
  interiorSnapshotNodeAt,
  interiorTextSessionIdOf,
  interiorTextToolbarOf,
  type InteriorBridgeChannel,
  type InteriorBridgeReply,
  type InteriorPoint,
  type InteriorQuickAction,
  type InteriorSelection,
  type InteriorTextEdit,
  type InteriorView,
} from "./interior-selection.ts";
import { invalidateLibrary, libraryOwnedQuery } from "../query/library.ts";
import {
  canonicalScene,
  frameSourceOf,
  readEditorScene,
  type Scene,
  type SceneFrame,
  type SceneGuideKind,
  type SceneNode,
} from "@artiflow/domain/scene";
import type { InteriorFailure, InteriorHitTest, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { InteriorPatchOp } from "@artiflow/domain/interior-edit";
import {
  interiorAppearanceOf,
  interiorAppearancePatchOf,
  interiorStylePatchIsValid,
  type InteriorAppearance,
} from "@artiflow/domain/interior-appearance";
import { interiorAppearanceRequestIdOf, interiorSnapshotNodeOf } from "./interior-appearance-panel.ts";
import {
  interiorInsertPositionOf,
  type InteriorInsertKind,
  type InteriorStructureOp,
} from "@artiflow/domain/interior-insert";
import {
  interiorDropPlacementOf,
  interiorMoveTargetOf,
  interiorNodeAcceptsChildrenOf,
  interiorNodeOf,
  interiorSiblingMoveOf,
  type InteriorMoveFailure,
  type InteriorMoveRequest,
} from "@artiflow/domain/interior-move";
import type { InteriorTextFormat } from "@artiflow/domain/interior-text";
import { sceneViewHref } from "@artiflow/domain/scene-link";
import { InteriorLayers } from "./interior-layers.ts";
import { ArtboardHeader } from "./stage/ArtboardHeader.tsx";
import { ElementBar } from "./stage/ElementBar.tsx";
import { InteriorProperties, interiorPropertiesNodeOf, type InteriorExportRequest } from "./interior-properties.ts";
import { InteriorTextToolbar } from "./interior-text-toolbar.tsx";
import { getArtifactDetail } from "../editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import {
  DEFAULT_SCENE_GUIDES,
  addRectNode,
  addScenePage,
  addTextNode,
  assignFramePage,
  assignNotePage,
  bringToFront,
  canRemoveScenePage,
  fitScale,
  frameIsLocked,
  getScene,
  guideLines,
  insideBounds,
  layerRows,
  locateNode,
  moveFrame,
  moveNode,
  moveNodes,
  nudgeSelection,
  removeNode,
  removeScenePage,
  renameScenePage,
  reorderNodeTo,
  reorderScenePage,
  resizeNode,
  saveScene,
  scenePageContent,
  scenePageOf,
  scenePages,
  setFrameLocked,
  setSceneGuides,
  selectNodesInRect,
  selectionBounds,
  sendToBack,
  surfaceLayout,
  updateTextNode,
  zoomBy,
  type SceneDraft,
  type SceneRect,
} from "./scene-api.ts";
import { SceneAutosave, type SceneSaveState, type SceneSaveStatus } from "./scene-autosave.ts";

const labels: Record<SceneSaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  unsaved: "Unsaved",
  conflict: "Conflict",
  readonly: "Read-only",
  error: "Unsaved",
  restoring: "Loading",
};

type Mode = "move" | "width" | "height" | "both";

type Drag = {
  nodeId: string;
  ids: string[];
  mode: Mode | "group";
  startX: number;
  startY: number;
  snapshot: Scene;
  origin: { x: number; y: number; w: number; h: number };
};

type SelectionBox = { x: number; y: number; w: number; h: number };

type FrameDrag = {
  frameId: string;
  pointerId: number;
  startX: number;
  startY: number;
  unit: number;
  snapshot: Scene;
};

type LayerDrag = {
  id: string;
  pointerId: number;
  startY: number;
  rowHeight: number;
  index: number;
  count: number;
  snapshot: Scene;
};

type TextEdit = { id: string; snapshot: Scene };

type Point = { x: number; y: number };

type PanDrag = { pointerId: number; startX: number; startY: number; origin: Point };

const MARQUEE_THRESHOLD = 4;
const DRAG_THRESHOLD = 2;
const LAYER_THRESHOLD = 4;
const WHEEL_ZOOM_STEP = 400;
const FLOATING_INSET = 56;

export const HISTORY_LIMIT = 50;

export const commitHistory = (undo: Scene[], redo: Scene[], before: Scene): { undo: Scene[]; redo: Scene[] } => ({
  undo: [...undo, before].slice(-HISTORY_LIMIT),
  redo: [],
});

export const undoHistory = (
  undo: Scene[],
  redo: Scene[],
  current: Scene,
): { undo: Scene[]; redo: Scene[]; scene: Scene } | null => {
  const before = undo.at(-1);
  if (before === undefined) return null;
  return { undo: undo.slice(0, -1), redo: [...redo, current].slice(-HISTORY_LIMIT), scene: before };
};

export const redoHistory = (
  undo: Scene[],
  redo: Scene[],
  current: Scene,
): { undo: Scene[]; redo: Scene[]; scene: Scene } | null => {
  const after = redo.at(-1);
  if (after === undefined) return null;
  return { undo: [...undo, current].slice(-HISTORY_LIMIT), redo: redo.slice(0, -1), scene: after };
};

const withoutNodes = (scene: Scene, ids: string[]): Scene => ids.reduce((next, id) => removeNode(next, id), scene);

const wheelPan = (deltaX: number, deltaY: number, shiftKey: boolean): Point =>
  shiftKey ? { x: -deltaY, y: 0 } : { x: -deltaX, y: -deltaY };

const NO_OFFSET: Point = { x: 0, y: 0 };

const nodeStyle = (node: SceneNode, offset: Point = NO_OFFSET): CSSProperties => {
  const box: CSSProperties = { left: node.x - offset.x, top: node.y - offset.y, width: node.w, height: node.h };
  if (node.type === "rect") return { ...box, background: node.fill, borderRadius: node.radius ?? 0 };
  if (node.type === "text") {
    const style = node.style ?? {};
    return {
      ...box,
      fontSize: style.fontSize ?? 16,
      fontWeight: style.fontWeight ?? 400,
      color: style.color ?? "#111111",
      textAlign: style.align ?? "left",
    };
  }
  return box;
};

const sceneSaver = (artifactId: string) => (scene: Scene, expectedSeq: number) =>
  saveScene(artifactId, scene, expectedSeq);

const nodeLabel = (node: SceneNode): string => {
  if (node.type === "text") return `Text node: ${node.text.slice(0, 60)}`;
  if (node.type === "rect") return "Rectangle node";
  if (node.type === "image") return "Image node";
  return "Path node";
};

export default function CanvasEditorPage({ artifactId }: { artifactId: string }) {
  const scene = useQuery({ queryKey: queryKeys.artifact.scene(artifactId), queryFn: () => getScene(artifactId) });
  const draft = scene.data?.ok ? scene.data.value : null;
  const error =
    scene.data && !scene.data.ok
      ? scene.data.code === "wrong_kind"
        ? "This artifact is not a canvas, so it has no canvas editor."
        : scene.data.code === "forbidden"
          ? "Read-only: this canvas is not available for editing."
          : "Could not load this canvas."
      : "";
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {draft ? (
          <CanvasEditor key={artifactId} initial={draft} />
        ) : (
          <section className="p-7" aria-busy={!error}>
            <TextLink href="/library">Back to library</TextLink>
            <p role={error ? "alert" : "status"} className="mt-6">
              {error || "Loading canvas…"}
            </p>
            {error ? <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink> : null}
          </section>
        )}
      </div>
    </TooltipProvider>
  );
}

function CanvasEditor({ initial }: { initial: SceneDraft }) {
  const session = useRef<SceneAutosave | null>(null);
  const [state, setState] = useState<SceneSaveState>(() => ({
    revisionId: initial.revisionId,
    seq: initial.seq,
    publishedSeq: initial.publishedSeq,
    scene: initial.scene,
    status: "saved",
    dirty: false,
  }));
  const [selected, setSelected] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<SelectionBox | null>(null);
  const [activeFrame, setActiveFrame] = useState<string | null>(initial.scene.frames[0]?.id ?? null);
  const [artboardSelected, setArtboardSelected] = useState<string | null>(null);
  const [inspectorClosedFor, setInspectorClosedFor] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [fitted, setFitted] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [pageActionsOpen, setPageActionsOpen] = useState(false);
  const [canvasActionsOpen, setCanvasActionsOpen] = useState(false);
  const [interaction, setInteraction] = useState<ArtboardInteraction | null>(null);
  const [interiorSnapshot, setInteriorSnapshot] = useState<InteriorSnapshot | null>(null);
  const interiorSnapshotRef = useRef<InteriorSnapshot | null>(null);
  const interiorPatchPendingRef = useRef<string | null>(null);
  const interiorInsertIdRef = useRef<string | null>(null);
  const interiorInsertNodeRef = useRef<string | null>(null);
  const [interiorPatchPending, setInteriorPatchPending] = useState(false);
  const [interiorInsertPending, setInteriorInsertPending] = useState(false);
  const [interiorPatchRefusal, setInteriorPatchRefusal] = useState<InteriorFailure | null>(null);
  const [interiorSelection, setInteriorSelection] = useState<InteriorSelection | null>(null);
  const [interiorHover, setInteriorHover] = useState<InteriorSelection | null>(null);
  const [interiorAction, setInteriorAction] = useState<InteriorQuickAction | null>(null);
  const [interiorExport, setInteriorExport] = useState<{
    readonly pending: boolean;
    readonly notice: string | null;
    readonly error: string | null;
  }>({ pending: false, notice: null, error: null });
  const [interiorText, setInteriorText] = useState<InteriorTextEdit | null>(null);
  const [guidesVisible, setGuidesVisible] = useState(false);
  const [activePage, setActivePage] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [systemOpen, setSystemOpen] = useState(false);
  const [panel, setPanel] = useState<"share" | "delete" | null>(null);
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(initial.artifactId),
    queryFn: () => getArtifactDetail(initial.artifactId),
  });
  const library = useQuery({ ...libraryOwnedQuery, refetchInterval: false });
  const revisionNumber =
    detail.data?.ok && detail.data.value.revision !== null ? detail.data.value.revision.revisionNumber : null;
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const owned = library.data?.ok === true && library.data.value.some((entry) => entry.id === initial.artifactId);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const frameDrag = useRef<FrameDrag | null>(null);
  const frameDragged = useRef(false);
  const marqueeStart = useRef<{ clientX: number; clientY: number } | null>(null);
  const marqueeDragged = useRef(false);
  const nodeDragged = useRef(false);
  const layerDrag = useRef<LayerDrag | null>(null);
  const layerDragged = useRef(false);
  const panDrag = useRef<PanDrag | null>(null);
  const spaceHeld = useRef(false);
  const undoStack = useRef<Scene[]>([]);
  const redoStack = useRef<Scene[]>([]);
  const textEdit = useRef<TextEdit | null>(null);
  const interiorChannel = useRef<InteriorBridgeChannel | null>(null);
  const interiorView = useRef<InteriorView>({ frameId: null, pageId: null });
  const interiorSeq = useRef(0);
  const interiorStructureRef = useRef<(op: InteriorStructureOp) => void>(() => undefined);
  const interiorHoverId = useRef<string | null>(null);
  const interiorHoverAt = useRef<number | null>(null);
  const interiorPressPoint = useRef<InteriorPoint | null>(null);
  const interiorEditHit = useRef<string | null>(null);
  const interiorTextRef = useRef<InteriorTextEdit | null>(null);
  const interiorMoveDrag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    unit: number;
    point: InteriorPoint;
  } | null>(null);
  const interiorMoveDragged = useRef(false);
  const interiorMoveHit = useRef<{ requestId: string; point: InteriorPoint } | null>(null);
  const interiorMovePending = useRef<string | null>(null);
  const [interiorMoveOffset, setInteriorMoveOffset] = useState<InteriorPoint | null>(null);
  const [interiorMoveRefusal, setInteriorMoveRefusal] = useState<string | null>(null);

  useEffect(() => {
    const controller = new SceneAutosave(initial, sceneSaver(initial.artifactId), setState, () => {});
    session.current = controller;
    setState(controller.state);
    return () => {
      controller.dispose();
      session.current = null;
    };
  }, [initial]);

  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const measure = () => setViewport({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!session.current?.state.dirty && session.current?.state.status !== "restoring") return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const scene = state.scene;
  const pages = scenePages(scene);
  const page = scenePageOf(scene, activePage);
  const pageContent = scenePageContent(scene, page?.id);
  const frames = pages.length === 0 ? scene.frames : pageContent.frames;
  const looseNodes = scene.nodes ?? [];
  const visibleNotes = pages.length === 0 ? looseNodes : pageContent.notes;
  const frame: SceneFrame | null = frames.find((entry) => entry.id === activeFrame) ?? frames[0] ?? null;
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  const interactiveArtboard =
    interaction === null ? null : (frames.find((entry) => entry.id === interaction.frameId) ?? null);
  useEffect(() => {
    setInteraction((current) => interactionHeldOn(current, artboardView));
  }, [artboardView.frameId, artboardView.pageId]);
  const artboardSource = frame === null ? null : frameSourceOf(frame);
  const interiorKey = frame === null || artboardSource === null ? null : `${frame.id}:${artboardSource.revisionId}`;
  const holdInteriorSnapshot = useCallback((next: InteriorSnapshot | null) => {
    interiorSnapshotRef.current = next;
    setInteriorSnapshot(next);
  }, []);
  useEffect(() => {
    holdInteriorSnapshot(null);
    setInteriorSelection(null);
    setInteriorPatchRefusal(null);
  }, [interiorKey, holdInteriorSnapshot]);
  const artboardFrame = frame !== null && frame.source !== undefined ? frame : null;
  const interiorEditing = artboardFrame !== null && interiorEditingIn(artboardView, interaction);
  useEffect(() => {
    interiorView.current = { frameId: artboardView.frameId, pageId: artboardView.pageId };
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorPressPoint.current = null;
    interiorEditHit.current = null;
    interiorTextRef.current = null;
    interiorInsertIdRef.current = null;
    interiorInsertNodeRef.current = null;
    setInteriorInsertPending(false);
    setInteriorSelection(null);
    setInteriorHover(null);
    setInteriorAction(null);
    setInteriorText(null);
  }, [artboardView.frameId, artboardView.pageId]);
  useEffect(() => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    interiorEditHit.current = null;
    interiorTextRef.current = null;
    setInteriorHover(null);
    setInteriorText(null);
  }, [interaction]);
  const requestInteriorHit = (kind: "hover" | "select", point: InteriorPoint): string | null => {
    const channel = interiorChannel.current;
    if (channel === null) return null;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf(kind, interiorSeq.current);
    channel.hitTest(requestId, point);
    return requestId;
  };
  const requestInteriorSnapshot = useCallback(() => {
    const channel = interiorChannel.current;
    if (channel === null) return;
    interiorSeq.current += 1;
    channel.snapshot(interiorRequestIdOf("snapshot", interiorSeq.current));
  }, []);
  const requestInteriorPatch = useCallback(
    (nodeId: string, ops: readonly InteriorPatchOp[]) => {
      const channel = interiorChannel.current;
      const digest = interiorSnapshotRef.current?.digest ?? null;
      if (channel === null || digest === null) {
        setInteriorPatchRefusal("stale");
        requestInteriorSnapshot();
        return;
      }
      const request = interiorPatchRequestOf(nodeId, digest, ops);
      if (request === null) {
        setInteriorPatchRefusal("invalid-edit");
        return;
      }
      interiorSeq.current += 1;
      const requestId = interiorRequestIdOf("patch", interiorSeq.current);
      interiorPatchPendingRef.current = requestId;
      setInteriorPatchPending(true);
      setInteriorPatchRefusal(null);
      channel.patch(requestId, request);
    },
    [requestInteriorSnapshot],
  );
  const requestInteriorMove = useCallback((request: InteriorMoveRequest) => {
    const channel = interiorChannel.current;
    if (channel === null) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("move", interiorSeq.current);
    interiorMovePending.current = requestId;
    setInteriorMoveRefusal(null);
    channel.move(requestId, request);
  }, []);
  const resolveInteriorDrop = useCallback(
    (hit: InteriorHitTest | null, point: InteriorPoint) => {
      const current = interiorSelection;
      const snapshot = interiorSnapshotRef.current;
      if (hit === null || current === null) return;
      if (snapshot === null) {
        requestInteriorSnapshot();
        return;
      }
      const node = interiorNodeOf(snapshot.root, hit.id);
      const placement = interiorDropPlacementOf({
        pointer: point,
        box: hit.box,
        container: node === null ? true : interiorNodeAcceptsChildrenOf(node),
      });
      const resolved = interiorMoveTargetOf({ snapshot, nodeId: current.hit.id, targetId: hit.id, placement });
      if (!resolved.ok) {
        if (resolved.failure === "unchanged" || resolved.failure === "same-node") return;
        setInteriorMoveRefusal(interiorMoveRefusalOf(resolved.failure));
        return;
      }
      requestInteriorMove(resolved.request);
    },
    [interiorSelection, requestInteriorMove, requestInteriorSnapshot],
  );
  const beginTextEdit = useCallback((hit: InteriorHitTest) => {
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (channel === null || view.frameId === null) return;
    interiorSeq.current += 1;
    const requestId = interiorTextSessionIdOf(interiorSeq.current);
    const next: InteriorTextEdit = {
      frameId: view.frameId,
      pageId: view.pageId,
      hit,
      requestId,
      state: null,
      text: "",
      notice: null,
    };
    interiorTextRef.current = next;
    setInteriorText(next);
    setInteriorAction(null);
    channel.editText(requestId, { on: true, id: hit.id });
    channel.focus();
  }, []);
  const onInteriorReply = useCallback(
    (reply: InteriorBridgeReply) => {
      if (reply.kind === "text-state") {
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        if (!reply.state.editing) {
          interiorTextRef.current = null;
          setInteriorText(null);
          return;
        }
        const next: InteriorTextEdit = { ...current, state: reply.state, text: reply.state.text, notice: null };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "text") {
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        const next: InteriorTextEdit = { ...current, text: reply.text };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "format") {
        const current = interiorTextRef.current;
        if (current === null || reply.requestId !== current.requestId) return;
        if (reply.outcome === "applied") return;
        const notice =
          reply.outcome === "no-selection"
            ? "Select the text you want to format first."
            : reply.outcome === "not-editing"
              ? "The element left text editing. Double click it again."
              : "That formatting is not available in this element.";
        const next: InteriorTextEdit = { ...current, notice };
        interiorTextRef.current = next;
        setInteriorText(next);
        return;
      }
      if (reply.kind === "snapshot") {
        const view = interiorView.current;
        if (view.frameId === null) return;
        holdInteriorSnapshot(reply.snapshot);
        const pending = interiorInsertNodeRef.current;
        if (pending === null) return;
        interiorInsertNodeRef.current = null;
        const selection = interiorInsertedSelectionOf({ snapshot: reply.snapshot, nodeId: pending, view });
        if (selection !== null) {
          setInteriorSelection(selection);
          setInteriorAction(null);
          setInteriorPatchRefusal(null);
        }
        return;
      }
      if (reply.kind === "structured") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "inserted") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = reply.nodeId;
        setInteriorInsertPending(false);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "move") {
        if (interiorMovePending.current === reply.requestId) interiorMovePending.current = null;
        if (!reply.changed) return;
        setInteriorSelection((current) => interiorMovedSelectionOf(current, reply.nodeId));
        setInteriorMoveRefusal(null);
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind === "error") {
        if (interiorInsertIdRef.current !== reply.requestId) return;
        interiorInsertIdRef.current = null;
        interiorInsertNodeRef.current = null;
        setInteriorInsertPending(false);
        if (interiorMovePending.current !== reply.requestId) return;
        interiorMovePending.current = null;
        setInteriorMoveRefusal(interiorMoveRefusalOf(reply.reason));
        requestInteriorSnapshot();
        return;
      }
      if (reply.kind !== "hit") return;
      const kind = interiorRequestKindOf(reply.requestId);
      const view = interiorView.current;
      if (view.frameId === null) return;
      if (kind === "edit") {
        if (reply.requestId !== interiorEditHit.current) return;
        interiorEditHit.current = null;
        if (reply.hit !== null) beginTextEdit(reply.hit);
        return;
      }
      if (kind === "move") {
        const pending = interiorMoveHit.current;
        if (pending === null || reply.requestId !== pending.requestId) return;
        interiorMoveHit.current = null;
        setInteriorMoveOffset(null);
        resolveInteriorDrop(reply.hit, pending.point);
        return;
      }
      if (kind === "hover") {
        if (reply.requestId !== interiorHoverId.current) return;
        setInteriorHover(reply.hit === null ? null : { frameId: view.frameId, pageId: view.pageId, hit: reply.hit });
        return;
      }
      if (kind !== "select") return;
      const hit = interiorHitSelectsArtboard(reply.hit) ? null : reply.hit;
      setInteriorSelection(hit === null ? null : { frameId: view.frameId, pageId: view.pageId, hit });
      setInteriorAction(null);
      setInteriorPatchRefusal(null);
      if (hit === null) holdInteriorSnapshot(null);
      else requestInteriorSnapshot();
    },
    [beginTextEdit, holdInteriorSnapshot, requestInteriorSnapshot, resolveInteriorDrop],
  );
  const interiorPointAt = (element: HTMLElement, entry: SceneFrame, clientX: number, clientY: number) => {
    const rect = element.getBoundingClientRect();
    return interiorPointOf(
      { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      { clientX, clientY },
      { w: entry.w, h: entry.h },
    );
  };
  const clearInteriorHover = () => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    setInteriorHover(null);
  };
  const hoverInterior = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = artboardFrame;
    if (!interiorEditing || target === null) return;
    if (drag.current !== null || frameDrag.current !== null || panDrag.current !== null || spaceHeld.current) return;
    if (interiorMoveDrag.current !== null) return;
    const point = interiorPointAt(event.currentTarget, target, event.clientX, event.clientY);
    if (point === null) {
      clearInteriorHover();
      return;
    }
    const now = Date.now();
    if (!interiorHoverDue(interiorHoverAt.current, now)) return;
    interiorHoverAt.current = now;
    const requestId = requestInteriorHit("hover", point);
    if (requestId !== null) interiorHoverId.current = requestId;
  };
  const startInteriorPress = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame) => {
    interiorPressPoint.current =
      interiorEditing && entry.id === artboardFrame?.id
        ? interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY)
        : null;
  };
  const selectInteriorAtPress = () => {
    const point = interiorPressPoint.current;
    const target = artboardFrame;
    interiorPressPoint.current = null;
    if (!interiorEditing || point === null || target === null) return;
    if (frameDragged.current || nodeDragged.current) return;
    requestInteriorHit("select", point);
  };
  const startTextEditAt = (event: ReactMouseEvent<HTMLDivElement>, entry: SceneFrame) => {
    const target = artboardFrame;
    const channel = interiorChannel.current;
    if (!interiorEditing || target === null || channel === null || entry.id !== target.id) return;
    const point = interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY);
    if (point === null) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("edit", interiorSeq.current);
    interiorEditHit.current = requestId;
    channel.hitTest(requestId, point);
  };
  const applyTextFormat = (format: InteriorTextFormat) => {
    const current = interiorTextRef.current;
    const channel = interiorChannel.current;
    if (current === null || channel === null) return;
    const next: InteriorTextEdit = { ...current, notice: null };
    interiorTextRef.current = next;
    setInteriorText(next);
    channel.focus();
    channel.format(current.requestId, format);
  };
  const stopTextEdit = () => {
    const current = interiorTextRef.current;
    if (current === null) return;
    interiorTextRef.current = null;
    setInteriorText(null);
    interiorChannel.current?.editText(current.requestId, { on: false, id: current.hit.id });
  };
  const layout = surfaceLayout(frames, visibleNotes);
  const hasSurface = frames.length > 0 || visibleNotes.length > 0;
  const fitZoom = fitScale(
    { w: layout.width, h: layout.height },
    { w: viewport.w, h: Math.max(0, viewport.h - FLOATING_INSET * 2) },
  );
  const scale = hasSurface ? (fitted ? fitZoom : zoom) : 1;
  const fitPan = {
    x: Math.round((viewport.w - layout.width * fitZoom) / 2),
    y: Math.round((viewport.h - layout.height * fitZoom) / 2),
  };
  const view = fitted ? fitPan : pan;
  const placementOf = (id: string) =>
    layout.placements.find((entry) => entry.frameId === id) ?? { frameId: id, x: 0, y: 0 };
  const readOnly =
    state.status === "readonly" ||
    state.status === "conflict" ||
    state.status === "restoring" ||
    state.code === "reload_required";
  const selectedNode: SceneNode | null =
    selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const busy = state.status === "saving" || state.status === "restoring";
  const isSelected = (id: string) => selected.includes(id);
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

  const zoomAt = useCallback(
    (screenX: number, screenY: number, factor: number) => {
      const next = zoomBy(scale, factor);
      if (next === scale) return;
      const unit = scale === 0 ? 1 : scale;
      const originX = (screenX - view.x) / unit;
      const originY = (screenY - view.y) / unit;
      setFitted(false);
      setZoom(next);
      setPan({ x: screenX - originX * next, y: screenY - originY * next });
    },
    [scale, view.x, view.y],
  );

  useEffect(() => {
    const element = stage.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!hasSurface) return;
      if (event.target instanceof Element && event.target.closest(".canvas-pages-panel, .canvas-shortcuts")) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const bounds = element.getBoundingClientRect();
        zoomAt(event.clientX - bounds.left, event.clientY - bounds.top, Math.exp(-event.deltaY / WHEEL_ZOOM_STEP));
        return;
      }
      event.preventDefault();
      const moved = wheelPan(event.deltaX, event.deltaY, event.shiftKey);
      setFitted(false);
      setPan({ x: view.x + moved.x, y: view.y + moved.y });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [hasSurface, zoomAt, view.x, view.y]);

  useEffect(() => {
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]") !== null;
    const down = (event: KeyboardEvent) => {
      if (event.code === "Space" && !typing(event.target)) spaceHeld.current = true;
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") spaceHeld.current = false;
    };
    const blur = () => {
      spaceHeld.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const update = useCallback((next: Scene) => {
    session.current?.change(next);
  }, []);

  const showPage = (id: string) => {
    setActivePage(id);
    setPageActionsOpen(false);
    setSelected([]);
    const target = scene.frames.find((entry) => (entry.page ?? pages[0]?.id) === id);
    setActiveFrame(target?.id ?? null);
  };

  const createPage = () => {
    const id = `page-${crypto.randomUUID()}`;
    const next = addScenePage(scene, { id, name: `Page ${pages.length + 1}` });
    if (next === scene) return;
    editScene(next);
    setActivePage(id);
    setPageActionsOpen(false);
  };

  const renamePage = (name: string) => {
    if (page === null) return;
    const next = renameScenePage(scene, page.id, name);
    if (next !== scene) editScene(next);
  };

  const movePage = (delta: number) => {
    if (page === null) return;
    const index = pages.findIndex((entry) => entry.id === page.id);
    const next = reorderScenePage(scene, page.id, index + delta);
    if (next !== scene) editScene(next);
  };

  const dropPage = () => {
    if (page === null) return;
    const next = removeScenePage(scene, page.id);
    if (next === scene) return;
    editScene(next);
    setActivePage(null);
    setPageActionsOpen(false);
  };

  const assignSelectionToPage = (id: string) => {
    let next = scene;
    const target = id === "" ? null : id;
    if (frame !== null) next = assignFramePage(next, frame.id, target);
    for (const nodeId of selected)
      if (locateNode(scene, nodeId)?.frame === null) next = assignNotePage(next, nodeId, target);
    if (next !== scene) editScene(next);
  };

  const toggleFrameLock = () => {
    if (frame === null) return;
    editScene(setFrameLocked(scene, frame.id, !frameIsLocked(frame)));
  };

  const chooseGuides = (kind: string) => {
    editScene(setSceneGuides(scene, kind === "" ? null : { ...DEFAULT_SCENE_GUIDES, kind: kind as SceneGuideKind }));
  };

  const commitEdit = useCallback((before: Scene) => {
    const next = commitHistory(undoStack.current, redoStack.current, before);
    undoStack.current = next.undo;
    redoStack.current = next.redo;
  }, []);

  const editScene = useCallback(
    (next: Scene) => {
      const current = session.current?.state.scene ?? scene;
      if (next !== current) commitEdit(current);
      update(next);
    },
    [commitEdit, scene, update],
  );

  const commitOverrides = useCallback(
    (next: Scene) => {
      if (!readEditorScene(next).ok) return;
      editScene(next);
    },
    [editScene],
  );

  const endTextEdit = useCallback(() => {
    const pending = textEdit.current;
    textEdit.current = null;
    if (pending === null) return;
    const current = session.current?.state.scene ?? scene;
    if (canonicalScene(pending.snapshot) === canonicalScene(current)) return;
    commitEdit(pending.snapshot);
  }, [commitEdit, scene]);

  const trackTextEdit = useCallback(() => {
    if (selectedNode === null) return;
    const pending = textEdit.current;
    if (pending !== null && pending.id !== selectedNode.id) endTextEdit();
    if (textEdit.current === null)
      textEdit.current = { id: selectedNode.id, snapshot: session.current?.state.scene ?? scene };
  }, [endTextEdit, scene, selectedNode]);

  const undo = useCallback(() => {
    if (readOnly) return;
    endTextEdit();
    const step = undoHistory(undoStack.current, redoStack.current, session.current?.state.scene ?? scene);
    if (step === null) return;
    undoStack.current = step.undo;
    redoStack.current = step.redo;
    update(step.scene);
  }, [endTextEdit, readOnly, scene, update]);

  const redo = useCallback(() => {
    if (readOnly) return;
    endTextEdit();
    const step = redoHistory(undoStack.current, redoStack.current, session.current?.state.scene ?? scene);
    if (step === null) return;
    undoStack.current = step.undo;
    redoStack.current = step.redo;
    update(step.scene);
  }, [endTextEdit, readOnly, scene, update]);

  const toggle = (id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  };

  const add = (kind: "text" | "rect") => {
    if (frame === null || readOnly) return;
    const id = crypto.randomUUID();
    editScene(kind === "text" ? addTextNode(scene, frame.id, id) : addRectNode(scene, frame.id, id));
    setSelected([id]);
  };

  const removeSelected = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(withoutNodes(session.current?.state.scene ?? scene, selected));
    setSelected([]);
  };

  const bringSelectedToFront = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(bringToFront(session.current?.state.scene ?? scene, selected));
  };

  const sendSelectedToBack = () => {
    if (selected.length === 0 || readOnly) return;
    editScene(sendToBack(session.current?.state.scene ?? scene, selected));
  };

  const showFrame = (id: string) => {
    endTextEdit();
    setActiveFrame(id);
    setSelected([]);
  };

  const stepFrame = useCallback(
    (delta: number) => {
      if (frames.length === 0) return;
      const at = Math.max(
        0,
        frames.findIndex((entry) => entry.id === activeFrame),
      );
      const next = frames[Math.min(frames.length - 1, Math.max(0, at + delta))];
      if (next !== undefined) {
        endTextEdit();
        setActiveFrame(next.id);
        setSelected([]);
      }
    },
    [frames, activeFrame, endTextEdit],
  );

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey) {
        if ((event.key === "z" || event.key === "Z") && !event.altKey && !readOnly) {
          event.preventDefault();
          if (event.shiftKey) redo();
          else undo();
        }
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.altKey) {
        const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (direction !== 0 && interiorSelection !== null && !readOnly) {
          event.preventDefault();
          const snapshot = interiorSnapshotRef.current;
          if (snapshot === null) {
            requestInteriorSnapshot();
            return;
          }
          const moved = interiorSiblingMoveOf({ snapshot, nodeId: interiorSelection.hit.id, delta: direction });
          if (moved.ok) requestInteriorMove(moved.request);
          else if (moved.failure !== "unchanged") setInteriorMoveRefusal(interiorMoveRefusalOf(moved.failure));
          return;
        }
        const step = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
        if (step === 0 || selected.length === 0 || readOnly) return;
        event.preventDefault();
        editScene(nudgeSelection(session.current?.state.scene ?? scene, selected, step));
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d" && interiorSelection !== null) {
        event.preventDefault();
        interiorStructureRef.current("duplicate");
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        if (selected.length === 0 && interiorSelection !== null && !readOnly) {
          event.preventDefault();
          interiorStructureRef.current("remove");
          return;
        }
        if (selected.length === 0 || readOnly) return;
        event.preventDefault();
        editScene(withoutNodes(session.current?.state.scene ?? scene, selected));
        setSelected([]);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen((open) => !open);
        return;
      }
      const delta =
        event.key === "ArrowRight" || event.key === "PageDown"
          ? 1
          : event.key === "ArrowLeft" || event.key === "PageUp"
            ? -1
            : 0;
      if (delta === 0) return;
      event.preventDefault();
      stepFrame(delta);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [
    selected,
    readOnly,
    scene,
    stepFrame,
    editScene,
    endTextEdit,
    redo,
    undo,
    interiorSelection,
    requestInteriorMove,
    requestInteriorSnapshot,
  ]);

  const stopInteriorText = useCallback(() => {
    const editingText = interiorTextRef.current;
    if (editingText === null) return;
    interiorTextRef.current = null;
    setInteriorText(null);
    interiorChannel.current?.editText(editingText.requestId, { on: false, id: editingText.hit.id });
  }, []);
  const clearInteriorSelection = useCallback(() => {
    interiorHoverId.current = null;
    interiorHoverAt.current = null;
    setInteriorHover(null);
    setInteriorSelection(null);
    setInteriorAction(null);
  }, []);
  const clearSelection = useCallback(() => {
    endTextEdit();
    marqueeStart.current = null;
    marqueeDragged.current = false;
    setMarquee(null);
    setSelected([]);
    setArtboardSelected(null);
  }, [endTextEdit]);
  useDismissLayer(canvasActionsOpen, () => setCanvasActionsOpen(false), DISMISS_LEVEL.popover);
  useDismissLayer(pageActionsOpen, () => setPageActionsOpen(false), DISMISS_LEVEL.popover);
  useDismissLayer(helpOpen, () => setHelpOpen(false), DISMISS_LEVEL.panel);
  useDismissLayer(systemOpen, () => setSystemOpen(false), DISMISS_LEVEL.panel);
  useDismissLayer(interiorAction !== null, () => setInteriorAction(null), DISMISS_LEVEL.panel);
  useDismissLayer(interiorText !== null, stopInteriorText, DISMISS_LEVEL.textEdit);
  useDismissLayer(interaction !== null, () => setInteraction(null), DISMISS_LEVEL.interaction);
  useDismissLayer(
    interiorSelection !== null,
    () => {
      clearInteriorSelection();
      setArtboardSelected(null);
    },
    DISMISS_LEVEL.selection,
  );
  useDismissLayer(
    selected.length > 0 || marquee !== null || (artboardSelected !== null && interiorSelection === null),
    clearSelection,
    DISMISS_LEVEL.selection,
  );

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
  const layerDropIndex = (pending: LayerDrag, clientY: number): number => {
    const steps = Math.round((clientY - pending.startY) / pending.rowHeight);
    const row = Math.min(pending.count - 1, Math.max(0, pending.index + steps));
    return pending.count - 1 - row;
  };
  const startLayerDrag = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (readOnly || event.button !== 0) return;
    const container = locateNode(scene, id)?.frame;
    if (container === undefined) return;
    const rows = layerRows(container ?? { nodes: visibleNotes });
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return;
    event.stopPropagation();
    layerDragged.current = false;
    layerDrag.current = {
      id,
      pointerId: event.pointerId,
      startY: event.clientY,
      rowHeight: Math.max(1, event.currentTarget.getBoundingClientRect().height),
      index,
      count: rows.length,
      snapshot: session.current?.state.scene ?? scene,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onLayerDragMove = (event: ReactPointerEvent<HTMLElement>) => {
    const pending = layerDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    if (Math.abs(event.clientY - pending.startY) >= LAYER_THRESHOLD) layerDragged.current = true;
  };
  const endLayerDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const pending = layerDrag.current;
    if (pending === null) return;
    layerDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (!layerDragged.current) return;
    const current = session.current?.state.scene ?? scene;
    const next = reorderNodeTo(current, pending.id, layerDropIndex(pending, event.clientY));
    if (next === current) return;
    commitEdit(pending.snapshot);
    update(next);
  };
  const cancelLayerDrag = (event: ReactPointerEvent<HTMLElement>) => {
    layerDrag.current = null;
    layerDragged.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    panDrag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: view };
    setFitted(false);
    setPan(view);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPanMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pending = panDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return;
    setPan({
      x: pending.origin.x + (event.clientX - pending.startX),
      y: pending.origin.y + (event.clientY - pending.startY),
    });
  };
  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panDrag.current === null) return;
    panDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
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
  const startInteriorElementDrag = (event: ReactPointerEvent<HTMLDivElement>, entry: SceneFrame): boolean => {
    const target = artboardFrame;
    const current = interiorSelection;
    if (readOnly || !interiorEditing || target === null || current === null || entry.id !== target.id) return false;
    const point = interiorPointAt(event.currentTarget, entry, event.clientX, event.clientY);
    if (point === null) return false;
    const box = current.hit.box;
    const inside =
      point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
    if (!inside) return false;
    interiorMoveDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      unit: scale > 0 && Number.isFinite(scale) ? scale : 1,
      point,
    };
    interiorMoveDragged.current = false;
    setInteriorMoveRefusal(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    return true;
  };
  const moveInteriorElement = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    const pending = interiorMoveDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return false;
    const dx = (event.clientX - pending.startX) / pending.unit;
    const dy = (event.clientY - pending.startY) / pending.unit;
    if (!interiorMoveDragged.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return true;
      interiorMoveDragged.current = true;
    }
    setInteriorMoveOffset({ x: dx, y: dy });
    return true;
  };
  const endInteriorElementDrag = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    const pending = interiorMoveDrag.current;
    if (pending === null || pending.pointerId !== event.pointerId) return false;
    interiorMoveDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dragged = interiorMoveDragged.current;
    interiorMoveDragged.current = false;
    setInteriorMoveOffset(null);
    if (!dragged) return true;
    const target = artboardFrame;
    const channel = interiorChannel.current;
    if (target === null || channel === null) return true;
    const point = interiorPointAt(event.currentTarget, target, event.clientX, event.clientY);
    if (point === null) return true;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("move", interiorSeq.current);
    interiorMoveHit.current = { requestId, point };
    channel.hitTest(requestId, point);
    return true;
  };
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
      setZoom(scale);
      setFitted(false);
      setPan(view);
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

  const reload = async () => {
    const controller = session.current;
    if (controller === null || busy) return;
    if (controller.state.dirty && !window.confirm("Reload from server and discard your unsaved local edits?")) return;
    if (!controller.beginReload()) return;
    const result = await getScene(initial.artifactId);
    if (session.current !== controller) return;
    if (!result.ok) {
      controller.reject(result.code);
      return;
    }
    controller.replace(result.value);
    setActiveFrame(result.value.scene.frames[0]?.id ?? null);
    setSelected([]);
    undoStack.current = [];
    redoStack.current = [];
    textEdit.current = null;
  };
  const retry = () => session.current?.retry();
  const zoomLevel = Math.round(scale * 100);
  const layerRowList = frame === null ? [] : layerRows(frame);
  const looseRowList = layerRows({ nodes: visibleNotes });
  const pageHome = pages[0]?.id;
  const pageItemCount = (id: string): number =>
    scene.frames.filter((entry) => (entry.page ?? pageHome) === id).length +
    (scene.nodes ?? []).filter((entry) => (entry.page ?? pageHome) === id).length;
  const nodeTypeOf = (id: string): SceneNode["type"] | null => locateNode(scene, id)?.node.type ?? null;
  const viewerHref = `/artifact/${encodeURIComponent(initial.artifactId)}`;
  const interiorHoverBox = interiorHover !== null && interiorHover.frameId === artboardFrame?.id ? interiorHover : null;
  const interiorSelectedBox =
    interiorSelection !== null && interiorSelection.frameId === artboardFrame?.id ? interiorSelection : null;
  const interiorFocusBox = interiorSelectedBox ?? interiorHoverBox;
  const interiorPanelNode =
    interiorAction === "properties" && interiorSelectedBox !== null
      ? interiorPropertiesNodeOf(interiorSnapshot, interiorSelectedBox.hit.id)
      : null;
  const interiorAppearanceNode =
    interiorSelectedBox === null ? null : interiorSnapshotNodeOf(interiorSnapshot, interiorSelectedBox.hit.id);
  const interiorAppearance = interiorAppearanceNode === null ? null : interiorAppearanceOf(interiorAppearanceNode);
  const applyInteriorAppearance = (next: InteriorAppearance) => {
    const channel = interiorChannel.current;
    const node = interiorAppearanceNode;
    if (channel === null || node === null) return;
    const patch = interiorAppearancePatchOf(next);
    if (!interiorStylePatchIsValid(patch)) return;
    interiorSeq.current += 1;
    channel.patchAppearance(interiorAppearanceRequestIdOf("patch", interiorSeq.current), node.id, patch);
    requestInteriorSnapshot();
  };
  const inspectorTarget =
    selectedNode?.type === "text"
      ? `text:${selectedNode.id}`
      : interiorSelectedBox !== null && interiorAppearanceNode !== null
        ? `element:${interiorSelectedBox.frameId}:${interiorSelectedBox.hit.id}`
        : artboardFrame !== null && artboardSelected === artboardFrame.id
          ? `artboard:${artboardFrame.id}`
          : null;
  if (inspectorClosedFor !== null && inspectorTarget !== inspectorClosedFor) setInspectorClosedFor(null);
  const inspectorShown = inspectorTarget !== null && inspectorTarget !== inspectorClosedFor;
  const closeInspector = () => setInspectorClosedFor(inspectorTarget);
  const runInteriorExport = async (request: InteriorExportRequest) => {
    const target = artboardFrame;
    const snapshot = interiorSnapshotRef.current ?? interiorSnapshot;
    const selectionId = interiorSelectedBox?.hit.id ?? null;
    if (target === null || snapshot === null) {
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_UNAVAILABLE });
      return;
    }
    setInteriorExport({ pending: true, notice: null, error: null });
    const pick = await fetchArtboardPick(initial.artifactId, target.id);
    if (pick === null) {
      setInteriorExport({ pending: false, notice: null, error: ARTBOARD_EXPORT_FAILED });
      return;
    }
    const selection =
      selectionId === null
        ? null
        : (interiorPropertiesNodeOf(snapshot, selectionId)?.box ?? interiorSelectedBox?.hit.box ?? null);
    const outcome = await artboardExportPngOf({
      html: pick.html,
      snapshot,
      selection,
      selectionId,
      target: request.target,
      scale: request.scale,
      title: documentTitle,
      frameName: target.name,
    });
    setInteriorExport(
      outcome.status === "saved"
        ? { pending: false, notice: `Saved ${outcome.filename}.`, error: null }
        : { pending: false, notice: null, error: outcome.message },
    );
  };
  const interiorGeometry =
    interiorEditing && interiorFocusBox !== null && artboardFrame !== null
      ? interiorOverlayOf({ box: interiorFocusBox.hit.box, placement: placementOf(artboardFrame.id), scale })
      : null;
  const interiorUnit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const applyInteriorInsert = (kind: InteriorInsertKind) => {
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (channel === null || view.frameId === null || interiorSelectedBox === null) return;
    const anchorNode = interiorSnapshotNodeAt(interiorSnapshot, interiorSelectedBox.hit.id);
    const request = interiorInsertRequestOf({
      kind,
      anchorNodeId: interiorSelectedBox.hit.id,
      position: interiorInsertPositionOf(kind, anchorNode?.role ?? null),
    });
    if (request === null) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("insert", interiorSeq.current);
    interiorInsertIdRef.current = requestId;
    setInteriorInsertPending(true);
    channel.insert(requestId, request);
  };
  const applyInteriorStructure = (op: InteriorStructureOp) => {
    const channel = interiorChannel.current;
    const view = interiorView.current;
    if (readOnly || channel === null || view.frameId === null || interiorSelectedBox === null) return;
    if (interiorHitSelectsArtboard(interiorSelectedBox.hit)) return;
    interiorSeq.current += 1;
    const requestId = interiorRequestIdOf("insert", interiorSeq.current);
    interiorInsertIdRef.current = requestId;
    setInteriorInsertPending(true);
    channel.structure(requestId, op, interiorSelectedBox.hit.id);
  };
  interiorStructureRef.current = applyInteriorStructure;
  const toggleInteraction = (frameId: string) => {
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    showFrame(frameId);
    setInteraction((current) => interactionToggle(current, { frameId, pageId: artboardView.pageId }));
  };
  const viewerPath = `/artifact/${encodeURIComponent(initial.artifactId)}`;
  const interiorParent =
    interiorSelectedBox === null ? null : interiorParentSelectionOf(interiorSnapshot, interiorSelectedBox);
  const selectInteriorParent = () => {
    if (interiorParent === null) return;
    setInteriorSelection(interiorParent);
    setInteriorAction(null);
  };
  const textEditingHere = interiorText !== null && artboardFrame !== null && interiorText.frameId === artboardFrame.id;
  const textGeometry =
    textEditingHere && interiorText !== null && artboardFrame !== null
      ? interiorTextToolbarOf({ box: interiorText.hit.box, placement: placementOf(artboardFrame.id), scale })
      : null;
  const textOutline =
    textEditingHere && interiorText !== null && artboardFrame !== null
      ? interiorOverlayOf({ box: interiorText.hit.box, placement: placementOf(artboardFrame.id), scale }).outline
      : null;
  const interiorRectStyle = (rect: { x: number; y: number; width: number; height: number }): CSSProperties => ({
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
  });

  const layerRow = (row: { id: string; label: string }) => {
    const type = nodeTypeOf(row.id);
    return (
      <div
        key={row.id}
        role="button"
        tabIndex={0}
        aria-selected={isSelected(row.id)}
        className={`canvas-layer-row${isSelected(row.id) ? " canvas-layer-row-selected" : ""}`}
        onPointerDown={(event) => startLayerDrag(event, row.id)}
        onPointerMove={onLayerDragMove}
        onPointerUp={endLayerDrag}
        onPointerCancel={cancelLayerDrag}
        onClick={(event) => {
          if (layerDragged.current) return;
          if (event.shiftKey) {
            toggle(row.id);
            return;
          }
          setSelected([row.id]);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (event.shiftKey) {
            toggle(row.id);
            return;
          }
          setSelected([row.id]);
        }}
      >
        <Icon name={type === "text" ? "text" : type === "image" ? "image" : "rect"} className="size-3.5" />
        <span>{row.label}</span>
      </div>
    );
  };

  const handles = (node: SceneNode) =>
    selectedNode?.id === node.id ? (
      <>
        <span
          aria-hidden="true"
          data-handle="width"
          className="canvas-handle canvas-handle-width"
          onPointerDown={(event) => startDrag(event, node, "width")}
        />
        <span
          aria-hidden="true"
          data-handle="height"
          className="canvas-handle canvas-handle-height"
          onPointerDown={(event) => startDrag(event, node, "height")}
        />
        <span
          aria-hidden="true"
          data-handle="both"
          className="canvas-handle canvas-handle-corner"
          onPointerDown={(event) => startDrag(event, node, "both")}
        />
      </>
    ) : null;

  const nodeMarkup = (node: SceneNode, active: boolean, offset: Point = NO_OFFSET) => (
    <div
      key={node.id}
      role="button"
      tabIndex={active ? 0 : -1}
      aria-label={nodeLabel(node)}
      aria-pressed={isSelected(node.id)}
      className={`canvas-node canvas-node-${node.type} ${isSelected(node.id) ? "canvas-node-selected" : ""}`}
      style={nodeStyle(node, offset)}
      onPointerDown={(event) => startDrag(event, node, "move")}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={(event) => {
        event.stopPropagation();
        if (nodeDragged.current) return;
        if (event.shiftKey) {
          toggle(node.id);
          return;
        }
        setSelected([node.id]);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (event.shiftKey) {
          toggle(node.id);
          return;
        }
        setSelected([node.id]);
      }}
    >
      {node.type === "text" ? node.text : null}
      {node.type === "image" ? <span className="canvas-image-label">Image · {node.assetId.slice(0, 12)}</span> : null}
      {node.type === "path" ? (
        <svg aria-hidden="true" width="100%" height="100%" viewBox={`0 0 ${node.w} ${node.h}`} fill="none">
          <path
            d={node.d}
            fill={node.fill ?? "none"}
            stroke={node.stroke ?? "none"}
            strokeWidth={node.strokeWidth ?? 0}
          />
        </svg>
      ) : null}
      {handles(node)}
    </div>
  );

  return (
    <section aria-labelledby="editor-title" className="document-editor canvas-editor">
      <header className="canvas-topbar">
        <Tooltip disableHoverableContent>
          <TooltipTrigger asChild>
            <a className="canvas-topbar-home" href="/library" aria-label="Back to library">
              <Logo withWordmark={false} aria-hidden="true" />
            </a>
          </TooltipTrigger>
          <TooltipContent>Back to library</TooltipContent>
        </Tooltip>
        <h1 className="canvas-topbar-title">
          <Menu
            label="Document"
            width={260}
            trigger={
              <button type="button" className="canvas-topbar-doc">
                <span id="editor-title">{documentTitle}</span>
                <Icon name="chev" className="size-3.5" />
              </button>
            }
          >
            <MenuHead>{revisionNumber === null ? "Unpublished" : `Version ${revisionNumber}`}</MenuHead>
            {owned ? (
              <MenuItem icon="link" onClick={() => setPanel("share")}>
                Share…
              </MenuItem>
            ) : null}
            <MenuItem icon="ext" onClick={() => window.location.assign(viewerHref)}>
              Open in viewer
            </MenuItem>
            <MenuItem
              icon="refresh"
              disabled={busy}
              onClick={() => {
                void reload();
              }}
            >
              Reload from server
            </MenuItem>
            {owned ? (
              <>
                <MenuSeparator />
                <MenuItem icon="trash" danger onClick={() => setPanel("delete")}>
                  Delete…
                </MenuItem>
              </>
            ) : null}
          </Menu>
        </h1>
        <span role="status" aria-live="polite" className="canvas-save-state" data-state={state.status}>
          <span aria-hidden="true" className="canvas-save-dot" />
          {labels[state.status]}
        </span>
        {detail.data === undefined ? null : (
          <span
            className="text-[12px] text-fg-subtle"
            data-publication={state.seq > state.publishedSeq ? "unpublished" : "published"}
            title={
              state.seq > state.publishedSeq
                ? "The viewer keeps showing the published version until this draft is published."
                : "The viewer shows this version."
            }
          >
            {revisionNumber === null
              ? "Not published yet"
              : state.seq > state.publishedSeq
                ? `Unpublished changes · published v${revisionNumber}`
                : `Published · v${revisionNumber}`}
          </span>
        )}
        <button
          type="button"
          className="canvas-topbar-share"
          aria-expanded={systemOpen}
          onClick={() => setSystemOpen((open) => !open)}
        >
          Design system
        </button>
        {owned ? (
          <button type="button" className="canvas-topbar-share" onClick={() => setPanel("share")}>
            Share
          </button>
        ) : null}
      </header>
      {state.status === "conflict" ? (
        <div role="alert" className="editor-notice">
          <p>
            Someone saved a newer version. Your local edits are kept here. Copy them before reloading; neither version
            will be overwritten.
          </p>
          <IconAction
            icon="refresh"
            label="Reload from server (discard local edits)"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
      {state.status === "readonly" ? (
        <div role="status" className="editor-notice">
          <p>Read-only: you do not have editing permission. Autosave is stopped.</p>
        </div>
      ) : null}
      {state.status === "error" ? (
        <div role="alert" className="editor-notice">
          <p>
            {state.code === "too_large"
              ? "This canvas is too large to save (maximum 16 MiB). Remove nodes, then retry."
              : state.code === "reload_required"
                ? "The current version could not be loaded. Reload before editing again."
                : "The save was not confirmed. Your local work remains here. Retry, or reload to check the server version."}
          </p>
          {state.code === "reload_required" ? null : <IconAction icon="refresh" label="Retry save" onClick={retry} />}
          <IconAction
            icon="refresh"
            label="Reload from server"
            onClick={() => {
              void reload();
            }}
          />
        </div>
      ) : null}
      <div className="canvas-workspace">
        <div className="canvas-stage-wrap" ref={stage}>
          <div
            className="canvas-stage"
            onPointerDown={startStageGesture}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerCancel}
          >
            {hasSurface ? (
              <div
                className="canvas-surface"
                style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${scale})` }}
              >
                {guidesVisible && scene.guides !== undefined ? (
                  <div
                    aria-hidden="true"
                    className="canvas-guides"
                    data-guides-kind={scene.guides.kind}
                    style={{ width: layout.width, height: layout.height }}
                  >
                    {guideLines(scene.guides, { w: layout.width, h: layout.height }).map((line, index) => (
                      <span key={index} style={{ left: line.x, top: line.y, width: line.w, height: line.h }} />
                    ))}
                  </div>
                ) : null}
                {frames.map((entry) => {
                  const at = placementOf(entry.id);
                  const active = entry.id === frame?.id;
                  return (
                    <div
                      key={entry.id}
                      className={`canvas-frame${active ? " canvas-frame-active" : ""}`}
                      data-frame-id={entry.id}
                      style={{ left: at.x, top: at.y, width: entry.w, height: entry.h }}
                      onPointerDown={(event) => startFrameDrag(event, entry)}
                      onDoubleClick={(event) => startTextEditAt(event, entry)}
                      onPointerMove={onFramePointerMove}
                      onPointerUp={onFramePointerUp}
                      onPointerCancel={onFramePointerCancel}
                      onPointerLeave={() => {
                        if (entry.id === artboardFrame?.id) clearInteriorHover();
                      }}
                    >
                      {entry.source === undefined ? (
                        frameIsLocked(entry) ? (
                          <span className="canvas-frame-lock">Locked</span>
                        ) : null
                      ) : (
                        <ArtboardHeader
                          name={entry.name}
                          width={entry.w}
                          scale={scale}
                          shown={artboardSelected === entry.id || frameIsInteractive(interaction, entry.id)}
                          selected={artboardSelected === entry.id}
                          locked={frameIsLocked(entry)}
                          live={frameIsInteractive(interaction, entry.id)}
                          ready={entry.source !== undefined}
                          readOnly={readOnly}
                          pageId={entry.page ?? page?.id ?? ""}
                          pages={pages}
                          focusHref={sceneViewHref(viewerPath, {
                            view: "focus",
                            frameId: entry.id,
                            width: 390,
                            page: null,
                          })}
                          playHref={sceneViewHref(viewerPath, {
                            view: "play",
                            frameId: entry.id,
                            width: 390,
                            page: null,
                          })}
                          onInteract={() => toggleInteraction(entry.id)}
                          onToggleLock={() => editScene(setFrameLocked(scene, entry.id, !frameIsLocked(entry)))}
                          onMoveToPage={(pageId) => editScene(assignFramePage(scene, entry.id, pageId))}
                          onExport={() => {
                            showFrame(entry.id);
                            setArtboardSelected(entry.id);
                            setInspectorClosedFor(null);
                          }}
                        />
                      )}
                      {entry.source === undefined ? (
                        entry.nodes.map((node) => nodeMarkup(node, active))
                      ) : (
                        <ArtboardCard
                          designId={initial.artifactId}
                          frame={entry}
                          seq={state.seq}
                          interactive={frameIsInteractive(interaction, entry.id)}
                          textEditing={interiorText !== null && interiorText.frameId === entry.id}
                          interiorChannel={entry.id === artboardFrame?.id ? interiorChannel : undefined}
                          onInteriorReply={onInteriorReply}
                        />
                      )}
                    </div>
                  );
                })}
                {textGeometry === null || textOutline === null || interiorText === null ? null : (
                  <div
                    className="canvas-interior"
                    data-kind="text"
                    data-interior-frame={artboardFrame?.id}
                    style={{ "--canvas-interior-inverse": String(textGeometry.inverse) } as CSSProperties}
                  >
                    <div
                      className="canvas-interior-outline"
                      aria-hidden="true"
                      data-interior-element={interiorText.hit.id}
                      style={interiorRectStyle(textOutline)}
                    />
                    <InteriorTextToolbar
                      edit={interiorText}
                      geometry={textGeometry}
                      onFormat={applyTextFormat}
                      onStop={stopTextEdit}
                    />
                  </div>
                )}
                {visibleNotes.map((node) => nodeMarkup(node, true, layout.origin))}
                {interiorGeometry === null ? null : (
                  <div
                    className="canvas-interior"
                    data-kind={interiorSelectedBox === null ? "hover" : "selected"}
                    data-interior-frame={artboardFrame?.id}
                    style={{ "--canvas-interior-inverse": String(1 / interiorUnit) } as CSSProperties}
                  >
                    <div
                      className={interiorSelectedBox === null ? "canvas-interior-hover" : "canvas-interior-outline"}
                      aria-hidden="true"
                      data-interior-element={interiorFocusBox?.hit.id}
                      data-interior-tag={interiorFocusBox?.hit.tag}
                      data-moving={interiorMoveOffset === null ? undefined : "true"}
                      style={interiorRectStyle(
                        interiorMoveOffset === null
                          ? interiorGeometry.outline
                          : {
                              x: interiorGeometry.outline.x + interiorMoveOffset.x,
                              y: interiorGeometry.outline.y + interiorMoveOffset.y,
                              width: interiorGeometry.outline.width,
                              height: interiorGeometry.outline.height,
                            },
                      )}
                    />
                    {interiorSelectedBox === null || textEditingHere ? null : (
                      <>
                        {interiorGeometry.handles.map((handle) => (
                          <span
                            key={handle.corner}
                            className="canvas-interior-handle"
                            data-corner={handle.corner}
                            aria-hidden="true"
                            style={interiorRectStyle(handle.rect)}
                          />
                        ))}
                        <ElementBar
                          tag={interiorSelectedBox.hit.tag}
                          left={interiorGeometry.quickBar.left}
                          top={interiorGeometry.quickBar.top}
                          anchor={interiorGeometry.quickBar.anchor}
                          inverse={1 / interiorUnit}
                          busy={interiorInsertPending}
                          readOnly={readOnly}
                          canSelectParent={interiorParent !== null}
                          canEditText={interiorElementHasTextOf(
                            interiorSnapshotNodeAt(interiorSnapshot, interiorSelectedBox.hit.id),
                          )}
                          onSelectParent={selectInteriorParent}
                          onEditText={() => beginTextEdit(interiorSelectedBox.hit)}
                          onInsert={applyInteriorInsert}
                          onStructure={applyInteriorStructure}
                        />
                      </>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="canvas-empty" role="status">
                This canvas has no frames yet.
              </p>
            )}
          </div>
          {marquee === null ? null : (
            <div
              aria-hidden="true"
              className="canvas-marquee"
              style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
            />
          )}
          <nav aria-label="Design pages" className="canvas-pages-panel">
            <div className="canvas-pages-head">
              <h2 className="canvas-pages-title">Pages</h2>
              <span aria-hidden="true" className="canvas-pages-count">
                {pages.length}
              </span>
              <IconAction icon="plus" label="New page" disabled={readOnly} onClick={createPage} />
            </div>
            {pages.length === 0 ? (
              <div className="canvas-pages-empty">
                <p>One canvas, no pages yet. Pages keep a large design organized.</p>
                <button type="button" className="canvas-page-action" disabled={readOnly} onClick={createPage}>
                  Organize in pages
                </button>
              </div>
            ) : (
              <ol className="canvas-pages-list">
                {pages.map((entry, index) => {
                  const current = entry.id === page?.id;
                  return (
                    <li key={entry.id}>
                      <div className="canvas-page-line" data-active={current ? "true" : undefined}>
                        <button
                          type="button"
                          className="canvas-page-row"
                          aria-current={current ? "true" : undefined}
                          title={entry.name}
                          onClick={() => showPage(entry.id)}
                        >
                          <span className="canvas-page-name">{entry.name}</span>
                          <span className="canvas-page-count">{pageItemCount(entry.id)}</span>
                        </button>
                        {current ? (
                          <button
                            type="button"
                            className="canvas-page-more"
                            aria-label="Page actions"
                            aria-expanded={pageActionsOpen}
                            aria-controls={`page-actions-${entry.id}`}
                            onClick={() => setPageActionsOpen((open) => !open)}
                          >
                            <Icon name="more" className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                      {current && pageActionsOpen ? (
                        <div
                          id={`page-actions-${entry.id}`}
                          role="group"
                          aria-label="Page actions"
                          className="canvas-page-actions"
                        >
                          <label className="canvas-page-field">
                            Page name
                            <input
                              value={entry.name}
                              aria-label="Page name"
                              disabled={readOnly}
                              onChange={(event) => renamePage(event.target.value)}
                            />
                          </label>
                          <div className="canvas-page-actions-row">
                            <IconAction
                              icon="chev"
                              className="canvas-page-step canvas-page-up"
                              label="Move page up"
                              disabled={readOnly || index === 0}
                              onClick={() => movePage(-1)}
                            />
                            <IconAction
                              icon="chev"
                              className="canvas-page-step"
                              label="Move page down"
                              disabled={readOnly || index === pages.length - 1}
                              onClick={() => movePage(1)}
                            />
                            <IconAction
                              icon="trash"
                              className="canvas-page-step canvas-page-remove"
                              label="Remove page"
                              disabled={readOnly || !canRemoveScenePage(scene, entry.id)}
                              onClick={dropPage}
                            />
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
            <button
              type="button"
              className="canvas-panel-toggle"
              aria-expanded={canvasActionsOpen}
              aria-controls="canvas-actions"
              onClick={() => setCanvasActionsOpen((open) => !open)}
            >
              <Icon name="more" className="size-3.5" />
              <span className="canvas-panel-toggle-label">Canvas actions</span>
              <Icon name="chev" className="canvas-panel-chev size-3.5" />
            </button>
            {canvasActionsOpen ? (
              <div id="canvas-actions" role="group" aria-label="Canvas actions" className="canvas-panel-secondary">
                <p className="canvas-panel-heading">Selection</p>
                <div className="canvas-selection-row">
                  <IconAction
                    icon="lock"
                    label={frame !== null && frameIsLocked(frame) ? "Unlock artboard" : "Lock artboard"}
                    aria-pressed={frame !== null && frameIsLocked(frame)}
                    className={frame !== null && frameIsLocked(frame) ? "canvas-lock-on" : undefined}
                    disabled={readOnly || frame === null}
                    onClick={toggleFrameLock}
                  />
                  <span className="canvas-selection-name">{frame?.name ?? "No artboard"}</span>
                </div>
                <label className="canvas-page-field">
                  Move to
                  <select
                    aria-label="Move selection to page"
                    value={frame?.page ?? page?.id ?? ""}
                    disabled={readOnly || pages.length === 0}
                    onChange={(event) => assignSelectionToPage(event.target.value)}
                  >
                    {pages.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="canvas-panel-heading">Layers</p>
                {frame === null ? null : (
                  <div role="group" aria-label="Layers" className="canvas-layers-list">
                    {layerRowList.length === 0 ? (
                      <p className="canvas-layers-empty">This artboard has no nodes yet.</p>
                    ) : (
                      layerRowList.map(layerRow)
                    )}
                  </div>
                )}
                {looseRowList.length === 0 ? null : (
                  <div role="group" aria-label="Canvas layers" className="canvas-layers-list canvas-layers-loose">
                    <p className="canvas-layers-heading">Canvas</p>
                    {looseRowList.map(layerRow)}
                  </div>
                )}
                <p className="canvas-layers-hint">Drag to reorder · Alt+↑/↓ moves the selection</p>
                {interiorMoveRefusal === null ? null : (
                  <p role="status" className="canvas-interior-notice">
                    {interiorMoveRefusal}
                  </p>
                )}
                {interiorKey === null ? null : (
                  <InteriorLayers
                    key={interiorKey}
                    snapshot={interiorSnapshot}
                    selectedNodeId={interiorSelection === null ? null : interiorSelection.hit.id}
                    onMoveNode={requestInteriorMove}
                    onMoveRefusal={(failure: InteriorMoveFailure) =>
                      setInteriorMoveRefusal(interiorMoveRefusalOf(failure))
                    }
                    onSelectNode={(id) => {
                      const ancestorHit = interiorSelection?.hit ?? null;
                      const base =
                        ancestorHit !== null && ancestorHit.id === id
                          ? ancestorHit
                          : ({
                              id,
                              ancestors: [],
                              tag: "",
                              box: { x: 0, y: 0, w: 0, h: 0 },
                            } as unknown as InteriorHitTest);
                      setInteriorSelection({
                        frameId: artboardView.frameId ?? "",
                        pageId: artboardView.pageId,
                        hit: base,
                      });
                    }}
                  />
                )}
              </div>
            ) : null}
          </nav>
          {interactiveArtboard === null ? null : (
            <div className="canvas-artboard-exit" role="status" data-artboard-exit={interactiveArtboard.id}>
              <span aria-hidden="true" className="canvas-artboard-exit-dot" />
              <p className="canvas-artboard-exit-label">
                Interacting with <strong>{interactiveArtboard.name}</strong>
              </p>
              <ToolbarButton
                label="Back to editing"
                showLabel
                shortcut="Esc"
                className="canvas-artboard-exit-action"
                onClick={() => setInteraction(null)}
              />
            </div>
          )}
          <Toolbar label="Edit" floating className="canvas-pill">
            <ToolbarButton
              label="Add text"
              icon="text"
              disabledReason={readOnly ? "This design is read only" : frame === null ? "Add a frame first" : undefined}
              onClick={() => add("text")}
            />
            <ToolbarButton
              label="Add rectangle"
              icon="rect"
              disabledReason={readOnly ? "This design is read only" : frame === null ? "Add a frame first" : undefined}
              onClick={() => add("rect")}
            />
            {selected.length > 1 ? (
              <>
                <ToolbarSeparator />
                <span aria-live="polite" className="canvas-pill-count">
                  {selected.length} selected
                </span>
                <ToolbarButton
                  label="Bring selection to front"
                  icon="front"
                  disabledReason={readOnly ? "This design is read only" : undefined}
                  onClick={bringSelectedToFront}
                />
                <ToolbarButton
                  label="Send selection to back"
                  icon="back"
                  disabledReason={readOnly ? "This design is read only" : undefined}
                  onClick={sendSelectedToBack}
                />
                <ToolbarButton
                  label="Delete selection"
                  icon="trash"
                  tone="danger"
                  shortcut="Del"
                  disabledReason={readOnly ? "This design is read only" : undefined}
                  onClick={removeSelected}
                />
              </>
            ) : null}
          </Toolbar>
          <div role="group" aria-label="Canvas zoom" className="canvas-zoom">
            <IconAction icon="min" label="Zoom out" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 0.8)} />
            <output aria-label="Zoom level">{zoomLevel}%</output>
            <IconAction icon="plus" label="Zoom in" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 1.25)} />
            <IconAction icon="max" label="Fit surface" aria-pressed={fitted} onClick={() => setFitted(true)} />
          </div>
          {helpOpen ? <ShortcutsPanel onClose={() => setHelpOpen(false)} /> : null}
          {systemOpen ? (
            <DesignSystemPanel
              scene={scene}
              frame={frame}
              disabled={readOnly}
              onChange={commitOverrides}
              onClose={() => setSystemOpen(false)}
            />
          ) : null}
          <div className="canvas-guides-menu">
            <Menu
              label="Alignment guides"
              trigger={
                <button type="button" className="canvas-help canvas-guides-button" aria-label="Alignment guides">
                  <Icon name="grid" className="size-4" />
                </button>
              }
            >
              <MenuHead>Alignment guides</MenuHead>
              <MenuItem checked={scene.guides === undefined} disabled={readOnly} onClick={() => chooseGuides("")}>
                No guides
              </MenuItem>
              <MenuItem
                checked={scene.guides?.kind === "columns"}
                disabled={readOnly}
                onClick={() => chooseGuides("columns")}
              >
                Columns
              </MenuItem>
              <MenuItem
                checked={scene.guides?.kind === "rows"}
                disabled={readOnly}
                onClick={() => chooseGuides("rows")}
              >
                Rows
              </MenuItem>
              <MenuItem
                checked={scene.guides?.kind === "grid"}
                disabled={readOnly}
                onClick={() => chooseGuides("grid")}
              >
                Grid
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                checked={guidesVisible}
                disabled={scene.guides === undefined}
                onClick={() => setGuidesVisible((visible) => !visible)}
              >
                Show guides
              </MenuItem>
            </Menu>
          </div>
          <button
            type="button"
            className="canvas-help"
            aria-label="Keyboard shortcuts"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen((open) => !open)}
          >
            ?
          </button>
        </div>
        {!inspectorShown ? null : selectedNode?.type === "text" ? (
          <TextInspector
            node={selectedNode}
            disabled={readOnly}
            onChange={(patch) => {
              trackTextEdit();
              update(updateTextNode(session.current?.state.scene ?? scene, selectedNode.id, patch));
            }}
            onEndEdit={endTextEdit}
            onRemove={removeSelected}
            onClose={closeInspector}
          />
        ) : interiorAppearanceNode !== null ? (
          <ElementInspector
            node={interiorAppearanceNode}
            disabled={readOnly}
            interiorAction={interiorAction}
            interiorAppearance={interiorAppearance}
            onInteriorAppearance={applyInteriorAppearance}
            onClose={closeInspector}
          >
            {interiorPanelNode === null ? null : (
              <InteriorProperties
                node={interiorPanelNode}
                digest={interiorSnapshot?.digest ?? null}
                disabled={readOnly || !interiorEditing}
                pending={interiorPatchPending}
                refusal={interiorPatchRefusal}
                exportPending={interiorExport.pending}
                exportNotice={interiorExport.notice}
                exportError={interiorExport.error}
                onPatch={(ops) => requestInteriorPatch(interiorPanelNode.id, ops)}
                onClose={() => setInteriorAction(null)}
                onExport={(request) => void runInteriorExport(request)}
              />
            )}
          </ElementInspector>
        ) : artboardFrame !== null ? (
          <ArtboardInspector
            name={artboardFrame.name}
            width={artboardFrame.w}
            height={artboardFrame.h}
            locked={frameIsLocked(artboardFrame)}
            pageId={artboardFrame.page ?? page?.id ?? ""}
            pages={pages}
            disabled={readOnly}
            exportPending={interiorExport.pending}
            exportNotice={interiorExport.notice}
            exportError={interiorExport.error}
            onToggleLock={toggleFrameLock}
            onMoveToPage={assignSelectionToPage}
            onExport={(exportScale) => void runInteriorExport({ target: "artboard", scale: exportScale })}
            onClose={closeInspector}
          />
        ) : null}
      </div>
      {panel === "share" ? (
        <ShareModal artifactId={initial.artifactId} title={documentTitle} onClose={() => setPanel(null)} />
      ) : null}
      {panel === "delete" ? (
        <DeleteModal
          artifact={{ id: initial.artifactId, title: documentTitle, kind: "canvas" }}
          onDeleted={() => {
            void invalidateLibrary(client);
            window.location.assign("/library");
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}
    </section>
  );
}

const SHORTCUTS: { group: string; rows: [string, string][] }[] = [
  {
    group: "Edit",
    rows: [
      ["Undo", "Ctrl/⌘ Z"],
      ["Redo", "Ctrl/⌘ ⇧ Z"],
      ["Delete selection", "Del / ⌫"],
      ["Deselect", "Esc"],
      ["Move layer up / down", "Alt ↑ / Alt ↓"],
      ["Add to selection", "⇧ Click"],
    ],
  },
  {
    group: "Navigate",
    rows: [
      ["Previous / next frame", "← / →"],
      ["Previous / next frame", "PgUp / PgDn"],
      ["Pan", "Wheel · ⇧ Wheel"],
      ["Pan by dragging", "Space + drag"],
      ["Pan by dragging", "Middle button"],
      ["Zoom", "Ctrl/⌘ + Wheel"],
      ["Show shortcuts", "?"],
    ],
  },
];

function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  return (
    <section role="dialog" aria-label="Keyboard shortcuts" className="canvas-shortcuts">
      <div className="canvas-shortcuts-head">
        <h2>Keyboard shortcuts</h2>
        <IconAction icon="x" label="Close shortcuts" onClick={onClose} />
      </div>
      {SHORTCUTS.map((section) => (
        <div key={section.group} className="canvas-shortcuts-group">
          <h3 className="caps">{section.group}</h3>
          <dl>
            {section.rows.map(([label, keys]) => (
              <div key={`${label}-${keys}`}>
                <dt>{label}</dt>
                <dd>
                  <Kbd>{keys}</Kbd>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
