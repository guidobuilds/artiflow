import type {
  DocV2Column,
  DocV2State,
  DocV2TableCellNode,
  DocV2TableHeaderNode,
  DocV2TableNode,
  DocV2TableRowNode,
} from "./doc-v2.ts";
import {
  buildDocV2TableGrid,
  docV2TableGridCellByNodeId,
  docV2TableGridCellAt,
  docV2TableHasSpans,
  type DocV2TableGridCell,
} from "./doc-v2-table-grid.ts";
import type {
  DocV2DeleteTableColumnOperation,
  DocV2DeleteTableRowOperation,
  DocV2InsertTableColumnOperation,
  DocV2InsertTableRowOperation,
  DocV2MergeTableCellsOperation,
  DocV2MoveTableColumnOperation,
  DocV2MoveTableRowOperation,
  DocV2SplitTableCellOperation,
} from "./doc-v2-operations-types.ts";
import { cloneJson, collectSubtreeNodeIds, fail, locateNode, nodeIdOf } from "./doc-v2-operations-tree.ts";

export type TableOperationOutcome = {
  affectedNodeIds: string[];
  movedNodeIds: string[];
  dropRemovedAnchors: boolean;
};

const resolveTable = (
  state: DocV2State,
  ref: unknown,
): { table: DocV2TableNode; columns: DocV2Column[]; rows: DocV2TableRowNode[] } => {
  if (typeof ref !== "object" || ref === null) {
    return fail({ reason: "invalid_arguments", pointer: "/table", expected: "table node reference" });
  }
  const located = locateNode(state, ref as Parameters<typeof locateNode>[1]);
  if (located.node.type !== "table") {
    return fail({
      reason: "invalid_arguments",
      pointer: "/table",
      expected: "table node",
      detail: { actualType: located.node.type },
    });
  }
  const table = located.node;
  const columns = table.attrs.columns;
  const rows = table.content;
  return { table, columns, rows };
};

const resolveRow = (
  state: DocV2State,
  table: DocV2TableNode,
  ref: unknown,
): { row: DocV2TableRowNode; index: number; rowId: string } => {
  if (typeof ref !== "object" || ref === null) {
    return fail({ reason: "invalid_arguments", pointer: "/row", expected: "row node reference" });
  }
  const located = locateNode(state, ref as Parameters<typeof locateNode>[1]);
  if (located.node.type !== "tableRow") {
    return fail({
      reason: "invalid_arguments",
      pointer: "/row",
      expected: "tableRow node",
      detail: { actualType: located.node.type },
    });
  }
  if (located.parent !== table) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/row",
      detail: { rowOutsideTable: true },
    });
  }
  const rowId = nodeIdOf(located.node);
  if (rowId === undefined) {
    return fail({ reason: "invalid_node_id", pointer: "/row/nodeId" });
  }
  return { row: located.node, index: located.index, rowId };
};

const assertColumnIndex = (value: unknown, pointer: string, length: number): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) >= length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer,
      detail: { index: value, length },
    });
  }
  return value as number;
};

export const applyInsertTableRow = (state: DocV2State, op: DocV2InsertTableRowOperation): TableOperationOutcome => {
  const { table, rows } = resolveTable(state, op.table);
  if (!Number.isSafeInteger(op.index) || op.index < 1 || op.index > rows.length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/index",
      detail: { index: op.index, min: 1, max: rows.length },
    });
  }
  const grid = buildDocV2TableGrid(table);
  const crossing = grid.cells.find(
    (entry) => entry.rowSpan > 1 && entry.rowIndex < op.index && entry.rowIndex + entry.rowSpan > op.index,
  );
  if (crossing !== undefined) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/index",
      detail: { indexInsideMergedCell: true, cellNodeId: crossing.nodeId },
    });
  }
  const row = cloneJson(op.row);
  rows.splice(op.index, 0, row);
  return { affectedNodeIds: collectSubtreeNodeIds(row), movedNodeIds: [], dropRemovedAnchors: false };
};

export const applyDeleteTableRow = (state: DocV2State, op: DocV2DeleteTableRowOperation): TableOperationOutcome => {
  const { table, rows } = resolveTable(state, op.table);
  const row = resolveRow(state, table, op.row);
  if (row.index < 1) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/row",
      detail: { cannotDeleteHeaderRow: true },
    });
  }
  const grid = buildDocV2TableGrid(table);
  if (grid.cells.some((entry) => entry.rowIndex === row.index && entry.rowSpan > 1)) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/row",
      detail: { cannotDeleteMergedRow: true },
    });
  }
  const affected: string[] = [];
  for (const entry of grid.cells) {
    if (entry.rowIndex < row.index && row.index < entry.rowIndex + entry.rowSpan) {
      const remaining = entry.rowSpan - 1;
      if (remaining > 1) entry.cell.attrs.rowSpan = remaining;
      else delete entry.cell.attrs.rowSpan;
      affected.push(entry.nodeId);
    }
  }
  const [removed] = rows.splice(row.index, 1);
  affected.push(...collectSubtreeNodeIds(removed));
  return {
    affectedNodeIds: affected,
    movedNodeIds: [],
    dropRemovedAnchors: true,
  };
};

export const applyMoveTableRow = (state: DocV2State, op: DocV2MoveTableRowOperation): TableOperationOutcome => {
  const { table, rows } = resolveTable(state, op.table);
  const row = resolveRow(state, table, op.row);
  if (row.index < 1) {
    return fail({ reason: "invalid_arguments", pointer: "/row", detail: { cannotMoveHeaderRow: true } });
  }
  if (!Number.isSafeInteger(op.toIndex) || op.toIndex < 1 || op.toIndex >= rows.length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/toIndex",
      detail: { toIndex: op.toIndex, min: 1, max: rows.length - 1 },
    });
  }
  const grid = buildDocV2TableGrid(table);
  if (grid.cells.some((entry) => entry.rowSpan > 1)) {
    return fail({ reason: "invalid_arguments", pointer: "/row", detail: { mergedRows: true } });
  }
  const ids = collectSubtreeNodeIds(row.row);
  if (op.toIndex !== row.index) {
    const [moved] = rows.splice(row.index, 1);
    rows.splice(op.toIndex, 0, moved as DocV2TableRowNode);
  }
  return { affectedNodeIds: ids, movedNodeIds: ids, dropRemovedAnchors: false };
};

export const applyInsertTableColumn = (
  state: DocV2State,
  op: DocV2InsertTableColumnOperation,
): TableOperationOutcome => {
  const { table, columns, rows } = resolveTable(state, op.table);
  if (!Number.isSafeInteger(op.index) || op.index < 0 || op.index > columns.length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/index",
      detail: { index: op.index, length: columns.length },
    });
  }
  if (!Array.isArray(op.cells) || op.cells.length !== rows.length) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/cells",
      detail: { expected: rows.length, actual: Array.isArray(op.cells) ? op.cells.length : null },
    });
  }
  if (docV2TableHasSpans(buildDocV2TableGrid(table))) {
    return fail({ reason: "invalid_arguments", pointer: "/index", detail: { mergedCells: true } });
  }
  const column = cloneJson(op.column);
  const cells = op.cells.map((cell) => cloneJson(cell)) as (DocV2TableHeaderNode | DocV2TableCellNode)[];
  columns.splice(op.index, 0, column);
  const affected: string[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] as DocV2TableRowNode;
    const cell = cells[rowIndex] as DocV2TableHeaderNode | DocV2TableCellNode;
    row.content.splice(op.index, 0, cell);
    affected.push(...collectSubtreeNodeIds(cell));
  }
  return { affectedNodeIds: affected, movedNodeIds: [], dropRemovedAnchors: false };
};

export const applyDeleteTableColumn = (
  state: DocV2State,
  op: DocV2DeleteTableColumnOperation,
): TableOperationOutcome => {
  const { table, columns, rows } = resolveTable(state, op.table);
  const index = assertColumnIndex(op.columnIndex, "/columnIndex", columns.length);
  if (columns.length <= 1) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/columnIndex",
      detail: { cannotDeleteLastColumn: true },
    });
  }
  const grid = buildDocV2TableGrid(table);
  const removedIds: string[] = [];
  const affectedIds: string[] = [];
  let removedAny = false;
  for (const entry of grid.cells) {
    if (entry.columnIndex > index || index >= entry.columnIndex + entry.colSpan) continue;
    if (entry.colSpan > 1) {
      const remaining = entry.colSpan - 1;
      if (remaining > 1) entry.cell.attrs.colSpan = remaining;
      else delete entry.cell.attrs.colSpan;
      affectedIds.push(entry.nodeId);
      continue;
    }
    const row = rows[entry.rowIndex] as DocV2TableRowNode;
    const cellIndex = row.content.findIndex((cell) => cell.attrs.nodeId === entry.nodeId);
    if (cellIndex === -1) continue;
    const [removedCell] = row.content.splice(cellIndex, 1);
    removedIds.push(...collectSubtreeNodeIds(removedCell));
    affectedIds.push(entry.nodeId);
    removedAny = true;
  }
  columns.splice(index, 1);
  return {
    affectedNodeIds: [...affectedIds, ...removedIds],
    movedNodeIds: [],
    dropRemovedAnchors: removedAny,
  };
};

export const applyMoveTableColumn = (state: DocV2State, op: DocV2MoveTableColumnOperation): TableOperationOutcome => {
  const { table, columns, rows } = resolveTable(state, op.table);
  const fromIndex = assertColumnIndex(op.columnIndex, "/columnIndex", columns.length);
  const toIndex = assertColumnIndex(op.toIndex, "/toIndex", columns.length);
  const grid = buildDocV2TableGrid(table);
  if (docV2TableHasSpans(grid)) {
    return fail({ reason: "invalid_arguments", pointer: "/columnIndex", detail: { mergedCells: true } });
  }
  const movedIds: string[] = [];
  for (const row of rows) {
    movedIds.push(...collectSubtreeNodeIds(row.content[fromIndex]));
  }
  if (fromIndex !== toIndex) {
    const [movedColumn] = columns.splice(fromIndex, 1);
    columns.splice(toIndex, 0, movedColumn as DocV2Column);
    for (const row of rows) {
      const [movedCell] = row.content.splice(fromIndex, 1);
      row.content.splice(toIndex, 0, movedCell as DocV2TableHeaderNode | DocV2TableCellNode);
    }
  }
  return { affectedNodeIds: movedIds, movedNodeIds: movedIds, dropRemovedAnchors: false };
};

const assertRangeCoordinate = (value: unknown, pointer: string, length: number): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) >= length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer,
      detail: { index: value, length },
    });
  }
  return value as number;
};

const removeCellFromRow = (
  row: DocV2TableRowNode,
  cellId: string,
): DocV2TableCellNode | DocV2TableHeaderNode | null => {
  const index = row.content.findIndex((cell) => cell.attrs.nodeId === cellId);
  if (index === -1) return null;
  const [removed] = row.content.splice(index, 1);
  return removed ?? null;
};

const rangeEntries = (
  grid: ReturnType<typeof buildDocV2TableGrid>,
  startRow: number,
  startColumn: number,
  endRow: number,
  endColumn: number,
): DocV2TableGridCell[] => {
  const entries: DocV2TableGridCell[] = [];
  for (let row = startRow; row <= endRow; row += 1) {
    for (let column = startColumn; column <= endColumn; column += 1) {
      const occupant = docV2TableGridCellAt(grid, row, column);
      if (
        occupant === undefined ||
        occupant.rowIndex !== row ||
        occupant.columnIndex !== column ||
        occupant.rowSpan !== 1 ||
        occupant.colSpan !== 1
      ) {
        fail({
          reason: "invalid_arguments",
          pointer: "/range",
          detail: {
            mergedCellInRange: true,
            ...(occupant === undefined ? { missingRow: row, missingColumn: column } : { cellNodeId: occupant.nodeId }),
          },
        });
      }
      entries.push(occupant);
    }
  }
  return entries;
};

export const applyMergeTableCells = (state: DocV2State, op: DocV2MergeTableCellsOperation): TableOperationOutcome => {
  const { table, rows } = resolveTable(state, op.table);
  if (typeof op.range !== "object" || op.range === null) {
    return fail({ reason: "invalid_arguments", pointer: "/range", expected: "cell range object" });
  }
  const grid = buildDocV2TableGrid(table);
  const startRow = assertRangeCoordinate(op.range.startRowIndex, "/range/startRowIndex", grid.rowCount);
  const endRow = assertRangeCoordinate(op.range.endRowIndex, "/range/endRowIndex", grid.rowCount);
  const startColumn = assertRangeCoordinate(op.range.startColumnIndex, "/range/startColumnIndex", grid.columnCount);
  const endColumn = assertRangeCoordinate(op.range.endColumnIndex, "/range/endColumnIndex", grid.columnCount);
  if (startRow > endRow || startColumn > endColumn) {
    return fail({ reason: "invalid_arguments", pointer: "/range", detail: { invertedRange: true } });
  }
  if (startRow === 0 && endRow > 0) {
    return fail({ reason: "invalid_arguments", pointer: "/range", detail: { cannotMergeHeaderWithBody: true } });
  }
  if ((endRow - startRow + 1) * (endColumn - startColumn + 1) < 2) {
    return fail({ reason: "invalid_arguments", pointer: "/range", detail: { singleCell: true } });
  }
  const entries = rangeEntries(grid, startRow, startColumn, endRow, endColumn);
  const origin = entries[0] as DocV2TableGridCell;
  const absorbed = entries.slice(1);
  for (const entry of absorbed) {
    const row = rows[entry.rowIndex] as DocV2TableRowNode;
    removeCellFromRow(row, entry.nodeId);
    origin.cell.content.push(...entry.cell.content);
  }
  const rowSpan = endRow - startRow + 1;
  const colSpan = endColumn - startColumn + 1;
  if (rowSpan > 1) origin.cell.attrs.rowSpan = rowSpan;
  else delete origin.cell.attrs.rowSpan;
  if (colSpan > 1) origin.cell.attrs.colSpan = colSpan;
  else delete origin.cell.attrs.colSpan;
  return {
    affectedNodeIds: [...absorbed.map((entry) => entry.nodeId), ...collectSubtreeNodeIds(origin.cell)],
    movedNodeIds: absorbed.flatMap((entry) => collectSubtreeNodeIds(entry.cell)),
    dropRemovedAnchors: true,
  };
};

export const applySplitTableCell = (state: DocV2State, op: DocV2SplitTableCellOperation): TableOperationOutcome => {
  const { table, rows } = resolveTable(state, op.table);
  if (typeof op.cell !== "object" || op.cell === null) {
    return fail({ reason: "invalid_arguments", pointer: "/cell", expected: "table cell reference" });
  }
  const located = locateNode(state, op.cell);
  if (located.node.type !== "tableCell" && located.node.type !== "tableHeader") {
    return fail({
      reason: "invalid_arguments",
      pointer: "/cell",
      expected: "table cell",
      detail: { actualType: located.node.type },
    });
  }
  const grid = buildDocV2TableGrid(table);
  const origin = docV2TableGridCellByNodeId(grid, located.node.attrs.nodeId);
  if (origin === undefined) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/cell",
      detail: { cellOutsideTable: true },
    });
  }
  if (origin.rowSpan === 1 && origin.colSpan === 1) {
    return fail({ reason: "invalid_arguments", pointer: "/cell", detail: { notMerged: true } });
  }
  if (!Array.isArray(op.newCells)) {
    return fail({ reason: "invalid_arguments", pointer: "/newCells", expected: "array of new cells" });
  }
  const expected = origin.rowSpan * origin.colSpan - 1;
  if (op.newCells.length !== expected) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/newCells",
      detail: { expected, actual: op.newCells.length },
    });
  }
  const seen = new Set<string>();
  const placements: { rowIndex: number; columnIndex: number; cell: DocV2TableCellNode }[] = [];
  for (const [index, raw] of op.newCells.entries()) {
    const pointer = `/newCells/${index}`;
    if (typeof raw !== "object" || raw === null) {
      return fail({ reason: "invalid_arguments", pointer, expected: "new cell placement" });
    }
    const rowIndex = raw.rowIndex;
    const columnIndex = raw.columnIndex;
    if (
      !Number.isSafeInteger(rowIndex) ||
      !Number.isSafeInteger(columnIndex) ||
      rowIndex < origin.rowIndex ||
      rowIndex >= origin.rowIndex + origin.rowSpan ||
      columnIndex < origin.columnIndex ||
      columnIndex >= origin.columnIndex + origin.colSpan
    ) {
      return fail({ reason: "invalid_arguments", pointer: `${pointer}/rowIndex`, detail: { outsideCellSpan: true } });
    }
    if (rowIndex === origin.rowIndex && columnIndex === origin.columnIndex) {
      return fail({ reason: "invalid_arguments", pointer, detail: { originPlacement: true } });
    }
    const key = `${rowIndex}:${columnIndex}`;
    if (seen.has(key)) {
      return fail({
        reason: "invalid_arguments",
        pointer,
        detail: { duplicatePlacement: true, rowIndex, columnIndex },
      });
    }
    seen.add(key);
    const rawCell = raw.cell as DocV2TableCellNode | undefined;
    if (typeof rawCell !== "object" || rawCell === null) {
      return fail({ reason: "invalid_arguments", pointer: `${pointer}/cell`, expected: "table cell node" });
    }
    const expectedType = rowIndex === 0 ? "tableHeader" : "tableCell";
    if (rawCell.type !== expectedType) {
      return fail({
        reason: "invalid_arguments",
        pointer: `${pointer}/cell`,
        detail: { expected: expectedType, actual: rawCell.type },
      });
    }
    if ((rawCell.attrs?.rowSpan ?? 1) > 1 || (rawCell.attrs?.colSpan ?? 1) > 1) {
      return fail({ reason: "invalid_arguments", pointer: `${pointer}/cell`, detail: { nestedSpan: true } });
    }
    placements.push({ rowIndex, columnIndex, cell: rawCell });
  }
  delete origin.cell.attrs.rowSpan;
  delete origin.cell.attrs.colSpan;
  const affected: string[] = [];
  for (const placement of placements.sort((left, right) =>
    left.rowIndex === right.rowIndex ? left.columnIndex - right.columnIndex : left.rowIndex - right.rowIndex,
  )) {
    const row = rows[placement.rowIndex] as DocV2TableRowNode;
    const cell = cloneJson(placement.cell);
    const insertAt = row.content.findIndex((existing) => {
      const existingEntry = docV2TableGridCellByNodeId(grid, existing.attrs.nodeId);
      return existingEntry !== undefined && existingEntry.columnIndex > placement.columnIndex;
    });
    if (insertAt === -1) row.content.push(cell);
    else row.content.splice(insertAt, 0, cell);
    affected.push(...collectSubtreeNodeIds(cell));
  }
  return {
    affectedNodeIds: [origin.nodeId, ...affected],
    movedNodeIds: [],
    dropRemovedAnchors: false,
  };
};
