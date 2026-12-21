import {
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import type { DocV2ColumnAggregate, DocV2ColumnType, DocV2TableNode } from "@artiflow/domain/doc-v2";
import {
  computeDocV2TableData,
  type DocV2TableFilter,
  type DocV2TableFilterOperator,
  type DocV2TableSort,
} from "@artiflow/domain/doc-v2-table-data";
import type { TableColumnPatch } from "./doc-v2-table-data-actions.ts";
import { docV2FormulaReferenceLines, normalizeDocV2FormulaInput, tableHeaderTexts } from "./doc-v2-formula-ui.ts";

export type DocV2TableDataPanelProps = {
  table: DocV2TableNode;
  activeCellId: string;
  disabledReason?: string;
  onUpdateColumn: (columnIndex: number, patch: TableColumnPatch) => string | undefined;
  onUpdateCell: (cellId: string, text: string) => string | undefined;
  onPaste: (cellId: string, text: string) => string | undefined;
  onClose: () => void;
};

const COLUMN_TYPE_OPTIONS: readonly { value: DocV2ColumnType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "checkbox", label: "Checkbox" },
  { value: "date", label: "Date" },
  { value: "select", label: "Select" },
  { value: "formula", label: "Formula" },
];

const AGGREGATE_OPTIONS: readonly { value: DocV2ColumnAggregate; label: string }[] = [
  { value: "none", label: "None" },
  { value: "sum", label: "Sum" },
  { value: "count", label: "Count" },
  { value: "avg", label: "Average" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
];

const FILTER_OPERATORS: readonly { value: DocV2TableFilterOperator; label: string }[] = [
  { value: "contains", label: "Contains" },
  { value: "equals", label: "Equals" },
  { value: "not_equals", label: "Does not equal" },
  { value: "gt", label: "Greater than" },
  { value: "gte", label: "Greater or equal" },
  { value: "lt", label: "Less than" },
  { value: "lte", label: "Less or equal" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const FILTER_VALUE_OPTIONAL = new Set<DocV2TableFilterOperator>(["is_empty", "is_not_empty"]);

const defaultFormulaFor = (table: DocV2TableNode, columnIndex: number): string => {
  const columns = table.attrs.columns;
  const preferred =
    columns.find((column, index) => index !== columnIndex && (column.type === "number" || column.type === "formula")) ??
    columns.find((column, index) => index !== columnIndex);
  return preferred === undefined ? "1" : `[${preferred.key}]`;
};

type ColumnSettingsProps = {
  table: DocV2TableNode;
  index: number;
  disabled: boolean;
  onError: (message: string) => void;
  onUpdateColumn: (columnIndex: number, patch: TableColumnPatch) => string | undefined;
};

function ColumnSettings({ table, index, disabled, onError, onUpdateColumn }: ColumnSettingsProps) {
  const column = table.attrs.columns[index];
  const [labelDraft, setLabelDraft] = useState(column?.label ?? "");
  const [formulaDraft, setFormulaDraft] = useState(column?.formula ?? "");
  useEffect(() => {
    setLabelDraft(column?.label ?? "");
  }, [column?.label]);
  useEffect(() => {
    setFormulaDraft(column?.formula ?? "");
  }, [column?.formula]);
  if (column === undefined) return null;
  const headerTexts = tableHeaderTexts(table);
  const formulaColumns = table.attrs.columns.map((entry, columnIndex) => ({
    key: entry.key,
    label: entry.label,
    headerText: headerTexts[columnIndex] ?? null,
  }));
  const referenceLines = docV2FormulaReferenceLines(formulaColumns);
  const apply = (patch: TableColumnPatch): void => {
    const failure = onUpdateColumn(index, patch);
    if (failure !== undefined) onError(failure);
  };
  const commitLabel = (): void => {
    if (labelDraft === column.label) return;
    const failure = onUpdateColumn(index, { label: labelDraft });
    if (failure !== undefined) {
      onError(failure);
      setLabelDraft(column.label);
    }
  };
  const commitFormula = (): void => {
    const normalized = normalizeDocV2FormulaInput(formulaDraft, formulaColumns);
    if (normalized !== formulaDraft) setFormulaDraft(normalized);
    if (normalized === (column.formula ?? "")) return;
    const failure = onUpdateColumn(index, { formula: normalized });
    if (failure !== undefined) onError(failure);
  };
  return (
    <div className="docv2-table-panel-column" data-column-key={column.key}>
      <label className="docv2-table-panel-field">
        <span>Label</span>
        <input
          type="text"
          aria-label={`Column ${index + 1} label`}
          value={labelDraft}
          disabled={disabled}
          onChange={(event) => setLabelDraft(event.target.value)}
          onBlur={commitLabel}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitLabel();
            }
          }}
        />
      </label>
      <label className="docv2-table-panel-field">
        <span>Type</span>
        <select
          aria-label={`Column ${index + 1} type`}
          value={column.type}
          disabled={disabled}
          onChange={(event) => {
            const type = event.target.value as DocV2ColumnType;
            if (type === "formula") {
              const formula = column.formula ?? defaultFormulaFor(table, index);
              setFormulaDraft(formula);
              apply({ type, formula });
              return;
            }
            apply({ type });
          }}
        >
          {COLUMN_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {column.type === "formula" ? (
        <div className="docv2-table-panel-field docv2-table-panel-formula-field">
          <label className="flex flex-col gap-1">
            <span>Formula</span>
            <input
              type="text"
              aria-label={`Column ${index + 1} formula`}
              value={formulaDraft}
              disabled={disabled}
              onChange={(event) => setFormulaDraft(event.target.value)}
              onBlur={commitFormula}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitFormula();
                }
              }}
            />
          </label>
          <p className="m-0 text-[11px] text-fg-muted">
            Use column names or [key] references, for example Cantidad * Precio, [col_2] * [col_3] or SUM([col_2]).
            Available functions: SUM, COUNT, AVG, MIN, MAX, ROUND, ABS.
          </p>
          <ul aria-label="Formula references" className="m-0 list-none p-0 text-[11px] text-fg-muted">
            {referenceLines.map((line) => (
              <li key={line}>
                <code>{line.split(" = ")[0]}</code> = {line.slice(line.indexOf(" = ") + 3)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <label className="docv2-table-panel-field">
        <span>Aggregation</span>
        <select
          aria-label={`Column ${index + 1} aggregation`}
          value={column.aggregate ?? "none"}
          disabled={disabled}
          onChange={(event) => {
            const value = event.target.value as DocV2ColumnAggregate;
            apply({ aggregate: value === "none" ? null : value });
          }}
        >
          {AGGREGATE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

type DraftFilter = { columnKey: string; operator: DocV2TableFilterOperator; value: string };

export function DocV2TableDataPanel({
  table,
  activeCellId,
  disabledReason,
  onUpdateColumn,
  onUpdateCell,
  onPaste,
  onClose,
}: DocV2TableDataPanelProps) {
  const [filters, setFilters] = useState<DraftFilter[]>([]);
  const [sortColumn, setSortColumn] = useState("");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [errorMessage, setErrorMessage] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pasteText, setPasteText] = useState("");
  const [pasteAnchor, setPasteAnchor] = useState(activeCellId);
  const tableId = table.attrs.nodeId;
  const disabled = disabledReason !== undefined;

  useEffect(() => {
    setFilters([]);
    setSortColumn("");
    setSortDirection("asc");
    setErrorMessage("");
    setDrafts({});
    setPasteText("");
    setPasteAnchor(activeCellId);
  }, [tableId]);

  useEffect(() => {
    setPasteAnchor(activeCellId);
  }, [activeCellId]);

  const sort: DocV2TableSort | null = sortColumn === "" ? null : { columnKey: sortColumn, direction: sortDirection };
  const activeFilters: DocV2TableFilter[] = filters.map((filter) => ({
    columnKey: filter.columnKey,
    operator: filter.operator,
    ...(FILTER_VALUE_OPTIONAL.has(filter.operator) ? {} : { value: filter.value }),
  }));
  const data = useMemo(
    () => computeDocV2TableData(table, { filters: activeFilters, sort }),
    [table, filters, sortColumn, sortDirection],
  );
  const anyAggregate = data.columns.some((column) => column.aggregate !== "none");
  const errorColumns = data.errors.length;

  const reportFailure = (failure: string | undefined): boolean => {
    if (failure === undefined) {
      setErrorMessage("");
      return true;
    }
    setErrorMessage(failure);
    return false;
  };

  const updateColumn = (columnIndex: number, patch: TableColumnPatch): string | undefined => {
    if (disabled) return disabledReason;
    const failure = onUpdateColumn(columnIndex, patch);
    if (failure !== undefined) setErrorMessage(failure);
    else setErrorMessage("");
    return failure;
  };

  const commitCell = (cellId: string, text: string): void => {
    if (disabled) return;
    const failure = onUpdateCell(cellId, text);
    if (!reportFailure(failure)) return;
    setDrafts((current) => {
      if (!(cellId in current)) return current;
      const next = { ...current };
      delete next[cellId];
      return next;
    });
  };

  const applyPaste = (text = pasteText, anchor = pasteAnchor): void => {
    if (disabled) return;
    const failure = onPaste(anchor, text);
    if (failure !== undefined) {
      setErrorMessage(failure);
      return;
    }
    setErrorMessage("");
    setPasteText("");
  };

  const cellInputValue = (cellId: string, fallback: string): string =>
    drafts[cellId] !== undefined ? (drafts[cellId] as string) : fallback;

  const handleCellPaste = (event: ClipboardEvent<HTMLElement>, cellId: string): void => {
    const text = event.clipboardData.getData("text/plain");
    if (!/\t|\r?\n/.test(text)) return;
    event.preventDefault();
    applyPaste(text, cellId);
  };

  const commitOnEnter = (event: KeyboardEvent<HTMLInputElement>, cellId: string, text: string): void => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commitCell(cellId, text);
  };

  const setFilterAt = (index: number, patch: Partial<DraftFilter>): void => {
    setFilters((current) =>
      current.map((filter, filterIndex) => (filterIndex === index ? { ...filter, ...patch } : filter)),
    );
  };

  const cellErrorOf = (reason: string | null, message: string | null): ReactElement | null =>
    reason === null ? null : (
      <span role="alert" data-cell-error={reason} title={message ?? ""} className="docv2-table-panel-cell-error">
        {message}
      </span>
    );

  const renderAggregateRow = (kind: "subtotal" | "total"): ReactElement => {
    const entries = kind === "subtotal" ? data.subtotals : data.totals;
    const label = kind === "subtotal" ? "Subtotal" : "Total";
    return (
      <tr data-aggregate-row={kind}>
        {data.columns.map((column, index) => {
          const entry = entries[index];
          const hasAggregate = entry !== undefined && entry.aggregate !== "none";
          const content = !hasAggregate ? null : entry.error !== null ? (
            <span
              role="alert"
              data-aggregate-error={entry.error.reason}
              title={entry.error.message}
              className="docv2-table-panel-cell-error"
            >
              #ERROR
            </span>
          ) : (
            <span data-aggregate-value="true">{entry.display}</span>
          );
          if (index === 0) {
            return (
              <th key={column.key} scope="row" data-column-key={column.key} data-aggregate={entry?.aggregate ?? "none"}>
                <span className="docv2-table-total-label">{label}</span>
                {content}
              </th>
            );
          }
          return (
            <td key={column.key} data-column-key={column.key} data-aggregate={entry?.aggregate ?? "none"}>
              {content}
            </td>
          );
        })}
      </tr>
    );
  };

  return (
    <aside role="region" aria-label="Table data" className="docv2-table-panel">
      <div className="docv2-table-panel-header">
        <h2>Table data</h2>
        <button type="button" className="docv2-secondary-button" onClick={onClose}>
          Close table data
        </button>
      </div>
      {disabled === true ? <p className="docv2-table-panel-note">{disabledReason}</p> : null}
      {errorMessage !== "" ? (
        <p role="alert" className="docv2-table-panel-error">
          {errorMessage}
        </p>
      ) : null}
      <section aria-label="Columns" className="docv2-table-panel-section">
        <h3>Columns</h3>
        <div className="docv2-table-panel-columns">
          {table.attrs.columns.map((column, index) => (
            <ColumnSettings
              key={column.key}
              table={table}
              index={index}
              disabled={disabled}
              onError={setErrorMessage}
              onUpdateColumn={updateColumn}
            />
          ))}
        </div>
      </section>
      <section aria-label="Filters and sorting" className="docv2-table-panel-section">
        <h3>Filters and sorting</h3>
        <div className="docv2-table-panel-filters">
          {filters.map((filter, index) => (
            <div key={index} className="docv2-table-panel-filter">
              <select
                aria-label={`Filter ${index + 1} column`}
                value={filter.columnKey}
                disabled={disabled}
                onChange={(event) => setFilterAt(index, { columnKey: event.target.value })}
              >
                {table.attrs.columns.map((column) => (
                  <option key={column.key} value={column.key}>
                    {column.label || column.key}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Filter ${index + 1} condition`}
                value={filter.operator}
                disabled={disabled}
                onChange={(event) => setFilterAt(index, { operator: event.target.value as DocV2TableFilterOperator })}
              >
                {FILTER_OPERATORS.map((operator) => (
                  <option key={operator.value} value={operator.value}>
                    {operator.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label={`Filter ${index + 1} value`}
                value={filter.value}
                disabled={disabled || FILTER_VALUE_OPTIONAL.has(filter.operator)}
                onChange={(event) => setFilterAt(index, { value: event.target.value })}
              />
              <button
                type="button"
                className="docv2-secondary-button"
                aria-label={`Remove filter ${index + 1}`}
                disabled={disabled}
                onClick={() => setFilters((current) => current.filter((_, filterIndex) => filterIndex !== index))}
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className="docv2-secondary-button"
            disabled={disabled || table.attrs.columns.length === 0}
            onClick={() =>
              setFilters((current) => [
                ...current,
                { columnKey: table.attrs.columns[0]?.key ?? "", operator: "contains", value: "" },
              ])
            }
          >
            Add filter
          </button>
        </div>
        <div className="docv2-table-panel-sort">
          <label className="docv2-table-panel-field">
            <span>Sort column</span>
            <select
              aria-label="Sort column"
              value={sortColumn}
              disabled={disabled}
              onChange={(event) => setSortColumn(event.target.value)}
            >
              <option value="">No sorting</option>
              {table.attrs.columns.map((column) => (
                <option key={column.key} value={column.key}>
                  {column.label || column.key}
                </option>
              ))}
            </select>
          </label>
          <label className="docv2-table-panel-field">
            <span>Sort direction</span>
            <select
              aria-label="Sort direction"
              value={sortDirection}
              disabled={disabled || sortColumn === ""}
              onChange={(event) => setSortDirection(event.target.value === "desc" ? "desc" : "asc")}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
        </div>
      </section>
      <section aria-label="Paste" className="docv2-table-panel-section">
        <label className="docv2-table-panel-field" htmlFor="docv2-table-paste">
          <span>Paste TSV</span>
          <textarea
            id="docv2-table-paste"
            aria-label="Paste TSV"
            value={pasteText}
            disabled={disabled}
            rows={2}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setPasteText(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="docv2-primary-button"
          disabled={disabled || pasteText === ""}
          onClick={() => applyPaste()}
        >
          Apply paste
        </button>
      </section>
      {errorColumns > 0 ? (
        <div role="alert" className="docv2-table-panel-errors" data-table-errors={String(errorColumns)}>
          <h3>{errorColumns === 1 ? "1 calculation error" : `${errorColumns} calculation errors`}</h3>
          <ul>
            {data.errors.map((entry) => (
              <li key={`${entry.rowIndex}:${entry.columnKey}`}>
                <span data-error-reason={entry.error.reason}>{entry.error.message}</span>
                {` (${entry.columnKey}, row ${entry.rowIndex})`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <section aria-label="Table data grid" className="docv2-table-panel-section">
        <h3>Data</h3>
        <div className="docv2-table-panel-grid-wrap">
          <table aria-label="Table data grid" className="docv2-table-panel-grid">
            <thead>
              <tr>
                {data.columns.map((column) => (
                  <th key={column.key} data-column-key={column.key} data-column-type={column.type}>
                    {column.label || column.key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={data.columns.length}>No rows match the filter.</td>
                </tr>
              ) : (
                data.visibleRows.map((row, visibleIndex) => (
                  <tr key={row.nodeId} data-row-node-id={row.nodeId} data-source-row-index={row.rowIndex}>
                    {data.columns.map((column, columnIndex) => {
                      const cell = row.cells.find((entry) => entry.columnIndex === columnIndex);
                      if (cell === undefined) return <td key={column.key} data-column-key={column.key} />;
                      if (!cell.isOrigin) {
                        return (
                          <td
                            key={column.key}
                            data-column-key={column.key}
                            className="docv2-table-panel-covered"
                            aria-label={`${column.label || column.key} covered by merged cell`}
                          />
                        );
                      }
                      if (column.type === "formula") {
                        return (
                          <td key={column.key} data-column-key={column.key} data-formula="true">
                            {cell.error !== null ? (
                              <span
                                role="alert"
                                data-formula-error={cell.error.reason}
                                title={cell.error.message}
                                className="docv2-table-panel-cell-error"
                              >
                                #ERROR
                              </span>
                            ) : (
                              <output data-formula-value={cell.display}>{cell.display}</output>
                            )}
                          </td>
                        );
                      }
                      const label = `${column.label || column.key} row ${visibleIndex + 1}`;
                      const cellId = cell.nodeId;
                      if (column.type === "checkbox") {
                        return (
                          <td key={column.key} data-column-key={column.key}>
                            <input
                              type="checkbox"
                              aria-label={label}
                              checked={cell.value === true}
                              disabled={disabled}
                              onFocus={() => setPasteAnchor(cellId)}
                              onChange={(event) => commitCell(cellId, event.target.checked ? "true" : "false")}
                            />
                            {cellErrorOf(cell.error?.reason ?? null, cell.error?.message ?? null)}
                          </td>
                        );
                      }
                      if (column.type === "date") {
                        return (
                          <td key={column.key} data-column-key={column.key}>
                            <input
                              type="date"
                              aria-label={label}
                              value={/^\d{4}-\d{2}-\d{2}$/.test(cell.rawText.trim()) ? cell.rawText.trim() : ""}
                              disabled={disabled}
                              onFocus={() => setPasteAnchor(cellId)}
                              onChange={(event) => commitCell(cellId, event.target.value)}
                              onPaste={(event) => handleCellPaste(event, cellId)}
                            />
                            {cellErrorOf(cell.error?.reason ?? null, cell.error?.message ?? null)}
                          </td>
                        );
                      }
                      const value = cellInputValue(cellId, cell.rawText);
                      return (
                        <td key={column.key} data-column-key={column.key}>
                          <input
                            type="text"
                            inputMode={column.type === "number" ? "decimal" : undefined}
                            aria-label={label}
                            value={value}
                            disabled={disabled}
                            onFocus={() => setPasteAnchor(cellId)}
                            onChange={(event) => setDrafts((current) => ({ ...current, [cellId]: event.target.value }))}
                            onBlur={() => commitCell(cellId, value)}
                            onKeyDown={(event) => commitOnEnter(event, cellId, value)}
                            onPaste={(event) => handleCellPaste(event, cellId)}
                          />
                          {cellErrorOf(cell.error?.reason ?? null, cell.error?.message ?? null)}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
            {anyAggregate ? (
              <tfoot>
                {data.filterActive ? renderAggregateRow("subtotal") : null}
                {renderAggregateRow("total")}
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>
    </aside>
  );
}
