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
import {
  frameArtboardModeOf,
  frameNodesOf,
  type ArtboardViewportWidth,
  type Scene,
  type SceneFrame,
} from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";
import { interactionHeldOn, interactionToggle } from "./artboard-interaction.ts";
import { artboardPreviewKeyOf, designSystemSignatureOf } from "./artboard-preview.ts";
import { layerRows, locateNode } from "./scene-api.ts";
import { unionArea, type SurfaceArea } from "./canvas-zoom.ts";
import {
  CANVAS_COMMENT_DRAFT_REASON,
  CANVAS_LOCKED_REASON,
  canvasArrangeOf,
  canvasDownloadOf,
  canvasLayerDragOf,
  publishedExportRevisionOf,
  canvasLockedReason,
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
import { SelectionInspector } from "./inspector/SelectionInspector.tsx";
import { canvasPlayBarItems } from "./canvas-play-tools.ts";
import { CanvasStage } from "./stage/CanvasStage.tsx";
import type { CanvasAgentView } from "./stage/AgentReservations.tsx";
import { PlayMode } from "./stage/PlayMode.tsx";
import { presentFrameOf, presentPageFramesOf, presentStepOf } from "./canvas-present.ts";
import { useNodeRenderers } from "./stage/useNodeRenderers.tsx";
import { useCanvasToolShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { useCanvasPlayShortcuts } from "./hooks/useCanvasNavigationShortcuts.ts";
import { canvasSceneViewOf, type CanvasView } from "./hooks/useCanvasView.ts";
import type { InteriorEdits } from "./hooks/useInteriorEdits.ts";
import type { InteriorSession } from "./hooks/useInteriorSession.ts";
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
};

export type CanvasWorkspaceProps = {
  readonly route?: CanvasRoute;
  readonly panel: ArtifactPanelController;
  readonly publishedArtboards?: boolean;
  readonly liveShareable?: boolean;
  readonly liveFrameDigests?: Readonly<Record<string, string | null>>;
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
  readonly trackTextEdit: SceneHistory["trackTextEdit"];
  readonly endTextEdit: () => void;
  readonly commitOverrides: SceneHistory["commitOverrides"];
  readonly undo?: () => void;
  readonly redo?: () => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly editing?: CanvasWorkspaceEditing;
  readonly agent?: CanvasAgentView | null;
  readonly selectArtboard: (id: string) => void;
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
  trackTextEdit,
  endTextEdit,
  commitOverrides,
  undo = noopHistory,
  redo = noopHistory,
  canUndo = false,
  canRedo = false,
  editing,
  agent,
  selectArtboard,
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
  const playOpenerFrame = useRef<string | null>(null);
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
    inspectorClosedFor,
    setInspectorClosedFor,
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
  const playId = playing ? route.frame : null;
  const presentFrame = presentFrameOf(scene.frames, playId);
  const playable = presentFrame !== null && frameArtboardModeOf(presentFrame) !== null;
  const homePageId = pages[0]?.id ?? null;
  const presentFrames = useMemo(
    () => presentPageFramesOf(scene.frames, playId, homePageId),
    [scene.frames, playId, homePageId],
  );
  const presentIndex = presentFrame === null ? -1 : presentFrames.findIndex((entry) => entry.id === presentFrame.id);
  const onLastPresent = presentIndex >= 0 && presentIndex === presentFrames.length - 1;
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
  const openPresent = useCallback(
    (frameId: string) => {
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "play", frame: frameId, width: route.width }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, route.width],
  );
  const closePresent = useCallback(() => {
    void navigate({
      to: "/canvas/$artifactId",
      params: { artifactId },
      search: keptSearch({ view: "canvas", frame: route.frame }),
      resetScroll: false,
    });
  }, [artifactId, keptSearch, navigate, route.frame]);
  const enterPlay = useCallback(
    (frameId: string) => {
      const active = typeof document === "undefined" ? null : document.activeElement;
      playOpenerFrame.current =
        active instanceof HTMLElement && active.closest(".canvas-artboard-header") !== null ? frameId : null;
      openPresent(frameId);
    },
    [openPresent],
  );
  const setPlayWidth = useCallback(
    (width: ArtboardViewportWidth) => {
      if (!playing || route.frame === null) return;
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "play", frame: route.frame, width }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, playing, route.frame],
  );
  const stepPresent = useCallback(
    (delta: 1 | -1) => {
      const next = presentStepOf(presentFrames, playId, delta);
      if (next !== null) openPresent(next);
    },
    [openPresent, playId, presentFrames],
  );
  const restartPlay = useCallback(() => {
    const first = presentFrames[0];
    if (first !== undefined && first.id !== playId) openPresent(first.id);
  }, [openPresent, playId, presentFrames]);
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
      setInspectorClosedFor(null);
      setInteraction(null);
      if (panel.panel === "inspector" || panel.panel === "history") panel.close();
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "canvas", frame: null, compare: null, revision: nextRevision }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate, panel, setArtboardSelected, setInspectorClosedFor, setInteraction, setSelected],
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
  const centeredFor = useRef<string | null>(null);
  useEffect(() => {
    if (address.pageId !== null) setActivePage(address.pageId);
    if (!comparing && address.frameId !== null) {
      setActiveFrame(address.frameId);
      setArtboardSelected(address.frameId);
    }
  }, [address.frameId, address.pageId, comparing, setActiveFrame, setActivePage, setArtboardSelected]);
  const centerOnFrame = viewport.centerOn;
  useEffect(() => {
    if (route.view !== "canvas" || comparing || address.frameId === null) {
      centeredFor.current = null;
      return;
    }
    if (centeredFor.current === address.frameId) return;
    if (viewportBox.w === 0 || frame?.id !== address.frameId) return;
    centerOnFrame(address.frameId);
    centeredFor.current = address.frameId;
  }, [address.frameId, centerOnFrame, comparing, frame?.id, route.view, viewportBox.w, viewportBox.h]);
  useEffect(() => {
    if (playId !== null && !playable) closePresent();
  }, [playId, playable, closePresent]);
  useEffect(() => {
    if (playing) return;
    const openerFrame = playOpenerFrame.current;
    if (openerFrame === null) return;
    playOpenerFrame.current = null;
    const frameElement = [...document.querySelectorAll<HTMLElement>(".canvas-frame[data-frame-id]")].find(
      (element) => element.dataset.frameId === openerFrame,
    );
    const button = frameElement?.querySelector<HTMLElement>(
      '.canvas-artboard-header button[aria-label="Play from here"]',
    );
    if (button !== null && button !== undefined && button.isConnected && button.closest("[inert]") === null) {
      button.focus({ preventScroll: true });
    }
  }, [playing]);
  const { interiorSelectedBox = null, interiorAppearanceNode = null } = edits ?? {};
  const { interiorSelection, clearInteriorSelection } = interior;
  const multiSelected = selected.length > 1;
  const frameOwnsSelection = frame !== null && selected.every((id) => locateNode(scene, id)?.frame?.id === frame.id);
  const selectionTitle = frameOwnsSelection && frame !== null ? frame.name : "Selection";
  const inspectorTarget = multiSelected
    ? `selection:${selected.join(",")}`
    : selectedNode?.type === "text"
      ? `text:${selectedNode.id}`
      : selectedNode?.type === "path"
        ? `path:${selectedNode.id}`
        : selectedNode !== null
          ? `selection:${selectedNode.id}`
          : interiorSelectedBox !== null && interiorAppearanceNode !== null
            ? `element:${interiorSelectedBox.frameId}:${interiorSelectedBox.hit.id}`
            : interior.artboardFrame !== null && artboardSelected === interior.artboardFrame.id
              ? `artboard:${interior.artboardFrame.id}`
              : null;
  if (inspectorClosedFor !== null && inspectorTarget !== inspectorClosedFor) setInspectorClosedFor(null);
  const inspectorShown = inspectorTarget !== null && inspectorTarget !== inspectorClosedFor;
  const previousInspectorTarget = useRef<string | null>(null);
  const inspectorOpener = useRef<HTMLElement | null>(null);
  const interactionOpener = useRef<HTMLElement | null>(null);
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
  const commentDraftOpen = sceneComments.draft !== null || sceneComments.interiorComposing;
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
  const toggleInteraction = (frameId: string) => {
    if (commentDraftOpen) return;
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    if (sceneComments.selecting) sceneComments.setSelecting(false);
    interactionOpener.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    freezeView();
    clearInteriorSelection();
    interior.stopInteriorText();
    showFrame(frameId);
    setArtboardSelected(null);
    setInspectorClosedFor(null);
    if (panel.panel !== null) panel.close();
    const target = frames.find((entry) => entry.id === frameId) ?? null;
    setInteraction((current) => interactionToggle(current, { frameId, pageId: target?.page ?? artboardView.pageId }));
  };
  const closeInteraction = useCallback(() => {
    setInteraction(null);
    const opener = interactionOpener.current;
    interactionOpener.current = null;
    if (typeof document === "undefined") return;
    const fallback = stage.current;
    if (opener !== null && opener.isConnected && opener.closest("[inert]") === null) {
      opener.focus({ preventScroll: true });
      return;
    }
    fallback?.focus({ preventScroll: true });
  }, [stage]);
  const interiorLayersShown = interiorKey !== null && interior.interiorSnapshot !== null;
  const { marqueeStart, marqueeDragged } = gestures;
  const clearSelection = useCallback(() => {
    endTextEdit();
    marqueeStart.current = null;
    marqueeDragged.current = false;
    setMarquee(null);
    setSelected([]);
    setArtboardSelected(null);
  }, [endTextEdit]);
  useEffect(() => {
    if (route.view === "canvas" || interaction === null) return;
    setInteraction(null);
  }, [interaction, route.view]);
  const wasComparing = useRef(false);
  useEffect(() => {
    if (!comparing) {
      wasComparing.current = false;
      return;
    }
    if (wasComparing.current) return;
    wasComparing.current = true;
    setInteraction(null);
    clearInteriorSelection();
    setSelected([]);
    setArtboardSelected(null);
    setInspectorClosedFor(null);
    previousInspectorTarget.current = null;
    if (panel.panel === "inspector") panel.close();
  }, [comparing, clearInteriorSelection, panel, setArtboardSelected, setInspectorClosedFor, setSelected]);
  useDismissLayer(
    route.revision !== null,
    () => {
      if (comparing) exitCompare(null);
      else openRevision(null);
    },
    DISMISS_LEVEL.oldVersion,
  );
  useDismissLayer(interior.interiorText !== null, interior.stopInteriorText, DISMISS_LEVEL.textEdit);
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
  const wasPicking = useRef(false);
  useEffect(() => {
    const started = picking && !wasPicking.current;
    wasPicking.current = picking;
    if (!started) return;
    if (interaction !== null) setInteraction(null);
    if (tool !== "select") setTool("select");
    if (panel.panel !== null) panel.close();
  }, [picking]);
  const onTool = useCallback(
    (next: CanvasTool) => {
      if (sceneComments.selecting) sceneComments.setSelecting(false);
      setTool(next);
    },
    [sceneComments, setTool],
  );
  const lockReason = controls.editLocked ? CANVAS_LOCKED_REASON : null;
  const barItems = useMemo(
    () =>
      canvasBarItems({
        controls: shownTopControls,
        tool: shownTool,
        frame,
        canUndo,
        canRedo,
        picking,
        composing: sceneComments.draft !== null,
        lock: lockReason,
        stageReady: true,
      }),
    [canRedo, canUndo, frame, lockReason, picking, sceneComments.draft, shownTool, shownTopControls],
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
  const sheetCovered = panel.panel !== null && narrowPanelViewport();
  const cover = (node: ReactNode) => <div inert={sheetCovered ? true : undefined}>{node}</div>;
  const writeReason = canvasLockedReason(topControls.edit, controls.editLocked);
  const pickNotice = canvasPickNoticeShownOf({
    selecting: picking,
    sceneDraft: sceneComments.draft !== null,
    interiorComposing: sceneComments.interiorComposing,
  });
  const notice = pickNotice ? (
    <StagePill label="Click where you want to comment" />
  ) : interaction !== null ? (
    <StagePill label="You’re using this screen" />
  ) : null;
  const selectedArtboard = interior.artboardFrame;
  const selectedSourceKey =
    selectedArtboard === null
      ? null
      : artboardPreviewKeyOf(artifactId, selectedArtboard, systemSignature, publishedRevisionId);
  const storedPreview = selectedArtboard === null ? undefined : previewStatus[selectedArtboard.id];
  const selectedPreviewStatus: CanvasPreviewStatus =
    selectedArtboard === null || storedPreview === undefined || storedPreview.key !== selectedSourceKey
      ? "loading"
      : storedPreview.status;
  const snapshotSource = (interior as { readonly interiorSnapshotSource?: string | null }).interiorSnapshotSource;
  const snapshotReady =
    selectedArtboard !== null &&
    selectedSourceKey !== null &&
    interior.interiorSnapshot !== null &&
    interior.interiorSnapshotFrame === selectedArtboard.id &&
    interior.interiorSnapshotRef.current === interior.interiorSnapshot &&
    (snapshotSource === undefined || snapshotSource === selectedSourceKey);
  const downloadControl = canvasDownloadOf(topControls.download, {
    preview: selectedPreviewStatus,
    snapshotReady,
  });
  const arrangeControl = canvasArrangeOf(topControls.arrange, controls.editLocked);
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
    ) : panel.panel === "inspector" && inspectorShown ? (
      inspectorTarget.startsWith("selection:") ? (
        <SelectionInspector
          title={selectionTitle}
          count={selected.length}
          control={canvasArrangeOf(topControls.arrange, controls.editLocked)}
          onBringToFront={bringSelectedToFront}
          onSendToBack={sendSelectedToBack}
          onDelete={removeSelected}
          onClose={closeInspector}
        />
      ) : (
        <CanvasInspector
          inspectorShown={inspectorShown}
          selectedNode={selectedNode}
          readOnly={!sceneWrites}
          trackTextEdit={trackTextEdit}
          update={update}
          session={session}
          scene={scene}
          endTextEdit={endTextEdit}
          removeSelected={removeSelected}
          closeInspector={closeInspector}
          page={page}
          pages={pages}
          toggleFrameLock={toggleFrameLock}
          assignSelectionToPage={assignSelectionToPage}
          interior={interior}
          edits={edits}
          arrange={arrangeControl}
          download={downloadControl}
          runInteriorExport={runInteriorExport.runInteriorExport}
          onPlay={enterPlay}
          revisionId={route.revision}
        />
      )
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
  const layers =
    layerRowList.length === 0 && looseRowList.length === 0 && interiorLayersShown === false ? null : (
      <LayersPanel
        layerDrag={layerDrag}
        layerRowList={layerRowList}
        looseRowList={looseRowList}
        layerRow={layerRow}
        interiorMoveRefusal={interior.interiorMoveRefusal}
        interiorLayersShown={interiorLayersShown}
        interiorKey={interiorKey}
        interiorSnapshot={interior.interiorSnapshot}
        interiorSelection={interior.interiorSelection}
        interiorView={interior.interiorView}
        requestInteriorMove={interior.requestInteriorMove}
        setInteriorMoveRefusal={interior.setInteriorMoveRefusal}
        setInteriorSelection={interior.setInteriorSelection}
      />
    );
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
        tools={
          playing && presentFrame !== null
            ? cover(<ActionBar label="Tools" items={playBarItems} placement="float" />)
            : designChrome
              ? cover(
                  <CanvasBar
                    controls={shownTopControls}
                    tool={shownTool}
                    onTool={onTool}
                    canUndo={canUndo}
                    canRedo={canRedo}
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
                  onlyPercentage={panel.panel !== null}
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
              writeReason={writeReason}
              onPresent={enterPlay}
              toggleInteraction={toggleInteraction}
              selectArtboard={selectArtboardFromHeader}
              topControls={shownTopControls}
              nodeMarkup={nodeMarkup}
              artifactId={artifactId}
              visibleNotes={visibleNotes}
              interior={interior}
              gestures={gestures}
              edits={edits}
              systemSignature={systemSignature}
              suppressedReload={editing?.suppressedReload}
              publishedArtboards={publishedArtboards}
              publishedRevision={publishedRevisionId}
              liveShareable={liveShareable}
              liveFrameDigests={liveFrameDigests}
              agent={agent ?? null}
              onPreviewStatusChange={reportPreviewStatus}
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
