import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate } from "@tanstack/react-router";

import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import type { ArtifactStatus, ArtifactStatusAction } from "../lib/artifact-status.ts";
import { ActionBar } from "@/components/chrome/action-bar.tsx";
import { StagePill } from "@/components/chrome/stage-pill.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { useIdleBars } from "@/components/chrome/use-idle-bars.ts";
import { usePlayFullscreen } from "@/components/chrome/use-play-fullscreen.ts";
import { narrowPanelViewport, type ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { canvasSearch, type CanvasRoute } from "../lib/route-search.ts";
import { canvasAddressOf } from "./canvas-address.ts";
import { compareActive } from "../revisions/version-compare-model.ts";
import { VersionCompare } from "../revisions/version-compare.tsx";
import { VersionHistoryPanel } from "../revisions/version-history-panel.tsx";
import { useRestoreVersion } from "../revisions/use-restore-version.ts";
import { useVersionHistory } from "../revisions/use-version-history.ts";
import { canvasPickNoticeShownOf, interiorCommentAutoResolveOf } from "./interior-comments.ts";
import { interiorLayersNarrowOf } from "./interior-layers.ts";
import {
  frameArtboardModeOf,
  frameNodesOf,
  type ArtboardViewportWidth,
  type Scene,
  type SceneFrame,
} from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";
import { interactionHeldOn } from "./artboard-interaction.ts";
import { artboardPreviewKeyOf, designSystemSignatureOf } from "./artboard-preview.ts";
import { frameCarriesInlineArtboard, frameIsLocked, layerRows, locateNode } from "./scene-api.ts";
import { ARTBOARD_LOCKED_REASON, nodesEditControlOf } from "./canvas-lock.ts";
import {
  inspectorUnavailableReasonOf,
  type InspectorLoadStatus,
  type InspectorSelection,
} from "./inspector/inspector-layout.ts";
import { unionArea, type SurfaceArea } from "./canvas-zoom.ts";
import {
  CANVAS_COMMENT_DRAFT_REASON,
  CANVAS_LOCKED_REASON,
  canvasArrangeOf,
  canvasLayerDragOf,
  publishedExportRevisionOf,
  canvasLockedReason,
  type CanvasAccess,
  type CanvasControls,
  type CanvasPreviewStatus,
} from "./canvas-access.ts";
import { canvasBarFew, canvasBarItems, type CanvasTool } from "./canvas-tools.ts";
import { DesignSystemPanel } from "./design-system-panel.tsx";
import { LayersPanel } from "./chrome/LayersPanel.tsx";
import { PagesPanel } from "./chrome/PagesPanel.tsx";
import { CanvasBar } from "./chrome/CanvasBar.tsx";
import { TopBar } from "./chrome/TopBar.tsx";
import { ZoomControl } from "./chrome/ZoomControl.tsx";
import { SceneCommentDock } from "./scene-comment-dock.tsx";
import { SceneComments, toggleSceneCommenting } from "./scene-comments.tsx";
import { SceneCommentsPanel } from "./scene-comments-panel.tsx";
import { useSceneComments } from "./hooks/useSceneComments.ts";
import { CanvasInspector } from "./inspector/CanvasInspector.tsx";
import { PropertiesPanel } from "./inspector/PropertiesPanel.tsx";
import { PropertiesToggle } from "./chrome/PropertiesToggle.tsx";
import { propertiesTargetExists, propertiesTargetOf, propertiesVisibilityOf } from "./properties-target.ts";
import { interiorElementHasTextOf, interiorParentSelectionOf, interiorSnapshotNodeAt } from "./interior-selection.ts";
import { ARTBOARD_HEADER_SCREEN_PX, selectionBarRectOf } from "./selection-rect.ts";
import { CanvasSelectionBar } from "./stage/CanvasSelectionBar.tsx";
import type { SelectionBarHandlers } from "./stage/SelectionBar.tsx";
import { canvasPlayBarItems } from "./canvas-play-tools.ts";
import { CanvasStage } from "./stage/CanvasStage.tsx";
import type { CanvasAgentView } from "./stage/AgentReservations.tsx";
import { PlayMode } from "./stage/PlayMode.tsx";
import { useNodeRenderers } from "./stage/useNodeRenderers.tsx";
import { useCanvasToolShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { useCanvasPlayShortcuts } from "./hooks/useCanvasNavigationShortcuts.ts";
import { useAddressCentering } from "./hooks/useAddressCentering.ts";
import { useCompareEntry } from "./hooks/useCompareEntry.ts";
import { usePropertiesFocus } from "./hooks/usePropertiesFocus.ts";
import { useTextEditFocus } from "./hooks/useTextEditFocus.ts";
import { useInteractionFocus } from "./hooks/useInteractionFocus.ts";
import { usePickingEntry } from "./hooks/usePickingEntry.ts";
import { usePlayMode } from "./hooks/usePlayMode.ts";
import { canvasSceneViewOf, type CanvasView } from "./hooks/useCanvasView.ts";
import type { InteriorEdits } from "./hooks/useInteriorEdits.ts";
import type { InteriorSession } from "./hooks/useInteriorSession.ts";
import { useArtboardCommands } from "./hooks/useArtboardCommands.ts";
import { useArtboardExport } from "./hooks/useArtboardExport.ts";
import type { StageGestures } from "./hooks/useStageGestures.ts";
import type { useSceneActions } from "./hooks/useSceneActions.ts";
import type { useSceneHistory } from "./hooks/useSceneHistory.ts";
import type { useViewport } from "./hooks/useViewport.ts";
import type { SceneAutosave } from "./scene-autosave.ts";

type SceneActions = ReturnType<typeof useSceneActions>;

type SceneHistory = ReturnType<typeof useSceneHistory>;

type CanvasViewport = ReturnType<typeof useViewport>;

const noopHistory = (): void => {};

export type CanvasWorkspaceEditing = {
  readonly suppressedReload: (frame: SceneFrame) => boolean;
  readonly removedElement: { current: string | null };
  readonly savedVersion: (frameId: string) => string | null;
  readonly reloadVersion: (frameId: string) => string | null;
};

export type CanvasWorkspaceProps = {
  readonly route?: CanvasRoute;
  readonly panel: ArtifactPanelController;
  readonly publishedArtboards?: boolean;
  readonly liveShareable?: boolean;
  readonly liveFrameDigests?: Readonly<Record<string, string | null>>;
  readonly access: CanvasAccess;
  readonly controls: CanvasControls;
  readonly documentTitle: string;
  readonly revisionNumber: number | null;
  readonly canDelete: boolean;
  readonly topControls: ArtifactControls;
  readonly sceneWrites: boolean;
  readonly status: ArtifactStatus;
  readonly statusActions: Partial<Record<ArtifactStatusAction, () => void>>;
  readonly artifactId: string;
  readonly revisionId: string | null;
  readonly scene: Scene;
  readonly stage: RefObject<HTMLDivElement | null>;
  readonly viewport: CanvasViewport;
  readonly view: CanvasView;
  readonly navigation: SceneActions;
  readonly interior: InteriorSession;
  readonly edits?: InteriorEdits;
  readonly gestures: StageGestures;
  readonly session: RefObject<SceneAutosave | null>;
  readonly update: (next: Scene) => void;
  readonly editScene: (next: Scene) => void;
  readonly trackTextEdit: SceneHistory["trackTextEdit"];
  readonly endTextEdit: () => void;
  readonly commitOverrides: SceneHistory["commitOverrides"];
  readonly undo?: () => void;
  readonly redo?: () => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly historyBusy?: boolean;
  readonly historyNotice?: SceneHistory["historyNotice"];
  readonly onDiscardHistoryStep?: () => void;
  readonly editing?: CanvasWorkspaceEditing;
  readonly agent?: CanvasAgentView | null;
  readonly selectArtboard: (id: string) => void;
  readonly lockNotice?: string | null;
  readonly onLockedAttempt?: () => void;
  readonly interiorWriteCode?: string | null;
};

const CANVAS_ROUTE: CanvasRoute = {
  view: "canvas",
  frame: null,
  page: null,
  width: DEFAULT_ARTBOARD_VIEWPORT,
  revision: null,
  compare: null,
};

export function CanvasWorkspace({
  route = CANVAS_ROUTE,
  panel,
  publishedArtboards = false,
  liveShareable = false,
  liveFrameDigests,
  access,
  controls,
  documentTitle,
  revisionNumber,
  canDelete,
  topControls,
  sceneWrites,
  status,
  statusActions,
  artifactId,
  revisionId,
  scene,
  stage,
  viewport,
  view,
  navigation,
  interior,
  edits,
  gestures,
  session,
  update,
  editScene,
  trackTextEdit,
  endTextEdit,
  commitOverrides,
  undo = noopHistory,
  redo = noopHistory,
  canUndo = false,
  canRedo = false,
  historyBusy = false,
  historyNotice = null,
  onDiscardHistoryStep,
  editing,
  agent,
  selectArtboard,
  lockNotice = null,
  onLockedAttempt,
  interiorWriteCode = null,
}: CanvasWorkspaceProps) {
  const [pagesOpen, setPagesOpen] = useState(false);
  const [barOverlayOpen, setBarOverlayOpen] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<
    Readonly<
      Record<
        string,
        { readonly status: CanvasPreviewStatus; readonly key: string | null; readonly html: string | null }
      >
    >
  >({});
  const reportPreviewStatus = useCallback(
    (frameId: string, status: CanvasPreviewStatus, key: string | null, html: string | null = null) => {
      setPreviewStatus((current) => {
        const previous = current[frameId];
        const nextHtml = status === "ready" ? html : null;
        if (previous?.status === status && previous.key === key && previous.html === nextHtml) return current;
        return { ...current, [frameId]: { status, key, html: nextHtml } };
      });
    },
    [],
  );
  const [dismissRequest, setDismissRequest] = useState(0);
  const playing = route.view === "play";
  const playStage = useRef<HTMLDivElement | null>(null);
  const fullscreen = usePlayFullscreen({ active: playing });
  const idleBars = useIdleBars({ active: playing });
  const { tool, setTool, claimPage } = gestures;
  const comparing = compareActive(route.revision, route.compare);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const {
    activePage,
    setActivePage,
    activeFrame,
    setActiveFrame,
    selected,
    setSelected,
    artboardSelected,
    setArtboardSelected,
    marquee,
    setMarquee,
    interaction,
    setInteraction,
    guidesVisible,
    setGuidesVisible,
  } = view;
  const {
    showPage,
    createPage,
    renamePage,
    movePage,
    dropPage,
    pageRemoveBlocked,
    assignSelectionToPage,
    toggleFrameLock,
    chooseGuides,
    toggle,
    add,
    removeSelected,
    bringSelectedToFront,
    sendSelectedToBack,
    showFrame,
  } = navigation;
  const {
    viewport: viewportBox,
    fitted,
    setFitted,
    layout,
    hasSurface,
    scale,
    view: stageView,
    placementOf,
    zoomAt,
    zoomTo,
    fitBox,
    freezeView,
  } = viewport;
  const sceneComments = useSceneComments({
    artifactId,
    revisionId: revisionId ?? "",
    scene,
    kind: "canvas",
    layoutKey: playing ? `play:${route.width}` : `${stageView.x}:${stageView.y}:${scale}`,
    panel,
    showResolved,
    onShowResolvedChange: setShowResolved,
    canCreate: topControls.comment.kind === "enabled",
    autoResolve: interiorCommentAutoResolveOf({
      live: route.revision === null && route.compare === null,
      editable: !controls.editLocked,
      canResolve: topControls.resolve.kind === "enabled",
    }),
    interior,
    stageRef: playing ? playStage : stage,
  });
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, activePage, activeFrame);
  useLayoutEffect(() => claimPage(page?.id ?? null), [claimPage, page?.id]);
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const selectedNode = selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const isSelected = (id: string) => selected.includes(id);
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  useEffect(() => {
    setInteraction((current) => interactionHeldOn(current, artboardView));
  }, [artboardView.frameId, artboardView.pageId]);
  const expirePicks = sceneComments.expirePicks;
  useEffect(() => {
    expirePicks();
  }, [artboardView.frameId, expirePicks]);
  const publishedRevisionId = publishedExportRevisionOf({
    publishedArtboards,
    displayedRevisionId: revisionId,
    liveShareable,
  });
  const interiorKey =
    frame === null ? null : artboardPreviewKeyOf(artifactId, frame, systemSignature, publishedRevisionId);
  const layerDrag = canvasLayerDragOf(controls) && topControls.edit.kind === "enabled";
  const { layerRow, nodeMarkup } = useNodeRenderers({
    scene,
    isSelected,
    toggle,
    setSelected,
    selectedNode,
    gestures,
    controls,
    layerDrag,
    sceneWrites,
    update,
    session,
    trackTextEdit,
    endTextEdit,
    onLockedAttempt,
  });
  const zoomLevel = Math.round(scale * 100);
  const zoomSelectionBox = useMemo(() => {
    const areaOfFrame = (target: SceneFrame | null): SurfaceArea | null => {
      if (target === null) return null;
      const at = placementOf(target.id);
      return { x: at.x, y: at.y, w: target.w, h: target.h };
    };
    const artboard = areaOfFrame(frames.find((entry) => entry.id === artboardSelected) ?? null);
    if (artboard !== null) return artboard;
    const nodes = unionArea(
      selected.flatMap((id) => {
        const located = locateNode(scene, id);
        if (located === null) return [];
        const at =
          located.frame === null ? { x: -layout.origin.x, y: -layout.origin.y } : placementOf(located.frame.id);
        return [{ x: at.x + located.node.x, y: at.y + located.node.y, w: located.node.w, h: located.node.h }];
      }),
    );
    return nodes;
  }, [artboardSelected, frames, layout.origin.x, layout.origin.y, placementOf, scene, selected]);
  const layerRowList = useMemo(
    () => (pagesOpen && frame !== null ? layerRows({ nodes: frameNodesOf(frame) }) : []),
    [pagesOpen, frame],
  );
  const looseRowList = useMemo(() => (pagesOpen ? layerRows({ nodes: visibleNotes }) : []), [pagesOpen, visibleNotes]);
  const pageHome = pages[0]?.id;
  const pageItemCount = (id: string): number =>
    scene.frames.filter((entry) => (entry.page ?? pageHome) === id).length +
    (scene.nodes ?? []).filter((entry) => (entry.page ?? pageHome) === id).length;
  const viewerHref = `/artifact/${encodeURIComponent(artifactId)}`;
  const navigate = useNavigate();
  const keptSearch = useCallback(
    (patch: {
      view?: "canvas" | "play" | null;
      frame?: string | null;
      page?: string | null;
      width?: ArtboardViewportWidth | null;
      revision?: string | null;
      compare?: string | null;
    }) =>
      canvasSearch({
        view: route.view,
        frame: route.frame,
        page: route.page,
        width: route.width,
        revision: route.revision,
        compare: route.compare,
        embed: route.embed ?? null,
        ...patch,
      }),
    [route.compare, route.embed, route.frame, route.page, route.revision, route.view, route.width],
  );
  const openRevision = useCallback(
    (revisionId: string | null) => {
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ revision: revisionId, compare: null }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate],
  );
  const exitCompare = useCallback(
    (nextRevision: string | null) => {
      setSelected([]);
      setArtboardSelected(null);
      setInteraction(null);
      if (panel.panel === "history") panel.close();
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "canvas", frame: null, compare: null, revision: nextRevision }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, panel, setArtboardSelected, setInteraction, setSelected],
  );
  const history = useVersionHistory(artifactId);
  const currentVersionId = history.versions[0]?.id ?? null;
  const restoreVersion = useRestoreVersion({
    artifactId,
    currentId: currentVersionId,
    onRestored: () => {
      if (comparing) exitCompare(null);
      else openRevision(null);
    },
  });
  const returnToCurrent = () => {
    if (comparing) exitCompare(null);
    else openRevision(null);
  };
  const selectedArtboardForExport = interior.artboardFrame;
  const selectedExportKey =
    selectedArtboardForExport === null
      ? null
      : artboardPreviewKeyOf(artifactId, selectedArtboardForExport, systemSignature, publishedRevisionId);
  const selectedPreview = selectedArtboardForExport === null ? undefined : previewStatus[selectedArtboardForExport.id];
  const liveExportHtml =
    selectedPreview !== undefined && selectedPreview.status === "ready" && selectedPreview.key === selectedExportKey
      ? (selectedPreview.html ?? null)
      : null;
  const runInteriorExport = useArtboardExport({
    artifactId,
    documentTitle,
    publishedArtboards,
    publishedRevision: publishedRevisionId,
    liveShareable,
    liveFrameDigests,
    liveHtml: liveExportHtml,
    sourceKey: interiorKey,
    interior,
  });
  const address = canvasAddressOf(scene, {
    frame: route.view === "canvas" && !comparing ? route.frame : null,
    page: route.page,
  });
  useAddressCentering({
    route,
    comparing,
    address,
    frame,
    viewport,
    viewportBox,
    setActivePage,
    setActiveFrame,
    setArtboardSelected,
  });
  const {
    presentFrame,
    presentFrames,
    presentIndex,
    onLastPresent,
    closePresent,
    enterPlay,
    setPlayWidth,
    stepPresent,
    restartPlay,
  } = usePlayMode({ route, playing, scene, pages, artifactId, navigate, keptSearch });
  const { interiorSelection, clearInteriorSelection } = interior;
  const commentDraftOpen = sceneComments.draft !== null || sceneComments.interiorComposing;
  const element = interiorSelection !== null && interiorSelection.frameId === frame?.id ? interiorSelection : null;
  const elementSnapshot =
    element !== null && interior.interiorSnapshotFrame === element.frameId ? interior.interiorSnapshot : null;
  const elementNode = element === null ? null : interiorSnapshotNodeAt(elementSnapshot, element.hit.id);
  const elementRead =
    element === null
      ? "ready"
      : interior.interiorSnapshot !== null && interior.interiorSnapshotFrame === element.frameId
        ? elementNode !== null
          ? "ready"
          : interior.interiorReading
            ? "reading"
            : "missing"
        : interior.interiorReadFailure !== null && interior.interiorReadFailure.frameId === element.frameId
          ? "missing"
          : "reading";
  const elementFrameName =
    element === null ? null : (frames.find((entry) => entry.id === element.frameId)?.name ?? null);
  const propertiesTarget = propertiesTargetOf({
    scene,
    frames,
    notes: visibleNotes,
    selected,
    element,
    elementRead,
    artboardSelected,
    snapshot: elementSnapshot,
    artboardName: elementFrameName,
  });
  const inspectorNodes = selected.flatMap((id) => {
    const located = locateNode(scene, id);
    if (located === null) return [];
    const here =
      located.frame === null
        ? visibleNotes.some((entry) => entry.id === id)
        : frames.some((entry) => entry.id === located.frame?.id);
    return here ? [located.node] : [];
  });
  const inspectorSelection: InspectorSelection =
    inspectorNodes.length > 0
      ? { kind: "nodes", nodes: inspectorNodes }
      : propertiesTarget.kind === "artboard"
        ? { kind: "artboard", frame: propertiesTarget.frame }
        : propertiesTarget.kind === "element"
          ? { kind: "element", snapshot: elementSnapshot, nodeId: propertiesTarget.nodeId }
          : { kind: "none" };
  const inspectorNodeIds = inspectorNodes.map((entry) => entry.id);
  const inspectorLocked =
    propertiesTarget.kind === "artboard"
      ? frameIsLocked(propertiesTarget.frame)
      : propertiesTarget.kind === "element"
        ? frameIsLocked(frames.find((entry) => entry.id === propertiesTarget.frameId) ?? null)
        : inspectorNodeIds.length > 0
          ? nodesEditControlOf({ kind: "enabled" }, scene, inspectorNodeIds).kind === "blocked"
          : false;
  const inspectorLoad: InspectorLoadStatus =
    propertiesTarget.kind === "element"
      ? propertiesTarget.state === "reading"
        ? { status: "loading" }
        : propertiesTarget.state === "missing"
          ? {
              status: "unavailable",
              reason: inspectorUnavailableReasonOf(
                interior.interiorReadFailure?.frameId === propertiesTarget.frameId
                  ? interior.interiorReadFailure.reason
                  : null,
              ),
            }
          : { status: "ready" }
      : { status: "ready" };
  const inspectorElementSize =
    propertiesTarget.kind === "element" &&
    interiorSelection !== null &&
    interiorSelection.frameId === propertiesTarget.frameId
      ? {
          w: Math.round(interiorSelection.hit.box.width),
          h: Math.round(interiorSelection.hit.box.height),
        }
      : null;
  const properties = propertiesVisibilityOf(panel.panel, {
    playing,
    comparing,
    interacting: interaction !== null,
    commenting: sceneComments.selecting || commentDraftOpen,
  });
  const propertiesPanelRef = useRef<HTMLElement | null>(null);
  const propertiesToggleRef = useRef<HTMLButtonElement | null>(null);
  const lastTarget = useRef(propertiesTarget);
  const removedElement = editing?.removedElement;
  const targetGone =
    !propertiesTargetExists(scene, lastTarget.current) || removedElement?.current === lastTarget.current.key;
  const { closeProperties, focusCanvas } = usePropertiesFocus({
    contentKey: `${propertiesTarget.key}:${propertiesTarget.kind === "element" ? propertiesTarget.state : ""}:${sceneWrites}`,
    targetGone,
    panelRef: propertiesPanelRef,
    toggleRef: propertiesToggleRef,
    stage,
    close: panel.close,
  });
  useTextEditFocus({ text: interior.interiorText, focus: focusCanvas });
  const { propertyEdits } = interior;
  useLayoutEffect(() => {
    lastTarget.current = propertiesTarget;
    if (removedElement !== undefined && removedElement.current !== propertiesTarget.key) removedElement.current = null;
  });
  useLayoutEffect(
    () => () => {
      propertyEdits.flush();
    },
    [propertiesTarget.key, properties.visible, propertyEdits],
  );
  const propertiesEnabled = properties.control.kind === "enabled";
  const toggleProperties = useCallback(() => {
    if (!propertiesEnabled) return;
    if (panel.panel === "inspector") closeProperties();
    else panel.open("inspector");
  }, [closeProperties, panel, propertiesEnabled]);
  const removeFromProperties = useCallback(() => {
    removeSelected();
    focusCanvas();
  }, [focusCanvas, removeSelected]);
  const shownTopControls = useMemo<ArtifactControls>(() => {
    if (!commentDraftOpen) return topControls;
    const draftBlocked = (control: ArtifactControls["play"]): ControlState =>
      control.kind === "enabled" ? { kind: "blocked", reason: CANVAS_COMMENT_DRAFT_REASON } : control;
    return {
      ...topControls,
      play: draftBlocked(topControls.play),
      interact: draftBlocked(topControls.interact),
    };
  }, [commentDraftOpen, topControls]);
  const interiorLayersShown = interiorKey !== null && interior.interiorSnapshot !== null;
  const interiorArtboardFrame = interior.artboardFrame ?? frame;
  const interiorArtboardName = interiorArtboardFrame?.name ?? "";
  const interiorArtboardSelected =
    interiorSelection === null && artboardSelected !== null && artboardSelected === (interiorArtboardFrame?.id ?? null);
  const selectInteriorArtboard = useCallback(() => {
    if (interiorArtboardFrame === null) return;
    propertyEdits.flush();
    selectArtboard(interiorArtboardFrame.id);
  }, [interiorArtboardFrame, propertyEdits, selectArtboard]);
  const { marqueeStart, marqueeDragged } = gestures;
  const clearSelection = useCallback(() => {
    endTextEdit();
    marqueeStart.current = null;
    marqueeDragged.current = false;
    setMarquee(null);
    setSelected([]);
    setArtboardSelected(null);
  }, [endTextEdit]);
  const { toggleInteraction, closeInteraction } = useInteractionFocus({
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
    panel,
    frames,
    artboardView,
    stage,
  });
  useCompareEntry({
    comparing,
    setInteraction,
    clearInteriorSelection,
    setSelected,
    setArtboardSelected,
  });
  useDismissLayer(
    route.revision !== null,
    () => {
      if (comparing) exitCompare(null);
      else openRevision(null);
    },
    DISMISS_LEVEL.oldVersion,
  );
  useDismissLayer(
    interior.interiorText !== null,
    () => interior.stopInteriorText({ restoreFocus: true }),
    DISMISS_LEVEL.textEdit,
  );
  useDismissLayer(interaction !== null, closeInteraction, DISMISS_LEVEL.interaction);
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
  const playableTarget =
    frame !== null && frameArtboardModeOf(frame) !== null
      ? frame
      : (scene.frames.find((entry) => frameArtboardModeOf(entry) !== null) ?? null);
  const play = () => {
    if (commentDraftOpen) return;
    if (playableTarget !== null) enterPlay(playableTarget.id);
  };
  const picking = sceneComments.selecting;
  const shownTool = picking ? "select" : tool;
  useEffect(() => {
    if (!sceneWrites && tool !== "select") setTool("select");
  }, [sceneWrites, tool, setTool]);
  usePickingEntry({ picking, interaction, setInteraction, tool, setTool, panel });
  const onTool = useCallback(
    (next: CanvasTool) => {
      if (sceneComments.selecting) sceneComments.setSelecting(false);
      setTool(next);
    },
    [sceneComments, setTool],
  );
  const lockReason = controls.editLocked ? CANVAS_LOCKED_REASON : null;
  const canUndoNow = canUndo && !historyBusy;
  const canRedoNow = canRedo && !historyBusy;
  const barItems = useMemo(
    () =>
      canvasBarItems({
        controls: shownTopControls,
        tool: shownTool,
        frame,
        canUndo: canUndoNow,
        canRedo: canRedoNow,
        picking,
        composing: sceneComments.draft !== null,
        lock: lockReason,
        stageReady: true,
      }),
    [canRedoNow, canUndoNow, frame, lockReason, picking, sceneComments.draft, shownTool, shownTopControls],
  );
  const fewTools = canvasBarFew(barItems);
  const designKeys = route.view === "canvas" && !comparing && interaction === null;
  useCanvasToolShortcuts({
    enabled: designKeys,
    items: barItems,
    playEnabled: shownTopControls.play.kind === "enabled",
    tool: shownTool,
    onTool,
    add,
    toggleComment: () => toggleSceneCommenting(sceneComments),
    play,
    toggleProperties,
    textEditing: interior.interiorText !== null,
  });
  const playBarItems = useMemo(
    () =>
      canvasPlayBarItems({
        controls: shownTopControls,
        width: route.width,
        index: presentIndex,
        total: presentFrames.length,
        full: fullscreen.full,
        picking,
        composing: sceneComments.draft !== null || sceneComments.interiorComposing,
        onRestart: restartPlay,
        onStep: stepPresent,
        onWidth: setPlayWidth,
        onFullToggle: fullscreen.toggle,
        onComment: () => toggleSceneCommenting(sceneComments),
      }),
    [
      fullscreen.full,
      fullscreen.toggle,
      picking,
      presentFrames.length,
      presentIndex,
      restartPlay,
      route.width,
      sceneComments,
      setPlayWidth,
      shownTopControls,
      stepPresent,
    ],
  );
  useCanvasPlayShortcuts({
    enabled: playing,
    previous: shownTopControls.previous.kind === "enabled",
    next: shownTopControls.next.kind === "enabled",
    full: shownTopControls.fullScreen.kind === "enabled",
    comment: shownTopControls.comment.kind === "enabled",
    onStep: stepPresent,
    onFullToggle: fullscreen.toggle,
    onComment: () => toggleSceneCommenting(sceneComments),
  });
  const compareTarget = comparing ? { revisionId: route.revision!, compareId: route.compare! } : null;
  const designChrome = route.view === "canvas" && compareTarget === null;
  const docked = panel.panel !== null && panel.panel !== "inspector";
  const sheetCovered = (docked || properties.visible) && narrowPanelViewport();
  const cover = (node: ReactNode) => <div inert={sheetCovered ? true : undefined}>{node}</div>;
  const writeReason = canvasLockedReason(topControls.edit, controls.editLocked);
  const pickNotice = canvasPickNoticeShownOf({
    selecting: picking,
    sceneDraft: sceneComments.draft !== null,
    interiorComposing: sceneComments.interiorComposing,
  });
  const historyNoticeNode =
    historyNotice === null ? null : (
      <StagePill
        label={historyNotice.message}
        action={
          historyNotice.discard && onDiscardHistoryStep !== undefined ? (
            <button
              type="button"
              className="h-7 shrink-0 cursor-pointer rounded-[7px] border-0 bg-fg px-2 text-[12px] text-bg hover:opacity-[0.85] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent @max-[681px]:h-11 @max-[681px]:min-h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
              onClick={onDiscardHistoryStep}
            >
              Discard this step
            </button>
          ) : undefined
        }
      />
    );
  const notice = pickNotice ? (
    <StagePill label="Click where you want to comment" />
  ) : interaction !== null ? (
    <StagePill label="You’re using this screen" />
  ) : lockNotice !== null ? (
    <StagePill label={lockNotice} />
  ) : (
    historyNoticeNode
  );
  const selectedArtboard = interior.artboardFrame;
  const selectedSourceKey =
    selectedArtboard === null
      ? null
      : artboardPreviewKeyOf(artifactId, selectedArtboard, systemSignature, publishedRevisionId);
  const snapshotSource = (interior as { readonly interiorSnapshotSource?: string | null }).interiorSnapshotSource;
  const snapshotReady =
    selectedArtboard !== null &&
    selectedSourceKey !== null &&
    interior.interiorSnapshot !== null &&
    interior.interiorSnapshotFrame === selectedArtboard.id &&
    interior.interiorSnapshotRef.current === interior.interiorSnapshot &&
    (snapshotSource === undefined || snapshotSource === selectedSourceKey);
  const lockedSelectionFrame =
    inspectorLocked && propertiesTarget.kind !== "artboard"
      ? propertiesTarget.kind === "element"
        ? (frames.find((entry) => entry.id === propertiesTarget.frameId && frameIsLocked(entry)) ?? null)
        : (frames.find(
            (entry) =>
              frameIsLocked(entry) && inspectorNodeIds.some((id) => locateNode(scene, id)?.frame?.id === entry.id),
          ) ?? null)
      : null;
  const commandFrame = propertiesTarget.kind === "artboard" ? propertiesTarget.frame : lockedSelectionFrame;
  const commands = useArtboardCommands({
    frame: commandFrame,
    access,
    oldVersion: route.revision !== null,
    editLocked: controls.editLocked,
    pages,
    pageId: commandFrame?.page ?? page?.id ?? "",
    revisionId: route.revision,
    previews: previewStatus,
    previewKey: selectedSourceKey,
    activeArtboardId: selectedArtboard?.id ?? null,
    snapshotReady,
    exportState: interior.interiorExport,
    onToggleLock: (frameId) => toggleFrameLock(frameId),
    onMoveToPage: (nextPageId, frameId) => assignSelectionToPage(nextPageId, frameId),
    onExport: (request) => runInteriorExport.runInteriorExport(request),
  });
  const arrangeControl = canvasArrangeOf(topControls.arrange, controls.editLocked);
  const barSelection = selectionBarRectOf({
    target: propertiesTarget,
    scene,
    selected,
    placementOf,
    origin: layout.origin,
    interiorSelection: interior.interiorSelection,
  });
  const barHeader =
    propertiesTarget.kind === "artboard" && frameCarriesInlineArtboard(propertiesTarget.frame)
      ? ARTBOARD_HEADER_SCREEN_PX
      : 0;
  const barElementNode =
    propertiesTarget.kind === "element"
      ? interiorSnapshotNodeAt(interior.interiorSnapshot, propertiesTarget.nodeId)
      : null;
  const barHasText = interiorElementHasTextOf(barElementNode);
  const barHasParent =
    propertiesTarget.kind === "element" &&
    interior.interiorSelection !== null &&
    interiorParentSelectionOf(interior.interiorSnapshot, interior.interiorSelection) !== null;
  const selectionHandlers: SelectionBarHandlers = {
    onEditText: () => {
      if (interior.interiorSelection !== null) interior.beginTextEdit(interior.interiorSelection.hit);
    },
    onInsert: (kind) => edits?.applyInteriorInsert(kind),
    onStructure: (op) => edits?.applyInteriorStructure(op),
    onSelectParent: () => edits?.selectInteriorParent(),
    onToggleProperties: toggleProperties,
    onBringToFront: navigation.bringSelectedToFront,
    onSendToBack: navigation.sendSelectedToBack,
    onDelete: removeFromProperties,
    onFocusStage: focusCanvas,
  };
  const statusReservations = (agent?.reservations ?? []).filter(
    (reservation) => reservation.announcement === undefined,
  );
  const statusContent =
    agent === null || agent === undefined || statusReservations.length === 0 ? undefined : (
      <div className="mt-3 grid gap-1.5">
        {agent.notice === null ? null : (
          <p role="alert" className="m-0 text-[12px] text-danger-text">
            {agent.notice}
          </p>
        )}
        <ul className="m-0 grid list-none gap-1 p-0">
          {statusReservations.map((reservation) => {
            const withdraw = agent.withdraw;
            return (
              <li
                key={reservation.id}
                className="flex h-8 items-center gap-2 rounded-[8px] border border-line-strong px-2.5 text-[13px] text-fg"
              >
                <span className="min-w-0 flex-1 truncate">{reservation.label}</span>
                {withdraw === null ? null : (
                  <button
                    type="button"
                    className="h-7 shrink-0 cursor-pointer rounded-[7px] border-0 bg-transparent px-1.5 text-[12px] text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                    aria-label={`Remove reserved screen ${reservation.label}`}
                    onClick={() => withdraw(reservation.id)}
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  const panelNode =
    panel.panel === "comments" ? (
      <SceneCommentsPanel />
    ) : panel.panel === "history" ? (
      <VersionHistoryPanel
        versions={history.versions}
        status={history.status}
        currentId={currentVersionId}
        viewingId={route.revision}
        controls={topControls}
        notice={restoreVersion.notice}
        restoringId={restoreVersion.restoringId}
        comparing={comparing}
        onView={(id) => {
          if (comparing) exitCompare(id);
          else openRevision(id);
          if (narrowPanelViewport()) panel.close();
        }}
        onCompare={(id) => {
          if (currentVersionId === null) return;
          void navigate({
            to: "/canvas/$artifactId",
            params: { artifactId },
            search: keptSearch({
              view: "canvas",
              frame: route.frame ?? activeFrame,
              revision: id,
              compare: currentVersionId,
            }),
            resetScroll: false,
          });
          panel.close();
        }}
        onRestore={(version) => void restoreVersion.restore(version)}
        onRetry={history.refresh}
        onClose={() => panel.close()}
      />
    ) : null;
  const propertiesToggle = designChrome ? (
    <PropertiesToggle
      control={properties.control}
      pressed={properties.visible}
      onToggle={toggleProperties}
      buttonRef={propertiesToggleRef}
    />
  ) : null;
  const propertiesPanel = properties.visible ? (
    <PropertiesPanel
      target={propertiesTarget}
      panelRef={propertiesPanelRef}
      onClose={closeProperties}
      onLeave={endTextEdit}
    >
      <CanvasInspector
        target={propertiesTarget}
        selection={inspectorSelection}
        access={access}
        oldVersion={route.revision !== null}
        locked={inspectorLocked}
        load={inspectorLoad}
        scene={scene}
        removeSelected={removeFromProperties}
        bringToFront={bringSelectedToFront}
        sendToBack={sendSelectedToBack}
        interior={interior}
        edits={edits}
        commands={commands}
        arrange={arrangeControl}
        runInteriorExport={runInteriorExport.runInteriorExport}
        onPlay={enterPlay}
        editScene={editScene}
        liveScene={() => session.current?.state.scene ?? scene}
        elementSize={inspectorElementSize}
        onGoToCurrentVersion={returnToCurrent}
        onTryAgain={() => interior.requestInteriorSnapshot()}
        onSelectArtboard={() => {
          if (propertiesTarget.kind === "element") selectArtboard(propertiesTarget.frameId);
          else if (frame !== null) selectArtboard(frame.id);
        }}
        writeCode={interiorWriteCode}
      />
    </PropertiesPanel>
  ) : null;
  const layers =
    layerRowList.length === 0 && looseRowList.length === 0 && interiorLayersShown === false && frame === null ? null : (
      <LayersPanel
        layerDrag={layerDrag}
        layerRowList={layerRowList}
        looseRowList={looseRowList}
        layerRow={layerRow}
        artboard={
          frame === null
            ? null
            : {
                id: frame.id,
                name: frame.name,
                selected: artboardSelected === frame.id,
                onSelect: () => selectArtboard(frame.id),
              }
        }
        interiorMoveRefusal={interior.interiorMoveRefusal}
        interiorLayersShown={interiorLayersShown}
        interiorKey={interiorKey}
        interiorSnapshot={interior.interiorSnapshot}
        interiorSelection={interior.interiorSelection}
        interiorView={interior.interiorView}
        artboardName={interiorArtboardName}
        artboardSelected={interiorArtboardSelected}
        narrow={interiorLayersNarrowOf(viewportBox.w)}
        onSelectArtboard={selectInteriorArtboard}
        requestInteriorMove={interior.requestInteriorMove}
        setInteriorMoveRefusal={interior.setInteriorMoveRefusal}
        setInteriorSelection={interior.setInteriorSelection}
      />
    );
  const selectionBar = designChrome ? (
    <CanvasSelectionBar
      target={propertiesTarget}
      propertiesControl={properties.control}
      propertiesVisible={properties.visible}
      tool={shownTool}
      canEdit={controls.elementBar}
      arrange={nodesEditControlOf(arrangeControl, scene, inspectorNodeIds)}
      writeReason={writeReason ?? (inspectorLocked ? ARTBOARD_LOCKED_REASON : null)}
      busy={interior.interiorInsertPending}
      hasText={barHasText}
      hasParent={barHasParent}
      textEditing={interior.interiorText !== null}
      artboardCommands={propertiesTarget.kind === "artboard" ? commands : null}
      stage={stage}
      selection={barSelection}
      header={barHeader}
      hidden={gestures.dragging || interior.interiorMoveOffset !== null}
      controls={controls}
      handlers={selectionHandlers}
    />
  ) : null;
  return (
    <SceneComments value={sceneComments}>
      <ArtifactFrame
        labelledBy="editor-title"
        mode={playing ? (fullscreen.full ? "full" : "play") : "normal"}
        idle={playing && fullscreen.full && !onLastPresent && idleBars.idle}
        bar={
          <TopBar
            controls={shownTopControls}
            artifactId={artifactId}
            documentTitle={titleOverride ?? documentTitle}
            revisionNumber={revisionNumber}
            canDelete={canDelete}
            status={status}
            statusActions={statusActions}
            oldVersion={route.revision !== null}
            revisionsOpen={panel.panel === "history"}
            onToggleRevisions={() => panel.toggle("history")}
            onReturnRevisions={returnToCurrent}
            onPlay={play}
            playing={playing}
            onExit={closePresent}
            onReload={() => statusActions.reload?.()}
            onRenamed={setTitleOverride}
            viewerHref={viewerHref}
            onOverlayChange={setBarOverlayOpen}
            dismissRequest={dismissRequest}
            statusContent={statusContent}
            embed={route.embed === "1"}
          />
        }
        panel={panelNode}
        corner={propertiesToggle}
        floating={propertiesPanel}
        tools={
          playing && presentFrame !== null
            ? cover(<ActionBar label="Tools" items={playBarItems} placement="float" />)
            : designChrome
              ? cover(
                  <CanvasBar
                    controls={shownTopControls}
                    tool={shownTool}
                    onTool={onTool}
                    canUndo={canUndoNow}
                    canRedo={canRedoNow}
                    undo={undo}
                    redo={redo}
                    add={add}
                    frame={frame}
                    lock={lockReason}
                  />,
                )
              : undefined
        }
        fewTools={playing ? false : fewTools}
        dockLeft={
          designChrome
            ? cover(
                <PagesPanel
                  controls={controls}
                  topControls={topControls}
                  pages={pages}
                  currentId={page?.id ?? null}
                  open={pagesOpen}
                  onOpenChange={setPagesOpen}
                  itemCount={pageItemCount}
                  removeBlocked={pageRemoveBlocked}
                  onShow={showPage}
                  onCreate={createPage}
                  onRename={renamePage}
                  onMove={movePage}
                  onRemove={dropPage}
                  selectBlockedReason={commentDraftOpen ? CANVAS_COMMENT_DRAFT_REASON : null}
                  layers={pagesOpen ? layers : null}
                  guidesKind={scene.guides?.kind ?? null}
                  guidesVisible={guidesVisible}
                  onChooseGuides={chooseGuides}
                  onToggleGuides={() => setGuidesVisible((visible) => !visible)}
                  system={
                    <DesignSystemPanel
                      scene={scene}
                      frame={frame}
                      disabled={writeReason !== null || !controls.designSystemEdit}
                      onChange={commitOverrides}
                    />
                  }
                />,
              )
            : undefined
        }
        dockRight={
          designChrome
            ? cover(
                <ZoomControl
                  zoomLevel={zoomLevel}
                  fitted={fitted}
                  viewport={viewportBox}
                  zoomAt={zoomAt}
                  setFitted={setFitted}
                  zoomTo={zoomTo}
                  fitBox={fitBox}
                  selectionBox={zoomSelectionBox}
                  control={topControls.zoom}
                  onlyPercentage={docked}
                  shortcutsEnabled={route.view === "canvas" && interaction === null}
                />,
              )
            : undefined
        }
        notice={notice}
      >
        {compareTarget !== null ? (
          <VersionCompare
            artifactId={artifactId}
            kind="canvas"
            revisionId={compareTarget.revisionId}
            compareId={compareTarget.compareId}
            frame={route.frame ?? activeFrame}
            onExit={() => exitCompare(null)}
          />
        ) : playing && presentFrame !== null ? (
          <PlayMode
            frame={presentFrame}
            designId={artifactId}
            systemSignature={systemSignature}
            width={route.width}
            onWidth={setPlayWidth}
            hasPrevious={presentIndex > 0}
            hasNext={presentIndex >= 0 && presentIndex < presentFrames.length - 1}
            onStep={stepPresent}
            onRestart={restartPlay}
            full={fullscreen.full}
            onFullToggle={fullscreen.toggle}
            published={publishedArtboards}
            publishedRevision={route.revision}
            onExit={closePresent}
            stageRef={playStage}
          />
        ) : (
          <>
            <CanvasStage
              stageRef={stage}
              controls={controls}
              hasSurface={hasSurface}
              tool={shownTool}
              onTool={onTool}
              view={stageView}
              scale={scale}
              guidesVisible={guidesVisible}
              scene={scene}
              layout={layout}
              frames={frames}
              placementOf={placementOf}
              frame={frame}
              artboardSelected={artboardSelected}
              interaction={interaction}
              readOnly={controls.editLocked}
              onPresent={enterPlay}
              toggleInteraction={toggleInteraction}
              selectArtboard={selectArtboard}
              topControls={shownTopControls}
              nodeMarkup={nodeMarkup}
              artifactId={artifactId}
              visibleNotes={visibleNotes}
              interior={interior}
              gestures={gestures}
              edits={edits}
              systemSignature={systemSignature}
              suppressedReload={editing?.suppressedReload}
              savedVersion={editing?.savedVersion}
              reloadVersion={editing?.reloadVersion}
              publishedArtboards={publishedArtboards}
              publishedRevision={publishedRevisionId}
              liveShareable={liveShareable}
              liveFrameDigests={liveFrameDigests}
              agent={agent ?? null}
              onPreviewStatusChange={reportPreviewStatus}
              selectionBar={selectionBar}
            />
            {barOverlayOpen && designChrome ? (
              <div
                aria-hidden="true"
                className="canvas-dismiss-shield"
                data-canvas-dismiss=""
                onPointerDown={() => setDismissRequest((count) => count + 1)}
              />
            ) : null}
            {marquee === null ? null : (
              <div
                aria-hidden="true"
                className="canvas-marquee"
                style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
              />
            )}
          </>
        )}
      </ArtifactFrame>
      {compareTarget === null ? <SceneCommentDock /> : null}
    </SceneComments>
  );
}
