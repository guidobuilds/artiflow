import {
  validateDocState,
  type DocColumn,
  type DocColumnAggregate,
  type DocColumnType,
  type DocState,
  type DocTableCellNode,
  type DocTableHeaderNode,
  type DocTableNode,
  type DocTableRowNode,
} from "@artiflow/domain/doc";
import { parseDocTsv } from "@artiflow/domain/doc-table-data";
import { buildDocTableGrid, docTableGridCellAt } from "@artiflow/domain/doc-table-grid";
import { createDocNodeMint, type BlockActionResult } from "./doc-actions.ts";

type LooseNode = {
  type?: string;
  attrs?: { nodeId?: string };
  content?: unknown[];
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const findTableNode = (node: unknown, tableId: string): DocTableNode | null => {
  if (typeof node !== "object" || node === null) return null;
  const entry = node as LooseNode;
  if (entry.type === "table" && entry.attrs?.nodeId === tableId) return node as DocTableNode;
  if (!Array.isArray(entry.content)) return null;
  for (const child of entry.content) {
    const found = findTableNode(child, tableId);
    if (found !== null) return found;
  }
  return null;
};

export function findDocTable(state: DocState, tableId: string): DocTableNode | null {
  return findTableNode(state.doc, tableId);
}

export function locateDocTableCell(
  state: DocState,
  cellId: string,
): {
  table: DocTableNode;
  grid: ReturnType<typeof buildDocTableGrid>;
  entry: ReturnType<typeof buildDocTableGrid>["cells"][number];
} | null {
  const visit = (node: unknown): DocTableNode | null => {
    if (typeof node !== "object" || node === null) return null;
    const entry = node as LooseNode;
    if (entry.type === "table") {
      const table = node as DocTableNode;
      const grid = buildDocTableGrid(table);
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
  const grid = buildDocTableGrid(table);
  const entry = grid.cells.find((cell) => cell.nodeId === cellId);
  if (entry === undefined) return null;
  return { table, grid, entry };
}

export function tableColumnIndexForCell(state: DocState, cellId: string): number | null {
  const located = locateDocTableCell(state, cellId);
  return located === null ? null : located.entry.columnIndex;
}

const validateState = (state: DocState): BlockActionResult => {
  const validated = validateDocState(state);
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
};

const setCellText = (cell: DocTableCellNode | DocTableHeaderNode, text: string, mint: () => string): void => {
  const first = cell.content[0] as { attrs?: { nodeId?: string } } | undefined;
  const paragraphId =
    typeof first?.attrs?.nodeId === "string" && first.attrs.nodeId !== "" ? first.attrs.nodeId : mint();
  cell.content = [
    {
      type: "paragraph",
      attrs: { nodeId: paragraphId },
      content: text === "" ? [] : [{ type: "text", text }],
    },
  ] as DocTableCellNode["content"];
};

export type TableColumnPatch = {
  readonly label?: string;
  readonly type?: DocColumnType;
  readonly formula?: string | null;
  readonly aggregate?: DocColumnAggregate | null;
  readonly alignment?: "left" | "center" | "right" | null;
};

export function applyTableColumnUpdate(
  state: DocState,
  tableId: string,
  columnIndex: number,
  patch: TableColumnPatch,
): BlockActionResult {
  const next = clone(state) as DocState;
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
  let aggregate: DocColumnAggregate | undefined = current.aggregate;
  if (patch.aggregate !== undefined) {
    aggregate = patch.aggregate === null || patch.aggregate === "none" ? undefined : patch.aggregate;
  }
  let alignment = current.alignment;
  if (patch.alignment !== undefined) {
    alignment = patch.alignment === null ? undefined : patch.alignment;
  }
  const updated: DocColumn = {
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
  state: DocState,
  tableId: string,
  cellId: string,
  text: string,
): BlockActionResult {
  const next = clone(state) as DocState;
  const table = findTableNode(next.doc, tableId);
  if (table === null) return { ok: false, reason: "selection_missing" };
  const grid = buildDocTableGrid(table);
  const entry = grid.cells.find((cell) => cell.nodeId === cellId);
  if (entry === undefined) return { ok: false, reason: "selection_missing" };
  if (!entry.cell.content) return { ok: false, reason: "invalid_content" };
  const mint = createDocNodeMint(next);
  setCellText(entry.cell, text, mint);
  return validateState(next);
}

export type TablePasteResult =
  | {
      readonly ok: true;
      readonly value: DocState;
      readonly wrote: number;
      readonly addedRows: number;
      readonly addedColumns: number;
      readonly skippedFormula: number;
    }
  | { readonly ok: false; readonly reason: string };

const uniqueColumnKey = (columns: readonly DocColumn[]): string => {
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
  state: DocState,
  tableId: string,
  cellId: string,
  clipboardText: string,
): TablePasteResult {
  const matrix = parseDocTsv(clipboardText);
  if (matrix.length === 0) return { ok: false, reason: "empty_clipboard" };
  const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) return { ok: false, reason: "empty_clipboard" };
  const next = clone(state) as DocState;
  const table = findTableNode(next.doc, tableId);
  if (table === null) return { ok: false, reason: "selection_missing" };
  const initialGrid = buildDocTableGrid(table);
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
  const mint = createDocNodeMint(next);
  const addedRows = Math.max(0, neededRows - table.content.length);
  const addedColumns = Math.max(0, neededColumns - table.attrs.columns.length);
  const originalColumnCount = table.attrs.columns.length;
  const emptyParagraph = () => ({ type: "paragraph" as const, attrs: { nodeId: mint() }, content: [] });
  const newCell = (kind: "tableHeader" | "tableCell"): DocTableCellNode | DocTableHeaderNode =>
    ({ type: kind, attrs: { nodeId: mint() }, content: [emptyParagraph()] }) as
      DocTableCellNode | DocTableHeaderNode;
  const columns = table.attrs.columns.slice();
  const addedColumnDefs: DocColumn[] = [];
  for (let index = 0; index < addedColumns; index += 1) {
    const key = uniqueColumnKey(columns);
    const column: DocColumn = { key, label: key, type: "text", formula: null };
    columns.push(column);
    addedColumnDefs.push(column);
  }
  table.attrs.columns = columns;
  while (table.content.length < neededRows) {
    const row: DocTableRowNode = {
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
          const header = newCell("tableHeader") as DocTableHeaderNode;
          setCellText(header, column.label, mint);
          row.content.push(header);
        } else {
          row.content.push(newCell("tableCell"));
        }
      }
    }
  }
  const grid = buildDocTableGrid(table);
  let wrote = 0;
  let skippedFormula = 0;
  for (let rowOffset = 0; rowOffset < matrix.length; rowOffset += 1) {
    const values = matrix[rowOffset] ?? [];
    for (let columnOffset = 0; columnOffset < width; columnOffset += 1) {
      const targetRow = anchorRow + rowOffset;
      const targetColumn = anchorColumn + columnOffset;
      const occupant = docTableGridCellAt(grid, targetRow, targetColumn);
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
  const validated = validateDocState(next);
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
