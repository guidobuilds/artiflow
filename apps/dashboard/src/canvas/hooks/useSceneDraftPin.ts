import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { AnyCommentAnchor } from "@artiflow/domain/comment-anchors";
import type { SceneCommentPermission } from "@artiflow/domain/scene-thread-placement";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";

import type { SceneCommentKind, ScenePinDraft } from "../scene-comments.tsx";

export function useSceneDraftPin({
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
}: {
  kind: SceneCommentKind;
  permission: SceneCommentPermission;
  interiorFrameId: string | null;
  showSelecting: boolean;
  setSelecting: (on: boolean) => void;
  clearPicking: () => void;
  createThread: (anchor: AnyCommentAnchor, body: string) => Promise<string | null>;
  setOpenId: (id: string | null) => void;
  setNotice: (notice: string | null) => void;
  panelRef: RefObject<ArtifactPanelController>;
}) {
  const [draft, setDraft] = useState<ScenePinDraft | null>(null);
  const [interiorComposing, setInteriorComposing] = useState(false);
  const sceneDraftRef = useRef<ScenePinDraft | null>(null);
  sceneDraftRef.current = draft;
  const setInteriorComposingSafe = useCallback(
    (on: boolean) => {
      if (on && kind === "canvas" && sceneDraftRef.current !== null) return;
      setInteriorComposing(on);
    },
    [kind],
  );
  const openDraft = permission.create ? draft : null;
  const [permitted, setPermitted] = useState(permission.create);
  if (permitted !== permission.create) {
    setPermitted(permission.create);
    if (!permission.create) {
      clearPicking();
      setDraft(null);
      setInteriorComposing(false);
    }
  }

  useEffect(() => {
    setInteriorComposing(false);
  }, [interiorFrameId]);
  const submitDraft = useCallback(
    async (body: string): Promise<string | null> => {
      if (draft === null) return null;
      const failure = await createThread(draft.anchor, body);
      if (failure === null) setDraft(null);
      return failure;
    },
    [createThread, draft],
  );

  const openThread = useCallback(
    (id: string) => {
      setNotice(null);
      if (!(kind === "canvas" && (draft !== null || interiorComposing))) {
        setDraft(null);
        setSelecting(false);
      }
      setOpenId(id);
      panelRef.current.open("comments");
    },
    [draft, interiorComposing, kind],
  );
  const beginDraft = useCallback(
    (next: ScenePinDraft) => {
      if (!permission.create) return;
      if (kind === "canvas" && (!showSelecting || draft !== null || interiorComposing)) return;
      setNotice(null);
      setOpenId(null);
      setDraft(next);
    },
    [draft, interiorComposing, kind, permission.create, showSelecting],
  );
  const cancelDraft = useCallback(() => {
    setNotice(null);
    setDraft(null);
  }, []);
  return {
    draft,
    openDraft,
    interiorComposing,
    setInteriorComposingSafe,
    submitDraft,
    openThread,
    beginDraft,
    cancelDraft,
  };
}
