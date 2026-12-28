import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";

import { positionOfNodeId } from "./doc-selection.ts";

export type TableCellContext = { tableId: string; cellId: string };

export const tableCellContextAtSelection = (editor: Editor): TableCellContext | null => {
  const { $from } = editor.state.selection;
  let cellId: string | null = null;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    if (cellId === null && (node.type.name === "tableCell" || node.type.name === "tableHeader")) {
      const id = node.attrs.nodeId;
      if (typeof id === "string") cellId = id;
    }
    if (node.type.name === "table") {
      const tableId = node.attrs.nodeId;
      if (cellId !== null && typeof tableId === "string") return { tableId, cellId };
      return null;
    }
  }
  return null;
};

export const tableCellContextAtTarget = (editor: Editor, target: EventTarget | null): TableCellContext | null => {
  if (!(target instanceof Element)) return null;
  const cell = target.closest("td[data-node-id], th[data-node-id]");
  if (cell === null || !editor.view.dom.contains(cell)) return null;
  const cellId = cell.getAttribute("data-node-id");
  const table = cell.closest("table[data-node-id]");
  const tableId = table?.getAttribute("data-node-id") ?? null;
  if (cellId === null || tableId === null) return null;
  return { tableId, cellId };
};

export const focusTableCell = (editor: Editor, cellId: string, focus: boolean): boolean => {
  const found = positionOfNodeId(editor, cellId);
  if (found === null) return false;
  const cell = editor.state.doc.nodeAt(found.pos);
  if (cell === null) return false;
  let target: number | null = null;
  const start = found.pos;
  const end = found.pos + found.node.nodeSize;
  editor.state.doc.descendants((child, pos) => {
    if (target !== null) return false;
    if (pos > start && pos < end && child.isTextblock) {
      target = pos + 1;
      return false;
    }
    return true;
  });
  if (target === null) return false;
  editor.commands.setTextSelection(target);
  if (focus) editor.view.focus();
  return true;
};

export type TableCellEntry = {
  nodeId: string;
  pos: number;
  rowIndex: number;
  columnIndex: number;
  rowSpan: number;
  colSpan: number;
};

export const tableCellEntriesAtSelection = (
  editor: Editor,
): { entries: TableCellEntry[]; grid: Map<string, TableCellEntry>; rowCount: number; columnCount: number } | null => {
  const { $from } = editor.state.selection;
  let tablePos: number | null = null;
  let tableNode: ProseMirrorNode | null = null;
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === "table") {
      tablePos = $from.before(depth);
      tableNode = node;
      break;
    }
  }
  if (tablePos === null || tableNode === null) return null;
  const entries: TableCellEntry[] = [];
  const grid = new Map<string, TableCellEntry>();
  let rowCount = 0;
  let columnCount = 0;
  const rows: { node: ProseMirrorNode; pos: number }[] = [];
  let rowPos = tablePos + 1;
  tableNode.forEach((row, _offset, rowIndex) => {
    rows.push({ node: row, pos: rowPos });
    rowPos += row.nodeSize;
    rowCount = rowIndex + 1;
  });
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    let columnIndex = 0;
    let cellPos = row.pos + 1;
    row.node.forEach((cell, _cellOffset, cellIndex) => {
      void cellIndex;
      while (grid.has(`${rowIndex}:${columnIndex}`)) columnIndex += 1;
      const id = cell.attrs.nodeId;
      if (typeof id !== "string") {
        cellPos += cell.nodeSize;
        return;
      }
      const rawRowSpan = Number(cell.attrs.rowSpan);
      const rawColSpan = Number(cell.attrs.colSpan);
      const rowSpan = Number.isInteger(rawRowSpan) && rawRowSpan > 1 ? rawRowSpan : 1;
      const colSpan = Number.isInteger(rawColSpan) && rawColSpan > 1 ? rawColSpan : 1;
      const entry: TableCellEntry = { nodeId: id, pos: cellPos, rowIndex, columnIndex, rowSpan, colSpan };
      entries.push(entry);
      for (let rowSpanIndex = rowIndex; rowSpanIndex < rowIndex + rowSpan; rowSpanIndex += 1) {
        for (let colSpanIndex = columnIndex; colSpanIndex < columnIndex + colSpan; colSpanIndex += 1) {
          grid.set(`${rowSpanIndex}:${colSpanIndex}`, entry);
        }
      }
      columnIndex += colSpan;
      columnCount = Math.max(columnCount, columnIndex);
      cellPos += cell.nodeSize;
    });
  }
  return { entries, grid, rowCount, columnCount };
};

export const moveTableSelection = (editor: Editor, event: KeyboardEvent): boolean => {
  const context = tableCellContextAtSelection(editor);
  if (context === null) return false;
  const grid = tableCellEntriesAtSelection(editor);
  if (grid === null) return false;
  const origin = grid.entries.find((entry) => entry.nodeId === context.cellId);
  if (origin === undefined) return false;
  let target: TableCellEntry | undefined;
  if (event.key === "Tab") {
    const ordered = [...grid.entries].sort((left, right) =>
      left.rowIndex === right.rowIndex ? left.columnIndex - right.columnIndex : left.rowIndex - right.rowIndex,
    );
    const index = ordered.findIndex((entry) => entry.nodeId === origin.nodeId);
    target = ordered[index + (event.shiftKey ? -1 : 1)];
  } else if (event.key === "ArrowDown") {
    target = grid.grid.get(`${origin.rowIndex + 1}:${origin.columnIndex}`);
  } else if (event.key === "ArrowUp") {
    target = grid.grid.get(`${origin.rowIndex - 1}:${origin.columnIndex}`);
  }
  if (target === undefined) return false;
  event.preventDefault();
  focusTableCell(editor, target.nodeId, true);
  return true;
};
