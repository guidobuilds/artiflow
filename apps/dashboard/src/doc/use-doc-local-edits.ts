import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";
import { docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";
import { refreshDocIndexBlocks } from "@artiflow/domain/doc-navigation";

import { applyDocStatePatch } from "./doc-editor-patch.ts";
import { DocLocalHistory } from "./doc-history.ts";
import {
  captureSelection,
  focusBlockById,
  mappedSelectionKept,
  restoreSelection,
  type SavedSelection,
  topNodeAtSelection,
} from "./doc-selection.ts";
import type { DocSyncCoordinator } from "./doc-sync-coordinator.ts";

export type DocLocalEditsInput = {
  tabId: string;
  editorRef: RefObject<Editor | null>;
  coordinatorRef: RefObject<DocSyncCoordinator | null>;
  localStateRef: RefObject<DocState>;
  activeBlockIdRef: RefObject<string | null>;
  setLocalState: Dispatch<SetStateAction<DocState>>;
  setActiveBlockId: Dispatch<SetStateAction<string | null>>;
  setActiveBlockLabel: Dispatch<SetStateAction<string>>;
  tabsWithStateRef: RefObject<(current: DocState) => { tabId: string; state: DocState }[]>;
  syncActiveTable: (current: Editor) => void;
};

export function useDocLocalEdits({
  tabId,
  editorRef,
  coordinatorRef,
  localStateRef,
  activeBlockIdRef,
  setLocalState,
  setActiveBlockId,
  setActiveBlockLabel,
  tabsWithStateRef,
  syncActiveTable,
}: DocLocalEditsInput) {
  const historyRef = useRef(new DocLocalHistory());
  const pendingHistorySelectionRef = useRef<SavedSelection | null>(null);
  const pendingFocusNodeRef = useRef<string | null>(null);
  const applyingEditorRef = useRef(false);
  const historyApplyingRef = useRef(false);
  const [historyTick, setHistoryTick] = useState(0);

  const patchEditorToState = useCallback(
    (
      next: DocState,
      options: {
        selectionBefore?: SavedSelection | null;
        focusNodeId?: string | null;
        preserveMappedSelection?: boolean;
      } = {},
    ): void => {
      const currentEditor = editorRef.current;
      if (currentEditor === null || currentEditor.isDestroyed) return;
      const pendingSelection = options.selectionBefore ?? pendingHistorySelectionRef.current;
      pendingHistorySelectionRef.current = null;
      const saved = pendingSelection ?? captureSelection(currentEditor);
      const focusId = options.focusNodeId ?? pendingFocusNodeRef.current;
      if (options.focusNodeId === undefined) pendingFocusNodeRef.current = null;
      applyingEditorRef.current = true;
      try {
        applyDocStatePatch(currentEditor, next);
        if (options.preserveMappedSelection !== true || !mappedSelectionKept(currentEditor, saved)) {
          restoreSelection(currentEditor, saved);
        }
        if (focusId !== null) focusBlockById(currentEditor, focusId);
        const active = topNodeAtSelection(currentEditor);
        if (active.nodeId !== null) {
          activeBlockIdRef.current = active.nodeId;
          setActiveBlockId(active.nodeId);
        }
        setActiveBlockLabel(active.label);
        syncActiveTable(currentEditor);
      } finally {
        applyingEditorRef.current = false;
      }
    },
    [syncActiveTable],
  );

  const commitLocalState = useCallback(
    (
      next: DocState,
      options: {
        recordHistoryFrom?: DocState;
        fromEditor?: boolean;
        selectionBefore?: SavedSelection | null;
        forceNewHistory?: boolean;
        keepGroupHistory?: boolean;
      } = {},
    ): boolean => {
      const coordinator = coordinatorRef.current;
      if (coordinator === null) return false;
      const refreshed = refreshDocIndexBlocks(next, { tabId, tabs: tabsWithStateRef.current(next) });
      if ("value" in refreshed && refreshed.changed) next = refreshed.value;
      if (options.recordHistoryFrom !== undefined && !historyApplyingRef.current) {
        historyRef.current.record(
          { state: options.recordHistoryFrom, selection: options.selectionBefore ?? null },
          next,
          performance.now(),
          {
            forceNew: options.forceNewHistory === true || options.fromEditor !== true,
            keepGroup: options.keepGroupHistory === true,
          },
        );
      }
      const accepted = coordinator.syncFromEditor(next);
      if (!accepted) {
        patchEditorToState(coordinator.editorSnapshot(), { selectionBefore: options.selectionBefore });
        return false;
      }
      if (options.fromEditor !== true) {
        patchEditorToState(next, { selectionBefore: options.selectionBefore });
      }
      localStateRef.current = next;
      setLocalState(next);
      setHistoryTick((tick) => tick + 1);
      return true;
    },
    [patchEditorToState],
  );

  const applyTargetState = useCallback(
    (target: DocState, selectionBefore: SavedSelection | null = captureSelection(editorRef.current)): boolean => {
      const previous = localStateRef.current;
      if (docStatesSemanticallyEqual(previous, target)) return true;
      return commitLocalState(target, { recordHistoryFrom: previous, selectionBefore, forceNewHistory: true });
    },
    [commitLocalState],
  );

  return {
    historyRef,
    pendingHistorySelectionRef,
    pendingFocusNodeRef,
    applyingEditorRef,
    historyApplyingRef,
    historyTick,
    setHistoryTick,
    patchEditorToState,
    commitLocalState,
    applyTargetState,
  };
}
