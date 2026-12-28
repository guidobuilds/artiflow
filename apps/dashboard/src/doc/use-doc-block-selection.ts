import type { Editor } from "@tiptap/react";
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";

import { topNodeAtSelection } from "./doc-selection.ts";
import { type TableCellContext, tableCellContextAtSelection } from "./doc-table-selection.ts";
import type { SlashState } from "./use-doc-insert-menus.ts";

export type DocBlockSelectionInput = {
  localStateRef: RefObject<DocState>;
};

export function useDocBlockSelection({ localStateRef }: DocBlockSelectionInput) {
  const activeBlockIdRef = useRef<string | null>(null);
  const selectedBlocksRef = useRef<string[]>([]);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [hoverBlockId, setHoverBlockId] = useState<string | null>(null);
  const [activeBlockLabel, setActiveBlockLabel] = useState("Text");
  const [selectedBlocks, setSelectedBlocks] = useState<string[]>([]);
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [activeTableCell, setActiveTableCell] = useState<TableCellContext | null>(null);
  selectedBlocksRef.current = selectedBlocks;

  const syncActiveTable = useCallback((current: Editor): void => {
    const next = tableCellContextAtSelection(current);
    setActiveTableCell((previous) =>
      previous?.tableId === next?.tableId && previous?.cellId === next?.cellId ? previous : next,
    );
  }, []);

  const syncActiveBlockFromEditor = useCallback(
    (updated: Editor, options: { followHover?: boolean } = {}): void => {
      const active = topNodeAtSelection(updated);
      if (active.nodeId !== null) {
        activeBlockIdRef.current = active.nodeId;
        setActiveBlockId(active.nodeId);
        if (options.followHover === true) setHoverBlockId(active.nodeId);
      }
      setActiveBlockLabel(active.label);
      syncActiveTable(updated);
    },
    [syncActiveTable],
  );

  const targetBlockIds = useCallback((): string[] => {
    if (selectedBlocks.length > 0) return selectedBlocks;
    return activeBlockId === null ? [] : [activeBlockId];
  }, [activeBlockId, selectedBlocks]);

  const blockIdsFor = useCallback(
    (blockId: string | null): string[] => {
      if (blockId !== null) {
        if (selectedBlocks.length > 0 && selectedBlocks.includes(blockId)) return selectedBlocks;
        return [blockId];
      }
      return targetBlockIds();
    },
    [selectedBlocks, targetBlockIds],
  );

  const selectBlock = (blockId: string, range: boolean, toggle: boolean): void => {
    setActiveBlockId(blockId);
    setHoverBlockId(blockId);
    if (range && selectionAnchor !== null) {
      const blocks = localStateRef.current.doc.content.map((node) => node.attrs.nodeId);
      const start = blocks.indexOf(selectionAnchor);
      const end = blocks.indexOf(blockId);
      if (start !== -1 && end !== -1) {
        const [from, to] = start <= end ? [start, end] : [end, start];
        setSelectedBlocks(blocks.slice(from, to + 1));
        return;
      }
    }
    setSelectionAnchor(blockId);
    setSelectedBlocks((current) => {
      if (toggle) {
        return current.includes(blockId) ? current.filter((id) => id !== blockId) : [...current, blockId];
      }
      return current.includes(blockId) && current.length > 1 ? current.filter((id) => id !== blockId) : [blockId];
    });
  };

  return {
    activeBlockIdRef,
    selectedBlocksRef,
    activeBlockId,
    setActiveBlockId,
    hoverBlockId,
    setHoverBlockId,
    activeBlockLabel,
    setActiveBlockLabel,
    selectedBlocks,
    setSelectedBlocks,
    setSelectionAnchor,
    activeTableCell,
    syncActiveTable,
    syncActiveBlockFromEditor,
    targetBlockIds,
    blockIdsFor,
    selectBlock,
  };
}

export type ClearBlockSelectionOnEscapeInput = {
  editorRef: RefObject<Editor | null>;
  slashStateRef: RefObject<SlashState | null>;
  selectedBlocks: string[];
  setSelectedBlocks: Dispatch<SetStateAction<string[]>>;
  setSelectionAnchor: Dispatch<SetStateAction<string | null>>;
};

export function useClearBlockSelectionOnEscape({
  editorRef,
  slashStateRef,
  selectedBlocks,
  setSelectedBlocks,
  setSelectionAnchor,
}: ClearBlockSelectionOnEscapeInput) {
  useEffect(() => {
    if (selectedBlocks.length === 0) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (slashStateRef.current !== null) return;
      if (event.defaultPrevented) {
        const current = editorRef.current;
        const target = event.target;
        if (
          current === null ||
          current.isDestroyed ||
          !(target instanceof Node) ||
          !current.view.dom.contains(target)
        ) {
          return;
        }
      }
      setSelectedBlocks([]);
      setSelectionAnchor(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedBlocks.length]);
}
