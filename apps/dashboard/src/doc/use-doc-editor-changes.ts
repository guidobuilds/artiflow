import type { QueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useRef } from "react";

import { ARTIFACT_TITLE_LIMIT } from "@artiflow/contracts/artifacts";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";
import { docStatesSemanticallyEqual, editorJsonToDocState } from "@artiflow/domain/doc-editor";
import { refreshDocIndexBlocks } from "@artiflow/domain/doc-navigation";

import { createDocNodeMint, stateNodeIds } from "./doc-actions.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import { applyDocNodeIds } from "./doc-editor-identities.ts";
import { changeBetween } from "./doc-history.ts";
import { type DocReservationInfo, docStateBlockHoldsPlaceholder } from "./doc-reservations.ts";
import { captureSelection, type SavedSelection } from "./doc-selection.ts";
import type { DocSyncCoordinator } from "./doc-sync-coordinator.ts";
import { clearEditorTitleLink, clearHeadingTitleLink, firstHeadingTitle } from "./doc-title-link.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type DocEditorChangesInput = {
  tabId: string;
  role: ArtifactAccess;
  artifactId: string;
  queryClient: QueryClient;
  displayTitleRef: RefObject<string>;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  localStateRef: RefObject<DocState>;
  pendingFocusNodeRef: RefObject<string | null>;
  activeBlockIdRef: RefObject<string | null>;
  applyingEditorRef: RefObject<boolean>;
  reservationInfoRef: RefObject<{
    pending: readonly DocReservationInfo[];
    all: readonly DocReservationInfo[];
    activeReservationId: string | null;
    generationActive: boolean;
  }>;
  callbacksRef: RefObject<EditorCallbacks>;
  feedback: DocFeedback;
  tabsWithStateRef: RefObject<(current: DocState) => { tabId: string; state: DocState }[]>;
  suggesting: boolean;
  recordSuggestionEdit: (updated: Editor, previous: DocState, edited: DocState) => void;
  editableNow: boolean;
  suggestEditableNow: boolean;
  patchEditorToState: (
    next: DocState,
    options?: {
      selectionBefore?: SavedSelection | null;
      focusNodeId?: string | null;
      preserveMappedSelection?: boolean;
    },
  ) => void;
  commitLocalState: (
    next: DocState,
    options?: {
      recordHistoryFrom?: DocState;
      fromEditor?: boolean;
      selectionBefore?: SavedSelection | null;
      forceNewHistory?: boolean;
      keepGroupHistory?: boolean;
    },
  ) => boolean;
  scheduleTitleRename: (nextTitle: string, nodeId: string) => void;
  syncActiveBlockFromEditor: (updated: Editor, options?: { followHover?: boolean }) => void;
  syncLocalPresence: (currentEditor: Editor) => void;
};

export function useDocEditorChanges({
  tabId,
  role,
  artifactId,
  queryClient,
  displayTitleRef,
  coordinatorRef,
  localStateRef,
  pendingFocusNodeRef,
  activeBlockIdRef,
  applyingEditorRef,
  reservationInfoRef,
  callbacksRef,
  feedback,
  tabsWithStateRef,
  suggesting,
  recordSuggestionEdit,
  editableNow,
  suggestEditableNow,
  patchEditorToState,
  commitLocalState,
  scheduleTitleRename,
  syncActiveBlockFromEditor,
  syncLocalPresence,
}: DocEditorChangesInput) {
  const selectionBeforeEditRef = useRef<SavedSelection | null>(null);

  callbacksRef.current.onSelection = (updated: Editor) => {
    selectionBeforeEditRef.current = captureSelection(updated);
    syncActiveBlockFromEditor(updated, { followHover: true });
    syncLocalPresence(updated);
  };

  const handleEditorUpdate = useCallback(
    (updated: Editor): void => {
      if (applyingEditorRef.current || !(editableNow || suggestEditableNow)) return;
      const coordinator = coordinatorRef.current;
      const previous = coordinator?.editorSnapshot() ?? localStateRef.current;
      const converted = editorJsonToDocState(updated.getJSON(), {
        tabId,
        mintNodeId: createDocNodeMint(previous),
      });
      if (!converted.ok) {
        feedback.notify("This edit cannot be represented in the structured document.", {
          tone: "error",
          key: DOC_TOAST_KEYS.edit,
        });
        patchEditorToState(previous);
        return;
      }
      if (suggesting) {
        recordSuggestionEdit(updated, previous, converted.value);
        return;
      }
      feedback.dismiss(DOC_TOAST_KEYS.edit);
      const previousHeading = firstHeadingTitle(previous);
      let next = converted.value;
      let nextHeading = firstHeadingTitle(next);
      let clearedEditorLinkNodeId: string | null = null;
      if (
        role !== "owner" &&
        previousHeading !== null &&
        nextHeading !== null &&
        previousHeading.nodeId === nextHeading.nodeId &&
        previousHeading.titleLink &&
        nextHeading.text !== previousHeading.text
      ) {
        next = clearHeadingTitleLink(next, nextHeading.nodeId);
        nextHeading = firstHeadingTitle(next);
        if (nextHeading !== null && !nextHeading.titleLink) clearedEditorLinkNodeId = nextHeading.nodeId;
      }
      const previousActiveId = activeBlockIdRef.current;
      let selectionBefore = selectionBeforeEditRef.current;
      if (
        selectionBefore !== null &&
        selectionBefore.anchorNodeId !== null &&
        !stateNodeIds(previous).has(selectionBefore.anchorNodeId) &&
        previousActiveId !== null
      ) {
        selectionBefore = {
          anchorNodeId: previousActiveId,
          anchorOffset: 9999,
          headNodeId: previousActiveId,
          headOffset: 9999,
        };
      }
      if (docStatesSemanticallyEqual(previous, next)) {
        syncActiveBlockFromEditor(updated, { followHover: true });
        return;
      }
      let refreshedIndex = false;
      const withRefreshedIndex = refreshDocIndexBlocks(next, { tabId, tabs: tabsWithStateRef.current(next) });
      if ("value" in withRefreshedIndex && withRefreshedIndex.changed) {
        next = withRefreshedIndex.value;
        refreshedIndex = true;
      }
      const previousChange = changeBetween(previous, next);
      const revealsReservation =
        previousChange !== null &&
        previousChange.action === "text" &&
        (() => {
          const reservation = reservationInfoRef.current.all.find((entry) => entry.id === previousChange.key);
          return (
            reservation !== undefined &&
            reservation.state !== "completed" &&
            docStateBlockHoldsPlaceholder(previous, reservation.id, reservation.label)
          );
        })();
      const accepted = commitLocalState(next, {
        recordHistoryFrom: previous,
        fromEditor: true,
        selectionBefore,
        keepGroupHistory: revealsReservation,
      });
      if (accepted) {
        if (refreshedIndex) patchEditorToState(next, { selectionBefore });
        if (clearedEditorLinkNodeId !== null) {
          applyingEditorRef.current = true;
          try {
            clearEditorTitleLink(updated, clearedEditorLinkNodeId);
          } finally {
            applyingEditorRef.current = false;
          }
        }
        if (
          role === "owner" &&
          previousHeading !== null &&
          nextHeading !== null &&
          previousHeading.nodeId === nextHeading.nodeId &&
          previousHeading.titleLink &&
          nextHeading.titleLink &&
          nextHeading.text !== previousHeading.text
        ) {
          const candidate = nextHeading.text.trim();
          const candidateValid = candidate !== "" && candidate.length <= ARTIFACT_TITLE_LIMIT;
          if (candidateValid && candidate !== displayTitleRef.current.trim()) {
            scheduleTitleRename(candidate, nextHeading.nodeId);
          }
        }
        let patched = 0;
        applyingEditorRef.current = true;
        try {
          patched = applyDocNodeIds(updated, next);
        } finally {
          applyingEditorRef.current = false;
        }
        if (patched > 0) pendingFocusNodeRef.current = null;
      }
      syncActiveBlockFromEditor(updated, { followHover: true });
    },
    [
      artifactId,
      commitLocalState,
      editableNow,
      feedback,
      patchEditorToState,
      recordSuggestionEdit,
      queryClient,
      role,
      scheduleTitleRename,
      suggestEditableNow,
      suggesting,
      tabId,
      syncActiveBlockFromEditor,
    ],
  );

  callbacksRef.current.onUpdate = handleEditorUpdate;
}
