import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { frameArtboardModeOf, type Scene } from "@artiflow/domain/scene";

import { designStatus, type ArtifactStatusAction } from "../artifact-status.ts";
import { useAgentStatusPhase } from "../components/editor/agent-presence.tsx";
import { artifactRoleOf, getArtifactDetail } from "../editor-api.ts";
import { isPhaseLive } from "../generation-presence.ts";
import { queryKeys } from "../query/keys.ts";
import { useOnline } from "../lib/use-online.ts";

import type { CanvasRoute } from "../route-search.ts";
import { compareActive } from "../revisions/version-compare-model.ts";
import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { canvasActionsOf } from "./canvas-actions.ts";
import { artboardPreviewKeyOf, designSystemSignatureOf } from "./artboard-preview.ts";
import { canvasControlsOf, canvasTopControlsOf, type CanvasAccess } from "./canvas-access.ts";
import { presentPageFramesOf } from "./canvas-present.ts";
import { readerSceneSourceOf } from "./canvas-live.ts";
import { CanvasWorkspace } from "./canvas-workspace.tsx";
import { useAgentFollow, useCanvasAgent, useCanvasLive, useStageBusy } from "./hooks/useCanvasAgent.ts";
import { useCanvasNavigationShortcuts } from "./hooks/useCanvasNavigationShortcuts.ts";
import { canvasSceneViewOf, useCanvasView } from "./hooks/useCanvasView.ts";
import { useInteriorSession } from "./hooks/useInteriorSession.ts";
import { useSceneActions } from "./hooks/useSceneActions.ts";
import { useStageGestures } from "./hooks/useStageGestures.ts";
import { useArtboardSelection } from "./hooks/useArtboardSelection.ts";
import { useViewport } from "./hooks/useViewport.ts";

const noSession = { current: null };

const noScene = () => {};

const noSelection = () => {};

export function ReadingCanvas({
  artifactId,
  scene: publishedScene,
  publishedAt = 0,
  refreshPublished = noScene,
  documentTitle,
  revisionNumber,
  revisionId,
  capabilities,
  access = "view",
  route,
  panel,
}: {
  artifactId: string;
  scene: Scene;
  publishedAt?: number;
  refreshPublished?: () => void;
  documentTitle: string;
  revisionNumber: number | null;
  revisionId: string | null;
  capabilities: Parameters<typeof canvasActionsOf>[0];
  access?: Exclude<CanvasAccess, "edit">;
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const canvas = useCanvasView({ firstFrame: publishedScene.frames[0]?.id ?? null });
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const browserOnline = useOnline();
  const stage = useRef<HTMLDivElement>(null);
  const stageBusy = useStageBusy(stage);
  const beforeArrival = useRef<() => void>(() => {});
  const live = useCanvasLive({
    artifactId,
    enabled: route.revision === null,
    probe: revisionId,
    busy: stageBusy,
    beforeArrival,
  });
  const snapshot = live?.snapshot ?? null;
  const active = snapshot?.generation?.status === "active";
  const [watch, setWatch] = useState<{ active: boolean; endedAt: number }>({ active: false, endedAt: 0 });
  if (watch.active !== active) setWatch({ active, endedAt: active ? Number.POSITIVE_INFINITY : Date.now() });
  const refresh = useRef(refreshPublished);
  refresh.current = refreshPublished;
  useEffect(() => {
    if (!watch.active && watch.endedAt > 0) refresh.current();
  }, [watch]);
  const publishedIsNewer = publishedAt > watch.endedAt;
  const readerScene = useMemo(
    () => readerSceneSourceOf({ published: publishedScene, snapshot, publishedIsNewer }),
    [publishedIsNewer, publishedScene, snapshot],
  );
  const scene = readerScene.scene;
  const liveShareable = readerScene.liveShareable && route.revision === null;
  const pickRevision = liveShareable ? null : revisionId;
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, canvas.activePage, canvas.activeFrame);
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const interiorKey = frame === null ? null : artboardPreviewKeyOf(artifactId, frame, systemSignature, pickRevision);
  const agent = useCanvasAgent({ live, scene, pageId: page?.id ?? null });
  const announcementActive = agent.announcement !== null;
  const previousAnnouncementActive = useRef(announcementActive);
  useEffect(() => {
    const wasActive = previousAnnouncementActive.current;
    previousAnnouncementActive.current = announcementActive;
    if (!wasActive || announcementActive) return;
    refresh.current();
  }, [announcementActive]);
  const statusPhase = useAgentStatusPhase(agent.phase);
  const layoutNotes = useMemo(
    () => (agent.areas.length === 0 ? visibleNotes : [...visibleNotes, ...agent.areas]),
    [agent.areas, visibleNotes],
  );
  const viewport = useViewport({
    stage,
    frames,
    visibleNotes: layoutNotes,
    stageActive: route.view !== "play" && !compareActive(route.revision, route.compare),
  });
  beforeArrival.current = () => {
    if (viewport.fitted && viewport.hasSurface && viewport.viewport.w > 0) viewport.freezeView();
  };
  const follow = useAgentFollow({
    stage,
    viewport,
    agent,
    pageId: page?.id ?? null,
    openPage: canvas.setActivePage,
  });
  const { scale, placementOf, view: stageView } = viewport;
  const controls = canvasControlsOf({ access, readOnly: true });
  const actions = canvasActionsOf(capabilities);
  const role =
    route.embed === "1"
      ? "reader"
      : detail.data?.ok === true
        ? artifactRoleOf(detail.data.value)
        : artifactRoleOf({ id: artifactId, revision: null, capabilities, canEdit: false });
  const playable = scene.frames.some((entry) => frameArtboardModeOf(entry) !== null);
  const playing = route.view === "play";
  const presentedFrame = playing ? (scene.frames.find((entry) => entry.id === route.frame) ?? null) : null;
  const presentedFrames = playing ? presentPageFramesOf(scene.frames, route.frame, pages[0]?.id ?? null) : [];
  const presentedIndex =
    presentedFrame === null ? -1 : presentedFrames.findIndex((entry) => entry.id === presentedFrame.id);
  const topControls = canvasTopControlsOf({
    role,
    agentWorking: isPhaseLive(agent.phase),
    comparing: compareActive(route.revision, route.compare),
    oldVersion: route.revision !== null,
    frames: scene.frames.length,
    looseNodes: scene.nodes?.length ?? 0,
    playable,
    anchorable: scene.frames.length > 0,
    playing,
    step:
      playing && presentedFrame !== null && presentedIndex >= 0
        ? { index: presentedIndex, total: presentedFrames.length }
        : null,
    fixedWidth: playing && presentedFrame !== null && frameArtboardModeOf(presentedFrame) !== "fluid",
  });
  const sceneWrites = topControls.edit.kind === "enabled" && !controls.editLocked;
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView: { frameId: frame?.id ?? null, pageId: page?.id ?? null },
    interaction: canvas.interaction,
    writesSettled: true,
  });
  const navigation = useSceneActions({
    setActivePage: canvas.setActivePage,
    setSelected: canvas.setSelected,
    scene,
    pages,
    setActiveFrame: canvas.setActiveFrame,
    editScene: noScene,
    page,
    frame,
    selected: canvas.selected,
    readOnly: true,
    sceneWrites,
    session: noSession,
    endTextEdit: noSelection,
    frames,
    activeFrame: canvas.activeFrame,
  });
  useCanvasNavigationShortcuts({
    enabled: route.view === "canvas" && !compareActive(route.revision, route.compare) && canvas.interaction === null,
    stepFrame: navigation.stepFrame,
  });
  const selectArtboard = useArtboardSelection({
    scene,
    showFrame: navigation.showFrame,
    clearInteriorSelection: interior.clearInteriorSelection,
    stopInteriorText: interior.stopInteriorText,
    setArtboardSelected: canvas.setArtboardSelected,
    setInspectorClosedFor: canvas.setInspectorClosedFor,
    setInteraction: canvas.setInteraction,
    freezeView: viewport.freezeView,
    openInspector: () => panel.open("inspector"),
  });
  const gestures = useStageGestures({
    stage,
    scale,
    placementOf,
    view: stageView,
    layout: viewport.layout,
    visibleNotes,
    frame,
    readOnly: true,
    allowEdits: false,
    sceneWrites,
    endTextEdit: noSelection,
    isSelected: (id) => canvas.selected.includes(id),
    selected: canvas.selected,
    setSelected: canvas.setSelected,
    session: noSession,
    scene,
    update: noScene,
    commitEdit: noScene,
    spaceHeld: viewport.spaceHeld,
    startPan: viewport.startPan,
    panDrag: viewport.panDrag,
    onPanMove: viewport.onPanMove,
    endPan: viewport.endPan,
    setMarquee: canvas.setMarquee,
    setArtboardSelected: canvas.setArtboardSelected,
    artboardSelected: canvas.artboardSelected,
    selectArtboard,
    interaction: canvas.interaction,
    setInteraction: canvas.setInteraction,
    showFrame: navigation.showFrame,
    freezeView: viewport.freezeView,
    interior,
  });
  const status = designStatus({
    role,
    loading: false,
    withdrawn: false,
    unsavedEdits: false,
    conflict: false,
    artboardConflict: false,
    failure: null,
    artboardFailure: null,
    offline: !browserOnline,
    offlineRetry: true,
    liveEditingOff: null,
    saving: false,
    oldVersion: route.revision !== null ? revisionNumber : null,
    agent:
      statusPhase.kind === "none"
        ? null
        : {
            phase: statusPhase,
            following: follow.following,
            canFollow: agent.targetId !== null,
            medium: "canvas" as const,
          },
    decide: false,
    paused: false,
    publishFailed: false,
    publishPending: false,
  });
  const statusActions: Partial<Record<ArtifactStatusAction, () => void>> = {
    retry: refreshPublished,
    reload: refreshPublished,
    follow: follow.resume,
  };
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <CanvasWorkspace
          route={route}
          panel={panel}
          controls={controls}
          topControls={topControls}
          sceneWrites={sceneWrites}
          status={status}
          statusActions={statusActions}
          documentTitle={documentTitle}
          revisionNumber={revisionNumber}
          canDelete={actions.delete}
          artifactId={artifactId}
          revisionId={revisionId}
          scene={scene}
          stage={stage}
          viewport={viewport}
          view={canvas}
          navigation={navigation}
          interior={interior}
          gestures={gestures}
          selectArtboard={selectArtboard}
          session={noSession}
          update={noScene}
          trackTextEdit={noSelection}
          endTextEdit={noSelection}
          commitOverrides={noScene}
          publishedArtboards
          liveShareable={liveShareable}
          liveFrameDigests={liveShareable ? readerScene.frameDigests : undefined}
          agent={{
            reservations: agent.reservations,
            phase: agent.phase,
            targetId: agent.targetId,
            following: follow.following,
            moving: follow.moving,
            resume: follow.resume,
            withdraw: null,
            notice: null,
          }}
        />
      </div>
    </TooltipProvider>
  );
}
