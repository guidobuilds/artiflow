import { keepPreviousData, useQuery } from "@tanstack/react-query";

import type { CommentThreadsStatus } from "@/components/comments/comment-types.ts";
import { queryKeys } from "../query/keys.ts";
import { listRevisions, type Version } from "./revisions-api.ts";

const EMPTY: Version[] = [];

export function useVersionHistory(artifactId: string): {
  versions: Version[];
  status: CommentThreadsStatus;
  refresh: () => void;
  loading: boolean;
} {
  const query = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
    placeholderData: keepPreviousData,
  });
  const versions = query.data?.ok === true ? query.data.value : EMPTY;
  const status: CommentThreadsStatus =
    query.data === undefined
      ? query.isError
        ? "error"
        : "loading"
      : query.data.ok === false
        ? "error"
        : query.data.value.length === 0
          ? "empty"
          : "ready";
  return {
    versions,
    status,
    refresh: () => {
      void query.refetch();
    },
    loading: query.isFetching,
  };
}
