import type { QueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback } from "react";

import { ARTIFACT_TITLE_LIMIT } from "@artiflow/contracts/artifacts";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { DocState } from "@artiflow/domain/doc";
import { mergeDocStates } from "@artiflow/domain/doc-collab";
import { docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";

import { renameArtifact } from "../lib/artifact-api.ts";
import { type DocLocalHistory, type HistoryEntry, linkedHeadingTitle } from "./doc-history.ts";
import { type DocReservationInfo, docSanitizeReservationUndoTarget } from "./doc-reservations.ts";
import { captureSelection, restoreSelection, type SavedSelection } from "./doc-selection.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";
import { queryKeys } from "@/query/keys.ts";

export type DocUndoInput = {
  tabId: string;
  role: ArtifactAccess;
  artifactId: string;
  queryClient: QueryClient;
  displayTitleRef: RefObject<string>;
  setDocTitle: (next: string) => void;
  titleRenameTimerRef: RefObject<number | null>;
  titleRenamePendingRef: RefObject<string | null>;
  titleRenameSeqRef: RefObject<number>;
  editorRef: RefObject<Editor | null>;
  localStateRef: RefObject<DocState>;
  historyRef: RefObject<DocLocalHistory>;
  pendingHistorySelectionRef: RefObject<SavedSelection | null>;
  historyApplyingRef: RefObject<boolean>;
  reservationInfoRef: RefObject<{
    pending: readonly DocReservationInfo[];
    all: readonly DocReservationInfo[];
    activeReservationId: string | null;
    generationActive: boolean;
  }>;
  callbacksRef: RefObject<EditorCallbacks>;
  setHistoryTick: Dispatch<SetStateAction<number>>;
  historyTick: number;
  setNotice: Dispatch<SetStateAction<string>>;
  editableNow: boolean;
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
  disabledReason: string | undefined;
};

export function useDocUndo({
  tabId,
  role,
  artifactId,
  queryClient,
  displayTitleRef,
  setDocTitle,
  titleRenameTimerRef,
  titleRenamePendingRef,
  titleRenameSeqRef,
  editorRef,
  localStateRef,
  historyRef,
  pendingHistorySelectionRef,
  historyApplyingRef,
  reservationInfoRef,
  callbacksRef,
  setHistoryTick,
  historyTick,
  setNotice,
  editableNow,
  commitLocalState,
  disabledReason,
}: DocUndoInput) {
  const applyHistoryEntry = useCallback(
    (entry: HistoryEntry, direction: "undo" | "redo"): void => {
      const current = localStateRef.current;
      const selection = entry.selection ?? null;
      pendingHistorySelectionRef.current = selection;
      let target = entry.state;
      let skippedRemoteConflict = false;
      if (entry.forward !== undefined && !docStatesSemanticallyEqual(current, entry.forward)) {
        const merged = mergeDocStates({
          base: entry.forward,
          local: current,
          remote: entry.state,
          tabId,
        });
        if (merged.ok) {
          if (merged.value.conflicts.length === 0) target = merged.value.remotePreference;
          else {
            target = merged.value.localPreference;
            skippedRemoteConflict = true;
          }
        }
      }
      const sanitized = docSanitizeReservationUndoTarget({
        current,
        target,
        reservations: reservationInfoRef.current.all,
        generationActive: reservationInfoRef.current.generationActive,
        lockedCompletedId: entry.reservationId ?? null,
      });
      const blockedByRemote =
        !docStatesSemanticallyEqual(target, current) && docStatesSemanticallyEqual(sanitized, current);
      target = sanitized;
      const blocked = skippedRemoteConflict || blockedByRemote;

      let titleToCommit: string | null = null;
      let titleRollback: string | null = null;
      const rename = entry.titleRename;
      if (rename !== undefined && role === "owner") {
        const expectedFrom = direction === "undo" ? rename.afterTitle : rename.beforeTitle;
        const desiredTo = direction === "undo" ? rename.beforeTitle : rename.afterTitle;
        const currentHeading = linkedHeadingTitle(current);
        const targetHeading = linkedHeadingTitle(target);
        const displayed = displayTitleRef.current.trim();
        const currentMatches =
          currentHeading !== null && currentHeading.nodeId === rename.nodeId && currentHeading.text === expectedFrom;
        const displayMatches = displayed === expectedFrom || displayed === desiredTo;
        const targetMatches =
          targetHeading !== null && targetHeading.nodeId === rename.nodeId && targetHeading.text === desiredTo;
        if (!currentMatches || !displayMatches || !targetMatches) {
          pendingHistorySelectionRef.current = null;
          setNotice("The title or heading changed in another session, so that step was left as it is.");
          setHistoryTick((tick) => tick + 1);
          return;
        }
        if (titleRenameTimerRef.current !== null) {
          window.clearTimeout(titleRenameTimerRef.current);
          titleRenameTimerRef.current = null;
        }
        titleRenamePendingRef.current = null;
        titleRenameSeqRef.current += 1;
        if (desiredTo !== "" && desiredTo.length <= ARTIFACT_TITLE_LIMIT && displayed !== desiredTo) {
          titleToCommit = desiredTo;
          titleRollback = displayTitleRef.current;
        }
      }

      const settleHistory = (appliedState: DocState, applied: boolean): void => {
        if (blocked) setNotice("The section changed in another session, so that step was left as it is.");
        if (blocked && !applied) {
          if (direction === "undo") historyRef.current.discardFutureTail();
          else historyRef.current.discardPastTail();
          return;
        }
        if (direction === "undo") historyRef.current.settleFutureBase(appliedState);
        else historyRef.current.settlePastBase(appliedState);
      };

      const applyTarget = (): void => {
        if (docStatesSemanticallyEqual(current, target)) {
          pendingHistorySelectionRef.current = null;
          const currentEditor = editorRef.current;
          if (currentEditor !== null && !currentEditor.isDestroyed) restoreSelection(currentEditor, selection);
          settleHistory(current, false);
          setHistoryTick((tick) => tick + 1);
          return;
        }
        historyApplyingRef.current = true;
        let applied = false;
        try {
          applied = commitLocalState(target, { selectionBefore: selection });
        } finally {
          historyApplyingRef.current = false;
        }
        settleHistory(applied ? target : localStateRef.current, applied);
        setHistoryTick((tick) => tick + 1);
      };

      if (titleToCommit === null) {
        applyTarget();
        return;
      }
      setDocTitle(titleToCommit);
      applyTarget();
      void renameArtifact(artifactId, titleToCommit).then((result) => {
        if (!result.ok) {
          setDocTitle(titleRollback ?? displayTitleRef.current);
          setNotice(result.error);
          return;
        }
        setDocTitle(result.value.title);
        void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
      });
    },
    [artifactId, commitLocalState, queryClient, role, setDocTitle, tabId],
  );

  const undoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.undo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry, "undo");
  }, [applyHistoryEntry, editableNow]);

  const redoTarget = useCallback((): void => {
    if (!editableNow || historyApplyingRef.current) return;
    const entry = historyRef.current.redo({
      state: localStateRef.current,
      selection: captureSelection(editorRef.current),
    });
    if (entry === null) return;
    applyHistoryEntry(entry, "redo");
  }, [applyHistoryEntry, editableNow]);

  callbacksRef.current.undo = undoTarget;
  callbacksRef.current.redo = redoTarget;
  const canUndo = historyRef.current.canUndo && disabledReason === undefined;
  const canRedo = historyRef.current.canRedo && disabledReason === undefined;
  void historyTick;

  return { undoTarget, redoTarget, canUndo, canRedo };
}
