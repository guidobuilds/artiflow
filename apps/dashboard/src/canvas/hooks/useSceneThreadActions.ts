import { useCallback, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { AnyCommentAnchor } from "@artiflow/domain/comment-anchors";
import type { SceneCommentPermission } from "@artiflow/domain/scene-thread-placement";

import type { ArtifactPanelController } from "@/components/chrome/use-artifact-panel.ts";
import { commentErrorMessage } from "@/components/comments/comment-errors.ts";

import { createComment, deleteComment, resolveComment } from "../../lib/comments-api.ts";
import { invalidateComments } from "../../query/comments.ts";

export function useSceneThreadActions({
  artifactId,
  revision,
  permission,
  showResolved,
  setSelecting,
  panelRef,
}: {
  artifactId: string;
  revision: string | null;
  permission: SceneCommentPermission;
  showResolved: boolean;
  setSelecting: (on: boolean) => void;
  panelRef: RefObject<ArtifactPanelController>;
}) {
  const client = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    await invalidateComments(client, artifactId);
  }, [artifactId, client]);

  const createThread = useCallback(
    async (anchor: AnyCommentAnchor, body: string): Promise<string | null> => {
      if (!permission.create || revision === null || body.trim() === "") return null;
      setBusy(true);
      setNotice(null);
      const result = await createComment(artifactId, { anchor, body, expectedRevisionId: revision });
      setBusy(false);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      await refresh();
      setOpenId(result.value);
      setSelecting(false);
      panelRef.current.open("comments");
      return null;
    },
    [artifactId, permission.create, refresh, revision],
  );

  const reply = useCallback(
    async (id: string, body: string): Promise<string | null> => {
      if (!permission.reply || body.trim() === "") return null;
      setNotice(null);
      const result = await createComment(artifactId, { body, parentId: id });
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      await refresh();
      return null;
    },
    [artifactId, permission.reply, refresh],
  );

  const resolveThread = useCallback(
    async (id: string, resolved: boolean): Promise<string | null> => {
      if (!permission.resolve) return null;
      setNotice(null);
      const result = await resolveComment(artifactId, id, resolved);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      if (resolved && !showResolved) setOpenId((current) => (current === id ? null : current));
      await refresh();
      return null;
    },
    [artifactId, permission.resolve, refresh, showResolved],
  );

  const removeThread = useCallback(
    async (id: string, replyId?: string): Promise<string | null> => {
      if (!permission.reply) return null;
      setNotice(null);
      const result = await deleteComment(artifactId, replyId ?? id);
      if (!result.ok) {
        const message = commentErrorMessage(result.code);
        setNotice(message);
        return message;
      }
      if (replyId === undefined) setOpenId((current) => (current === id ? null : current));
      await refresh();
      return null;
    },
    [artifactId, permission.reply, refresh],
  );

  const closeThread = useCallback(() => setOpenId(null), []);
  return {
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
  };
}
