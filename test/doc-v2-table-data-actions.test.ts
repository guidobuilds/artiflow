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
import { docV2StateToEditorJson, editorJsonToDocV2State } from "@artiflow/domain/doc-v2-editor";
import { applyDocV2Operations } from "@artiflow/domain/doc-v2-operations";
import { computeDocV2TableData } from "@artiflow/domain/doc-v2-table-data";
import {
  applyTableCellText,
  applyTableColumnUpdate,
  applyTablePaste,
  findDocV2Table,
  tablePasteNotice,
} from "../apps/dashboard/src/doc-v2/doc-v2-table-data-actions.ts";

let counter = 0;
const id = (): string => `n_${(++counter).toString(16).padStart(32, "0")}`;

const paragraph = (text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id() },
  content: text === "" ? [] : [{ type: "text", text }],
});

const cell = (kind: "tableHeader" | "tableCell", text: string) => ({
  type: kind,
  attrs: { nodeId: id() },
  content: [paragraph(text)],
});

const makeState = (): DocV2State => {
  const raw = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
      content: [
        {
          type: "table",
          attrs: {
            nodeId: id(),
            columns: [
              { key: "item", label: "Item", type: "text", formula: null },
              { key: "price", label: "Price", type: "number", formula: null, aggregate: "sum" },
              { key: "total", label: "Total", type: "formula", formula: "[price] * 2" },
            ],
          },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableHeader", "Item"), cell("tableHeader", "Price"), cell("tableHeader", "Total")],
            },
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableCell", "a"), cell("tableCell", "10"), cell("tableCell", "20")],
            },
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableCell", "b"), cell("tableCell", "5"), cell("tableCell", "10")],
            },
          ],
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

const cellByText = (state: DocV2State, text: string) => {
  for (const row of tableOf(state).content) {
    for (const entry of row.content) {
      const content = entry.content[0];
      if (content?.type === "paragraph" && content.content[0]?.type === "text" && content.content[0].text === text) {
        return entry;
      }
    }
  }
  throw new Error(`cell ${text} not found`);
};

test("updating column metadata validates formulas and preserves cell identity", () => {
  const state = makeState();
  const table = tableOf(state);
  const tableId = table.attrs.nodeId;
  const beforeCells = table.content.map((row) => row.content.map((entry) => entry.attrs.nodeId));

  const updated = applyTableColumnUpdate(state, tableId, 0, { label: "Concepto", type: "select", aggregate: "count" });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  const nextTable = tableOf(updated.value);
  assert.equal(nextTable.attrs.columns[0]?.label, "Concepto");
  assert.equal(nextTable.attrs.columns[0]?.type, "select");
  assert.equal(nextTable.attrs.columns[0]?.formula, null);
  assert.equal(nextTable.attrs.columns[0]?.aggregate, "count");
  assert.deepEqual(
    nextTable.content.map((row) => row.content.map((entry) => entry.attrs.nodeId)),
    beforeCells,
  );
  assert.equal(computeDocV2TableData(nextTable).totals.find((entry) => entry.columnKey === "item")?.value, 2);

  const roundTripped = editorJsonToDocV2State(docV2StateToEditorJson(updated.value));
  assert.equal(roundTripped.ok, true, roundTripped.ok ? "" : roundTripped.error.reason);
  if (roundTripped.ok) assert.equal(tableOf(roundTripped.value).attrs.columns[0]?.aggregate, "count");

  const changedFormula = applyTableColumnUpdate(state, tableId, 2, { formula: "[price] * 3" });
  assert.equal(changedFormula.ok, true);
  if (changedFormula.ok) {
    const data = computeDocV2TableData(tableOf(changedFormula.value));
    assert.equal(data.rows[0]?.cells.find((entry) => entry.columnKey === "total" && entry.isOrigin)?.value, 30);
  }

  const invalidFormula = applyTableColumnUpdate(state, tableId, 2, { formula: "[missing] + 1" });
  assert.equal(invalidFormula.ok, false);
  if (!invalidFormula.ok) assert.equal(invalidFormula.reason, "unknown_column");
  const cycle = applyTableColumnUpdate(state, tableId, 1, { type: "formula", formula: "[total] + 1" });
  assert.equal(cycle.ok, false);
  if (!cycle.ok) assert.equal(cycle.reason, "formula_cycle");
  assert.equal(tableOf(state).attrs.columns[1]?.type, "number", "invalid update leaves the source state unchanged");

  const cleared = applyTableColumnUpdate(state, tableId, 2, { type: "number" });
  assert.equal(cleared.ok, true);
  if (cleared.ok) {
    assert.equal(tableOf(cleared.value).attrs.columns[2]?.formula, null);
    assert.equal(tableOf(cleared.value).attrs.columns[2]?.type, "number");
  }
});

test("updating a cell text keeps the cell and paragraph node ids", () => {
  const state = makeState();
  const tableId = tableOf(state).attrs.nodeId;
  const target = cellByText(state, "10");
  const paragraphId = target.content[0]?.attrs.nodeId;
  const result = applyTableCellText(state, tableId, target.attrs.nodeId, "12.5");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const nextTarget = cellByText(result.value, "12.5");
  assert.equal(nextTarget.attrs.nodeId, target.attrs.nodeId);
  assert.equal(nextTarget.content[0]?.attrs.nodeId, paragraphId);
  const data = computeDocV2TableData(tableOf(result.value));
  assert.equal(data.rows[0]?.cells.find((entry) => entry.columnKey === "total" && entry.isOrigin)?.value, 25);
  assert.equal(data.totals.find((entry) => entry.columnKey === "price")?.value, 17.5);
  const missing = applyTableCellText(state, tableId, "n_00000000000000000000000000000000", "x");
  assert.equal(missing.ok, false);
});

test("pasting TSV expands rows and columns atomically, skips formula cells and preserves identities", () => {
  const state = makeState();
  const table = tableOf(state);
  const tableId = table.attrs.nodeId;
  const anchor = cellByText(state, "b");
  const existingCellIds = new Set(table.content.flatMap((row) => row.content.map((entry) => entry.attrs.nodeId)));
  const result = applyTablePaste(state, tableId, anchor.attrs.nodeId, "c\t7\tignored\t1\n8\t5\tignored\t2");
  assert.equal(result.ok, true, result.ok ? "" : result.reason);
  if (!result.ok) return;
  assert.equal(result.addedRows, 1);
  assert.equal(result.addedColumns, 1);
  assert.equal(result.skippedFormula, 2);
  assert.equal(result.wrote, 6);
  assert.equal(tablePasteNotice(result), "Pasted 6 cells; added 1 row and 1 column; skipped 2 formula cells.");
  const next = tableOf(result.value);
  assert.equal(next.content.length, 4);
  assert.equal(next.attrs.columns.length, 4);
  assert.equal(new Set(next.attrs.columns.map((column) => column.key)).size, 4);
  for (const row of next.content) {
    for (const entry of row.content) {
      if (existingCellIds.has(entry.attrs.nodeId)) continue;
      assert.equal(entry.attrs.nodeId.startsWith("n_"), true);
    }
  }
  const values = computeDocV2TableData(next);
  assert.equal(values.rows.length, 3);
  const row3 = values.rows[1];
  assert.equal(row3?.nodeId, tableOf(state).content[2]?.attrs.nodeId, "existing row identity is preserved");
  assert.equal(row3?.cells.find((entry) => entry.columnKey === "item")?.rawText, "c");
  assert.equal(row3?.cells.find((entry) => entry.columnKey === "item")?.nodeId, anchor.attrs.nodeId);
  assert.equal(row3?.cells.find((entry) => entry.columnKey === "price")?.rawText, "7");
  assert.equal(row3?.cells.find((entry) => entry.columnKey === "total" && entry.isOrigin)?.value, 14);
  const row4 = values.rows[2];
  assert.equal(row4?.cells.find((entry) => entry.columnKey === "item")?.rawText, "8");
  assert.equal(row4?.cells.find((entry) => entry.columnKey === "price")?.rawText, "5");
  const lastColumn = next.attrs.columns[3];
  assert.ok(lastColumn !== undefined);
  assert.equal(row3?.cells.find((entry) => entry.columnKey === lastColumn.key)?.rawText, "1");
  assert.equal(row4?.cells.find((entry) => entry.columnKey === lastColumn.key)?.rawText, "2");
  assert.equal(values.totals.find((entry) => entry.columnKey === "price")?.value, 22);
  const headerText = next.content[0]?.content[3]?.content[0];
  assert.equal(
    headerText?.type === "paragraph" && headerText.content[0]?.type === "text" ? headerText.content[0].text : "",
    lastColumn.label,
  );

  const empty = applyTablePaste(state, tableId, anchor.attrs.nodeId, "");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.reason, "empty_clipboard");
  const tooWide = applyTablePaste(
    state,
    tableId,
    anchor.attrs.nodeId,
    Array.from({ length: 35 }, () => "1").join("\t"),
  );
  assert.equal(tooWide.ok, false);
  if (!tooWide.ok) assert.equal(tooWide.reason, "limit_exceeded");
});

test("pasting into a merged table refuses expansion and writes only existing origin cells", () => {
  const raw = {
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION },
      content: [
        {
          type: "table",
          attrs: {
            nodeId: id(),
            columns: [
              { key: "a", label: "A", type: "text", formula: null },
              { key: "b", label: "B", type: "text", formula: null },
            ],
          },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableHeader", "A"), cell("tableHeader", "B")],
            },
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [{ ...cell("tableCell", "merged"), attrs: { nodeId: id(), colSpan: 2 } }],
            },
            {
              type: "tableRow",
              attrs: { nodeId: id() },
              content: [cell("tableCell", "x"), cell("tableCell", "y")],
            },
          ],
        },
      ],
    },
  };
  const validated = validateDocV2State(raw);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid fixture");
  const state = validated.value;
  const table = tableOf(state);
  const tableId = table.attrs.nodeId;
  const anchor = cellByText(state, "x");
  const expand = applyTablePaste(state, tableId, anchor.attrs.nodeId, "1\t2\t3\n4\t5\t6\n7\t8\t9");
  assert.equal(expand.ok, false);
  if (!expand.ok) assert.equal(expand.reason, "merged_cells");
  const merged = cellByText(state, "merged");
  const inside = applyTablePaste(state, tableId, merged.attrs.nodeId, "9\tignored");
  assert.equal(inside.ok, true);
  if (inside.ok) {
    assert.equal(inside.wrote, 1);
    const data = computeDocV2TableData(tableOf(inside.value));
    const origin = data.rows[0]?.cells.find((entry) => entry.columnKey === "a" && entry.isOrigin);
    assert.equal(origin?.rawText, "9");
    assert.equal(origin?.nodeId, merged.attrs.nodeId);
  }
});

test("MCP set_attrs can update table column aggregates and formulas under validation", () => {
  const state = makeState();
  const table = tableOf(state);
  const columns = table.attrs.columns.map((column) =>
    column.key === "item"
      ? { ...column, aggregate: "count" }
      : column.key === "total"
        ? { ...column, aggregate: "sum", formula: "ROUND([price] * 1.5, 1)" }
        : column,
  );
  const result = applyDocV2Operations(
    state,
    [
      {
        op: "set_attrs",
        node: { nodeId: table.attrs.nodeId },
        attrs: { nodeId: table.attrs.nodeId, columns },
      },
    ],
    { tabId: "main" },
  );
  assert.equal(result.ok, true, result.ok ? "" : result.error.reason);
  if (!result.ok) return;
  const nextTable = findDocV2Table(result.value.state, table.attrs.nodeId);
  assert.ok(nextTable !== null);
  assert.equal(nextTable.attrs.columns[0]?.aggregate, "count");
  assert.equal(nextTable.attrs.columns[2]?.aggregate, "sum");
  assert.equal(computeDocV2TableData(nextTable).totals.find((entry) => entry.columnKey === "total")?.value, 22.5);
  const invalid = applyDocV2Operations(
    state,
    [
      {
        op: "set_attrs",
        node: { nodeId: table.attrs.nodeId },
        attrs: {
          nodeId: table.attrs.nodeId,
          columns: columns.map((column) => (column.key === "total" ? { ...column, formula: "[missing] + 1" } : column)),
        },
      },
    ],
    { tabId: "main" },
  );
  assert.equal(invalid.ok, false);
});
