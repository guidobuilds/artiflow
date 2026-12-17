import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "@/components/ui/toast.tsx";
import { queryKeys } from "../query/keys.ts";
import { restoreErrorMessage, restoreRevision, type RestoredVersion, type Version } from "./revisions-api.ts";

export function useRestoreVersion({
  artifactId,
  currentId,
  onRestored,
}: {
  artifactId: string;
  currentId: string | null;
  onRestored?: (restored: RestoredVersion, version: Version) => void | Promise<void>;
}): {
  restoringId: string | null;
  notice: string | null;
  restore: (version: Version) => Promise<void>;
  clearNotice: () => void;
} {
  const client = useQueryClient();
  const toast = useToast();
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const restore = useCallback(
    async (version: Version) => {
      if (currentId === null || restoringId !== null) return;
      setRestoringId(version.id);
      setNotice(null);
      const result = await restoreRevision({
        artifactId,
        revisionId: version.id,
        expectedRevisionId: currentId,
      });
      setRestoringId(null);
      if (!result.ok) {
        setNotice(restoreErrorMessage(result.code, "design"));
        return;
      }
      toast.toast(`Version ${version.number} restored as v${result.value.revisionNumber}`);
      await client.invalidateQueries({ queryKey: queryKeys.artifact.byId(artifactId) });
      await onRestored?.(result.value, version);
    },
    [artifactId, client, currentId, onRestored, restoringId, toast],
  );
  return {
    restoringId,
    notice,
    restore,
    clearNotice: () => setNotice(null),
  };
}
