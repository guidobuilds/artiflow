import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2State,
  type DocV2TableNode,
} from "@artiflow/domain/doc-v2";
import {
  computeDocV2TableData,
  parseDocV2Tsv,
  type DocV2TableData,
} from "@artiflow/domain/doc-v2-table-data";
import { renderDocV2Reading } from "@artiflow/domain/doc-v2-render";

let counter = 0;
const id = (): string => `n_${(++counter).toString(16).padStart(32, "0")}`;

const paragraph = (text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id() },
  content: text === "" ? [] : [{ type: "text", text }],
});

const cell = (kind: "tableHeader" | "tableCell", text: string, attrs: Record<string, unknown> = {}) => ({
  type: kind,
  attrs: { nodeId: id(), ...attrs },
  content: [paragraph(text)],
});

const tableState = (
  columns: Record<string, unknown>[],
  rows: string[][],
  options: { merges?: { row: number; col: number; colSpan?: number; rowSpan?: number; text: string; skip: number }[] } = {},
): DocV2State => {
  const merged = new Map<string, { colSpan?: number; rowSpan?: number; text: string }>();
  const skipped = new Set<string>();
  for (const merge of options.merges ?? []) {
    merged.set(`${merge.row}:${merge.col}`, merge);
    for (let row = merge.row; row < merge.row + (merge.rowSpan ?? 1); row += 1) {
      for (let col = merge.col; col < merge.col + (merge.colSpan ?? 1); col += 1) {
        if (row === merge.row && col === merge.col) continue;
        skipped.add(`${row}:${col}`);
      }
    }
  }
  const raw = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
      content: [
        {
          type: "table",
          attrs: { nodeId: id(), columns },
          content: rows.map((row, rowIndex) => ({
            type: "tableRow",
            attrs: { nodeId: id() },
            content: row.flatMap((text, colIndex) => {
              const key = `${rowIndex}:${colIndex}`;
              if (skipped.has(key)) return [];
              const merge = merged.get(key);
              if (merge !== undefined) {
                return [
                  cell(rowIndex === 0 ? "tableHeader" : "tableCell", merge.text, {
                    ...(merge.colSpan !== undefined ? { colSpan: merge.colSpan } : {}),
                    ...(merge.rowSpan !== undefined ? { rowSpan: merge.rowSpan } : {}),
                  }),
                ];
              }
              return [cell(rowIndex === 0 ? "tableHeader" : "tableCell", text)];
            }),
          })),
        },
      ],
    },
  };
  const validated = validateDocV2State(raw);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const tableOf = (state: DocV2State): DocV2TableNode => {
  const node = state.doc.content[0];
  assert.ok(node !== undefined && node.type === "table");
  return node;
};

const column = (key: string, type: string, extra: Record<string, unknown> = {}) => ({
  key,
  label: key,
  type,
  formula: null,
  ...extra,
});

const valueAt = (data: DocV2TableData, rowIndex: number, columnKey: string) => {
  const row = data.rows.find((candidate) => candidate.rowIndex === rowIndex);
  assert.ok(row, `row ${rowIndex} exists`);
  const cellValue = row.cells.find((candidate) => candidate.columnKey === columnKey && candidate.isOrigin);
  assert.ok(cellValue, `cell ${rowIndex}:${columnKey} exists`);
  return cellValue;
};

test("typed local columns parse values and report cell errors without mutating the table", () => {
  const state = tableState(
    [
      column("item", "text"),
      column("price", "number", { aggregate: "sum" }),
      column("qty", "number"),
      column("active", "checkbox"),
      column("due", "date"),
    ],
    [
      ["Item", "Price", "Qty", "Active", "Due"],
      ["Café", "3.5", "2", "true", "2026-01-15"],
      ["Té", "oops", "4", "maybe", "2026-02-30"],
      ["Agua", "", "", "", ""],
    ],
  );
  const table = tableOf(state);
  const data = computeDocV2TableData(table);
  assert.equal(data.rows.length, 3);
  assert.equal(valueAt(data, 1, "price").value, 3.5);
  assert.equal(valueAt(data, 1, "price").error, null);
  assert.equal(valueAt(data, 1, "active").value, true);
  assert.equal(valueAt(data, 1, "due").value, "2026-01-15");
  assert.equal(valueAt(data, 2, "price").error?.reason, "invalid_number");
  assert.equal(valueAt(data, 2, "active").error?.reason, "invalid_checkbox");
  assert.equal(valueAt(data, 2, "due").error?.reason, "invalid_date");
  assert.equal(valueAt(data, 3, "price").value, null);
  assert.equal(valueAt(data, 3, "price").error, null);
  assert.equal(valueAt(data, 3, "active").value, false);
  assert.equal(data.errors.length, 3);
  assert.equal(data.totals.find((entry) => entry.columnKey === "price")?.error?.reason, "invalid_number");
});

test("evaluates row and column formulas, aggregates, recalculates and reports evaluation errors", () => {
  const state = tableState(
    [
      column("item", "text"),
      column("price", "number"),
      column("qty", "number"),
      column("total", "formula", { formula: "[price] * [qty]", aggregate: "sum" }),
      column("share", "formula", { formula: "ROUND([total] / SUM([total]), 2)", aggregate: "sum" }),
      column("ratio", "formula", { formula: "ROUND([price] / [qty], 2)" }),
      column("items_count", "formula", { formula: "COUNT([item])" }),
      column("qty_sum", "formula", { formula: "SUM([qty])" }),
      column("qty_avg", "formula", { formula: "AVG([qty])" }),
      column("qty_min", "formula", { formula: "MIN([qty])" }),
      column("qty_max", "formula", { formula: "MAX([qty])" }),
    ],
    [
      [
        "Item",
        "Price",
        "Qty",
        "Total",
        "Share",
        "Ratio",
        "Items",
        "Sum",
        "Avg",
        "Min",
        "Max",
      ],
      ["Café", "10", "2", "", "", "", "", "", "", "", ""],
      ["Té", "5", "4", "", "", "", "", "", "", "", ""],
      ["Agua", "3", "0", "", "", "", "", "", "", "", ""],
    ],
  );
  const data = computeDocV2TableData(tableOf(state));
  assert.equal(valueAt(data, 1, "total").value, 20);
  assert.equal(valueAt(data, 1, "total").display, "20");
  assert.equal(valueAt(data, 2, "total").value, 20);
  assert.equal(valueAt(data, 3, "total").value, 0);
  assert.equal(valueAt(data, 1, "share").value, 0.5);
  assert.equal(valueAt(data, 3, "share").value, 0);
  assert.equal(valueAt(data, 1, "ratio").display, "5");
  assert.equal(valueAt(data, 3, "ratio").error?.reason, "division_by_zero");
  assert.equal(valueAt(data, 3, "ratio").display, "#ERROR");
  assert.equal(valueAt(data, 1, "items_count").value, 3);
  assert.equal(valueAt(data, 1, "qty_sum").value, 6);
  assert.equal(valueAt(data, 1, "qty_avg").value, 2);
  assert.equal(valueAt(data, 1, "qty_min").value, 0);
  assert.equal(valueAt(data, 1, "qty_max").value, 4);
  const totalEntry = data.totals.find((entry) => entry.columnKey === "total");
  assert.equal(totalEntry?.value, 40);
  assert.equal(totalEntry?.display, "40");
  const shareEntry = data.totals.find((entry) => entry.columnKey === "share");
  assert.equal(shareEntry?.value, 1);
  assert.equal(data.errors.length, 1);
});

test("filters and sorts rows while subtotals and totals recalculate over the view", () => {
  const state = tableState(
    [
      column("item", "text"),
      column("amount", "number", { aggregate: "sum" }),
      column("active", "checkbox", { aggregate: "count" }),
    ],
    [
      ["Item", "Amount", "Active"],
      ["a", "10", "true"],
      ["b", "20", "false"],
      ["c", "30", "true"],
    ],
  );
  const table = tableOf(state);
  const base = computeDocV2TableData(table);
  assert.deepEqual(
    base.visibleRows.map((row) => row.rowIndex),
    [1, 2, 3],
  );
  assert.equal(base.filterActive, false);
  assert.equal(base.totals.find((entry) => entry.columnKey === "amount")?.value, 60);
  assert.equal(base.subtotals.find((entry) => entry.columnKey === "amount")?.value, 60);
  assert.equal(base.totals.find((entry) => entry.columnKey === "active")?.value, 3);

  const filtered = computeDocV2TableData(table, {
    filters: [{ columnKey: "active", operator: "equals", value: "true" }],
  });
  assert.equal(filtered.filterActive, true);
  assert.deepEqual(
    filtered.visibleRows.map((row) => row.rowIndex),
    [1, 3],
  );
  assert.equal(filtered.subtotals.find((entry) => entry.columnKey === "amount")?.value, 40);
  assert.equal(filtered.totals.find((entry) => entry.columnKey === "amount")?.value, 60);
  assert.equal(filtered.subtotals.find((entry) => entry.columnKey === "active")?.value, 2);

  const combined = computeDocV2TableData(table, {
    filters: [
      { columnKey: "active", operator: "equals", value: "true" },
      { columnKey: "amount", operator: "lt", value: "30" },
    ],
  });
  assert.deepEqual(
    combined.visibleRows.map((row) => row.rowIndex),
    [1],
  );
  assert.equal(combined.subtotals.find((entry) => entry.columnKey === "amount")?.value, 10);

  const sortedDesc = computeDocV2TableData(table, { sort: { columnKey: "amount", direction: "desc" } });
  assert.deepEqual(
    sortedDesc.visibleRows.map((row) => row.rowIndex),
    [3, 2, 1],
  );
  const sortedNameDesc = computeDocV2TableData(table, { sort: { columnKey: "item", direction: "desc" } });
  assert.deepEqual(
    sortedNameDesc.visibleRows.map((row) => row.rowIndex),
    [3, 2, 1],
  );
  const emptyFilter = computeDocV2TableData(table, {
    filters: [{ columnKey: "item", operator: "is_empty" }],
  });
  assert.equal(emptyFilter.visibleRows.length, 0);
  assert.equal(emptyFilter.subtotals.find((entry) => entry.columnKey === "amount")?.value, 0);
  assert.equal(emptyFilter.totals.find((entry) => entry.columnKey === "amount")?.value, 60);
});

test("sorts typed values deterministically keeping blanks and errors last", () => {
  const state = tableState(
    [
      column("n", "number"),
      column("d", "date"),
      column("b", "checkbox"),
    ],
    [
      ["N", "D", "B"],
      ["2", "2026-01-02", "true"],
      ["10", "2026-01-10", "false"],
      ["", "", "false"],
      ["bad", "nope", "true"],
    ],
  );
  const table = tableOf(state);
  const asc = computeDocV2TableData(table, { sort: { columnKey: "n", direction: "asc" } });
  assert.deepEqual(
    asc.visibleRows.map((row) => row.rowIndex),
    [1, 2, 3, 4],
  );
  const desc = computeDocV2TableData(table, { sort: { columnKey: "n", direction: "desc" } });
  assert.deepEqual(
    desc.visibleRows.map((row) => row.rowIndex),
    [2, 1, 3, 4],
  );
  const byDate = computeDocV2TableData(table, { sort: { columnKey: "d", direction: "asc" } });
  assert.deepEqual(
    byDate.visibleRows.map((row) => row.rowIndex),
    [1, 2, 3, 4],
  );
  const byActive = computeDocV2TableData(table, { sort: { columnKey: "b", direction: "asc" } });
  assert.deepEqual(
    byActive.visibleRows.map((row) => row.rowIndex),
    [2, 3, 1, 4],
  );
});

test("merged cells keep their origin identity and never double count in formulas or totals", () => {
  const state = tableState(
    [column("amount", "number", { aggregate: "sum" }), column("note", "text")],
    [
      ["Amount", "Note"],
      ["5", ""],
      ["7", "ok"],
    ],
    { merges: [{ row: 1, col: 0, colSpan: 2, text: "5", skip: 1 }] },
  );
  const table = tableOf(state);
  const data = computeDocV2TableData(table);
  const merged = valueAt(data, 1, "amount");
  const covered = data.rows[0]?.cells[1];
  assert.equal(merged.value, 5);
  assert.equal(merged.isOrigin, true);
  assert.equal(merged.colSpan, 2);
  assert.ok(covered !== undefined && covered.isOrigin === false);
  assert.equal(covered.nodeId, merged.nodeId);
  assert.equal(covered.value, null);
  assert.equal(valueAt(data, 2, "amount").value, 7);
  assert.equal(data.totals.find((entry) => entry.columnKey === "amount")?.value, 12);
});

test("reports formula references to non-numeric columns as errors instead of coercing text", () => {
  const state = tableState(
    [
      column("label", "text"),
      column("a", "number"),
      column("bad", "formula", { formula: "[label] + 1" }),
      column("blank", "formula", { formula: "[a] * 2" }),
    ],
    [
      ["Label", "A", "Bad", "Blank"],
      ["x", "4", "", ""],
      ["y", "", "", ""],
    ],
  );
  const data = computeDocV2TableData(tableOf(state));
  assert.equal(valueAt(data, 1, "bad").error?.reason, "not_numeric_column");
  assert.equal(valueAt(data, 1, "blank").value, 8);
  assert.equal(valueAt(data, 2, "blank").value, null);
  assert.equal(valueAt(data, 2, "blank").error, null);
});

test("parses tab separated clipboard data including quotes and ragged rows", () => {
  assert.deepEqual(parseDocV2Tsv("a\tb\r\n1\t2\r\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
  assert.deepEqual(parseDocV2Tsv('"a\tb"\t"c""d"\n"line\nbreak"\t2'), [
    ["a\tb", 'c"d'],
    ["line\nbreak", "2"],
  ]);
  assert.deepEqual(parseDocV2Tsv("a\t\n1\t2\t3\n"), [
    ["a", ""],
    ["1", "2", "3"],
  ]);
  assert.deepEqual(parseDocV2Tsv(""), []);
});

test("schema accepts local column aggregates and rejects unknown ones", () => {
  const valid = tableState(
    [column("a", "number", { aggregate: "sum", label: "A" })],
    [
      ["A"],
      ["1"],
    ],
  );
  assert.equal(tableOf(valid).attrs.columns[0]?.aggregate, "sum");
  const raw = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
      content: [
        {
          type: "table",
          attrs: { nodeId: id(), columns: [{ key: "a", label: "A", type: "number", formula: null, aggregate: "median" }] },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableHeader", "A")],
            },
          ],
        },
      ],
    },
  };
  const invalid = validateDocV2State(raw);
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.error.reason, "invalid_attribute");
    assert.ok(invalid.error.pointer.endsWith("/attrs/columns/0/aggregate"));
  }
});

test("reading output shows computed formula values, errors and total aggregates", () => {
  const state = tableState(
    [
      column("amount", "number", { aggregate: "sum" }),
      column("qty", "number"),
      column("total", "formula", { formula: "[amount] * [qty]" }),
      column("bad", "formula", { formula: "[amount] / [qty]" }),
    ],
    [
      ["Amount", "Qty", "Total", "Bad"],
      ["10", "2", "", ""],
      ["5", "0", "", ""],
    ],
  );
  const rendered = renderDocV2Reading(state);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  const html = rendered.value.html;
  assert.ok(html.includes('data-formula-cell="true"'), "formula cell carries its computed marker");
  assert.ok(html.includes(">20<"), "computed formula value is rendered");
  assert.ok(html.includes('data-formula-error="division_by_zero"'), "formula errors are exposed");
  assert.ok(html.includes(">#ERROR<"));
  assert.ok(html.includes('<tfoot><tr class="doc-table-total">'));
  assert.ok(html.includes('data-column-key="amount" data-aggregate="sum"'));
  assert.ok(html.includes('<span data-aggregate-value="true">15</span>'));
  const typedError = tableState(
    [column("amount", "number")],
    [
      ["Amount"],
      ["nope"],
    ],
  );
  const typedRendered = renderDocV2Reading(typedError);
  assert.equal(typedRendered.ok, true);
  if (typedRendered.ok) assert.ok(typedRendered.value.html.includes('data-cell-error="invalid_number"'));
  const table = rendered.value.model.blocks.find((block) => block.kind === "table");
  assert.ok(table !== undefined && table.kind === "table");
  if (table?.kind === "table") {
    assert.equal(table.totals?.length, 1);
    assert.equal(table.totals?.[0]?.columnKey, "amount");
    assert.equal(table.rows[1]?.cells[2]?.data?.computed, true);
    assert.equal(table.rows[1]?.cells[2]?.data?.display, "20");
    assert.equal(table.rows[2]?.cells[3]?.data?.errorReason, "division_by_zero");
  }
});

// Keep the helper referenced so future fixtures can assert state equality without unused warnings.
assert.equal(typeof tableOf, "function");
