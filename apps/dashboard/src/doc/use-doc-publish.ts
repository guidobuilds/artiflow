import type { QueryClient } from "@tanstack/react-query";
import { type RefObject, useState } from "react";

import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { publishDocTab } from "./doc-api.ts";
import type { DocSyncCoordinator } from "./doc-sync-coordinator.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocPublishInput = {
  canEdit: boolean;
  artifactId: string;
  tabId: string;
  queryClient: QueryClient;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  feedback: DocFeedback;
  localPermissionLost: boolean;
};

export function useDocPublish({
  canEdit,
  artifactId,
  tabId,
  queryClient,
  coordinatorRef,
  feedback,
  localPermissionLost,
}: DocPublishInput) {
  const [publishing, setPublishing] = useState(false);

  const publishDocument = async (): Promise<void> => {
    if (publishing || !canEdit || localPermissionLost) return;
    feedback.dismiss(DOC_TOAST_KEYS.publish);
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
      const retry = {
        label: "Try again",
        onAction: () => {
          void publishDocument();
        },
      };
      if (result.error === "no_pending_operations") {
        feedback.notify("No unpublished changes to publish.", { tone: "info", key: DOC_TOAST_KEYS.publish });
        return;
      }
      if (result.error === "concurrent_edit") {
        feedback.notify("The document changed while publishing.", {
          tone: "error",
          key: DOC_TOAST_KEYS.publish,
          action: retry,
        });
        return;
      }
      if (result.status === 403) {
        feedback.notify("You do not have permission to publish.", {
          tone: "error",
          key: DOC_TOAST_KEYS.publish,
        });
        return;
      }
      feedback.notify("The document could not be published.", {
        tone: "error",
        key: DOC_TOAST_KEYS.publish,
        action: retry,
      });
      return;
    }
    feedback.notify(`Published version ${result.revisionNumber}.`, {
      tone: "success",
      key: DOC_TOAST_KEYS.publish,
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.tabs(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docHistory(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.revisions(artifactId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.document(artifactId, tabId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
  };

  return { publishing, publishDocument };
}
