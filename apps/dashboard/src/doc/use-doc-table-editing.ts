import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";

import type { BlockActionResult } from "./doc-actions.ts";
import { DOC_TOAST_KEYS, type DocFeedback } from "./doc-feedback.ts";
import {
  applyTableAction,
  TABLE_ACTION_ITEMS,
  tableActionDisabledReason,
  type TableActionId,
  tableCopyText,
} from "./doc-table-actions.ts";
import {
  applyTableCellText,
  applyTableColumnUpdate,
  applyTablePaste,
  findDocTable,
  tableColumnIndexForCell,
  type TableColumnPatch,
  tablePasteNotice,
} from "./doc-table-data-actions.ts";
import {
  focusTableCell,
  moveTableSelection,
  type TableCellContext,
  tableCellContextAtSelection,
  tableCellContextAtTarget,
} from "./doc-table-selection.ts";
import type { EditorCallbacks } from "./use-doc-editor-instance.ts";

export type TableMenuState = TableCellContext & {
  x: number;
  y: number;
  disabled: Partial<Record<TableActionId, string>>;
};

export type PendingTableRange = { tableId: string; anchorCellId: string; headCellId: string };

export type DocTableEditingInput = {
  editorRef: RefObject<Editor | null>;
  localStateRef: RefObject<DocState>;
  editableNowRef: RefObject<boolean>;
  callbacksRef: RefObject<EditorCallbacks>;
  localState: DocState;
  feedback: DocFeedback;
  activeTableCell: TableCellContext | null;
  focusVisibleToggle: (label: string) => void;
  editableNow: boolean;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean },
  ) => BlockActionResult | null;
  disabledReason: string | undefined;
};

export function useDocTableEditing({
  editorRef,
  localStateRef,
  editableNowRef,
  callbacksRef,
  localState,
  feedback,
  activeTableCell,
  focusVisibleToggle,
  editableNow,
  runAction,
  disabledReason,
}: DocTableEditingInput) {
  const [tableMenu, setTableMenu] = useState<TableMenuState | null>(null);
  const [tablePanelOpen, setTablePanelOpen] = useState(false);
  const closeTablePanel = useCallback((): void => {
    setTablePanelOpen(false);
    focusVisibleToggle("Table data");
  }, [focusVisibleToggle]);
  const tableRangeRef = useRef<PendingTableRange | null>(null);

  const openTableMenuAt = useCallback((position: { x: number; y: number; tableId: string; cellId: string }): void => {
    const currentRange = tableRangeRef.current;
    const range =
      currentRange !== null &&
      currentRange.tableId === position.tableId &&
      currentRange.anchorCellId !== currentRange.headCellId
        ? { anchorCellId: currentRange.anchorCellId, headCellId: currentRange.headCellId }
        : null;
    const disabled: Partial<Record<TableActionId, string>> = {};
    for (const item of TABLE_ACTION_ITEMS) {
      const reason = tableActionDisabledReason(localStateRef.current, item.id, {
        cellId: position.cellId,
        range,
      });
      if (reason !== undefined) disabled[item.id] = reason;
    }
    setTableMenu({ ...position, disabled });
  }, []);

  const executeTableAction = useCallback(
    (action: TableActionId, cellId: string): void => {
      if (!editableNow) return;
      if (action === "copy_markdown" || action === "copy_tsv") {
        const format = action === "copy_markdown" ? "markdown" : "tsv";
        const text = tableCopyText(localStateRef.current, cellId, format);
        if (text === null) {
          feedback.notify("The table could not be copied.", { tone: "error", key: DOC_TOAST_KEYS.copy });
          return;
        }
        if (navigator.clipboard?.writeText !== undefined) {
          void navigator.clipboard.writeText(text).then(
            () =>
              feedback.notify(`Copied table as ${format === "markdown" ? "Markdown" : "TSV"}.`, {
                tone: "success",
                key: DOC_TOAST_KEYS.copy,
              }),
            () => feedback.notify("Could not copy the table.", { tone: "error", key: DOC_TOAST_KEYS.copy }),
          );
        }
        return;
      }
      const currentRange = tableRangeRef.current;
      const range =
        currentRange !== null && currentRange.anchorCellId !== currentRange.headCellId
          ? { anchorCellId: currentRange.anchorCellId, headCellId: currentRange.headCellId }
          : null;
      runAction((state) => applyTableAction(state, action, { cellId, range }), { restoreFocus: true });
    },
    [editableNow, feedback, runAction],
  );

  callbacksRef.current.tableContextMenu = (event: MouseEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtTarget(currentEditor, event.target);
    if (context === null) return false;
    event.preventDefault();
    const currentRange = tableRangeRef.current;
    const keepRange =
      currentRange !== null &&
      currentRange.tableId === context.tableId &&
      (currentRange.anchorCellId === context.cellId || currentRange.headCellId === context.cellId);
    if (!keepRange) {
      tableRangeRef.current = {
        tableId: context.tableId,
        anchorCellId: context.cellId,
        headCellId: context.cellId,
      };
    }
    focusTableCell(currentEditor, context.cellId, false);
    openTableMenuAt({ x: event.clientX, y: event.clientY, ...context });
    return true;
  };

  callbacksRef.current.tableClick = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return;
    const context = tableCellContextAtTarget(currentEditor, event.target);
    if (context === null) {
      if (!event.shiftKey) tableRangeRef.current = null;
      return;
    }
    const currentRange = tableRangeRef.current;
    if (event.shiftKey && currentRange !== null && currentRange.tableId === context.tableId) {
      tableRangeRef.current = { ...currentRange, headCellId: context.cellId };
      return;
    }
    tableRangeRef.current = {
      tableId: context.tableId,
      anchorCellId: context.cellId,
      headCellId: context.cellId,
    };
    const selectionCell = tableCellContextAtSelection(currentEditor);
    if (selectionCell?.cellId !== context.cellId) {
      focusTableCell(currentEditor, context.cellId, true);
    }
  };

  const isFormulaCellContext = (context: TableCellContext): boolean => {
    const table = findDocTable(localStateRef.current, context.tableId);
    if (table === null) return false;
    const columnIndex = tableColumnIndexForCell(localStateRef.current, context.cellId);
    return columnIndex !== null && table.attrs.columns[columnIndex]?.type === "formula";
  };

  callbacksRef.current.tableKey = (event: KeyboardEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const selectionContext = tableCellContextAtSelection(currentEditor);
    if (
      selectionContext !== null &&
      isFormulaCellContext(selectionContext) &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      event.key !== "Tab" &&
      event.key !== "Escape" &&
      (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete" || event.key === "Enter")
    ) {
      event.preventDefault();
      return true;
    }
    const isMenuKey = (event.key === "F10" && event.shiftKey) || event.key === "ContextMenu";
    if (isMenuKey) {
      const context = tableCellContextAtSelection(currentEditor);
      if (context === null) return false;
      event.preventDefault();
      tableRangeRef.current = {
        tableId: context.tableId,
        anchorCellId: context.cellId,
        headCellId: context.cellId,
      };
      const element = currentEditor.view.dom.querySelector<HTMLElement>(
        `td[data-node-id="${context.cellId}"], th[data-node-id="${context.cellId}"]`,
      );
      const rect = element?.getBoundingClientRect();
      openTableMenuAt({
        x: rect === undefined ? 24 : rect.left + 12,
        y: rect === undefined ? 24 : rect.bottom + 4,
        ...context,
      });
      return true;
    }
    if (event.key === "Tab" || event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      return moveTableSelection(currentEditor, event);
    }
    return false;
  };

  callbacksRef.current.tableTextInput = (): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtSelection(currentEditor);
    return context !== null && isFormulaCellContext(context);
  };

  callbacksRef.current.tablePaste = (event: ClipboardEvent): boolean => {
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || !editableNowRef.current) return false;
    const context = tableCellContextAtSelection(currentEditor);
    if (context === null) return false;
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text === "") return false;
    const tabular = /\t|\r?\n/.test(text);
    if (!tabular) {
      if (isFormulaCellContext(context)) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    event.preventDefault();
    const preview = applyTablePaste(localStateRef.current, context.tableId, context.cellId, text);
    if (!preview.ok) {
      feedback.notify("The table could not be pasted.", { tone: "error", key: DOC_TOAST_KEYS.tablePaste });
      return true;
    }
    runAction((state) => applyTablePaste(state, context.tableId, context.cellId, text));
    feedback.notify(tablePasteNotice(preview), { tone: "success", key: DOC_TOAST_KEYS.tablePaste });
    return true;
  };
  const tableActionContext =
    activeTableCell === null
      ? null
      : {
          cellId: activeTableCell.cellId,
          range:
            tableRangeRef.current !== null &&
            tableRangeRef.current.tableId === activeTableCell.tableId &&
            tableRangeRef.current.anchorCellId !== tableRangeRef.current.headCellId
              ? {
                  anchorCellId: tableRangeRef.current.anchorCellId,
                  headCellId: tableRangeRef.current.headCellId,
                }
              : null,
        };
  const tableActionDisabledFor = (id: TableActionId): string | undefined =>
    tableActionContext === null
      ? "The cursor is not inside a table"
      : tableActionDisabledReason(localState, id, tableActionContext);
  const runToolbarTableAction = (id: TableActionId): void => {
    if (activeTableCell === null) return;
    executeTableAction(id, activeTableCell.cellId);
  };

  const tableDataErrorText = (reason: string): string => {
    const messages: Record<string, string> = {
      invalid_formula: "This formula is not complete.",
      unknown_column: "The formula references an unknown column.",
      formula_cycle: "The formula cannot reference itself.",
      invalid_attribute: "The column settings are not valid.",
      selection_missing: "Select another cell first.",
      merged_cells: "A table with merged cells cannot grow by pasting.",
      limit_exceeded: "The pasted block exceeds the table limits.",
      empty_clipboard: "The clipboard has no table data.",
    };
    return messages[reason] ?? "The change could not be applied.";
  };

  const commitTableDataAction = (action: (state: DocState) => BlockActionResult): string | undefined => {
    if (!editableNow) return disabledReason ?? "The table is not editable";
    const preview = action(localStateRef.current);
    if (!preview.ok) return tableDataErrorText(preview.reason);
    runAction(action);
    return undefined;
  };

  const panelTable = activeTableCell === null ? null : findDocTable(localState, activeTableCell.tableId);

  const panelUpdateColumn = (columnIndex: number, patch: TableColumnPatch): string | undefined => {
    if (activeTableCell === null) return undefined;
    const tableId = activeTableCell.tableId;
    return commitTableDataAction((state) => applyTableColumnUpdate(state, tableId, columnIndex, patch));
  };

  const panelUpdateCell = (cellId: string, text: string): string | undefined => {
    if (activeTableCell === null) return undefined;
    const tableId = activeTableCell.tableId;
    return commitTableDataAction((state) => applyTableCellText(state, tableId, cellId, text));
  };

  const panelPaste = (cellId: string, text: string): string | undefined => {
    if (activeTableCell === null || !editableNow) return "The table is not editable";
    const tableId = activeTableCell.tableId;
    const preview = applyTablePaste(localStateRef.current, tableId, cellId, text);
    if (!preview.ok) return tableDataErrorText(preview.reason);
    runAction((state) => applyTablePaste(state, tableId, cellId, text));
    feedback.notify(tablePasteNotice(preview), { tone: "success", key: DOC_TOAST_KEYS.tablePaste });
    return undefined;
  };

  return {
    tableMenu,
    setTableMenu,
    tablePanelOpen,
    setTablePanelOpen,
    closeTablePanel,
    executeTableAction,
    tableActionDisabledFor,
    runToolbarTableAction,
    panelTable,
    panelUpdateColumn,
    panelUpdateCell,
    panelPaste,
  };
}
