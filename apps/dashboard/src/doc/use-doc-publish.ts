import type { QueryClient } from "@tanstack/react-query";
import { type Dispatch, type RefObject, type SetStateAction, useState } from "react";

import { publishDocTab } from "./doc-api.ts";
import type { DocSyncCoordinator } from "./doc-sync-coordinator.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocPublishInput = {
  canEdit: boolean;
  artifactId: string;
  tabId: string;
  queryClient: QueryClient;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  setNotice: Dispatch<SetStateAction<string>>;
  localPermissionLost: boolean;
};

export function useDocPublish({
  canEdit,
  artifactId,
  tabId,
  queryClient,
  coordinatorRef,
  setNotice,
  localPermissionLost,
}: DocPublishInput) {
  const [publishing, setPublishing] = useState(false);

  const publishDocument = async (): Promise<void> => {
    if (publishing || !canEdit || localPermissionLost) return;
    setPublishing(true);
    coordinatorRef.current?.flushNow(true);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const snap = coordinatorRef.current?.snapshot();
      if (snap === undefined || (!snap.localPending && !snap.queuedPending)) break;
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    const result = await publishDocTab(artifactId, tabId);
    setPublishing(false);
    if (!result.ok) {
      if (result.error === "no_pending_operations") {
        setNotice("No unpublished changes to publish.");
        return;
      }
      if (result.error === "concurrent_edit") {
        setNotice("The document changed while publishing. Try again.");
        return;
      }
      if (result.status === 403) {
        setNotice("You do not have permission to publish.");
        return;
      }
      setNotice("The document could not be published. Try again.");
      return;
    }
    setNotice(`Published version ${result.revisionNumber}.`);
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docHistory(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.revisions(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.document(artifactId, tabId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
  };

  return { publishing, publishDocument };
}
