import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback } from "react";

import type { DocMark, DocState } from "@artiflow/domain/doc";

import {
  type BlockActionKind,
  type BlockActionResult,
  deleteBlocks,
  duplicateBlocks,
  formatBlocks,
  moveBlocks,
  setBlocksType,
  stateNodeIds,
} from "./doc-actions.ts";
import { captureSelection, focusBlockById, restoreSelection, type SavedSelection } from "./doc-selection.ts";

export type DocBlockActionsInput = {
  editorRef: RefObject<Editor | null>;
  localStateRef: RefObject<DocState>;
  pendingFocusNodeRef: RefObject<string | null>;
  setSelectedBlocks: Dispatch<SetStateAction<string[]>>;
  setNotice: Dispatch<SetStateAction<string>>;
  editableNow: boolean;
  applyTargetState: (target: DocState, selectionBefore?: SavedSelection | null) => boolean;
  targetBlockIds: () => string[];
};

export function useDocBlockActions({
  editorRef,
  localStateRef,
  pendingFocusNodeRef,
  setSelectedBlocks,
  setNotice,
  editableNow,
  applyTargetState,
  targetBlockIds,
}: DocBlockActionsInput) {
  const runAction = useCallback(
    (
      action: (state: DocState) => BlockActionResult,
      options: { focusNew?: boolean; restoreFocus?: boolean } = {},
    ): BlockActionResult | null => {
      if (!editableNow) return null;
      const selectionBefore = captureSelection(editorRef.current);
      const result = action(localStateRef.current);
      if (!result.ok) {
        setNotice("The action could not be applied.");
        return result;
      }
      const focusId = result.focusNodeId ?? (options.focusNew === true ? result.newNodeId : undefined);
      if (focusId !== undefined) pendingFocusNodeRef.current = focusId;
      if (!applyTargetState(result.value, selectionBefore)) {
        pendingFocusNodeRef.current = null;
        return result;
      }
      if (options.restoreFocus === true || options.focusNew === true) {
        const currentEditor = editorRef.current;
        if (currentEditor !== null && !currentEditor.isDestroyed) {
          if (focusId !== undefined) {
            focusBlockById(currentEditor, focusId);
            window.requestAnimationFrame(() => {
              const latest = editorRef.current;
              if (latest === null || latest.isDestroyed) return;
              if (latest.view.dom.contains(document.activeElement)) return;
              focusBlockById(latest, focusId);
            });
          } else {
            restoreSelection(currentEditor, selectionBefore);
            currentEditor.view.focus();
          }
        }
      }
      const ids = stateNodeIds(localStateRef.current);
      setSelectedBlocks((current) => current.filter((id) => ids.has(id)));
      return result;
    },
    [applyTargetState, editableNow],
  );

  const moveSelected = (direction: -1 | 1, ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => moveBlocks(state, ids, direction));
  };

  const duplicateSelected = (ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => duplicateBlocks(state, ids));
  };

  const deleteSelected = (ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => deleteBlocks(state, ids));
    setSelectedBlocks([]);
  };

  const formatSelected = (mark: DocMark | "clear", ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => formatBlocks(state, ids, mark));
  };

  const convertSelected = (kind: BlockActionKind, ids: string[] = targetBlockIds()): void => {
    if (ids.length === 0) return;
    runAction((state) => setBlocksType(state, ids, kind));
  };

  return { runAction, moveSelected, duplicateSelected, deleteSelected, formatSelected, convertSelected };
}
