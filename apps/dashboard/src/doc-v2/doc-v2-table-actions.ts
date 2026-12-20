import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2Column,
  type DocV2State,
  type DocV2TableCellNode,
  type DocV2TableHeaderNode,
  type DocV2TableNode,
  type DocV2TableRowNode,
} from "@artiflow/domain/doc-v2";
import {
  buildDocV2TableGrid,
  docV2TableGridCellAt,
  type DocV2TableGrid,
  type DocV2TableGridCell,
} from "@artiflow/domain/doc-v2-table-grid";
import { applyDocV2Operations } from "@artiflow/domain/doc-v2-operations";
import { createDocV2NodeMint, type BlockActionResult } from "./doc-v2-actions.ts";

export type TableActionId =
  | "insert_row_above"
  | "insert_row_below"
  | "insert_column_before"
  | "insert_column_after"
  | "delete_row"
  | "delete_column"
  | "delete_table"
  | "move_row_up"
  | "move_row_down"
  | "move_column_left"
  | "move_column_right"
  | "merge_cells"
  | "split_cell"
  | "increase_column_width"
  | "decrease_column_width"
  | "copy_markdown"
  | "copy_tsv";

export type TableActionItem = { id: TableActionId; label: string };

export const TABLE_ACTION_ITEMS: ReadonlyArray<TableActionItem> = [
  { id: "insert_row_above", label: "Insert row above" },
  { id: "insert_row_below", label: "Insert row below" },
  { id: "insert_column_before", label: "Insert column before" },
  { id: "insert_column_after", label: "Insert column after" },
  { id: "delete_row", label: "Delete row" },
  { id: "delete_column", label: "Delete column" },
  { id: "delete_table", label: "Delete table" },
  { id: "move_row_up", label: "Move row up" },
  { id: "move_row_down", label: "Move row down" },
  { id: "move_column_left", label: "Move column left" },
  { id: "move_column_right", label: "Move column right" },
  { id: "merge_cells", label: "Merge cells" },
  { id: "split_cell", label: "Split cell" },
  { id: "increase_column_width", label: "Increase column width" },
  { id: "decrease_column_width", label: "Decrease column width" },
  { id: "copy_markdown", label: "Copy as Markdown" },
  { id: "copy_tsv", label: "Copy as TSV" },
];

export type TableActionContext = {
  cellId: string;
  range?: { anchorCellId: string; headCellId: string } | null;
};

type LooseNode = Record<string, unknown> & {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const loose = (value: unknown): LooseNode => value as LooseNode;

const nodeIdOf = (node: unknown): string | null => {
  if (typeof node !== "object" || node === null) return null;
  const id = loose(node).attrs?.nodeId;
  return typeof id === "string" ? id : null;
};

const findTable = (node: unknown, predicate: (table: DocV2TableNode) => boolean): DocV2TableNode | null => {
  if (typeof node !== "object" || node === null) return null;
  const entry = loose(node);
  if (entry.type === "table") {
    const table = node as DocV2TableNode;
    if (predicate(table)) return table;
  }
  if (Array.isArray(entry.content)) {
    for (const child of entry.content) {
      const found = findTable(child, predicate);
      if (found !== null) return found;
    }
  }
  return null;
};

const tableWithCell = (
  state: DocV2State,
  cellId: string,
): { table: DocV2TableNode; grid: DocV2TableGrid; entry: DocV2TableGridCell } | null => {
  const table = findTable(state.doc, (candidate) => {
    const grid = buildDocV2TableGrid(candidate);
    return grid.cells.some((entry) => entry.nodeId === cellId);
  });
  if (table === null) return null;
  const grid = buildDocV2TableGrid(table);
  const entry = grid.cells.find((candidate) => candidate.nodeId === cellId);
  if (entry === undefined) return null;
  return { table, grid, entry };
};

const applyTableOp = (state: DocV2State, op: unknown): BlockActionResult => {
  const result = applyDocV2Operations(clone(state), [op as never], { tabId: "main" });
  if (!result.ok) return { ok: false, reason: result.error.reason };
  return { ok: true, value: result.value.state };
};

const validState = (state: DocV2State): BlockActionResult => {
  const validated = validateDocV2State(state);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
};

const emptyParagraph = (mint: () => string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: mint() },
  content: [],
});

const emptyCell = (kind: "tableCell" | "tableHeader", mint: () => string): DocV2TableCellNode | DocV2TableHeaderNode =>
  ({ type: kind, attrs: { nodeId: mint() }, content: [emptyParagraph(mint)] }) as
    DocV2TableCellNode | DocV2TableHeaderNode;

const newRow = (table: DocV2TableNode, mint: () => string): DocV2TableRowNode => ({
  type: "tableRow",
  attrs: { nodeId: mint() },
  content: table.attrs.columns.map(() => emptyCell("tableCell", mint)),
});

const uniqueColumnKey = (columns: readonly DocV2Column[]): string => {
  const used = new Set(columns.map((column) => column.key));
  for (let index = 0; index < 10_000; index += 1) {
    const candidate = `col_${index + 1}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error("table column key space exhausted");
};

const firstCellNodeId = (row: DocV2TableRowNode | undefined): string | undefined => row?.content[0]?.attrs.nodeId;

const focusAfterRemovedColumn = (table: DocV2TableNode, rowIndex: number, columnIndex: number): string | undefined => {
  const grid = buildDocV2TableGrid(table);
  const candidates: (string | undefined)[] = [];
  for (const row of [rowIndex, rowIndex - 1, rowIndex + 1]) {
    if (row < 0 || row >= grid.rowCount) continue;
    for (const column of [columnIndex, columnIndex - 1, columnIndex + 1]) {
      if (column < 0 || column >= grid.columnCount) continue;
      candidates.push(docV2TableGridCellAt(grid, row, column)?.nodeId);
    }
  }
  return candidates.find((candidate) => candidate !== undefined);
};

const rangeOf = (
  grid: DocV2TableGrid,
  context: TableActionContext,
  entry: DocV2TableGridCell,
): { startRowIndex: number; startColumnIndex: number; endRowIndex: number; endColumnIndex: number } | null => {
  const anchorId = context.range?.anchorCellId ?? entry.nodeId;
  const headId = context.range?.headCellId ?? entry.nodeId;
  const anchor = grid.cells.find((candidate) => candidate.nodeId === anchorId);
  const head = grid.cells.find((candidate) => candidate.nodeId === headId);
  if (anchor === undefined || head === undefined) return null;
  if (anchor.nodeId === head.nodeId) return null;
  return {
    startRowIndex: Math.min(anchor.rowIndex, head.rowIndex),
    startColumnIndex: Math.min(anchor.columnIndex, head.columnIndex),
    endRowIndex: Math.max(anchor.rowIndex, head.rowIndex),
    endColumnIndex: Math.max(anchor.columnIndex, head.columnIndex),
  };
};

export function tableActionDisabledReason(
  state: DocV2State,
  action: TableActionId,
  context: TableActionContext,
): string | undefined {
  if (action === "copy_markdown" || action === "copy_tsv") return undefined;
  const located = tableWithCell(state, context.cellId);
  if (located === null) return "The cursor is not inside a table";
  const { table, grid, entry } = located;
  if (action === "insert_row_above") return entry.rowIndex === 0 ? "The header row sits first" : undefined;
  if (action === "delete_row") return entry.rowIndex === 0 ? "The header row cannot be deleted" : undefined;
  if (action === "move_row_up" || action === "move_row_down") {
    if (entry.rowIndex === 0) return "The header row stays first";
    if (table.content.length <= 2) return "The table needs another body row";
    return undefined;
  }
  if (action === "delete_column") return table.attrs.columns.length <= 1 ? "The last column stays" : undefined;
  if (action === "move_column_left" || action === "move_column_right") {
    if (entry.columnIndex === 0 && action === "move_column_left") return "The column is already first";
    if (entry.columnIndex >= grid.columnCount - 1 && action === "move_column_right")
      return "The column is already last";
    return undefined;
  }
  if (action === "merge_cells") {
    if (grid.cells.some((cell) => cell.rowSpan > 1 || cell.colSpan > 1)) return "Merged cells cannot merge again";
    const range = rangeOf(grid, context, entry);
    if (range === null) return "Shift-click another cell first";
    if (range.startRowIndex === 0 && range.endRowIndex > 0) return "Merge header cells within the header row";
    return undefined;
  }
  if (action === "split_cell")
    return entry.rowSpan > 1 || entry.colSpan > 1 ? undefined : "Only a merged cell can split";
  return undefined;
}

export function applyTableAction(
  state: DocV2State,
  action: TableActionId,
  context: TableActionContext,
): BlockActionResult {
  const disabled = tableActionDisabledReason(state, action, context);
  if (disabled !== undefined) return { ok: false, reason: "invalid_arguments" };
  const located = tableWithCell(state, context.cellId);
  if (located === null) return { ok: false, reason: "selection_missing" };
  const { table, grid, entry } = located;
  const tableRef = { nodeId: table.attrs.nodeId };
  const mint = createDocV2NodeMint(state);
  if (action === "insert_row_above" || action === "insert_row_below") {
    const index = action === "insert_row_above" ? entry.rowIndex : entry.rowIndex + 1;
    return applyTableOp(state, { op: "insert_table_row", table: tableRef, index, row: newRow(table, mint) });
  }
  if (action === "insert_column_before" || action === "insert_column_after") {
    const index = action === "insert_column_before" ? entry.columnIndex : entry.columnIndex + entry.colSpan;
    const key = uniqueColumnKey(table.attrs.columns);
    const column: DocV2Column = { key, label: key, type: "text", formula: null };
    const cells = table.content.map((_, rowIndex) => emptyCell(rowIndex === 0 ? "tableHeader" : "tableCell", mint));
    return applyTableOp(state, {
      op: "insert_table_column",
      table: tableRef,
      index,
      column,
      cells,
    });
  }
  if (action === "delete_row") {
    const removedRow = table.content[entry.rowIndex] as DocV2TableRowNode;
    const result = applyTableOp(state, {
      op: "delete_table_row",
      table: tableRef,
      row: { nodeId: removedRow.attrs.nodeId },
    });
    if (!result.ok) return result;
    const nextTable = findTable(result.value.doc, (candidate) => candidate.attrs.nodeId === table.attrs.nodeId);
    if (nextTable === null) return result;
    const targetIndex = Math.min(entry.rowIndex + 1, nextTable.content.length - 1);
    const fallback =
      firstCellNodeId(nextTable.content[targetIndex]) ?? firstCellNodeId(nextTable.content[entry.rowIndex - 1]);
    return fallback === undefined ? result : { ...result, focusNodeId: fallback };
  }
  if (action === "delete_column") {
    const result = applyTableOp(state, {
      op: "delete_table_column",
      table: tableRef,
      columnIndex: entry.columnIndex,
    });
    if (!result.ok) return result;
    const nextTable = findTable(result.value.doc, (candidate) => candidate.attrs.nodeId === table.attrs.nodeId);
    if (nextTable === null) return result;
    const stillThere = buildDocV2TableGrid(nextTable).cells.some((cell) => cell.nodeId === entry.nodeId);
    if (stillThere) return result;
    const fallback = focusAfterRemovedColumn(nextTable, entry.rowIndex, entry.columnIndex);
    return fallback === undefined ? result : { ...result, focusNodeId: fallback };
  }
  if (action === "delete_table") {
    const blocks = state.doc.content.filter((block) => block.attrs.nodeId !== table.attrs.nodeId);
    const index = state.doc.content.findIndex((block) => block.attrs.nodeId === table.attrs.nodeId);
    if (blocks.length === 0) {
      const paragraphId = mint();
      blocks.push({ type: "paragraph", attrs: { nodeId: paragraphId }, content: [] });
    }
    const fallbackId =
      blocks[Math.min(index, blocks.length - 1)]?.attrs.nodeId ?? blocks[blocks.length - 1]?.attrs.nodeId;
    const validated = validState({ ...state, doc: { ...state.doc, content: blocks } });
    if (!validated.ok) return validated;
    return fallbackId === undefined ? validated : { ...validated, focusNodeId: fallbackId };
  }
  if (action === "move_row_up" || action === "move_row_down") {
    const toIndex = entry.rowIndex + (action === "move_row_up" ? -1 : 1);
    const row = table.content[entry.rowIndex] as DocV2TableRowNode;
    return applyTableOp(state, {
      op: "move_table_row",
      table: tableRef,
      row: { nodeId: row.attrs.nodeId },
      toIndex,
    });
  }
  if (action === "move_column_left" || action === "move_column_right") {
    const toIndex = entry.columnIndex + (action === "move_column_left" ? -1 : 1);
    return applyTableOp(state, {
      op: "move_table_column",
      table: tableRef,
      columnIndex: entry.columnIndex,
      toIndex,
    });
  }
  if (action === "merge_cells") {
    const range = rangeOf(grid, context, entry);
    if (range === null) return { ok: false, reason: "selection_required" };
    const result = applyTableOp(state, { op: "merge_table_cells", table: tableRef, range });
    if (!result.ok) return result;
    const origin = docV2TableGridCellAt(grid, range.startRowIndex, range.startColumnIndex);
    return origin === undefined ? result : { ...result, focusNodeId: origin.nodeId };
  }
  if (action === "split_cell") {
    const placements: {
      rowIndex: number;
      columnIndex: number;
      cell: DocV2TableCellNode | DocV2TableHeaderNode;
    }[] = [];
    for (let rowIndex = entry.rowIndex; rowIndex < entry.rowIndex + entry.rowSpan; rowIndex += 1) {
      for (let columnIndex = entry.columnIndex; columnIndex < entry.columnIndex + entry.colSpan; columnIndex += 1) {
        if (rowIndex === entry.rowIndex && columnIndex === entry.columnIndex) continue;
        placements.push({
          rowIndex,
          columnIndex,
          cell: emptyCell(rowIndex === 0 ? "tableHeader" : "tableCell", mint),
        });
      }
    }
    const result = applyTableOp(state, {
      op: "split_table_cell",
      table: tableRef,
      cell: { nodeId: entry.nodeId },
      newCells: placements,
    });
    return result.ok ? { ...result, focusNodeId: entry.nodeId } : result;
  }
  if (action === "increase_column_width" || action === "decrease_column_width") {
    const index = entry.columnIndex;
    const columns = clone(table.attrs.columns);
    const current = columns[index]?.width ?? 160;
    const nextWidth = action === "increase_column_width" ? Math.min(4_096, current + 40) : Math.max(24, current - 40);
    const target = columns[index];
    if (target === undefined) return { ok: false, reason: "selection_missing" };
    columns[index] = { ...target, width: nextWidth };
    const nextState = clone(state) as DocV2State;
    const nextTable = findTable(nextState.doc, (candidate) => candidate.attrs.nodeId === table.attrs.nodeId);
    if (nextTable === null) return { ok: false, reason: "selection_missing" };
    nextTable.attrs.columns = columns;
    return validState(nextState);
  }
  return { ok: false, reason: "unsupported_operation" };
}

const blockText = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const entry = loose(node);
  if (entry.type === "text") return typeof entry.text === "string" ? entry.text : "";
  if (entry.type === "hardBreak") return "\n";
  if (Array.isArray(entry.content)) return entry.content.map((child) => blockText(child)).join("");
  return "";
};

const cellBlocks = (cell: DocV2TableCellNode | DocV2TableHeaderNode): string[] =>
  cell.content.map((block) => blockText(block).trim());

const cellCopyText = (cell: DocV2TableCellNode | DocV2TableHeaderNode): string =>
  cellBlocks(cell)
    .filter((text) => text !== "")
    .join(" ");

export function tableCopyText(state: DocV2State, cellId: string, format: "markdown" | "tsv"): string | null {
  const located = tableWithCell(state, cellId);
  if (located === null) return null;
  const { table } = located;
  const grid = buildDocV2TableGrid(table);
  const rows: string[][] = Array.from({ length: grid.rowCount }, () =>
    Array.from({ length: grid.columnCount }, () => ""),
  );
  for (const entry of grid.cells) {
    const row = rows[entry.rowIndex];
    if (row !== undefined) row[entry.columnIndex] = cellCopyText(entry.cell);
  }
  if (format === "tsv") return rows.map((cells) => cells.join("\t")).join("\n");
  const sanitize = (value: string): string => value.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = rows.map((cells) => `| ${cells.map(sanitize).join(" | ")} |`);
  const separator = `| ${table.attrs.columns.map(() => "---").join(" | ")} |`;
  return [lines[0] ?? separator, separator, ...lines.slice(1)].join("\n");
}

export function insertTableBlockAfter(
  state: DocV2State,
  afterNodeId: string | null,
  input: { rows: number; columns: number },
  options: { replaceEmpty?: boolean } = {},
): BlockActionResult {
  if (
    !Number.isSafeInteger(input.rows) ||
    !Number.isSafeInteger(input.columns) ||
    input.rows < 1 ||
    input.columns < 1 ||
    input.rows > 200 ||
    input.columns > 50
  ) {
    return { ok: false, reason: "invalid_arguments" };
  }
  const mint = createDocV2NodeMint(state);
  const tableId = mint();
  const columns: DocV2Column[] = Array.from({ length: input.columns }, (_, index) => ({
    key: `col_${index + 1}`,
    label: `Columna ${index + 1}`,
    type: "text",
    formula: null,
  }));
  const headerCells = columns.map((column) => ({
    type: "tableHeader" as const,
    attrs: { nodeId: mint() },
    content: [
      {
        type: "paragraph" as const,
        attrs: { nodeId: mint() },
        content: [{ type: "text" as const, text: column.label }],
      },
    ],
  }));
  const bodyRows = Array.from({ length: input.rows - 1 }, () =>
    newRow({ type: "table", attrs: { nodeId: tableId, columns }, content: [] }, mint),
  );
  const table: DocV2TableNode = {
    type: "table",
    attrs: { nodeId: tableId, columns },
    content: [{ type: "tableRow", attrs: { nodeId: mint() }, content: headerCells }, ...bodyRows],
  };
  const blocks = clone(state.doc.content) as unknown[];
  let insertAt = blocks.length;
  let replace = false;
  if (afterNodeId !== null) {
    const index = blocks.findIndex((block) => nodeIdOf(block) === afterNodeId);
    if (index !== -1) {
      const target = loose(blocks[index]);
      const empty =
        target.type === "paragraph" &&
        blockText(target) === "" &&
        (!Array.isArray(target.content) || target.content.length === 0);
      if (options.replaceEmpty === true && empty) {
        insertAt = index;
        replace = true;
      } else insertAt = index + 1;
    }
  }
  if (replace) blocks.splice(insertAt, 1, table);
  else blocks.splice(insertAt, 0, table);
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content: blocks },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value, newNodeId: tableId };
}
