import type {
  DocV2Column,
  DocV2State,
  DocV2TableCellNode,
  DocV2TableHeaderNode,
  DocV2TableNode,
  DocV2TableRowNode,
} from "./doc-v2.ts";
import type {
  DocV2DeleteTableColumnOperation,
  DocV2DeleteTableRowOperation,
  DocV2InsertTableColumnOperation,
  DocV2InsertTableRowOperation,
  DocV2MoveTableColumnOperation,
  DocV2MoveTableRowOperation,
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
  const { rows } = resolveTable(state, op.table);
  if (!Number.isSafeInteger(op.index) || op.index < 1 || op.index > rows.length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/index",
      detail: { index: op.index, min: 1, max: rows.length },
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
  const [removed] = rows.splice(row.index, 1);
  return {
    affectedNodeIds: collectSubtreeNodeIds(removed),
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
  const { columns, rows } = resolveTable(state, op.table);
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
  const { columns, rows } = resolveTable(state, op.table);
  const index = assertColumnIndex(op.columnIndex, "/columnIndex", columns.length);
  if (columns.length <= 1) {
    return fail({
      reason: "invalid_arguments",
      pointer: "/columnIndex",
      detail: { cannotDeleteLastColumn: true },
    });
  }
  const removedIds: string[] = [];
  columns.splice(index, 1);
  for (const row of rows) {
    const [removedCell] = row.content.splice(index, 1);
    removedIds.push(...collectSubtreeNodeIds(removedCell));
  }
  return { affectedNodeIds: removedIds, movedNodeIds: [], dropRemovedAnchors: true };
};

export const applyMoveTableColumn = (state: DocV2State, op: DocV2MoveTableColumnOperation): TableOperationOutcome => {
  const { columns, rows } = resolveTable(state, op.table);
  const fromIndex = assertColumnIndex(op.columnIndex, "/columnIndex", columns.length);
  const toIndex = assertColumnIndex(op.toIndex, "/toIndex", columns.length);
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
