import { useEffect, useRef } from "react";

import type { SceneCommentPermission } from "@artiflow/domain/scene-thread-placement";

import type { useArtifactComments } from "@/components/comments/use-artifact-comments.ts";

import type { CommentThread } from "../../lib/comments-api.ts";
import { interiorCommentResolveOf } from "../interior-comments.ts";
import type { InteriorSession } from "./useInteriorSession.ts";

export function useSceneAutoResolve({
  autoResolve,
  permission,
  comments,
  interiorFrameId,
  interiorSnapshot,
  interiorThreads,
  interiorSavedDigest,
  resolveThread,
}: {
  autoResolve: boolean;
  permission: SceneCommentPermission;
  comments: Pick<ReturnType<typeof useArtifactComments>, "status">;
  interiorFrameId: string | null;
  interiorSnapshot: InteriorSession["interiorSnapshot"];
  interiorThreads: readonly CommentThread[];
  interiorSavedDigest: string | null;
  resolveThread: (id: string, resolved: boolean) => Promise<string | null>;
}): void {
  const resolving = useRef(new Set<string>());
  useEffect(() => {
    if (!autoResolve || !permission.resolve || interiorFrameId === null) return;
    if (comments.status === "loading" || comments.status === "error") return;
    for (const id of interiorCommentResolveOf({
      snapshot: interiorSnapshot,
      frameId: interiorFrameId,
      threads: interiorThreads,
      savedDigest: interiorSavedDigest,
    })) {
      if (resolving.current.has(id)) continue;
      resolving.current.add(id);
      void resolveThread(id, true).then((failure) => {
        if (failure !== null) resolving.current.delete(id);
      });
    }
  }, [
    comments.status,
    interiorFrameId,
    interiorSavedDigest,
    interiorSnapshot,
    interiorThreads,
    permission.resolve,
    resolveThread,
  ]);
}
