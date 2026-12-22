import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { CommentList } from "@/lib/comments-api.ts";
import { commentQueryStatus, commentsQuery, invalidateComments } from "@/query/comments.ts";
import type { CommentThreadsStatus } from "./comment-types.ts";

export type ArtifactComments = {
  list: CommentList;
  status: CommentThreadsStatus;
  canComment: boolean;
  refetch: () => void;
};

const NO_COMMENTS: CommentList = { canComment: false, comments: [] };

export function useArtifactComments({
  artifactId,
  revisionId,
  commentLocked,
  tabId,
  enabled = true,
}: {
  artifactId: string;
  revisionId: string | null;
  commentLocked: boolean;
  tabId?: string;
  enabled?: boolean;
}): ArtifactComments {
  const client = useQueryClient();
  const active = enabled && revisionId !== null;
  const result = useQuery({
    ...commentsQuery(artifactId, revisionId ?? "", tabId),
    enabled: active,
  });
  const list = useMemo(() => (result.data?.ok === true ? result.data.value : NO_COMMENTS), [result.data]);
  const status = commentQueryStatus({ enabled, revisionId, result });
  const refetch = useCallback(() => {
    void invalidateComments(client, artifactId);
  }, [artifactId, client]);
  return useMemo(
    () => ({ list, status, canComment: list.canComment && !commentLocked, refetch }),
    [commentLocked, list, refetch, status],
  );
}
