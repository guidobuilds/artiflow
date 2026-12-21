export type DocV2FormulaColumnAlias = {
  readonly key: string;
  readonly label: string;
  readonly headerText?: string | null;
};

const FUNCTION_NAMES = new Set(["SUM", "COUNT", "AVG", "MIN", "MAX", "ROUND", "ABS"]);
const COLUMN_KEY = /^[a-z][a-z0-9_]{0,31}$/;

const aliasMatches = (column: DocV2FormulaColumnAlias, token: string): boolean => {
  const needle = token.trim().toLowerCase();
  if (needle === "") return false;
  if (column.key.toLowerCase() === needle) return true;
  if (column.label.trim().toLowerCase() === needle) return true;
  return typeof column.headerText === "string" && column.headerText.trim().toLowerCase() === needle;
};

const keyForToken = (columns: readonly DocV2FormulaColumnAlias[], token: string): string | null => {
  const matches = columns.filter((column) => aliasMatches(column, token));
  if (matches.length === 1) return matches[0]?.key ?? null;
  const exact = matches.find((column) => column.key === token);
  return exact?.key ?? null;
};

export const normalizeDocV2FormulaInput = (formula: string, columns: readonly DocV2FormulaColumnAlias[]): string =>
  formula.replace(/(\[[^\]]+\])|([A-Za-z_][A-Za-z0-9_]*)/g, (match, bracket: string | undefined) => {
    if (bracket !== undefined) {
      const token = bracket.slice(1, -1).trim();
      if (COLUMN_KEY.test(token) && columns.some((column) => column.key === token)) return `[${token}]`;
      const key = keyForToken(columns, token);
      return key === null ? match : `[${key}]`;
    }
    if (FUNCTION_NAMES.has(match.toUpperCase())) return match;
    const key = keyForToken(columns, match);
    return key === null ? match : `[${key}]`;
  });

export const docV2FormulaReferenceLines = (columns: readonly DocV2FormulaColumnAlias[]): string[] =>
  columns.map((column) => {
    const label = column.label.trim() === "" ? column.key : column.label.trim();
    const header =
      typeof column.headerText === "string" && column.headerText.trim() !== "" && column.headerText.trim() !== label
        ? ` (header “${column.headerText.trim()}”)`
        : "";
    return `[${column.key}] = ${label}${header}`;
  });

export const tableHeaderTexts = (table: {
  readonly content?: readonly { readonly type?: string; readonly content?: readonly unknown[] }[];
}): (string | null)[] => {
  const firstRow = table.content?.[0];
  if (firstRow === undefined || !Array.isArray(firstRow.content)) return [];
  const textOf = (node: unknown): string => {
    if (typeof node !== "object" || node === null) return "";
    const value = node as { type?: unknown; text?: unknown; content?: unknown };
    if (typeof value.text === "string") return value.text;
    if (!Array.isArray(value.content)) return "";
    return value.content.map(textOf).join("");
  };
  return firstRow.content.map((cell) => textOf(cell));
};
