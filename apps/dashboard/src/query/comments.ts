import { keepPreviousData, queryOptions, type QueryClient } from "@tanstack/react-query";

import type { ManageResult } from "../lib/auth-client.ts";
import { listComments, type CommentList } from "../lib/comments-api.ts";
import { queryKeys } from "./keys.ts";

export const commentsQuery = (artifactId: string, revisionId: string, tabId?: string) =>
  queryOptions({
    queryKey: queryKeys.artifact.comments(artifactId, revisionId, tabId),
    queryFn: () => listComments(artifactId, tabId),
    placeholderData: keepPreviousData,
  });

export function invalidateComments(client: QueryClient, artifactId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: queryKeys.artifact.comments(artifactId) });
}

export type CommentStatus = "loading" | "ready" | "empty" | "error";

export function commentStatus(result: ManageResult<CommentList> | undefined): CommentStatus {
  if (result === undefined) return "loading";
  if (!result.ok) return "error";
  return result.value.comments.length === 0 ? "empty" : "ready";
}

export function commentPanelStatus(result: {
  data: ManageResult<CommentList> | undefined;
  isError: boolean;
}): CommentStatus {
  if (result.isError) return "error";
  return commentStatus(result.data);
}

export function commentQueryStatus({
  enabled,
  revisionId,
  result,
}: {
  enabled: boolean;
  revisionId: string | null;
  result: { data: ManageResult<CommentList> | undefined; isError: boolean };
}): CommentStatus {
  if (!enabled || revisionId === null) return "empty";
  if (result.data !== undefined) return commentStatus(result.data);
  return result.isError ? "error" : "loading";
}
