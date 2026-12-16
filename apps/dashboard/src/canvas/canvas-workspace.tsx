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

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import type { ArtifactStatus, ArtifactStatusAction } from "../artifact-status.ts";
import { StagePill } from "@/components/chrome/stage-pill.tsx";
import { ArtifactFrame } from "@/components/chrome/artifact-frame.tsx";
import { narrowPanelViewport, type ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";

import { canvasSearch, type CanvasRoute } from "../route-search.ts";
import { canvasAddressOf } from "./canvas-address.ts";
import { compareActive } from "../revisions/version-compare-model.ts";
import { VersionCompare } from "../revisions/version-compare.tsx";
import { VersionHistoryPanel } from "../revisions/version-history-panel.tsx";
import { useRestoreVersion } from "../revisions/use-restore-version.ts";
import { useVersionHistory } from "../revisions/use-version-history.ts";
import { interiorCommentAutoResolveOf } from "./interior-comments.ts";
import {
  frameArtboardModeOf,
  frameNodesOf,
  type ArtboardViewportWidth,
  type Scene,
  type SceneFrame,
} from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";
import { interactionHeldOn, interactionToggle } from "./artboard-interaction.ts";
import { designSystemSignatureOf } from "./artboard-preview.ts";
import { interiorKeyOf } from "./interior-queue.ts";
import { layerRows, locateNode } from "./scene-api.ts";
import { unionArea, type SurfaceArea } from "./canvas-zoom.ts";
import {
  CANVAS_LOCKED_REASON,
  canvasArrangeOf,
  canvasLayerDragOf,
  canvasLockedReason,
  type CanvasControls,
} from "./canvas-access.ts";
import { canvasBarFew, canvasBarItems, type CanvasTool } from "./canvas-tools.ts";
import { DesignSystemPanel } from "./design-system-panel.tsx";
import { LayersPanel } from "./chrome/LayersPanel.tsx";
import { PagesPanel } from "./chrome/PagesPanel.tsx";
import { CanvasBar } from "./chrome/CanvasBar.tsx";
import { TopBar } from "./chrome/TopBar.tsx";
import { ZoomControl } from "./chrome/ZoomControl.tsx";
import {
  SceneCommentDock,
  SceneComments,
  SceneCommentsPanel,
  toggleSceneCommenting,
  useSceneComments,
} from "./scene-comments.tsx";
import { CanvasInspector } from "./inspector/CanvasInspector.tsx";
import { SelectionInspector } from "./inspector/SelectionInspector.tsx";
import { focusPlanOf } from "./canvas-focus.ts";
import { CanvasStage } from "./stage/CanvasStage.tsx";
import type { CanvasAgentView } from "./stage/AgentReservations.tsx";
import { FocusMode } from "./stage/FocusMode.tsx";
import { PresentMode } from "./stage/PresentMode.tsx";
import { presentFrameOf, presentStepOf } from "./canvas-present.ts";
import { InteractBanner } from "./stage/InteractBanner.tsx";
import { useNodeRenderers } from "./stage/useNodeRenderers.tsx";
import { useCanvasToolShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { canvasSceneViewOf, type CanvasView } from "./hooks/useCanvasView.ts";
import type { InteriorEdits } from "./hooks/useInteriorEdits.ts";
import type { InteriorSession } from "./hooks/useInteriorSession.ts";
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
  readonly editScene: (next: Scene) => void;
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
  editScene,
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
}: CanvasWorkspaceProps) {
  const [pagesOpen, setPagesOpen] = useState(false);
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
    layoutKey: `${stageView.x}:${stageView.y}:${scale}`,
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
    stageRef: stage,
  });
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, activePage, activeFrame);
  useLayoutEffect(() => claimPage(page?.id ?? null), [claimPage, page?.id]);
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const selectedNode = selected.length === 1 ? (locateNode(scene, selected[0] ?? "")?.node ?? null) : null;
  const isSelected = (id: string) => selected.includes(id);
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  const interactiveArtboard =
    interaction === null ? null : (frames.find((entry) => entry.id === interaction.frameId) ?? null);
  useEffect(() => {
    setInteraction((current) => interactionHeldOn(current, artboardView));
  }, [artboardView.frameId, artboardView.pageId]);
  const interiorKey = interiorKeyOf(frame);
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
    return nodes ?? areaOfFrame(frame);
  }, [artboardSelected, frame, frames, layout.origin.x, layout.origin.y, placementOf, scene, selected]);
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
  const playId = route.view === "play" ? route.frame : null;
  const presentFrame = presentFrameOf(scene.frames, playId);
  const playable = presentFrame !== null && frameArtboardModeOf(presentFrame) !== null;
  const homePageId = pages[0]?.id ?? null;
  const presentPageId = presentFrame === null ? null : (presentFrame.page ?? homePageId);
  const presentFrames = useMemo(
    () => (presentPageId === null ? [] : scene.frames.filter((entry) => (entry.page ?? homePageId) === presentPageId)),
    [scene.frames, presentPageId, homePageId],
  );
  const presentIndex = presentFrame === null ? -1 : presentFrames.findIndex((entry) => entry.id === presentFrame.id);
  const keptSearch = useCallback(
    (patch: {
      view?: "canvas" | "focus" | "play" | null;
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
        ...patch,
      }),
    [route.compare, route.frame, route.page, route.revision, route.view, route.width],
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
  const focus = route.view === "focus" && route.frame !== null ? { frame: route.frame, width: route.width } : null;
  const focusPlan = focusPlanOf(scene.frames, focus);
  const focusFrame =
    focusPlan.kind === "focus" ? (scene.frames.find((entry) => entry.id === focusPlan.frameId) ?? null) : null;
  const openFocus = useCallback(
    (frameId: string) => {
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "focus", frame: frameId, width: DEFAULT_ARTBOARD_VIEWPORT }),
        resetScroll: false,
      });
    },
    [artifactId, keptSearch, navigate],
  );
  const closeFocus = useCallback(() => {
    void navigate({
      to: "/canvas/$artifactId",
      params: { artifactId },
      search: keptSearch({ view: "canvas", frame: route.frame }),
      resetScroll: false,
    });
  }, [artifactId, keptSearch, navigate, route.frame]);
  const setFocusWidth = useCallback(
    (width: ArtboardViewportWidth) => {
      if (focusPlan.kind !== "focus") return;
      void navigate({
        to: "/canvas/$artifactId",
        params: { artifactId },
        search: keptSearch({ view: "focus", frame: focusPlan.frameId, width }),
        replace: true,
        resetScroll: false,
      });
    },
    [artifactId, focusPlan, keptSearch, navigate],
  );
  const stepPresent = useCallback(
    (delta: 1 | -1) => {
      const next = presentStepOf(presentFrames, playId, delta);
      if (next !== null) openPresent(next);
    },
    [openPresent, playId, presentFrames],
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
  const history = useVersionHistory(artifactId);
  const currentVersionId = history.versions[0]?.id ?? null;
  const restoreVersion = useRestoreVersion({
    artifactId,
    currentId: currentVersionId,
    onRestored: () => openRevision(null),
  });
  const address = canvasAddressOf(scene, { frame: route.view === "canvas" ? route.frame : null, page: route.page });
  const centeredFor = useRef<string | null>(null);
  useEffect(() => {
    if (address.pageId !== null) setActivePage(address.pageId);
    if (address.frameId !== null) {
      setActiveFrame(address.frameId);
      setArtboardSelected(address.frameId);
    }
  }, [address.frameId, address.pageId, setActiveFrame, setActivePage, setArtboardSelected]);
  const centerOnFrame = viewport.centerOn;
  useEffect(() => {
    if (route.view !== "canvas" || address.frameId === null) {
      centeredFor.current = null;
      return;
    }
    if (centeredFor.current === address.frameId) return;
    if (viewportBox.w === 0 || frame?.id !== address.frameId) return;
    centerOnFrame(address.frameId);
    centeredFor.current = address.frameId;
  }, [address.frameId, centerOnFrame, frame?.id, route.view, viewportBox.w, viewportBox.h]);
  useEffect(() => {
    if (playId !== null && !playable) closePresent();
  }, [playId, playable, closePresent]);
  useEffect(() => {
    if (focus !== null && focusPlan.kind === "canvas") closeFocus();
  }, [focus, focusPlan.kind, closeFocus]);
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
        : interiorSelectedBox !== null && interiorAppearanceNode !== null
          ? `element:${interiorSelectedBox.frameId}:${interiorSelectedBox.hit.id}`
          : interior.artboardFrame !== null && artboardSelected === interior.artboardFrame.id
            ? `artboard:${interior.artboardFrame.id}`
            : null;
  if (inspectorClosedFor !== null && inspectorTarget !== inspectorClosedFor) setInspectorClosedFor(null);
  const inspectorShown = inspectorTarget !== null && inspectorTarget !== inspectorClosedFor;
  const previousInspectorTarget = useRef<string | null>(null);
  const freezeViewRef = useRef(freezeView);
  freezeViewRef.current = freezeView;
  useEffect(() => {
    const previous = previousInspectorTarget.current;
    previousInspectorTarget.current = inspectorTarget;
    if (!controls.inspector) return;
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
  }, [controls.inspector, inspectorClosedFor, inspectorTarget, panel]);
  const closeInspector = () => {
    freezeView();
    setInspectorClosedFor(inspectorTarget);
    if (panel.panel === "inspector") panel.close();
  };
  const toggleInteraction = (frameId: string) => {
    if (interaction !== null && interaction.frameId === frameId) {
      setInteraction(null);
      return;
    }
    showFrame(frameId);
    setInteraction((current) => interactionToggle(current, { frameId, pageId: artboardView.pageId }));
  };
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
  useDismissLayer(route.revision !== null, () => openRevision(null), DISMISS_LEVEL.oldVersion);
  useDismissLayer(interior.interiorText !== null, interior.stopInteriorText, DISMISS_LEVEL.textEdit);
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
  const playableTarget =
    frame !== null && frameArtboardModeOf(frame) !== null
      ? frame
      : (scene.frames.find((entry) => frameArtboardModeOf(entry) !== null) ?? null);
  const play = () => {
    if (playableTarget !== null) openPresent(playableTarget.id);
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
        controls: topControls,
        tool: shownTool,
        frame,
        canUndo,
        canRedo,
        picking,
        composing: sceneComments.draft !== null,
        lock: lockReason,
        stageReady: true,
      }),
    [canRedo, canUndo, frame, lockReason, picking, sceneComments.draft, shownTool, topControls],
  );
  const fewTools = canvasBarFew(barItems);
  const designKeys = route.view === "canvas" && !comparing && interaction === null;
  useCanvasToolShortcuts({
    enabled: designKeys,
    items: barItems,
    playEnabled: topControls.play.kind === "enabled",
    tool: shownTool,
    onTool,
    add,
    toggleComment: () => toggleSceneCommenting(sceneComments),
    play,
    textEditing: interior.interiorText !== null,
  });
  const compareTarget = comparing ? { revisionId: route.revision!, compareId: route.compare! } : null;
  const designChrome = route.view === "canvas" && compareTarget === null;
  const sheetCovered = panel.panel !== null && narrowPanelViewport();
  const cover = (node: ReactNode) => <div inert={sheetCovered ? true : undefined}>{node}</div>;
  const writeReason = canvasLockedReason(topControls.edit, controls.editLocked);
  const notice = picking ? (
    <StagePill label="Click where you want to comment" />
  ) : interaction === null && status.state === "agent" ? (
    <StagePill />
  ) : null;
  const panelNode =
    panel.panel === "comments" ? (
      <SceneCommentsPanel />
    ) : panel.panel === "inspector" && inspectorShown && controls.inspector ? (
      multiSelected ? (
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
          controls={controls}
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
          openRevision(id);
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
          if (narrowPanelViewport()) panel.close();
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
        bar={
          <TopBar
            controls={topControls}
            artifactId={artifactId}
            documentTitle={titleOverride ?? documentTitle}
            revisionNumber={revisionNumber}
            canDelete={canDelete}
            status={status}
            statusActions={statusActions}
            oldVersion={route.revision !== null}
            revisionsOpen={panel.panel === "history"}
            onToggleRevisions={() => panel.toggle("history")}
            onReturnRevisions={() => openRevision(null)}
            onPlay={play}
            onReload={() => statusActions.reload?.()}
            onRenamed={setTitleOverride}
            viewerHref={viewerHref}
          />
        }
        panel={panelNode}
        tools={
          designChrome
            ? cover(
                <CanvasBar
                  controls={topControls}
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
        fewTools={fewTools}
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
            onExit={() => openRevision(null)}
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
              page={page}
              pages={pages}
              onFocus={openFocus}
              onPresent={openPresent}
              toggleInteraction={toggleInteraction}
              editScene={editScene}
              showFrame={showFrame}
              setArtboardSelected={setArtboardSelected}
              setInspectorClosedFor={setInspectorClosedFor}
              nodeMarkup={nodeMarkup}
              artifactId={artifactId}
              revisionId={revisionId ?? ""}
              visibleNotes={visibleNotes}
              interior={interior}
              gestures={gestures}
              edits={edits}
              systemSignature={systemSignature}
              suppressedReload={editing?.suppressedReload}
              publishedArtboards={publishedArtboards}
              publishedRevision={route.revision}
              agent={agent ?? null}
            />
            {agent === undefined || agent === null || agent.notice === null ? null : (
              <div className="canvas-agent-status">
                <p className="canvas-agent-notice" role="alert">
                  {agent.notice}
                </p>
              </div>
            )}
            {marquee === null ? null : (
              <div
                aria-hidden="true"
                className="canvas-marquee"
                style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
              />
            )}
            {interactiveArtboard === null ? null : (
              <InteractBanner
                name={interactiveArtboard.name}
                frameId={interactiveArtboard.id}
                setInteraction={setInteraction}
              />
            )}
          </>
        )}
      </ArtifactFrame>
      {compareTarget === null ? <SceneCommentDock /> : null}
      {compareTarget !== null || focusFrame === null || focusPlan.kind !== "focus" ? null : (
        <FocusMode
          open
          frame={focusFrame}
          designId={artifactId}
          systemSignature={systemSignature}
          width={focusPlan.width}
          onWidth={setFocusWidth}
          onExit={closeFocus}
          published={publishedArtboards}
          publishedRevision={route.revision}
        />
      )}
      {compareTarget !== null || presentFrame === null || focusFrame !== null ? null : (
        <PresentMode
          open
          frame={presentFrame}
          designId={artifactId}
          systemSignature={systemSignature}
          hasPrevious={presentIndex > 0}
          hasNext={presentIndex >= 0 && presentIndex < presentFrames.length - 1}
          onStep={stepPresent}
          onExit={closePresent}
          published={publishedArtboards}
          publishedRevision={route.revision}
          width={route.width}
        />
      )}
    </SceneComments>
  );
}
