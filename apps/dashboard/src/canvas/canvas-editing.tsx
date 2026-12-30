import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { designStatus, type ArtifactStatusAction } from "../lib/artifact-status.ts";
import { useAgentStatusPhase } from "../components/chrome/agent-presence.tsx";
import { artifactRoleOf, getArtifactDetail } from "../lib/editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import { fetchArtboardPick } from "./artboard-source.ts";
import { artboardPreviewKeyOf, designSystemSignatureOf } from "./artboard-preview.ts";
import { canvasActionsOf } from "./canvas-actions.ts";
import { canvasControlsOf, canvasTopControlsOf, type CanvasAccess } from "./canvas-access.ts";
import { ARTBOARD_LOCKED_REASON } from "./canvas-lock.ts";
import { presentPageFramesOf } from "./canvas-present.ts";
import { CanvasWorkspace } from "./canvas-workspace.tsx";
import { useCanvasShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { canvasSceneViewOf, useCanvasView } from "./hooks/useCanvasView.ts";
import { useInteriorEdits } from "./hooks/useInteriorEdits.ts";
import { interiorLeftIssueNoticeOf, useInteriorSession } from "./hooks/useInteriorSession.ts";
import { useInteriorRemovals, type InteriorRemovalRecorder } from "./hooks/useInteriorRemovals.ts";
import { useInteriorWrites } from "./hooks/useInteriorWrites.ts";
import { useSceneActions } from "./hooks/useSceneActions.ts";
import { useSceneHistory, type InteriorHistoryStep } from "./hooks/useSceneHistory.ts";
import type { InteriorHistoryQueue } from "./interior-edit-history.ts";
import { useSceneSession } from "./hooks/useSceneSession.ts";
import { useStageGestures } from "./hooks/useStageGestures.ts";
import { useArtboardSelection } from "./hooks/useArtboardSelection.ts";
import { useViewport } from "./hooks/useViewport.ts";
import { useAgentFollow, useCanvasAgent, useCanvasLive, useStageBusy } from "./hooks/useCanvasAgent.ts";
import { agentAbsorptionOf, withAddedFrames } from "./canvas-live.ts";
import { withdrawReservation } from "./canvas-agent-api.ts";
import { elementFateIn, newNodeIdIn } from "./element-fate-dom.ts";
import { elementKeyOf } from "./properties-target.ts";
import { interiorNamedNoticeOf, interiorWriteNoticeOf } from "./interior-write.ts";
import { isPhaseLive } from "../lib/generation-presence.ts";
import { compareActive } from "../revisions/version-compare-model.ts";
import { getScene, locateNode, type SceneDraft } from "./scene-api.ts";
import { resolveReconnect } from "./scene-reconnect-coordinator.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";
import { frameArtboardModeOf, frameHtmlOf, type Scene, type SceneNode } from "@artiflow/domain/scene";
import type { CanvasRoute } from "../lib/route-search.ts";
import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

const AGENT_ABSORB_RETRY_MS = 300;
const AGENT_ABSORB_TRIES = 200;
const CATCH_UP_MS = 500;

const newestRemoteDraft = (waiting: SceneDraft | null, next: SceneDraft): SceneDraft =>
  waiting === null || next.seq > waiting.seq ? next : waiting;

const frameHtmlIn = (from: Scene | undefined, frameId: string): string | null => {
  const owner = from?.frames.find((entry) => entry.id === frameId);
  return owner === undefined ? null : frameHtmlOf(owner);
};

type RemoteDecision =
  | { readonly kind: "offline"; readonly code: string }
  | { readonly kind: "decide"; readonly draft: SceneDraft }
  | { readonly kind: "paused" }
  | { readonly kind: "readonly"; readonly code: string };

export function EditingCanvas({
  access,
  initial,
  answer,
  retryRemote,
  route,
  panel,
}: {
  access: CanvasAccess;
  initial: SceneDraft;
  answer: SceneRefetchAnswer;
  retryRemote: () => void;
  route: CanvasRoute;
  panel: ArtifactPanelController;
}) {
  const { session, state } = useSceneSession({ initial });
  const canvas = useCanvasView({ firstFrame: initial.scene.frames[0]?.id ?? null });
  const { setActiveFrame, setArtboardSelected, setSelected } = canvas;
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(initial.artifactId),
    queryFn: () => getArtifactDetail(initial.artifactId),
  });
  const revisionNumber =
    detail.data?.ok && detail.data.value.revision !== null ? detail.data.value.revision.revisionNumber : null;
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const capabilities = detail.data?.ok === true ? (detail.data.value.capabilities ?? null) : null;
  const role =
    detail.data?.ok === true
      ? artifactRoleOf(detail.data.value)
      : artifactRoleOf({ id: initial.artifactId, revision: null, capabilities, canEdit: access === "edit" });
  const actions = canvasActionsOf(capabilities);
  const stage = useRef<HTMLDivElement>(null);

  const scene = state.scene;
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, canvas.activePage, canvas.activeFrame);
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  const systemSignature = useMemo(() => designSystemSignatureOf(scene.system), [scene.system]);
  const interiorKey = frame === null ? null : artboardPreviewKeyOf(initial.artifactId, frame, systemSignature, null);
  const previewSessionRef = useRef<ReturnType<typeof useInteriorSession> | null>(null);
  const savedConflictRef = useRef<() => void>(() => {});
  const writeFateRef = useRef<
    (input: { readonly frameId: string; readonly before: string | null; readonly after: string | null }) => void
  >(() => undefined);
  const historyApiRef = useRef<{
    recordInteriorStep?: (step: InteriorHistoryStep) => void;
    canEditFrame?: (frameId: string) => boolean;
  }>({});
  const removalsRef = useRef<InteriorRemovalRecorder | null>(null);
  const writes = useInteriorWrites({
    artifactId: initial.artifactId,
    frame,
    session,
    frameOf: (frameId) => scene.frames.find((entry) => entry.id === frameId) ?? null,
    canEdit: () => sceneWrites && !readOnly && route.revision === null,
    retryRemote,
    previewWrite: (input) => previewSessionRef.current?.previewWrite(input) ?? Promise.resolve(false),
    onWriteLanded: (input) => writeFateRef.current(input),
    onBatchSettled: (event) => removalsRef.current?.onBatchSettled(event),
  });
  const removals = useInteriorRemovals({
    enqueue: writes.enqueue,
    waitForFrame: writes.waitForFrame,
    onReplayed: (frameId, op) => previewSessionRef.current?.followInteriorRemoval(frameId, op),
    recordInteriorStep: (step) => historyApiRef.current.recordInteriorStep?.(step),
    canEditFrame: (frameId) => historyApiRef.current.canEditFrame?.(frameId) ?? false,
  });
  removalsRef.current = removals;
  const { bindPick, bindRun, bound } = writes;
  const removalDraft = useRef<SceneDraft | null>(null);
  const removedElement = useRef<string | null>(null);
  const [editLost, setEditLost] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const lockNoticeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(lockNoticeTimer.current), []);
  const announceLocked = useCallback(() => {
    setLockNotice(ARTBOARD_LOCKED_REASON);
    window.clearTimeout(lockNoticeTimer.current);
    lockNoticeTimer.current = window.setTimeout(() => setLockNotice(null), 2600);
  }, []);
  const enqueueEdit = (...edit: Parameters<typeof writes.enqueue>) => {
    setEditLost(false);
    return writes.enqueue(...edit);
  };
  const pickFrameId = frame !== null && frameHtmlOf(frame) !== null ? frame.id : null;
  const pick = useQuery({
    queryKey: queryKeys.artifact.artboardPick(initial.artifactId, pickFrameId, state.seq),
    queryFn: () => (pickFrameId === null ? Promise.resolve(null) : fetchArtboardPick(initial.artifactId, pickFrameId)),
    enabled: pickFrameId !== null,
    gcTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (pickFrameId === null || pick.data === undefined) return;
    if (removalDraft.current !== null && bound(pickFrameId)) return;
    bindPick(pickFrameId, pick.data?.htmlSha256 ?? null, pick.data?.html ?? null);
  }, [bindPick, bindRun, bound, pick.data, pickFrameId]);
  const writesSettled =
    !writes.holdsEdits && writes.status !== "saving" && writes.status !== "conflict" && writes.status !== "error";
  const historyQueue: InteriorHistoryQueue = {
    enqueue: (ops, fallback, frameId, name, options) => writes.enqueue(ops, fallback, frameId, name, options),
    waitForFrame: (frameId) => writes.waitForFrame(frameId),
    forgetLineage: (frameId) => writes.forgetLineage(frameId),
  };
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView,
    interaction: canvas.interaction,
    writesSettled,
    onInteriorOp: enqueueEdit,
    onLockedAttempt: announceLocked,
    frameOf: (frameId) => scene.frames.find((entry) => entry.id === frameId) ?? null,
    recordInteriorStep: (step) => historyApiRef.current.recordInteriorStep?.(step),
    canEditFrame: (frameId) => historyApiRef.current.canEditFrame?.(frameId) ?? false,
    historyQueue,
    onRetryWrite: () => writes.retry(),
    onDiscardFailedWrite: (options) => writes.discardFailed(options),
    onUseSavedConflict: () => savedConflictRef.current(),
    focusCanvas: () => stage.current?.focus({ preventScroll: true }),
    removals,
  });
  previewSessionRef.current = interior;
  const prepareFrameLock = useCallback(
    async (frameId: string): Promise<boolean> => {
      await interior.settleFrameForLock(frameId);
      return writes.waitForFrame(frameId);
    },
    [interior.settleFrameForLock, writes.waitForFrame],
  );
  const prepareFramesLock = useCallback(
    async (frameIds: readonly string[]): Promise<boolean> => {
      for (const frameId of frameIds) {
        await interior.settleFrameForLock(frameId);
        if (!(await writes.waitForFrame(frameId))) return false;
      }
      return true;
    },
    [interior.settleFrameForLock, writes.waitForFrame],
  );
  const stageBusy = useStageBusy(stage);
  const beforeArrival = useRef<() => void>(() => {});
  const live = useCanvasLive({
    artifactId: initial.artifactId,
    enabled: route.revision === null,
    probe: state.seq,
    busy: stageBusy,
    beforeArrival,
  });
  const [withdrawing, setWithdrawing] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [withdrawNotice, setWithdrawNotice] = useState<string | null>(null);
  const agent = useCanvasAgent({ live, scene, pageId: page?.id ?? null, hidden: withdrawing, dismissed });
  const statusPhase = useAgentStatusPhase(agent.phase);
  const viewport = useViewport({
    stage,
    frames,
    visibleNotes,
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
  const readOnly =
    state.status === "readonly" ||
    state.status === "conflict" ||
    state.status === "restoring" ||
    state.code === "reload_required";
  const controls = canvasControlsOf({ access, readOnly });
  const playable = scene.frames.some((entry) => frameArtboardModeOf(entry) !== null);
  const playing = route.view === "play";
  const presentedFrame = playing ? (scene.frames.find((entry) => entry.id === route.frame) ?? null) : null;
  const presentedFrames = playing ? presentPageFramesOf(scene.frames, route.frame, pages[0]?.id ?? null) : [];
  const presentedIndex =
    presentedFrame === null ? -1 : presentedFrames.findIndex((entry) => entry.id === presentedFrame.id);
  const topControls: ArtifactControls = canvasTopControlsOf({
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
  const selectedNode: SceneNode | null =
    canvas.selected.length === 1 ? (locateNode(scene, canvas.selected[0] ?? "")?.node ?? null) : null;
  const busy = state.status === "saving" || state.status === "restoring";

  const update = useCallback((next: Scene) => {
    setEditLost(false);
    session.current?.change(next);
  }, []);

  const {
    commitEdit,
    editScene,
    commitOverrides,
    endTextEdit,
    trackTextEdit,
    recordInteriorStep,
    canEditFrame,
    undo,
    redo,
    discardHistoryStep,
    forgetHistory,
    rebaseHistory,
    canUndo,
    canRedo,
    historyBusy,
    historyNotice,
  } = useSceneHistory({
    session,
    scene,
    sceneWrites,
    selectedNode,
    update,
    prepareFrameLock: prepareFramesLock,
    onLockedAttempt: announceLocked,
    readOnly: controls.editLocked,
    editableVersion: route.revision === null,
  });
  historyApiRef.current = { recordInteriorStep, canEditFrame };

  const {
    propertyEdits,
    forgetInteriorEdits,
    forgetInteriorElement,
    holdsInteriorEdits,
    retainInteriorSelection,
    setInteriorSelection,
  } = interior;
  const { interiorEditIssue, interiorSelection, interiorWriteRefusal, interiorTextRef } = interior;
  const leaveTarget = useCallback(() => {
    if (sceneWrites) propertyEdits.flush();
    else propertyEdits.discard();
  }, [propertyEdits, sceneWrites]);
  useLayoutEffect(() => {
    if (!sceneWrites) forgetInteriorEdits();
  }, [forgetInteriorEdits, sceneWrites]);
  const navigation = useSceneActions({
    setActivePage: canvas.setActivePage,
    setSelected,
    setArtboardSelected: canvas.setArtboardSelected,
    scene,
    pages,
    setActiveFrame,
    editScene,
    page,
    frame,
    selected: canvas.selected,
    readOnly: controls.editLocked,
    sceneWrites,
    session,
    endTextEdit,
    frames,
    activeFrame: canvas.activeFrame,
    leaveTarget,
    onLockedAttempt: announceLocked,
    prepareFrameLock,
  });
  useCanvasShortcuts({
    enabled: route.view === "canvas" && !compareActive(route.revision, route.compare) && canvas.interaction === null,
    selected: canvas.selected,
    readOnly: controls.editLocked,
    sceneWrites,
    scene,
    session,
    interiorSelection: interior.interiorSelection,
    interiorSnapshotRef: interior.interiorSnapshotRef,
    interiorStructureRef: interior.interiorStructureRef,
    stepFrame: navigation.stepFrame,
    editScene,
    endTextEdit,
    redo,
    undo,
    requestInteriorMove: interior.requestInteriorMove,
    requestInteriorSnapshot: interior.requestInteriorSnapshot,
    setInteriorMoveRefusal: interior.setInteriorMoveRefusal,
    setSelected,
    onLockedAttempt: announceLocked,
    beginTextEdit: interior.beginTextEdit,
  });
  const selectArtboard = useArtboardSelection({
    showFrame: navigation.showFrame,
    clearInteriorSelection: interior.clearInteriorSelection,
    stopInteriorText: interior.stopInteriorText,
    setArtboardSelected: canvas.setArtboardSelected,
    setInteraction: canvas.setInteraction,
  });
  const gestures = useStageGestures({
    stage,
    scale,
    placementOf,
    view: stageView,
    layout: viewport.layout,
    visibleNotes,
    frame,
    readOnly: controls.editLocked,
    sceneWrites,
    endTextEdit,
    isSelected: (id) => canvas.selected.includes(id),
    selected: canvas.selected,
    setSelected,
    session,
    scene,
    update,
    commitEdit,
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
    onLockedAttempt: announceLocked,
  });
  const reconcileRun = useRef(0);
  const [remote, setRemote] = useState<RemoteDecision | null>(null);
  const remoteRef = useRef<RemoteDecision | null>(null);
  const notice = useCallback((next: RemoteDecision | null) => {
    remoteRef.current = next;
    setRemote(next);
  }, []);
  const selectionRef = useRef(interiorSelection);
  selectionRef.current = interiorSelection;
  const keepSelectionRef = useRef(false);
  const { hasWritten, sourceOf, pendingStructureHtmlOf } = writes;
  const baseHtmlOf = useCallback(
    (frameId: string): string | null => {
      const sceneHtml = frameHtmlIn(session.current?.state.scene, frameId);
      return (
        pendingStructureHtmlOf(frameId, sceneHtml) ?? sourceOf(frameId) ?? (hasWritten(frameId) ? null : sceneHtml)
      );
    },
    [hasWritten, pendingStructureHtmlOf, session, sourceOf],
  );
  const elementRemovedIn = useCallback(
    (document: SceneDraft, frameId: string, nodeId: string): boolean => {
      const now = frameHtmlIn(document.scene, frameId);
      if (now === null) return true;
      const before = baseHtmlOf(frameId);
      return before !== null && elementFateIn(before, now, nodeId) === "removed";
    },
    [baseHtmlOf],
  );
  const relocatedElementIn = useCallback(
    (document: SceneDraft, frameId: string, nodeId: string): string | null => {
      const now = frameHtmlIn(document.scene, frameId);
      const before = baseHtmlOf(frameId);
      return now === null || before === null ? null : newNodeIdIn(before, now, nodeId);
    },
    [baseHtmlOf],
  );
  const selectionRemovedIn = useCallback(
    (document: SceneDraft): boolean => {
      const selection = selectionRef.current;
      return selection !== null && elementRemovedIn(document, selection.frameId, selection.hit.id);
    },
    [elementRemovedIn],
  );
  const markRemoved = useCallback(
    (document: SceneDraft): boolean => {
      const selection = selectionRef.current;
      if (selection === null || !selectionRemovedIn(document)) return false;
      removedElement.current = elementKeyOf(selection.frameId, selection.hit.id);
      return true;
    },
    [selectionRemovedIn],
  );
  const forgetRemovedSelection = useCallback(
    (selection: NonNullable<typeof interiorSelection>) => {
      removedElement.current = elementKeyOf(selection.frameId, selection.hit.id);
      forgetInteriorElement(selection.frameId, selection.hit.id);
      setArtboardSelected(null);
    },
    [forgetInteriorElement, setArtboardSelected],
  );
  const clearRemovedSelection = useCallback(
    (document: SceneDraft): boolean => {
      let removed = false;
      const selection = selectionRef.current;
      if (selection !== null && markRemoved(document)) {
        removed = true;
        forgetRemovedSelection(selection);
      }
      const editingText = interiorTextRef.current;
      if (editingText !== null && elementRemovedIn(document, editingText.frameId, editingText.hit.id)) {
        removed = true;
        removedElement.current = elementKeyOf(editingText.frameId, editingText.hit.id);
        forgetInteriorElement(editingText.frameId, editingText.hit.id);
        setArtboardSelected(null);
      }
      if (
        interiorWriteRefusal !== null &&
        elementRemovedIn(document, interiorWriteRefusal.frameId, interiorWriteRefusal.nodeId)
      )
        forgetInteriorElement(interiorWriteRefusal.frameId, interiorWriteRefusal.nodeId);
      if (
        interiorEditIssue !== null &&
        elementRemovedIn(document, interiorEditIssue.target.frameId, interiorEditIssue.target.nodeId)
      )
        forgetInteriorElement(interiorEditIssue.target.frameId, interiorEditIssue.target.nodeId);
      return removed;
    },
    [
      elementRemovedIn,
      forgetInteriorElement,
      forgetRemovedSelection,
      interiorEditIssue,
      interiorTextRef,
      interiorWriteRefusal,
      markRemoved,
      setArtboardSelected,
    ],
  );
  const adoptRemote = useCallback(
    (document: SceneDraft) => {
      const controller = session.current;
      if (controller === null) return;
      const keepSelection = keepSelectionRef.current;
      keepSelectionRef.current = false;
      const activeFrameId = artboardView.frameId;
      const activeFrame =
        activeFrameId !== null && document.scene.frames.some((entry) => entry.id === activeFrameId)
          ? activeFrameId
          : null;
      const nextFrameId = keepSelection && activeFrame !== null ? activeFrame : (document.scene.frames[0]?.id ?? null);
      const selection = selectionRef.current;
      const nextFrame = document.scene.frames.find((entry) => entry.id === nextFrameId) ?? null;
      const nextKey =
        nextFrame === null
          ? null
          : artboardPreviewKeyOf(initial.artifactId, nextFrame, designSystemSignatureOf(document.scene.system), null);
      const sameFrameSelection =
        keepSelection && activeFrame !== null && selection !== null && selection.frameId === nextFrameId
          ? selection
          : null;
      const nextId =
        sameFrameSelection === null
          ? null
          : relocatedElementIn(document, sameFrameSelection.frameId, sameFrameSelection.hit.id);
      const restoreSelection =
        sameFrameSelection !== null && nextId !== null && nextKey !== interiorKey
          ? { ...sameFrameSelection, hit: { ...sameFrameSelection.hit, id: nextId } }
          : null;
      retainInteriorSelection(restoreSelection);
      if (
        sameFrameSelection !== null &&
        nextId !== null &&
        nextKey === interiorKey &&
        nextId !== sameFrameSelection.hit.id
      )
        setInteriorSelection({ ...sameFrameSelection, hit: { ...sameFrameSelection.hit, id: nextId } });
      if (sameFrameSelection !== null && nextId === null) {
        setInteriorSelection(null);
        if (clearRemovedSelection(document)) setEditLost(true);
      }
      if (keepSelection && activeFrame !== null && selection !== null && selection.frameId !== nextFrameId)
        setInteriorSelection(null);
      const keepArtboard =
        keepSelection && activeFrame !== null && selection === null && canvas.artboardSelected === activeFrame;
      markRemoved(document);
      removalDraft.current = null;
      setCatchingUp(false);
      forgetInteriorEdits();
      controller.replace(document);
      controller.resumeWriting();
      writes.reset();
      setActiveFrame(nextFrameId);
      setSelected([]);
      setArtboardSelected(keepArtboard ? activeFrame : null);
      notice(null);
      forgetHistory();
    },
    [
      artboardView.frameId,
      canvas.artboardSelected,
      clearRemovedSelection,
      forgetHistory,
      forgetInteriorEdits,
      initial.artifactId,
      interiorKey,
      markRemoved,
      notice,
      relocatedElementIn,
      retainInteriorSelection,
      session,
      setActiveFrame,
      setArtboardSelected,
      setEditLost,
      setInteriorSelection,
      setSelected,
      writes,
    ],
  );
  const discardToServer = useCallback(
    async (confirmText: string | null) => {
      const controller = session.current;
      if (controller === null || busy) return;
      if (confirmText !== null && !window.confirm(confirmText)) return;
      if (!controller.beginReload()) return;
      const result = await getScene(initial.artifactId);
      if (session.current !== controller) return;
      if (!result.ok) {
        notice(
          result.code === "forbidden"
            ? { kind: "readonly", code: result.code }
            : { kind: "offline", code: result.code },
        );
        if (result.code === "forbidden") controller.withdraw(result.code);
        else controller.reject(result.code);
        return;
      }
      setEditLost(false);
      adoptRemote(result.value);
    },
    [adoptRemote, busy, initial.artifactId, notice, session],
  );
  const reload = async () => {
    const controller = session.current;
    if (controller === null || busy) return;
    const pending = controller.state.dirty || writes.holdsEditsNow();
    await discardToServer(pending ? "Load the server version and discard the changes kept in this tab?" : null);
  };
  const loadFromServer = () => {
    void discardToServer("Load the server version and discard the changes kept in this tab?");
  };
  const keepLocal = () => {
    const current = remoteRef.current;
    if (current !== null && current.kind === "decide") notice({ kind: "paused" });
  };
  const retry = () => {
    if (remoteRef.current !== null && remoteRef.current.kind === "offline") {
      retryRemote();
      void getScene(initial.artifactId).then((result) => {
        if (!result.ok) return;
        settleReconnect.current({ kind: "scene", draft: result.value });
      });
      return;
    }
    if (writes.status === "error" || writes.status === "conflict") {
      void writes.retry();
      return;
    }
    if (session.current?.state.status === "stale") {
      void reload();
      return;
    }
    if (session.current?.state.publish === "failed") {
      session.current.retryPublish();
      return;
    }
    session.current?.retry();
  };
  const noteWriteLanded = useCallback(
    (input: { readonly frameId: string; readonly before: string | null; readonly after: string | null }) => {
      const removed = (nodeId: string) =>
        input.after === null ||
        (input.before !== null && elementFateIn(input.before, input.after, nodeId) === "removed");
      const selection = selectionRef.current;
      if (selection !== null && selection.frameId === input.frameId && removed(selection.hit.id)) {
        removedElement.current = elementKeyOf(selection.frameId, selection.hit.id);
        forgetInteriorElement(selection.frameId, selection.hit.id);
        setArtboardSelected(null);
      }
      if (
        interiorWriteRefusal !== null &&
        interiorWriteRefusal.frameId === input.frameId &&
        removed(interiorWriteRefusal.nodeId)
      )
        forgetInteriorElement(interiorWriteRefusal.frameId, interiorWriteRefusal.nodeId);
      if (
        interiorEditIssue !== null &&
        interiorEditIssue.target.frameId === input.frameId &&
        removed(interiorEditIssue.target.nodeId)
      )
        forgetInteriorElement(interiorEditIssue.target.frameId, interiorEditIssue.target.nodeId);
    },
    [forgetInteriorElement, interiorEditIssue, interiorWriteRefusal, setArtboardSelected],
  );
  writeFateRef.current = noteWriteLanded;
  const settledForServer = (): boolean => {
    const controller = session.current;
    return (
      controller !== null &&
      controller.settledBase !== null &&
      !controller.state.dirty &&
      !writes.holdsNow() &&
      !holdsInteriorEdits() &&
      !stageBusy()
    );
  };
  const catchUp = useRef<(document: SceneDraft) => void>(() => {});
  catchUp.current = (document) => {
    const newest = newestRemoteDraft(removalDraft.current, document);
    const seq = session.current?.state.seenSeq ?? 0;
    if (newest.seq >= seq && settledForServer()) {
      adoptRemote(newest);
      return;
    }
    removalDraft.current = newest;
    session.current?.raiseWriteBase(newest.seq);
    setCatchingUp(true);
  };
  const fetchCatchUp = useRef<() => Promise<void>>(async () => {});
  fetchCatchUp.current = async () => {
    if (!settledForServer()) return;
    const controller = session.current;
    const result = await getScene(initial.artifactId);
    if (result.ok && session.current === controller && removalDraft.current !== null) catchUp.current(result.value);
  };
  useEffect(() => {
    if (!catchingUp) return;
    let asking = false;
    const timer = window.setInterval(() => {
      if (asking) return;
      asking = true;
      void fetchCatchUp.current().finally(() => {
        asking = false;
      });
    }, CATCH_UP_MS);
    return () => window.clearInterval(timer);
  }, [catchingUp]);
  const readSavedVersion = useRef<() => Promise<void>>(async () => {});
  readSavedVersion.current = async () => {
    const controller = session.current;
    if (controller === null) return;
    keepSelectionRef.current = true;
    const result = await getScene(initial.artifactId);
    if (session.current !== controller) {
      keepSelectionRef.current = false;
      return;
    }
    if (!result.ok) {
      if (result.code === "forbidden") keepSelectionRef.current = false;
      interior.retainInteriorSelection(null);
      interior.restoreSavedInteriorValue();
      removalDraft.current = null;
      setCatchingUp(false);
      notice(
        result.code === "forbidden" ? { kind: "readonly", code: result.code } : { kind: "offline", code: result.code },
      );
      if (result.code === "forbidden") controller.withdraw(result.code);
      else {
        controller.suspend();
        writes.pause();
      }
      return;
    }
    const document = result.value;
    const selection = selectionRef.current;
    const removed = selection !== null && elementRemovedIn(document, selection.frameId, selection.hit.id);
    if (removed) {
      interior.retainInteriorSelection(null);
      removalDraft.current = document;
      clearRemovedSelection(document);
      setEditLost(true);
    } else {
      interior.retainInteriorSelection(null);
    }
    reconcileRun.current += 1;
    controller.resumeWriting();
    notice(null);
    catchUp.current(document);
    writes.resume();
  };
  savedConflictRef.current = () => {
    void readSavedVersion.current();
  };
  const failedEditRef = useRef<string | null>(null);
  failedEditRef.current = writes.failedEdit;
  const settleRemoval = useRef<(document: SceneDraft) => void>(() => {});
  settleRemoval.current = (document) => {
    const controller = session.current;
    const failedEdit = writes.failedEdit;
    if (controller === null || failedEdit === null) return;
    const selection = selectionRef.current;
    const selectionRemoved = selection !== null && selectionRemovedIn(document);
    void writes.confirmFailed().then((outcome) => {
      if (session.current !== controller) return;
      const currentFailed = failedEditRef.current;
      if (currentFailed !== failedEdit && !(outcome === "landed" && currentFailed === null)) return;
      if (outcome === "landed") {
        const currentSelection = selectionRef.current;
        if (
          selectionRemoved &&
          selection !== null &&
          currentSelection !== null &&
          currentSelection.frameId === selection.frameId &&
          currentSelection.hit.id === selection.hit.id
        )
          forgetRemovedSelection(currentSelection);
        return;
      }
      if (outcome !== "absent") return;
      const selectionRemovedNow = selectionRemovedIn(document);
      const dropped = writes.dropRemoved(
        (frameId) => {
          const owner = document.scene.frames.find((entry) => entry.id === frameId);
          return owner === undefined ? null : frameHtmlOf(owner);
        },
        (frameId, nodeIds) => {
          for (const nodeId of nodeIds) forgetInteriorElement(frameId, nodeId);
        },
      );
      if (!dropped && !selectionRemovedNow) return;
      removalDraft.current = document;
      clearRemovedSelection(document);
      if (dropped) setEditLost(true);
      setCatchingUp(true);
      if (writes.failedNow()) return;
      reconcileRun.current += 1;
      controller.resumeWriting();
      writes.resume();
      notice(null);
      catchUp.current(document);
    });
  };
  const { failedEdit, status: writeStatus, code: writeCode } = writes;
  const answeredSeq = answer.kind === "scene" ? answer.draft.seq : null;
  const refusal = useQuery({
    queryKey: queryKeys.artifact.refusedEdit(initial.artifactId, failedEdit, answeredSeq),
    queryFn: () => getScene(initial.artifactId),
    enabled: failedEdit !== null,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (failedEdit !== null && refusal.data?.ok === true) settleRemoval.current(refusal.data.value);
  }, [failedEdit, refusal.data, writeStatus, writeCode]);
  useEffect(() => {
    if (interiorSelection !== null && removalDraft.current !== null) clearRemovedSelection(removalDraft.current);
  }, [clearRemovedSelection, interiorSelection]);
  const client = useQueryClient();
  const agentDraft = useRef<{ draft: SceneDraft; tries: number } | null>(null);
  const agentTimer = useRef<number | undefined>(undefined);
  const [agentRetry, setAgentRetry] = useState(0);
  useEffect(() => () => window.clearTimeout(agentTimer.current), []);
  const absorbAgent = (draft: SceneDraft): boolean => {
    const controller = session.current;
    if (controller === null || draft.seq <= controller.state.seenSeq || agent.agentIds.size === 0) return false;
    const verdict = agentAbsorptionOf({
      saved: controller.savedBase,
      local: controller.state.scene,
      remote: draft.scene,
      agentIds: agent.agentIds,
    });
    if (verdict.kind !== "absorb") return false;
    const tries = agentDraft.current?.draft === draft ? agentDraft.current.tries + 1 : 0;
    if (controller.settledBase === null || writes.holdsEditsNow() || stageBusy()) {
      if (tries >= AGENT_ABSORB_TRIES) {
        agentDraft.current = null;
        return false;
      }
      agentDraft.current = { draft, tries };
      window.clearTimeout(agentTimer.current);
      agentTimer.current = window.setTimeout(() => setAgentRetry((count) => count + 1), AGENT_ABSORB_RETRY_MS);
      return true;
    }
    if (viewport.fitted) viewport.freezeView();
    agentDraft.current = null;
    if (!controller.absorb(draft, verdict.scene)) return false;
    rebaseHistory((snapshot) => withAddedFrames(snapshot, verdict.added));
    return true;
  };
  const missingAgentFrames = agent.missing;
  const settleReconnect = useRef<(next: SceneRefetchAnswer) => void>(() => {});
  settleReconnect.current = (next) => {
    const controller = session.current;
    if (controller === null) return;
    if (next.kind === "scene" && absorbAgent(next.draft)) return;
    if (next.kind === "scene" && next.draft.seq >= controller.state.seenSeq) {
      const held = new Set(next.draft.scene.frames.map((entry) => entry.id));
      const absent = missingAgentFrames.split(",").filter((id) => id !== "" && !held.has(id));
      if (absent.some((id) => !dismissed.has(id))) setDismissed(new Set([...dismissed, ...absent]));
    }
    const run = reconcileRun.current + 1;
    reconcileRun.current = run;
    void resolveReconnect({
      channels: {
        scene: controller,
        interiorPending: writes.holdsEditsNow,
        interiorResolve: writes.resolvePending,
      },
      answer: next,
    }).then((decision) => {
      if (run !== reconcileRun.current || session.current !== controller) return;
      if (decision.kind === "resume") {
        controller.resumeWriting();
        writes.resume();
        notice(null);
        return;
      }
      if (decision.kind === "adopt") {
        if (removalDraft.current === null && !holdsInteriorEdits()) adoptRemote(decision.draft);
        else {
          const waiting = newestRemoteDraft(removalDraft.current, decision.draft);
          removalDraft.current = waiting;
          if (clearRemovedSelection(waiting)) setEditLost(true);
          catchUp.current(waiting);
        }
        return;
      }
      controller.suspend();
      writes.pause();
      if (decision.kind === "decide") notice({ kind: "decide", draft: decision.draft });
      else if (decision.kind === "offline") notice({ kind: "offline", code: decision.code });
      else {
        controller.withdraw(decision.code);
        notice({ kind: "readonly", code: decision.code });
      }
    });
  };
  useEffect(() => {
    settleReconnect.current(answer);
  }, [answer]);
  useEffect(() => {
    const pending = agentDraft.current;
    if (pending !== null) settleReconnect.current({ kind: "scene", draft: pending.draft });
  }, [agentRetry]);
  const agentShareableSeq = agent.shareableSeq;
  useEffect(() => {
    if (missingAgentFrames === "") return;
    void client.invalidateQueries({ queryKey: queryKeys.artifact.scene(initial.artifactId) });
  }, [client, initial.artifactId, missingAgentFrames, agentShareableSeq]);
  const announcementActive = agent.announcement !== null;
  const previousAnnouncementActive = useRef(announcementActive);
  useEffect(() => {
    const wasActive = previousAnnouncementActive.current;
    previousAnnouncementActive.current = announcementActive;
    if (!wasActive || announcementActive) return;
    void client.invalidateQueries({ queryKey: queryKeys.artifact.scene(initial.artifactId) });
  }, [announcementActive, client, initial.artifactId]);
  const withdraw = useCallback(
    async (reservationId: string) => {
      setWithdrawNotice(null);
      setWithdrawing((current) => new Set([...current, reservationId]));
      const result = await withdrawReservation(initial.artifactId, reservationId);
      if (result.ok) return;
      setWithdrawing((current) => new Set([...current].filter((id) => id !== reservationId)));
      setWithdrawNotice(
        result.code === "operation_rejected" || result.code === "conflict"
          ? "The Agent is already delivering this screen, so it stays."
          : "Could not remove this reserved screen. Try again.",
      );
    },
    [initial.artifactId],
  );
  const edits = useInteriorEdits({
    placementOf,
    scale,
    sceneWrites,
    interior,
    onLockedAttempt: announceLocked,
    recordInteriorStep,
    canEditFrame,
  });
  const interiorError =
    writes.status === "error" || (writes.holdsEdits && writes.status !== "conflict" && writes.status !== "saving");
  const leftIssue =
    interiorEditIssue === null ||
    (interiorSelection !== null &&
      interiorSelection.frameId === interiorEditIssue.target.frameId &&
      interiorSelection.hit.id === interiorEditIssue.target.nodeId)
      ? null
      : interiorLeftIssueNoticeOf(interiorEditIssue.target.name, interiorEditIssue.reason);
  const status = designStatus({
    role,
    loading: state.status === "restoring",
    withdrawn: state.status === "readonly" || remote?.kind === "readonly",
    unsavedEdits: state.dirty,
    conflict: state.status === "conflict" || state.status === "stale",
    artboardConflict:
      writes.status === "conflict" ||
      (editLost && state.status !== "error" && !interiorError && leftIssue === null && remote === null),
    failure:
      state.status === "error"
        ? state.code === "too_large"
          ? "too_large"
          : state.code === "reload_required"
            ? "reload_required"
            : "default"
        : null,
    artboardFailure: interiorError
      ? {
          notice: interiorNamedNoticeOf(writes.failedName, writes.notice ?? interiorWriteNoticeOf(writes.code)),
          retry: !writes.paused,
        }
      : leftIssue !== null
        ? { notice: leftIssue, retry: false }
        : null,
    offline: remote?.kind === "offline",
    offlineRetry: true,
    liveEditingOff: null,
    saving: state.status === "saving" || state.status === "unsaved" || writes.status === "saving",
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
    decide: remote?.kind === "decide",
    paused: remote?.kind === "paused",
    publishFailed: state.publish === "failed" && state.status !== "stale",
    publishPending: state.seq > state.publishedSeq && state.publish !== "failed" && state.status !== "stale",
  });
  const statusActions: Partial<Record<ArtifactStatusAction, () => void>> = {
    retry,
    reload: () => {
      void reload();
    },
    keep: keepLocal,
    load: loadFromServer,
    follow: follow.resume,
  };
  return (
    <CanvasWorkspace
      route={route}
      panel={panel}
      access={access}
      controls={controls}
      topControls={topControls}
      sceneWrites={sceneWrites}
      status={status}
      statusActions={statusActions}
      documentTitle={documentTitle}
      revisionNumber={revisionNumber}
      canDelete={actions.delete}
      artifactId={initial.artifactId}
      revisionId={state.revisionId}
      scene={scene}
      stage={stage}
      viewport={viewport}
      view={canvas}
      navigation={navigation}
      interior={interior}
      edits={edits}
      gestures={gestures}
      selectArtboard={selectArtboard}
      session={session}
      update={update}
      editScene={editScene}
      trackTextEdit={trackTextEdit}
      endTextEdit={endTextEdit}
      commitOverrides={commitOverrides}
      undo={undo}
      redo={redo}
      canUndo={canUndo}
      canRedo={canRedo}
      historyBusy={historyBusy}
      historyNotice={historyNotice}
      onDiscardHistoryStep={discardHistoryStep}
      agent={{
        reservations: agent.reservations,
        phase: agent.phase,
        targetId: agent.targetId,
        following: follow.following,
        moving: follow.moving,
        resume: follow.resume,
        withdraw: actions.delete && !controls.editLocked ? withdraw : null,
        notice: withdrawNotice,
      }}
      editing={{
        suppressedReload: writes.suppressed,
        savedVersion: writes.savedVersion,
        reloadVersion: writes.reloadVersion,
        removedElement,
      }}
      lockNotice={lockNotice}
      onLockedAttempt={announceLocked}
      interiorWriteCode={writes.code}
    />
  );
}
