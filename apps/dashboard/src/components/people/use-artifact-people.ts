import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { listCommentParticipants } from "@/lib/comments-api.ts";
import { queryKeys } from "@/query/keys.ts";
import type { PeopleStatus, Person } from "./people-menu-model.ts";

export type ArtifactPeople = { people: readonly Person[]; status: PeopleStatus; reload: () => void };

const NOBODY: readonly Person[] = [];

export function useArtifactPeople(artifactId: string, enabled: boolean): ArtifactPeople {
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: queryKeys.artifact.people(artifactId),
    queryFn: async () => {
      const result = await listCommentParticipants(artifactId);
      if (!result.ok) throw new Error(result.code);
      return result.value;
    },
    enabled,
    staleTime: 0,
    retry: false,
  });
  const reload = useCallback(() => {
    void refetch();
  }, [refetch]);
  const status: PeopleStatus = data !== undefined ? "ready" : isError && !isFetching ? "error" : "loading";
  return useMemo(() => ({ people: data ?? NOBODY, status, reload }), [data, reload, status]);
}
