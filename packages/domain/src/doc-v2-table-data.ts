import {
  DOC_V2_COLUMN_AGGREGATES,
  DOC_V2_COLUMN_TYPES,
  type DocV2Column,
  type DocV2ColumnAggregate,
  type DocV2ColumnType,
  type DocV2TableNode,
} from "./doc-v2.ts";
import { parseDocV2Formula, type DocV2FormulaAst } from "./doc-v2-formula.ts";
import {
  buildDocV2TableGrid,
  docV2TableGridCellAt,
  type DocV2TableGrid,
} from "./doc-v2-table-grid.ts";

export type DocV2TableFilterOperator =
  | "contains"
  | "equals"
  | "not_equals"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_empty"
  | "is_not_empty";

export type DocV2TableFilter = {
  readonly columnKey: string;
  readonly operator: DocV2TableFilterOperator;
  readonly value?: string;
};

export type DocV2TableSort = {
  readonly columnKey: string;
  readonly direction: "asc" | "desc";
};

export type DocV2TableDataErrorReason =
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

export type DocV2TableDataError = {
  readonly reason: DocV2TableDataErrorReason;
  readonly message: string;
  readonly columnKey?: string;
};

export type DocV2TableDataValue = string | number | boolean | null;

export type DocV2TableDataCell = {
  readonly nodeId: string;
  readonly originNodeId: string;
  readonly columnKey: string;
  readonly columnIndex: number;
  readonly rowIndex: number;
  readonly rowSpan: number;
  readonly colSpan: number;
  readonly isOrigin: boolean;
  readonly columnType: DocV2ColumnType;
  readonly rawText: string;
  readonly display: string;
  readonly value: DocV2TableDataValue;
  readonly error: DocV2TableDataError | null;
  readonly computed: boolean;
};

export type DocV2TableDataRow = {
  readonly nodeId: string;
  readonly rowIndex: number;
  readonly cells: readonly DocV2TableDataCell[];
};

export type DocV2TableDataColumn = {
  readonly key: string;
  readonly label: string;
  readonly type: DocV2ColumnType;
  readonly formula: string | null;
  readonly aggregate: DocV2ColumnAggregate;
  readonly alignment: "left" | "center" | "right" | null;
  readonly width: number | null;
};

export type DocV2TableAggregateResult = {
  readonly columnKey: string;
  readonly aggregate: DocV2ColumnAggregate;
  readonly value: number | null;
  readonly display: string;
  readonly error: DocV2TableDataError | null;
};

export type DocV2TableDataErrorEntry = {
  readonly rowIndex: number;
  readonly columnKey: string;
  readonly nodeId: string;
  readonly error: DocV2TableDataError;
};

export type DocV2TableDataOptions = {
  readonly filters?: readonly DocV2TableFilter[];
  readonly sort?: DocV2TableSort | null;
};

export type DocV2TableData = {
  readonly columns: readonly DocV2TableDataColumn[];
  readonly rows: readonly DocV2TableDataRow[];
  readonly visibleRows: readonly DocV2TableDataRow[];
  readonly totals: readonly DocV2TableAggregateResult[];
  readonly subtotals: readonly DocV2TableAggregateResult[];
  readonly filterActive: boolean;
  readonly sort: DocV2TableSort | null;
  readonly errors: readonly DocV2TableDataErrorEntry[];
};

const ERROR_MESSAGES: Record<DocV2TableDataErrorReason, string> = {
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

const makeError = (reason: DocV2TableDataErrorReason, columnKey?: string): DocV2TableDataError => ({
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

export function docV2CellText(cell: { content: readonly unknown[] }): string {
  return cell.content.map((block) => nodeText(block)).join("\n");
}

const NUMBER_PATTERN = /^[+-]?(?:\d+)(?:\.\d+)?$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRUE_TOKENS = new Set(["true", "1", "x", "yes", "on"]);
const FALSE_TOKENS = new Set(["false", "0", "no", "off"]);

export type DocV2CellParseResult =
  | { readonly ok: true; readonly value: string | number | boolean | null }
  | { readonly ok: false; readonly error: DocV2TableDataError };

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
};

export function parseDocV2CellValue(column: DocV2Column, text: string): DocV2CellParseResult {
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

export const formatDocV2Number = (value: number): string => {
  const normalized = normalizeNumber(value);
  if (normalized === null) return "#ERROR";
  return String(normalized);
};

const formatFormulaDisplay = (value: number | null): string => (value === null ? "" : formatDocV2Number(value));

type FormulaResult = { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly error: DocV2TableDataError };

const numericColumnTypes = new Set<DocV2ColumnType>(["number", "formula"]);

type AggregateOutcome = { readonly value: number | null; readonly error: DocV2TableDataError | null };

type EvaluationContext = {
  readonly table: DocV2TableNode;
  readonly grid: DocV2TableGrid;
  readonly columns: readonly DocV2Column[];
  readonly columnByKey: ReadonlyMap<string, { column: DocV2Column; index: number }>;
  readonly bodyRowCount: number;
  readonly columnCount: number;
  readonly parsedFormulas: ReadonlyMap<string, { ast: DocV2FormulaAst | null; error: DocV2TableDataError | null }>;
  readonly rowCellCache: Map<string, FormulaResult>;
  readonly visiting: Set<string>;
  readonly aggregateCache: Map<string, AggregateOutcome>;
};

const makeEvaluationContext = (
  table: DocV2TableNode,
  parsedFormulas: ReadonlyMap<string, { ast: DocV2FormulaAst | null; error: DocV2TableDataError | null }>,
): EvaluationContext => {
  const columns = table.attrs.columns;
  const columnByKey = new Map<string, { column: DocV2Column; index: number }>();
  columns.forEach((column, index) => columnByKey.set(column.key, { column, index }));
  return {
    table,
    grid: buildDocV2TableGrid(table),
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
  readonly entry:
    | {
        readonly nodeId: string;
        readonly isOrigin: boolean;
        readonly rawText: string;
      }
    | null;
};

const lookupBaseCell = (context: EvaluationContext, rowIndex: number, columnIndex: number): CellLookup => {
  const tableRowIndex = rowIndex + 1;
  if (tableRowIndex < 1 || tableRowIndex >= context.table.content.length) return { entry: null };
  const origin = docV2TableGridCellAt(context.grid, tableRowIndex, columnIndex);
  if (origin === undefined) return { entry: null };
  const isOrigin = origin.rowIndex === tableRowIndex && origin.columnIndex === columnIndex;
  return {
    entry: {
      nodeId: origin.nodeId,
      isOrigin,
      rawText: isOrigin ? docV2CellText(origin.cell) : "",
    },
  };
};

const parseNumberCell = (
  rawText: string,
): { readonly value: number | null; readonly error: DocV2TableDataError | null } => {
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
  column: DocV2Column,
  columnIndex: number,
): { readonly value: number | null; readonly error: DocV2TableDataError | null } => {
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
      const parsed = parseDocV2CellValue(column, cell.rawText);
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

const evalAst = (context: EvaluationContext, ast: DocV2FormulaAst, rowIndex: number): FormulaResult => {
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
      return { ok: true, value: ast.op === "-" ? normalizeNumber(-operand.value) ?? 0 : operand.value };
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
        return normalized === null ? { ok: false, error: makeError("invalid_result") } : { ok: true, value: normalized };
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

function evaluateFormulaCell(context: EvaluationContext, rowIndex: number, column: DocV2Column): FormulaResult {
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

const compareValues = (left: DocV2TableDataValue, right: DocV2TableDataValue): number => {
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
  const leftText = left === null ? "" : String(left);
  const rightText = right === null ? "" : String(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
};

const isBlank = (value: DocV2TableDataValue): boolean => value === null || value === "";

const parseFilterNumber = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "" || !NUMBER_PATTERN.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
};

const matchesFilter = (cell: DocV2TableDataCell | undefined, filter: DocV2TableFilter): boolean => {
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

export function computeDocV2TableData(table: DocV2TableNode, options: DocV2TableDataOptions = {}): DocV2TableData {
  const columns: DocV2TableDataColumn[] = table.attrs.columns.map((column) => ({
    key: column.key,
    label: column.label,
    type: column.type,
    formula: column.formula,
    aggregate: column.aggregate ?? "none",
    alignment: column.alignment ?? null,
    width: column.width ?? null,
  }));
  const parsedFormulas = new Map<string, { ast: DocV2FormulaAst | null; error: DocV2TableDataError | null }>();
  for (const column of table.attrs.columns) {
    if (column.type !== "formula") continue;
    if (column.formula === null) {
      parsedFormulas.set(column.key, { ast: null, error: makeError("formula_parse_error", column.key) });
      continue;
    }
    const parsed = parseDocV2Formula(column.formula);
    if (!parsed.ok) {
      parsedFormulas.set(column.key, { ast: null, error: makeError("formula_parse_error", column.key) });
      continue;
    }
    parsedFormulas.set(column.key, { ast: parsed.value, error: null });
  }
  const context = makeEvaluationContext(table, parsedFormulas);
  const grid = buildDocV2TableGrid(table);
  const columnsByIndex = table.attrs.columns;
  const rows: DocV2TableDataRow[] = [];
  const errors: DocV2TableDataErrorEntry[] = [];
  let rowOffset = 0;
  for (let tableRowIndex = 1; tableRowIndex < table.content.length; tableRowIndex += 1) {
    const tableRow = table.content[tableRowIndex];
    if (tableRow === undefined) continue;
    const cells: DocV2TableDataCell[] = [];
    for (let columnIndex = 0; columnIndex < columnsByIndex.length; columnIndex += 1) {
      const column = columnsByIndex[columnIndex] as DocV2Column;
      const occupant = docV2TableGridCellAt(grid, tableRowIndex, columnIndex);
      if (occupant === undefined) continue;
      const isOrigin = occupant.rowIndex === tableRowIndex && occupant.columnIndex === columnIndex;
      const rawText = isOrigin ? docV2CellText(occupant.cell) : "";
      let value: DocV2TableDataValue = null;
      let error: DocV2TableDataError | null = null;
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
        const parsed = parseDocV2CellValue(column, rawText);
        if (parsed.ok) value = parsed.value;
        else error = parsed.error;
      }
      const dataCell: DocV2TableDataCell = {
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
  const filterValueAt = (row: DocV2TableDataRow, columnKey: string): DocV2TableDataCell | undefined => {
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
  const visibleRowOffsets = rows
    .filter((row) => visibleRowIndexSet.has(row.rowIndex))
    .map((row) => row.rowIndex - 1);
  const aggregateFor = (rowOffsets: readonly number[]): DocV2TableAggregateResult[] =>
    columns.map((column) => {
      if (column.aggregate === "none") {
        return { columnKey: column.key, aggregate: "none", value: null, display: "", error: null };
      }
      const outcome = aggregateColumn(
        context,
        column.key,
        column.aggregate as AggregateMode,
        rowOffsets,
      );
      const display =
        outcome.error !== null
          ? "#ERROR"
          : outcome.value === null
            ? "—"
            : column.aggregate === "count"
              ? String(outcome.value)
              : formatDocV2Number(outcome.value);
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

export function parseDocV2Tsv(source: string): string[][] {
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

export const DOC_V2_TABLE_DATA_COLUMN_TYPES = DOC_V2_COLUMN_TYPES;
export const DOC_V2_TABLE_DATA_COLUMN_AGGREGATES = DOC_V2_COLUMN_AGGREGATES;
