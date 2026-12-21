import {
  validateDocV2State,
  type DocV2Column,
  type DocV2ColumnAggregate,
  type DocV2ColumnType,
  type DocV2State,
  type DocV2TableCellNode,
  type DocV2TableHeaderNode,
  type DocV2TableNode,
  type DocV2TableRowNode,
} from "@artiflow/domain/doc-v2";
import { parseDocV2Tsv } from "@artiflow/domain/doc-v2-table-data";
import { buildDocV2TableGrid, docV2TableGridCellAt } from "@artiflow/domain/doc-v2-table-grid";
import { createDocV2NodeMint, type BlockActionResult } from "./doc-v2-actions.ts";

type LooseNode = {
  type?: string;
  attrs?: { nodeId?: string };
  content?: unknown[];
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const findTableNode = (node: unknown, tableId: string): DocV2TableNode | null => {
  if (typeof node !== "object" || node === null) return null;
  const entry = node as LooseNode;
  if (entry.type === "table" && entry.attrs?.nodeId === tableId) return node as DocV2TableNode;
  if (!Array.isArray(entry.content)) return null;
  for (const child of entry.content) {
    const found = findTableNode(child, tableId);
    if (found !== null) return found;
  }
  return null;
};

export function findDocV2Table(state: DocV2State, tableId: string): DocV2TableNode | null {
  return findTableNode(state.doc, tableId);
}

export function locateDocV2TableCell(
  state: DocV2State,
  cellId: string,
): {
  table: DocV2TableNode;
  grid: ReturnType<typeof buildDocV2TableGrid>;
  entry: ReturnType<typeof buildDocV2TableGrid>["cells"][number];
} | null {
  const visit = (node: unknown): DocV2TableNode | null => {
    if (typeof node !== "object" || node === null) return null;
    const entry = node as LooseNode;
    if (entry.type === "table") {
      const table = node as DocV2TableNode;
      const grid = buildDocV2TableGrid(table);
      if (grid.cells.some((cell) => cell.nodeId === cellId)) return table;
    }
    if (!Array.isArray(entry.content)) return null;
    for (const child of entry.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  const table = visit(state.doc);
  if (table === null) return null;
  const grid = buildDocV2TableGrid(table);
  const entry = grid.cells.find((cell) => cell.nodeId === cellId);
  if (entry === undefined) return null;
  return { table, grid, entry };
}

export function tableColumnIndexForCell(state: DocV2State, cellId: string): number | null {
  const located = locateDocV2TableCell(state, cellId);
  return located === null ? null : located.entry.columnIndex;
}

const validateState = (state: DocV2State): BlockActionResult => {
  const validated = validateDocV2State(state);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
};

const setCellText = (cell: DocV2TableCellNode | DocV2TableHeaderNode, text: string, mint: () => string): void => {
  const first = cell.content[0] as { attrs?: { nodeId?: string } } | undefined;
  const paragraphId =
    typeof first?.attrs?.nodeId === "string" && first.attrs.nodeId !== "" ? first.attrs.nodeId : mint();
  cell.content = [
    {
      type: "paragraph",
      attrs: { nodeId: paragraphId },
      content: text === "" ? [] : [{ type: "text", text }],
    },
  ] as DocV2TableCellNode["content"];
};

export type TableColumnPatch = {
  readonly label?: string;
  readonly type?: DocV2ColumnType;
  readonly formula?: string | null;
  readonly aggregate?: DocV2ColumnAggregate | null;
  readonly alignment?: "left" | "center" | "right" | null;
};

export function applyTableColumnUpdate(
  state: DocV2State,
  tableId: string,
  columnIndex: number,
  patch: TableColumnPatch,
): BlockActionResult {
  const next = clone(state) as DocV2State;
  const table = findTableNode(next.doc, tableId);
  if (table === null) return { ok: false, reason: "selection_missing" };
  const current = table.attrs.columns[columnIndex];
  if (current === undefined) return { ok: false, reason: "position_out_of_bounds" };
  const type = patch.type ?? current.type;
  let formula: string | null;
  if (type === "formula") {
    formula = patch.formula !== undefined ? patch.formula : (current.formula ?? "");
  } else {
    formula = null;
  }
  const label = patch.label !== undefined ? patch.label : current.label;
  let aggregate: DocV2ColumnAggregate | undefined = current.aggregate;
  if (patch.aggregate !== undefined) {
    aggregate = patch.aggregate === null || patch.aggregate === "none" ? undefined : patch.aggregate;
  }
  let alignment = current.alignment;
  if (patch.alignment !== undefined) {
    alignment = patch.alignment === null ? undefined : patch.alignment;
  }
  const updated: DocV2Column = {
    key: current.key,
    label,
    type,
    formula,
    ...(alignment === undefined ? {} : { alignment }),
    ...(current.width === undefined ? {} : { width: current.width }),
    ...(aggregate === undefined ? {} : { aggregate }),
  };
  const columns = table.attrs.columns.slice();
  columns[columnIndex] = updated;
  table.attrs.columns = columns;
  return validateState(next);
}

export function applyTableCellText(
  state: DocV2State,
  tableId: string,
  cellId: string,
  text: string,
): BlockActionResult {
  const next = clone(state) as DocV2State;
  const table = findTableNode(next.doc, tableId);
  if (table === null) return { ok: false, reason: "selection_missing" };
  const grid = buildDocV2TableGrid(table);
  const entry = grid.cells.find((cell) => cell.nodeId === cellId);
  if (entry === undefined) return { ok: false, reason: "selection_missing" };
  if (!entry.cell.content) return { ok: false, reason: "invalid_content" };
  const mint = createDocV2NodeMint(next);
  setCellText(entry.cell, text, mint);
  return validateState(next);
}

export type TablePasteResult =
  | {
      readonly ok: true;
      readonly value: DocV2State;
      readonly wrote: number;
      readonly addedRows: number;
      readonly addedColumns: number;
      readonly skippedFormula: number;
    }
  | { readonly ok: false; readonly reason: string };

const uniqueColumnKey = (columns: readonly DocV2Column[]): string => {
  const used = new Set(columns.map((column) => column.key));
  for (let index = 0; index < 10_000; index += 1) {
    const candidate = `col_${index + 1}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error("table column key space exhausted");
};

const MAX_TABLE_ROWS = 500;
const MAX_TABLE_COLUMNS = 32;

export function applyTablePaste(
  state: DocV2State,
  tableId: string,
  cellId: string,
  clipboardText: string,
): TablePasteResult {
  const matrix = parseDocV2Tsv(clipboardText);
  if (matrix.length === 0) return { ok: false, reason: "empty_clipboard" };
  const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) return { ok: false, reason: "empty_clipboard" };
  const next = clone(state) as DocV2State;
  const table = findTableNode(next.doc, tableId);
  if (table === null) return { ok: false, reason: "selection_missing" };
  const initialGrid = buildDocV2TableGrid(table);
  const anchor = initialGrid.cells.find((cell) => cell.nodeId === cellId);
  if (anchor === undefined) return { ok: false, reason: "selection_missing" };
  const anchorRow = anchor.rowIndex;
  const anchorColumn = anchor.columnIndex;
  const neededRows = anchorRow + matrix.length;
  const neededColumns = anchorColumn + width;
  if (neededRows > MAX_TABLE_ROWS || neededColumns > MAX_TABLE_COLUMNS) {
    return { ok: false, reason: "limit_exceeded" };
  }
  const expands = neededRows > table.content.length || neededColumns > table.attrs.columns.length;
  const hasSpans = initialGrid.cells.some((cell) => cell.rowSpan > 1 || cell.colSpan > 1);
  if (expands && hasSpans) return { ok: false, reason: "merged_cells" };
  const mint = createDocV2NodeMint(next);
  const addedRows = Math.max(0, neededRows - table.content.length);
  const addedColumns = Math.max(0, neededColumns - table.attrs.columns.length);
  const originalColumnCount = table.attrs.columns.length;
  const emptyParagraph = () => ({ type: "paragraph" as const, attrs: { nodeId: mint() }, content: [] });
  const newCell = (kind: "tableHeader" | "tableCell"): DocV2TableCellNode | DocV2TableHeaderNode =>
    ({ type: kind, attrs: { nodeId: mint() }, content: [emptyParagraph()] }) as
      DocV2TableCellNode | DocV2TableHeaderNode;
  const columns = table.attrs.columns.slice();
  const addedColumnDefs: DocV2Column[] = [];
  for (let index = 0; index < addedColumns; index += 1) {
    const key = uniqueColumnKey(columns);
    const column: DocV2Column = { key, label: key, type: "text", formula: null };
    columns.push(column);
    addedColumnDefs.push(column);
  }
  table.attrs.columns = columns;
  while (table.content.length < neededRows) {
    const row: DocV2TableRowNode = {
      type: "tableRow",
      attrs: { nodeId: mint() },
      content: Array.from({ length: originalColumnCount }, () => newCell("tableCell")),
    };
    table.content.push(row);
  }
  if (addedColumnDefs.length > 0) {
    for (const [rowIndex, row] of table.content.entries()) {
      for (const column of addedColumnDefs) {
        if (rowIndex === 0) {
          const header = newCell("tableHeader") as DocV2TableHeaderNode;
          setCellText(header, column.label, mint);
          row.content.push(header);
        } else {
          row.content.push(newCell("tableCell"));
        }
      }
    }
  }
  const grid = buildDocV2TableGrid(table);
  let wrote = 0;
  let skippedFormula = 0;
  for (let rowOffset = 0; rowOffset < matrix.length; rowOffset += 1) {
    const values = matrix[rowOffset] ?? [];
    for (let columnOffset = 0; columnOffset < width; columnOffset += 1) {
      const targetRow = anchorRow + rowOffset;
      const targetColumn = anchorColumn + columnOffset;
      const occupant = docV2TableGridCellAt(grid, targetRow, targetColumn);
      if (occupant === undefined) continue;
      if (occupant.rowIndex !== targetRow || occupant.columnIndex !== targetColumn) continue;
      const column = table.attrs.columns[targetColumn];
      if (column === undefined) continue;
      if (column.type === "formula") {
        skippedFormula += 1;
        continue;
      }
      const text = values[columnOffset] ?? "";
      setCellText(occupant.cell, text, mint);
      wrote += 1;
    }
  }
  const validated = validateDocV2State(next);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value, wrote, addedRows, addedColumns, skippedFormula };
}

export function tablePasteNotice(result: Extract<TablePasteResult, { ok: true }>): string {
  const parts = [`Pasted ${result.wrote} cell${result.wrote === 1 ? "" : "s"}`];
  if (result.addedRows > 0 || result.addedColumns > 0) {
    parts.push(
      `added ${result.addedRows} row${result.addedRows === 1 ? "" : "s"} and ${result.addedColumns} column${result.addedColumns === 1 ? "" : "s"}`,
    );
  }
  if (result.skippedFormula > 0)
    parts.push(`skipped ${result.skippedFormula} formula cell${result.skippedFormula === 1 ? "" : "s"}`);
  return `${parts.join("; ")}.`;
}
