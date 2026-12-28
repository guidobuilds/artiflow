import {
  DOC_COLUMN_AGGREGATES,
  DOC_COLUMN_TYPES,
  type DocColumn,
  type DocColumnAggregate,
  type DocColumnType,
  type DocTableNode,
} from "./doc.ts";
import { parseDocFormula, type DocFormulaAst } from "./doc-formula.ts";
import { buildDocTableGrid, docTableGridCellAt, type DocTableGrid } from "./doc-table-grid.ts";

export type DocTableFilterOperator =
  "contains" | "equals" | "not_equals" | "gt" | "gte" | "lt" | "lte" | "is_empty" | "is_not_empty";

export type DocTableFilter = {
  readonly columnKey: string;
  readonly operator: DocTableFilterOperator;
  readonly value?: string;
};

export type DocTableSort = {
  readonly columnKey: string;
  readonly direction: "asc" | "desc";
};

export type DocTableDataErrorReason =
  | "invalid_number"
  | "invalid_checkbox"
  | "invalid_date"
  | "not_a_number"
  | "not_numeric_column"
  | "empty_reference"
  | "division_by_zero"
  | "invalid_result"
  | "unknown_column"
  | "formula_parse_error"
  | "formula_cycle"
  | "aggregation_requires_numeric";

export type DocTableDataError = {
  readonly reason: DocTableDataErrorReason;
  readonly message: string;
  readonly columnKey?: string;
};

export type DocTableDataValue = string | number | boolean | null;

export type DocTableDataCell = {
  readonly nodeId: string;
  readonly originNodeId: string;
  readonly columnKey: string;
  readonly columnIndex: number;
  readonly rowIndex: number;
  readonly rowSpan: number;
  readonly colSpan: number;
  readonly isOrigin: boolean;
  readonly columnType: DocColumnType;
  readonly rawText: string;
  readonly display: string;
  readonly value: DocTableDataValue;
  readonly error: DocTableDataError | null;
  readonly computed: boolean;
};

export type DocTableDataRow = {
  readonly nodeId: string;
  readonly rowIndex: number;
  readonly cells: readonly DocTableDataCell[];
};

export type DocTableDataColumn = {
  readonly key: string;
  readonly label: string;
  readonly type: DocColumnType;
  readonly formula: string | null;
  readonly aggregate: DocColumnAggregate;
  readonly alignment: "left" | "center" | "right" | null;
  readonly width: number | null;
};

export type DocTableAggregateResult = {
  readonly columnKey: string;
  readonly aggregate: DocColumnAggregate;
  readonly value: number | null;
  readonly display: string;
  readonly error: DocTableDataError | null;
};

export type DocTableDataErrorEntry = {
  readonly rowIndex: number;
  readonly columnKey: string;
  readonly nodeId: string;
  readonly error: DocTableDataError;
};

export type DocTableDataOptions = {
  readonly filters?: readonly DocTableFilter[];
  readonly sort?: DocTableSort | null;
};

export type DocTableData = {
  readonly columns: readonly DocTableDataColumn[];
  readonly rows: readonly DocTableDataRow[];
  readonly visibleRows: readonly DocTableDataRow[];
  readonly totals: readonly DocTableAggregateResult[];
  readonly subtotals: readonly DocTableAggregateResult[];
  readonly filterActive: boolean;
  readonly sort: DocTableSort | null;
  readonly errors: readonly DocTableDataErrorEntry[];
};

const ERROR_MESSAGES: Record<DocTableDataErrorReason, string> = {
  invalid_number: "The cell is not a valid number.",
  invalid_checkbox: "The cell is not true or false.",
  invalid_date: "The cell is not a valid ISO date.",
  not_a_number: "The referenced value is not a number.",
  not_numeric_column: "The formula references a column that is not numeric.",
  empty_reference: "The referenced cell is empty.",
  division_by_zero: "The formula divides by zero.",
  invalid_result: "The formula produced a value outside the supported range.",
  unknown_column: "The formula references a column that does not exist.",
  formula_parse_error: "The formula could not be parsed.",
  formula_cycle: "The formula depends on itself.",
  aggregation_requires_numeric: "This aggregation needs a numeric column.",
};

const makeError = (reason: DocTableDataErrorReason, columnKey?: string): DocTableDataError => ({
  reason,
  message: ERROR_MESSAGES[reason],
  ...(columnKey === undefined ? {} : { columnKey }),
});

type LooseNode = {
  type?: unknown;
  text?: unknown;
  content?: unknown;
};

const nodeText = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const entry = node as LooseNode;
  if (entry.type === "text") return typeof entry.text === "string" ? entry.text : "";
  if (entry.type === "hardBreak") return "\n";
  if (!Array.isArray(entry.content)) return "";
  return entry.content.map((child) => nodeText(child)).join("");
};

export function docCellText(cell: { content: readonly unknown[] }): string {
  return cell.content.map((block) => nodeText(block)).join("\n");
}

const NUMBER_PATTERN = /^[+-]?(?:\d+)(?:\.\d+)?$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRUE_TOKENS = new Set(["true", "1", "x", "yes", "on"]);
const FALSE_TOKENS = new Set(["false", "0", "no", "off"]);

export type DocCellParseResult =
  | { readonly ok: true; readonly value: string | number | boolean | null }
  | { readonly ok: false; readonly error: DocTableDataError };

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
};

export function parseDocCellValue(column: DocColumn, text: string): DocCellParseResult {
  const trimmed = text.trim();
  if (column.type === "formula") return { ok: true, value: null };
  if (column.type === "number") {
    if (trimmed === "") return { ok: true, value: null };
    if (!NUMBER_PATTERN.test(trimmed)) return { ok: false, error: makeError("invalid_number", column.key) };
    const value = Number(trimmed);
    if (!Number.isFinite(value)) return { ok: false, error: makeError("invalid_number", column.key) };
    return { ok: true, value };
  }
  if (column.type === "checkbox") {
    if (trimmed === "") return { ok: true, value: false };
    const token = trimmed.toLowerCase();
    if (TRUE_TOKENS.has(token)) return { ok: true, value: true };
    if (FALSE_TOKENS.has(token)) return { ok: true, value: false };
    return { ok: false, error: makeError("invalid_checkbox", column.key) };
  }
  if (column.type === "date") {
    if (trimmed === "") return { ok: true, value: null };
    const match = DATE_PATTERN.exec(trimmed);
    if (match === null) return { ok: false, error: makeError("invalid_date", column.key) };
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
      return { ok: false, error: makeError("invalid_date", column.key) };
    }
    return { ok: true, value: `${match[1]}-${match[2]}-${match[3]}` };
  }
  if (column.type === "select" || column.type === "text") return { ok: true, value: trimmed === "" ? null : trimmed };
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

const normalizeNumber = (value: number): number | null => {
  if (!Number.isFinite(value)) return null;
  const rounded = Number(value.toPrecision(15));
  if (!Number.isFinite(rounded)) return null;
  return Object.is(rounded, -0) ? 0 : rounded;
};

export const formatDocNumber = (value: number): string => {
  const normalized = normalizeNumber(value);
  if (normalized === null) return "#ERROR";
  return String(normalized);
};

const formatFormulaDisplay = (value: number | null): string => (value === null ? "" : formatDocNumber(value));

type FormulaResult =
  { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly error: DocTableDataError };

const numericColumnTypes = new Set<DocColumnType>(["number", "formula"]);

type AggregateOutcome = { readonly value: number | null; readonly error: DocTableDataError | null };

type EvaluationContext = {
  readonly table: DocTableNode;
  readonly grid: DocTableGrid;
  readonly columns: readonly DocColumn[];
  readonly columnByKey: ReadonlyMap<string, { column: DocColumn; index: number }>;
  readonly bodyRowCount: number;
  readonly columnCount: number;
  readonly parsedFormulas: ReadonlyMap<string, { ast: DocFormulaAst | null; error: DocTableDataError | null }>;
  readonly rowCellCache: Map<string, FormulaResult>;
  readonly visiting: Set<string>;
  readonly aggregateCache: Map<string, AggregateOutcome>;
};

const makeEvaluationContext = (
  table: DocTableNode,
  parsedFormulas: ReadonlyMap<string, { ast: DocFormulaAst | null; error: DocTableDataError | null }>,
): EvaluationContext => {
  const columns = table.attrs.columns;
  const columnByKey = new Map<string, { column: DocColumn; index: number }>();
  columns.forEach((column, index) => columnByKey.set(column.key, { column, index }));
  return {
    table,
    grid: buildDocTableGrid(table),
    columns,
    columnByKey,
    bodyRowCount: Math.max(0, table.content.length - 1),
    columnCount: columns.length,
    parsedFormulas,
    rowCellCache: new Map(),
    visiting: new Set(),
    aggregateCache: new Map(),
  };
};

type CellLookup = {
  readonly entry: {
    readonly nodeId: string;
    readonly isOrigin: boolean;
    readonly rawText: string;
  } | null;
};

const lookupBaseCell = (context: EvaluationContext, rowIndex: number, columnIndex: number): CellLookup => {
  const tableRowIndex = rowIndex + 1;
  if (tableRowIndex < 1 || tableRowIndex >= context.table.content.length) return { entry: null };
  const origin = docTableGridCellAt(context.grid, tableRowIndex, columnIndex);
  if (origin === undefined) return { entry: null };
  const isOrigin = origin.rowIndex === tableRowIndex && origin.columnIndex === columnIndex;
  return {
    entry: {
      nodeId: origin.nodeId,
      isOrigin,
      rawText: isOrigin ? docCellText(origin.cell) : "",
    },
  };
};

const parseNumberCell = (
  rawText: string,
): { readonly value: number | null; readonly error: DocTableDataError | null } => {
  const trimmed = rawText.trim();
  if (trimmed === "") return { value: null, error: null };
  if (!NUMBER_PATTERN.test(trimmed)) return { value: null, error: makeError("invalid_number") };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { value: null, error: makeError("invalid_number") };
  return { value: normalizeNumber(value), error: null };
};

const evaluateNumericCell = (
  context: EvaluationContext,
  rowIndex: number,
  column: DocColumn,
  columnIndex: number,
): { readonly value: number | null; readonly error: DocTableDataError | null } => {
  if (rowIndex < 0 || rowIndex >= context.bodyRowCount) return { value: null, error: null };
  if (column.type === "formula") {
    const result = evaluateFormulaCell(context, rowIndex, column);
    return result.ok ? { value: result.value, error: null } : { value: null, error: result.error };
  }
  const cell = lookupBaseCell(context, rowIndex, columnIndex).entry;
  if (cell === null || !cell.isOrigin) return { value: null, error: null };
  const parsed = parseNumberCell(cell.rawText);
  if (parsed.error !== null) return { value: null, error: { ...parsed.error, columnKey: column.key } };
  return parsed;
};

type AggregateMode = "sum" | "count" | "avg" | "min" | "max";

const aggregateColumn = (
  context: EvaluationContext,
  columnKey: string,
  mode: AggregateMode,
  rows: readonly number[],
): AggregateOutcome => {
  const found = context.columnByKey.get(columnKey);
  if (found === undefined) return { value: null, error: makeError("unknown_column", columnKey) };
  const { column, index } = found;
  if (!numericColumnTypes.has(column.type)) {
    if (mode !== "count") return { value: null, error: makeError("aggregation_requires_numeric", columnKey) };
    let count = 0;
    for (const rowIndex of rows) {
      const cell = lookupBaseCell(context, rowIndex, index).entry;
      if (cell === null || !cell.isOrigin) continue;
      const parsed = parseDocCellValue(column, cell.rawText);
      if (!parsed.ok) return { value: null, error: { ...parsed.error, columnKey: column.key } };
      if (parsed.value !== null) count += 1;
    }
    return { value: count, error: null };
  }
  const values: number[] = [];
  for (const rowIndex of rows) {
    const result = evaluateNumericCell(context, rowIndex, column, index);
    if (result.error !== null) return { value: null, error: result.error };
    if (result.value !== null) values.push(result.value);
  }
  if (mode === "count") return { value: values.length, error: null };
  if (mode === "sum") {
    let sum = 0;
    for (const value of values) sum += value;
    const normalized = normalizeNumber(sum);
    return normalized === null
      ? { value: null, error: makeError("invalid_result", columnKey) }
      : { value: normalized, error: null };
  }
  if (values.length === 0) return { value: null, error: null };
  if (mode === "avg") {
    let sum = 0;
    for (const value of values) sum += value;
    const normalized = normalizeNumber(sum / values.length);
    return normalized === null
      ? { value: null, error: makeError("invalid_result", columnKey) }
      : { value: normalized, error: null };
  }
  if (mode === "min") return { value: Math.min(...values), error: null };
  return { value: Math.max(...values), error: null };
};

const evalAst = (context: EvaluationContext, ast: DocFormulaAst, rowIndex: number): FormulaResult => {
  switch (ast.kind) {
    case "number":
      return { ok: true, value: ast.value };
    case "reference": {
      const found = context.columnByKey.get(ast.column);
      if (found === undefined) return { ok: false, error: makeError("unknown_column", ast.column) };
      const { column, index } = found;
      if (!numericColumnTypes.has(column.type)) {
        return { ok: false, error: makeError("not_numeric_column", ast.column) };
      }
      const result = evaluateNumericCell(context, rowIndex, column, index);
      if (result.error !== null) return { ok: false, error: result.error };
      return { ok: true, value: result.value };
    }
    case "unary": {
      const operand = evalAst(context, ast.operand, rowIndex);
      if (!operand.ok) return operand;
      if (operand.value === null) return { ok: true, value: null };
      return { ok: true, value: ast.op === "-" ? (normalizeNumber(-operand.value) ?? 0) : operand.value };
    }
    case "binary": {
      const left = evalAst(context, ast.left, rowIndex);
      if (!left.ok) return left;
      const right = evalAst(context, ast.right, rowIndex);
      if (!right.ok) return right;
      if (left.value === null || right.value === null) return { ok: true, value: null };
      let raw: number;
      if (ast.op === "+") raw = left.value + right.value;
      else if (ast.op === "-") raw = left.value - right.value;
      else if (ast.op === "*") raw = left.value * right.value;
      else {
        if (right.value === 0) return { ok: false, error: makeError("division_by_zero") };
        raw = left.value / right.value;
      }
      const normalized = normalizeNumber(raw);
      if (normalized === null) return { ok: false, error: makeError("invalid_result") };
      return { ok: true, value: normalized };
    }
    case "call": {
      if (ast.name === "ROUND" || ast.name === "ABS") {
        const args: FormulaResult[] = [];
        for (const argument of ast.args) {
          const result = evalAst(context, argument, rowIndex);
          if (!result.ok) return result;
          args.push(result);
        }
        const first = args[0] as { ok: true; value: number | null };
        if (first.value === null) return { ok: true, value: null };
        if (ast.name === "ABS") {
          const rounded = normalizeNumber(Math.abs(first.value));
          return rounded === null ? { ok: false, error: makeError("invalid_result") } : { ok: true, value: rounded };
        }
        const digitsArg = args[1];
        const digits =
          digitsArg !== undefined && digitsArg.ok && typeof digitsArg.value === "number" ? digitsArg.value : 0;
        const factor = 10 ** digits;
        const scaled = Math.abs(first.value) * factor;
        const roundedValue = (Math.round(scaled + Number.EPSILON) / factor) * Math.sign(first.value);
        const normalized = normalizeNumber(roundedValue);
        return normalized === null
          ? { ok: false, error: makeError("invalid_result") }
          : { ok: true, value: normalized };
      }
      const reference = ast.args[0];
      if (reference === undefined || reference.kind !== "reference") {
        return { ok: true, value: null };
      }
      const rows = Array.from({ length: context.bodyRowCount }, (_, index) => index);
      const mode = ast.name.toLowerCase() as AggregateMode;
      const cacheKey = `${mode}:${reference.column}`;
      const cached = context.aggregateCache.get(cacheKey);
      const outcome = cached ?? aggregateColumn(context, reference.column, mode, rows);
      if (cached === undefined) context.aggregateCache.set(cacheKey, outcome);
      if (outcome.error !== null) return { ok: false, error: outcome.error };
      return { ok: true, value: outcome.value };
    }
  }
};

function evaluateFormulaCell(context: EvaluationContext, rowIndex: number, column: DocColumn): FormulaResult {
  const cacheKey = `${rowIndex}:${column.key}`;
  const cached = context.rowCellCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (context.visiting.has(cacheKey)) return { ok: false, error: makeError("formula_cycle", column.key) };
  const parsed = context.parsedFormulas.get(column.key);
  if (parsed === undefined || parsed.error !== null || parsed.ast === null) {
    const result: FormulaResult = {
      ok: false,
      error: parsed?.error ?? makeError("formula_parse_error", column.key),
    };
    context.rowCellCache.set(cacheKey, result);
    return result;
  }
  context.visiting.add(cacheKey);
  let result: FormulaResult;
  try {
    result = evalAst(context, parsed.ast, rowIndex);
  } finally {
    context.visiting.delete(cacheKey);
  }
  context.rowCellCache.set(cacheKey, result);
  return result;
}

const compareValues = (left: DocTableDataValue, right: DocTableDataValue): number => {
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
  const leftText = left === null ? "" : String(left);
  const rightText = right === null ? "" : String(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
};

const isBlank = (value: DocTableDataValue): boolean => value === null || value === "";

const parseFilterNumber = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "" || !NUMBER_PATTERN.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
};

const matchesFilter = (cell: DocTableDataCell | undefined, filter: DocTableFilter): boolean => {
  if (cell === undefined) return false;
  const { operator } = filter;
  const raw = filter.value ?? "";
  if (operator === "is_empty") return isBlank(cell.value) || cell.display.trim() === "";
  if (operator === "is_not_empty") return !(isBlank(cell.value) || cell.display.trim() === "");
  if (cell.error !== null) return false;
  const left = cell.value;
  if (operator === "contains") {
    const needle = raw.toLowerCase();
    const haystack = left === null ? "" : String(left).toLowerCase();
    return haystack.includes(needle);
  }
  if (operator === "equals" || operator === "not_equals") {
    let equal: boolean;
    if (typeof left === "number") {
      const parsed = parseFilterNumber(raw);
      equal = parsed !== null && left === parsed;
    } else if (typeof left === "boolean") {
      const token = raw.trim().toLowerCase();
      equal = TRUE_TOKENS.has(token) ? left === true : FALSE_TOKENS.has(token) ? left === false : false;
    } else {
      equal = (left === null ? "" : left).toLowerCase() === raw.trim().toLowerCase();
    }
    return operator === "equals" ? equal : !equal;
  }
  if (isBlank(left)) return false;
  if (operator === "gt" || operator === "gte" || operator === "lt" || operator === "lte") {
    let order: number;
    if (typeof left === "number") {
      const parsed = parseFilterNumber(raw);
      if (parsed === null) return false;
      order = left - parsed;
    } else {
      const leftText = String(left);
      const rightText = raw.trim();
      order = leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
    }
    if (operator === "gt") return order > 0;
    if (operator === "gte") return order >= 0;
    if (operator === "lt") return order < 0;
    return order <= 0;
  }
  return true;
};

export function computeDocTableData(table: DocTableNode, options: DocTableDataOptions = {}): DocTableData {
  const columns: DocTableDataColumn[] = table.attrs.columns.map((column) => ({
    key: column.key,
    label: column.label,
    type: column.type,
    formula: column.formula,
    aggregate: column.aggregate ?? "none",
    alignment: column.alignment ?? null,
    width: column.width ?? null,
  }));
  const parsedFormulas = new Map<string, { ast: DocFormulaAst | null; error: DocTableDataError | null }>();
  for (const column of table.attrs.columns) {
    if (column.type !== "formula") continue;
    if (column.formula === null) {
      parsedFormulas.set(column.key, { ast: null, error: makeError("formula_parse_error", column.key) });
      continue;
    }
    const parsed = parseDocFormula(column.formula);
    if (!parsed.ok) {
      parsedFormulas.set(column.key, { ast: null, error: makeError("formula_parse_error", column.key) });
      continue;
    }
    parsedFormulas.set(column.key, { ast: parsed.value, error: null });
  }
  const context = makeEvaluationContext(table, parsedFormulas);
  const grid = buildDocTableGrid(table);
  const columnsByIndex = table.attrs.columns;
  const rows: DocTableDataRow[] = [];
  const errors: DocTableDataErrorEntry[] = [];
  let rowOffset = 0;
  for (let tableRowIndex = 1; tableRowIndex < table.content.length; tableRowIndex += 1) {
    const tableRow = table.content[tableRowIndex];
    if (tableRow === undefined) continue;
    const cells: DocTableDataCell[] = [];
    for (let columnIndex = 0; columnIndex < columnsByIndex.length; columnIndex += 1) {
      const column = columnsByIndex[columnIndex] as DocColumn;
      const occupant = docTableGridCellAt(grid, tableRowIndex, columnIndex);
      if (occupant === undefined) continue;
      const isOrigin = occupant.rowIndex === tableRowIndex && occupant.columnIndex === columnIndex;
      const rawText = isOrigin ? docCellText(occupant.cell) : "";
      let value: DocTableDataValue = null;
      let error: DocTableDataError | null = null;
      let display = rawText;
      let computed = false;
      if (column.type === "formula") {
        computed = isOrigin;
        if (isOrigin) {
          const result = evaluateFormulaCell(context, rowOffset, column);
          if (result.ok) {
            value = result.value;
            display = formatFormulaDisplay(result.value);
          } else {
            error = result.error;
            display = "#ERROR";
          }
        } else {
          display = "";
        }
      } else if (isOrigin) {
        const parsed = parseDocCellValue(column, rawText);
        if (parsed.ok) value = parsed.value;
        else error = parsed.error;
      }
      const dataCell: DocTableDataCell = {
        nodeId: occupant.nodeId,
        originNodeId: occupant.nodeId,
        columnKey: column.key,
        columnIndex,
        rowIndex: tableRowIndex,
        rowSpan: occupant.rowSpan,
        colSpan: occupant.colSpan,
        isOrigin,
        columnType: column.type,
        rawText,
        display,
        value,
        error,
        computed,
      };
      cells.push(dataCell);
      if (error !== null && isOrigin) {
        errors.push({ rowIndex: tableRowIndex, columnKey: column.key, nodeId: occupant.nodeId, error });
      }
    }
    rows.push({ nodeId: tableRow.attrs.nodeId, rowIndex: tableRowIndex, cells });
    rowOffset += 1;
  }

  const filters = options.filters ?? [];
  const filterActive = filters.length > 0;
  const sort = options.sort ?? null;
  const columnIndexByKey = new Map(columns.map((column, index) => [column.key, index]));
  const filterValueAt = (row: DocTableDataRow, columnKey: string): DocTableDataCell | undefined => {
    const index = columnIndexByKey.get(columnKey);
    if (index === undefined) return undefined;
    return row.cells.find((cell) => cell.columnIndex === index && cell.isOrigin);
  };
  let visibleRows = rows.slice();
  if (filterActive) {
    visibleRows = visibleRows.filter((row) =>
      filters.every((filter) => matchesFilter(filterValueAt(row, filter.columnKey), filter)),
    );
  }
  if (sort !== null) {
    const columnIndex = columnIndexByKey.get(sort.columnKey);
    if (columnIndex !== undefined) {
      const direction = sort.direction === "desc" ? -1 : 1;
      visibleRows = visibleRows
        .map((row, index) => ({ row, index }))
        .sort((left, right) => {
          const leftCell = left.row.cells.find((cell) => cell.columnIndex === columnIndex && cell.isOrigin);
          const rightCell = right.row.cells.find((cell) => cell.columnIndex === columnIndex && cell.isOrigin);
          const leftBlank = leftCell === undefined || leftCell.error !== null || isBlank(leftCell.value);
          const rightBlank = rightCell === undefined || rightCell.error !== null || isBlank(rightCell.value);
          if (leftBlank !== rightBlank) return leftBlank ? 1 : -1;
          if (leftBlank || rightBlank || leftCell === undefined || rightCell === undefined) {
            return left.index - right.index;
          }
          const comparison = compareValues(leftCell.value, rightCell.value);
          return comparison !== 0 ? comparison * direction : left.index - right.index;
        })
        .map((entry) => entry.row);
    }
  }

  const allRowOffsets = rows.map((_, index) => index);
  const visibleRowIndexSet = new Set(visibleRows.map((row) => row.rowIndex));
  const visibleRowOffsets = rows.filter((row) => visibleRowIndexSet.has(row.rowIndex)).map((row) => row.rowIndex - 1);
  const aggregateFor = (rowOffsets: readonly number[]): DocTableAggregateResult[] =>
    columns.map((column) => {
      if (column.aggregate === "none") {
        return { columnKey: column.key, aggregate: "none", value: null, display: "", error: null };
      }
      const outcome = aggregateColumn(context, column.key, column.aggregate as AggregateMode, rowOffsets);
      const display =
        outcome.error !== null
          ? "#ERROR"
          : outcome.value === null
            ? "—"
            : column.aggregate === "count"
              ? String(outcome.value)
              : formatDocNumber(outcome.value);
      return {
        columnKey: column.key,
        aggregate: column.aggregate,
        value: outcome.value,
        display,
        error: outcome.error,
      };
    });
  const totals = aggregateFor(allRowOffsets);
  const subtotals = aggregateFor(visibleRowOffsets);
  return {
    columns,
    rows,
    visibleRows,
    totals,
    subtotals,
    filterActive,
    sort,
    errors,
  };
}

export function parseDocTsv(source: string): string[][] {
  if (source === "") return [];
  const text = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let index = 0;
  let inQuotes = false;
  let fieldQuoted = false;
  let rowHasContent = false;
  const pushField = (): void => {
    row.push(field);
    field = "";
    fieldQuoted = false;
  };
  const pushRow = (): void => {
    pushField();
    if (row.length === 1 && row[0] === "" && !rowHasContent) return;
    rows.push(row);
    row = [];
    rowHasContent = false;
  };
  while (index < text.length) {
    const char = text[index] as string;
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      rowHasContent = true;
      index += 1;
      continue;
    }
    if (char === '"' && field === "" && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
      rowHasContent = true;
      index += 1;
      continue;
    }
    if (char === "\t") {
      pushField();
      rowHasContent = true;
      index += 1;
      continue;
    }
    if (char === "\n") {
      pushRow();
      index += 1;
      continue;
    }
    field += char;
    if (char !== " " && char !== "\t") rowHasContent = true;
    index += 1;
  }
  if (inQuotes) return [];
  if (field !== "" || row.length > 0 || rowHasContent || text.endsWith("\t")) {
    pushField();
    if (!(row.length === 1 && row[0] === "" && !rowHasContent)) rows.push(row);
  }
  return rows;
}

export const DOC_TABLE_DATA_COLUMN_TYPES = DOC_COLUMN_TYPES;
export const DOC_TABLE_DATA_COLUMN_AGGREGATES = DOC_COLUMN_AGGREGATES;
