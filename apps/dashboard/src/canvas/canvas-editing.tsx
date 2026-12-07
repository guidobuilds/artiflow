import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { getArtifactDetail } from "../editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import { fetchArtboardPick } from "./artboard-source.ts";
import { canvasActionsOf } from "./canvas-actions.ts";
import { canvasControlsOf, type CanvasAccess } from "./canvas-access.ts";
import { CanvasWorkspace } from "./canvas-workspace.tsx";
import { useCanvasShortcuts } from "./hooks/useCanvasShortcuts.ts";
import { canvasSceneViewOf, useCanvasView } from "./hooks/useCanvasView.ts";
import { useInteriorEdits } from "./hooks/useInteriorEdits.ts";
import { useInteriorSession } from "./hooks/useInteriorSession.ts";
import { useInteriorWrites } from "./hooks/useInteriorWrites.ts";
import { useSceneActions } from "./hooks/useSceneActions.ts";
import { useSceneHistory } from "./hooks/useSceneHistory.ts";
import { useSceneSession } from "./hooks/useSceneSession.ts";
import { useStageGestures } from "./hooks/useStageGestures.ts";
import { useViewport } from "./hooks/useViewport.ts";
import { interiorKeyOf } from "./interior-queue.ts";
import { getScene, locateNode, type SceneDraft } from "./scene-api.ts";
import { resolveReconnect } from "./scene-reconnect-coordinator.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";
import { frameHtmlOf, type Scene, type SceneNode } from "@artiflow/domain/scene";
import type { CanvasRoute } from "../route-search.ts";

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
}: {
  access: CanvasAccess;
  initial: SceneDraft;
  answer: SceneRefetchAnswer;
  retryRemote: () => void;
  route: CanvasRoute;
}) {
  const { session, state } = useSceneSession({ initial });
  const canvas = useCanvasView({ firstFrame: initial.scene.frames[0]?.id ?? null });
  const { setActiveFrame, setSelected } = canvas;
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(initial.artifactId),
    queryFn: () => getArtifactDetail(initial.artifactId),
  });
  const revisionNumber =
    detail.data?.ok && detail.data.value.revision !== null ? detail.data.value.revision.revisionNumber : null;
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const capabilities = detail.data?.ok === true ? (detail.data.value.capabilities ?? null) : null;
  const actions = canvasActionsOf(capabilities);
  const stage = useRef<HTMLDivElement>(null);

  const scene = state.scene;
  const { pages, page, frames, frame, visibleNotes } = canvasSceneViewOf(scene, canvas.activePage, canvas.activeFrame);
  const artboardView = { frameId: frame?.id ?? null, pageId: page?.id ?? null };
  const interiorKey = interiorKeyOf(frame);
  const writes = useInteriorWrites({ artifactId: initial.artifactId, frame, session });
  const bindPick = writes.bindPick;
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
    bindPick(pickFrameId, pick.data?.htmlSha256 ?? null);
  }, [bindPick, pick.data, pickFrameId]);
  const writesSettled =
    !writes.holdsEdits && writes.status !== "saving" && writes.status !== "conflict" && writes.status !== "error";
  const interior = useInteriorSession({
    interiorKey,
    frame,
    artboardView,
    interaction: canvas.interaction,
    writesSettled,
    onInteriorOp: writes.enqueue,
  });
  const viewport = useViewport({ stage, frames, visibleNotes });
  const { scale, placementOf, view: stageView } = viewport;
  const readOnly =
    state.status === "readonly" ||
    state.status === "conflict" ||
    state.status === "restoring" ||
    state.code === "reload_required";
  const controls = canvasControlsOf({ access, readOnly });
  const selectedNode: SceneNode | null =
    canvas.selected.length === 1 ? (locateNode(scene, canvas.selected[0] ?? "")?.node ?? null) : null;
  const busy = state.status === "saving" || state.status === "restoring";

  const update = useCallback((next: Scene) => {
    session.current?.change(next);
  }, []);

  const {
    commitEdit,
    editScene,
    commitOverrides,
    endTextEdit,
    trackTextEdit,
    undo,
    redo,
    forgetHistory,
    canUndo,
    canRedo,
  } = useSceneHistory({ session, scene, readOnly: controls.editLocked, selectedNode, update });

  const navigation = useSceneActions({
    setActivePage: canvas.setActivePage,
    setSelected,
    scene,
    pages,
    setActiveFrame,
    editScene,
    page,
    frame,
    selected: canvas.selected,
    readOnly: controls.editLocked,
    session,
    endTextEdit,
    frames,
    activeFrame: canvas.activeFrame,
  });
  useCanvasShortcuts({
    selected: canvas.selected,
    readOnly: controls.editLocked,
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
    setUtility: canvas.setUtility,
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
    interaction: canvas.interaction,
    setInteraction: canvas.setInteraction,
    showFrame: navigation.showFrame,
    freezeView: viewport.freezeView,
    interior,
  });
  const [remote, setRemote] = useState<RemoteDecision | null>(null);
  const remoteRef = useRef<RemoteDecision | null>(null);
  const notice = useCallback((next: RemoteDecision | null) => {
    remoteRef.current = next;
    setRemote(next);
  }, []);
  const adoptRemote = useCallback(
    (document: SceneDraft) => {
      const controller = session.current;
      if (controller === null) return;
      controller.replace(document);
      writes.reset();
      setActiveFrame(document.scene.frames[0]?.id ?? null);
      setSelected([]);
      notice(null);
      forgetHistory();
    },
    [forgetHistory, notice, session, setActiveFrame, setSelected, writes],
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
      adoptRemote(result.value);
    },
    [adoptRemote, busy, initial.artifactId, notice, session],
  );
  const reload = async () => {
    const controller = session.current;
    if (controller === null || busy) return;
    const pending = controller.state.dirty || writes.holdsEdits;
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
  const reconcileRun = useRef(0);
  const settleReconnect = useRef<(next: SceneRefetchAnswer) => void>(() => {});
  settleReconnect.current = (next) => {
    const controller = session.current;
    if (controller === null) return;
    const run = reconcileRun.current + 1;
    reconcileRun.current = run;
    void resolveReconnect({
      channels: {
        scene: controller,
        interiorPending: () => writes.holdsEdits,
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
        adoptRemote(decision.draft);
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
  const edits = useInteriorEdits({
    initial,
    documentTitle,
    placementOf,
    scale,
    readOnly: controls.editLocked,
    interior,
  });
  return (
    <CanvasWorkspace
      route={route}
      controls={controls}
      documentTitle={documentTitle}
      revisionNumber={revisionNumber}
      canShare={actions.share}
      canDelete={actions.delete}
      published={detail.data !== undefined}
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
      editScene={editScene}
      session={session}
      update={update}
      trackTextEdit={trackTextEdit}
      endTextEdit={endTextEdit}
      commitOverrides={commitOverrides}
      undo={undo}
      redo={redo}
      canUndo={canUndo}
      canRedo={canRedo}
      editing={{
        saveState: state,
        busy,
        interior: {
          label:
            writes.status === "saving"
              ? "Saving"
              : writes.status === "conflict"
                ? "Conflict"
                : writes.status === "error" || writes.holdsEdits
                  ? "Not saved"
                  : "Saved",
          state:
            writes.status === "saving"
              ? "saving"
              : writes.status === "conflict"
                ? "conflict"
                : writes.status === "error" || writes.holdsEdits
                  ? "error"
                  : "saved",
          code: writes.code,
          notice: writes.notice,
          paused: writes.paused,
          retry,
        },
        remote:
          remote === null
            ? null
            : {
                kind: remote.kind,
                code: remote.kind === "offline" || remote.kind === "readonly" ? remote.code : null,
                interiorPending: writes.holdsEdits,
                retryRemote,
                keep: keepLocal,
                load: loadFromServer,
              },
        reload,
        retry,
        suppressedReload: writes.suppressed,
      }}
    />
  );
}
