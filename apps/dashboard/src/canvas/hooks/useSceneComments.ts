import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

import type { Scene } from "@artiflow/domain/scene";
import { sceneCommentPermission, type SceneCommentPermission } from "@artiflow/domain/scene-thread-placement";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";

import type { SceneCommentKind, ScenePinContextValue } from "../scene-comments.tsx";
import type { InteriorSession } from "./useInteriorSession.ts";
import { useSceneAutoResolve } from "./useSceneAutoResolve.ts";
import { useSceneCommentPicking } from "./useSceneCommentPicking.ts";
import { useSceneDraftPin } from "./useSceneDraftPin.ts";
import { useSceneThreadActions } from "./useSceneThreadActions.ts";
import { useSceneThreadPlacements } from "./useSceneThreadPlacements.ts";

export type SceneCommentsOptions = {
  artifactId: string;
  revisionId: string;
  scene: Scene;
  kind: SceneCommentKind;
  layoutKey: string;
  panel: ArtifactPanelController;
  showResolved: boolean;
  onShowResolvedChange: (next: boolean) => void;
  canCreate: boolean;
  autoResolve?: boolean;
  interior?: InteriorSession;
  stageRef?: RefObject<HTMLElement | null>;
};

export function useSceneComments({
  artifactId,
  revisionId,
  scene,
  kind,
  layoutKey,
  panel,
  showResolved,
  onShowResolvedChange,
  canCreate,
  autoResolve = false,
  interior,
  stageRef,
}: SceneCommentsOptions): ScenePinContextValue {
  const revision = revisionId === "" ? null : revisionId;
  const comments = useArtifactComments({ artifactId, revisionId: revision, commentLocked: false });
  const basePermission = useMemo(() => sceneCommentPermission(comments.canComment), [comments.canComment]);
  const permission = useMemo<SceneCommentPermission>(
    () => ({
      create: basePermission.create && canCreate,
      reply: basePermission.reply,
      resolve: basePermission.resolve,
    }),
    [basePermission, canCreate],
  );
  const threads = comments.list.comments;
  const { setSelecting, setSelectingSafe, clearPicking, showSelecting, pickEpoch, expirePicks } =
    useSceneCommentPicking({ permission });
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const {
    openId,
    setOpenId,
    busy,
    notice,
    setNotice,
    refresh,
    createThread,
    reply,
    resolveThread,
    removeThread,
    closeThread,
  } = useSceneThreadActions({ artifactId, revision, permission, showResolved, setSelecting, panelRef });
  const interiorFrameId = interior?.artboardFrame?.id ?? null;
  const {
    draft,
    openDraft,
    interiorComposing,
    setInteriorComposingSafe,
    submitDraft,
    openThread,
    beginDraft,
    cancelDraft,
  } = useSceneDraftPin({
    kind,
    permission,
    interiorFrameId,
    showSelecting,
    setSelecting,
    clearPicking,
    createThread,
    setOpenId,
    setNotice,
    panelRef,
  });
  const {
    placement,
    artboardPins,
    reportArtboardPins,
    interiorSnapshot,
    interiorSavedDigest,
    interiorThreads,
    interiorChanged,
    interiorPins,
    panelThreads,
    placements,
    visiblePins,
  } = useSceneThreadPlacements({ scene, threads, showResolved, interior, interiorFrameId });
  useSceneAutoResolve({
    autoResolve,
    permission,
    comments,
    interiorFrameId,
    interiorSnapshot,
    interiorThreads,
    interiorSavedDigest,
    resolveThread,
  });

  const openComments = useCallback(() => panelRef.current.open("comments"), []);
  const closeComments = useCallback(() => {
    panelRef.current.close();
    setOpenId(null);
  }, []);
  const toggleComments = useCallback(() => {
    if (panelRef.current.panel === "comments") {
      closeComments();
      return;
    }
    openComments();
  }, [closeComments, openComments]);

  useEffect(() => {
    if (openId === null) return;
    const escaped = openId.replace(/["\\]/g, "\\$&");
    const node = document.querySelector<HTMLElement>(`[data-scene-pin="${escaped}"], [data-thread-id="${escaped}"]`);
    if (node === null) return;
    node.classList.remove("comment-flash");
    void node.offsetWidth;
    node.classList.add("comment-flash");
    node.scrollIntoView?.({ block: "nearest" });
  }, [openId]);

  const value = useMemo<ScenePinContextValue>(
    () => ({
      kind,
      permission,
      selecting: showSelecting,
      setSelecting: setSelectingSafe,
      pickEpoch,
      expirePicks,
      threads,
      panelThreads,
      placements,
      status: comments.status,
      pins: visiblePins,
      orphans: placement.orphans,
      artboardPins,
      reportArtboardPins,
      interiorPins,
      interiorChanged,
      interiorFrameId,
      openId,
      openThread,
      closeThread,
      draft: openDraft,
      interiorComposing,
      setInteriorComposing: setInteriorComposingSafe,
      beginDraft,
      cancelDraft,
      submitDraft,
      createThread,
      reply,
      resolveThread,
      removeThread,
      refresh,
      busy,
      notice,
      layoutKey,
      revisionId: revision ?? "",
      showResolved,
      setShowResolved: onShowResolvedChange,
      commentCount: threads.filter((thread) => thread.resolvedAt === null).length,
      commentsOpen: panel.panel === "comments",
      openComments,
      toggleComments,
      closeComments,
      stageRef,
    }),
    [
      artboardPins,
      beginDraft,
      busy,
      cancelDraft,
      closeComments,
      closeThread,
      comments.status,
      createThread,
      draft,
      interiorChanged,
      interiorComposing,
      interiorFrameId,
      interiorPins,
      kind,
      layoutKey,
      notice,
      onShowResolvedChange,
      openComments,
      openDraft,
      openId,
      openThread,
      panel.panel,
      panelThreads,
      pickEpoch,
      expirePicks,
      placements,
      permission,
      placement.orphans,
      refresh,
      removeThread,
      reply,
      reportArtboardPins,
      resolveThread,
      revision,
      showResolved,
      showSelecting,
      stageRef,
      submitDraft,
      threads,
      toggleComments,
      visiblePins,
    ],
  );

  return value;
}
