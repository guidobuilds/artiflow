import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2State,
  type DocV2TableCellNode,
  type DocV2TableHeaderNode,
  type DocV2TableNode,
} from "@artiflow/domain/doc-v2";
import {
  diffDocV2States,
  docV2StatesSemanticallyEqual,
  docV2StateToEditorJson,
  editorJsonToDocV2State,
} from "@artiflow/domain/doc-v2-editor";
import { projectMarkdown } from "@artiflow/domain/doc-v2-markdown";
import { applyDocV2Operations, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import { buildDocV2ReadingModel, renderDocV2Reading } from "@artiflow/domain/doc-v2-render";
import { buildDocV2TableGrid, docV2TableGridCellAt } from "@artiflow/domain/doc-v2-table-grid";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: DOC_V2_FORMAT_VERSION,
  kind: DOC_V2_KIND,
  doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
});

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const cell = (
  kind: "tableHeader" | "tableCell",
  nodeId: string,
  paragraphId: string,
  text: string,
  spans: { rowSpan?: number; colSpan?: number } = {},
) => ({
  type: kind,
  attrs: { nodeId, ...spans },
  content: [paragraph(paragraphId, text)],
});

const row = (nodeId: string, cells: unknown[]) => ({ type: "tableRow", attrs: { nodeId }, content: cells });

const baseTableState = (): DocV2State =>
  okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null, alignment: "left" },
            { key: "b", label: "B", type: "text", formula: null },
            { key: "c", label: "C", type: "text", formula: null, alignment: "right" },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1"),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1"),
            cell("tableHeader", nodeIdOf(7), nodeIdOf(8), "C1"),
          ]),
          row(nodeIdOf(9), [
            cell("tableCell", nodeIdOf(10), nodeIdOf(11), "A2"),
            cell("tableCell", nodeIdOf(12), nodeIdOf(13), "B2"),
            cell("tableCell", nodeIdOf(14), nodeIdOf(15), "C2"),
          ]),
          row(nodeIdOf(16), [
            cell("tableCell", nodeIdOf(17), nodeIdOf(18), "A3"),
            cell("tableCell", nodeIdOf(19), nodeIdOf(20), "B3"),
            cell("tableCell", nodeIdOf(21), nodeIdOf(22), "C3"),
          ]),
        ],
      },
    ]),
  );

const tableOf = (state: DocV2State): DocV2TableNode => {
  const table = state.doc.content[0];
  assert.equal(table?.type, "table");
  return table as DocV2TableNode;
};

const findCell = (state: DocV2State, nodeId: string) => {
  const grid = buildDocV2TableGrid(tableOf(state));
  return grid.cells.find((entry) => entry.nodeId === nodeId);
};

const apply = (state: DocV2State, operations: unknown[], anchors: readonly DocV2Anchor[] = []) =>
  applyDocV2Operations(clone(state), operations as never, {
    tabId: "main",
    anchors,
    ...(anchors.length === 0 ? {} : { anchors }),
  });

test("schema validates merged cells and column widths without gaps or overlaps", () => {
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null, width: 160 },
            { key: "b", label: "B", type: "text", formula: null },
            { key: "c", label: "C", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            {
              ...cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1", { colSpan: 2 }),
              attrs: { nodeId: nodeIdOf(3), colSpan: 2 },
            },
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "C1"),
          ]),
          row(nodeIdOf(7), [
            cell("tableCell", nodeIdOf(8), nodeIdOf(9), "A2", { rowSpan: 2 }),
            cell("tableCell", nodeIdOf(10), nodeIdOf(11), "B2"),
            cell("tableCell", nodeIdOf(12), nodeIdOf(13), "C2"),
          ]),
          row(nodeIdOf(14), [
            cell("tableCell", nodeIdOf(15), nodeIdOf(16), "B3"),
            cell("tableCell", nodeIdOf(17), nodeIdOf(18), "C3"),
          ]),
        ],
      },
    ]),
  );
  const table = tableOf(state);
  assert.equal(table.attrs.columns[0]?.width, 160);
  assert.equal(table.content[0]?.content[0]?.attrs.colSpan, 2);
  assert.equal(table.content[1]?.content[0]?.attrs.rowSpan, 2);
  assert.equal("rowSpan" in (table.content[1]?.content[0]?.attrs ?? {}), true);
  const grid = buildDocV2TableGrid(table);
  assert.equal(grid.cells.length, 7);
  assert.equal(docV2TableGridCellAt(grid, 2, 0)?.nodeId, nodeIdOf(8));
  assert.equal(docV2TableGridCellAt(grid, 0, 1)?.nodeId, nodeIdOf(3));

  const overlap = validateDocV2State(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1"),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1", { rowSpan: 2 }),
          ]),
          row(nodeIdOf(7), [cell("tableCell", nodeIdOf(8), nodeIdOf(9), "A2", { colSpan: 2 })]),
        ],
      },
    ]),
  );
  assert.equal(overlap.ok, false);
  if (!overlap.ok) assert.equal(overlap.error.reason, "invalid_content");

  const gap = validateDocV2State(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [row(nodeIdOf(2), [cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1")])],
      },
    ]),
  );
  assert.equal(gap.ok, false);
  if (!gap.ok) assert.equal(gap.error.reason, "invalid_content");

  const outOfBounds = validateDocV2State(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1", { rowSpan: 2 }),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1"),
          ]),
        ],
      },
    ]),
  );
  assert.equal(outOfBounds.ok, false);
  if (!outOfBounds.ok) assert.equal(outOfBounds.error.reason, "invalid_content");

  const badWidth = validateDocV2State(
    rawState([
      {
        type: "table",
        attrs: { nodeId: nodeIdOf(1), columns: [{ key: "a", label: "A", type: "text", formula: null, width: 4 }] },
        content: [row(nodeIdOf(2), [cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1")])],
      },
    ]),
  );
  assert.equal(badWidth.ok, false);
  if (!badWidth.ok) assert.equal(badWidth.error.reason, "invalid_attribute");

  const badSpan = validateDocV2State(
    rawState([
      {
        type: "table",
        attrs: { nodeId: nodeIdOf(1), columns: [{ key: "a", label: "A", type: "text", formula: null }] },
        content: [row(nodeIdOf(2), [cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1", { colSpan: 0 })])],
      },
    ]),
  );
  assert.equal(badSpan.ok, false);
  if (!badSpan.ok) assert.equal(badSpan.error.reason, "invalid_attribute");
});

test("editor conversion round-trips spans and column widths", () => {
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null, width: 200 },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1"),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1"),
          ]),
          row(nodeIdOf(7), [
            {
              ...cell("tableCell", nodeIdOf(8), nodeIdOf(9), "A2"),
              attrs: { nodeId: nodeIdOf(8), colSpan: 2, rowSpan: 2 },
            },
          ]),
          row(nodeIdOf(10), []),
        ],
      },
    ]),
  );
  const editing = docV2StateToEditorJson(state);
  const back = editorJsonToDocV2State(editing);
  assert.equal(back.ok, true, back.ok ? "" : `${back.error.reason} ${back.error.pointer}`);
  if (!back.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(back.value, state), true);
  assert.equal(tableOf(back.value).attrs.columns[0]?.width, 200);
  assert.equal(tableOf(back.value).content[1]?.content[0]?.attrs.colSpan, 2);
  assert.equal(tableOf(back.value).content[1]?.content[0]?.attrs.rowSpan, 2);
  assert.equal(tableOf(back.value).content[2]?.content.length, 0);
});

test("reading render exposes rowspan, colspan and colgroup widths", () => {
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null, alignment: "left", width: 180 },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1", { colSpan: 2 })]),
          row(nodeIdOf(5), [
            cell("tableCell", nodeIdOf(6), nodeIdOf(7), "A2", { rowSpan: 2 }),
            cell("tableCell", nodeIdOf(8), nodeIdOf(9), "B2"),
          ]),
          row(nodeIdOf(10), [cell("tableCell", nodeIdOf(11), nodeIdOf(12), "B3")]),
        ],
      },
    ]),
  );
  const built = buildDocV2ReadingModel(state);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  const table = built.value.blocks[0];
  assert.equal(table?.kind, "table");
  if (table?.kind !== "table") return;
  assert.equal(table.columns[0]?.width, 180);
  assert.equal(table.columns[1]?.width, null);
  assert.equal(table.rows[0]?.cells[0]?.colSpan, 2);
  assert.equal(table.rows[0]?.cells[0]?.column, 0);
  assert.equal(table.rows[1]?.cells[0]?.rowSpan, 2);
  assert.equal(table.rows[2]?.cells[0]?.column, 1);
  assert.equal(table.rows[2]?.cells[0]?.alignment, null);
  const rendered = renderDocV2Reading(state);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) return;
  assert.ok(rendered.value.html.includes('<colgroup><col style="width:180px"></col><col></col></colgroup>'));
  assert.ok(rendered.value.html.includes('colspan="2"'));
  assert.ok(rendered.value.html.includes('rowspan="2"'));
  assert.ok(
    rendered.value.html.includes(
      '<th id="n_00000000000000000000000000000003" data-node-id="n_00000000000000000000000000000003" colspan="2" scope="col"',
    ),
  );
  assert.ok(
    rendered.value.html.includes(
      '<td id="n_00000000000000000000000000000006" data-node-id="n_00000000000000000000000000000006" rowspan="2" style="text-align:left">',
    ),
  );
});

test("markdown projection reports merged cell and width losses while keeping GFM rows rectangular", () => {
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null, width: 180 },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1"),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1"),
          ]),
          row(nodeIdOf(7), [cell("tableCell", nodeIdOf(8), nodeIdOf(9), "A2", { colSpan: 2 })]),
        ],
      },
    ]),
  );
  const projected = projectMarkdown(state);
  const reasons = projected.losses.map((loss) => loss.reason);
  assert.equal(reasons.includes("merged_cells_not_represented_in_gfm"), true);
  assert.equal(reasons.includes("column_width_not_represented_in_gfm"), true);
  assert.equal(projected.markdown, "| A1 | B1 |\n| --- | --- |\n| A2 |  |\n");
  const spanLoss = projected.losses.find((loss) => loss.reason === "merged_cells_not_represented_in_gfm");
  assert.deepEqual(spanLoss?.detail, { rowSpan: 1, colSpan: 2 });
});

test("merge and split table cell operations preserve identities, content and anchors", () => {
  const state = baseTableState();
  const anchors: DocV2Anchor[] = [
    { id: "origin-cell", type: "comment", tabId: "main", target: { kind: "node", nodeId: nodeIdOf(10) } },
    { id: "absorbed-cell", type: "comment", tabId: "main", target: { kind: "node", nodeId: nodeIdOf(12) } },
    {
      id: "absorbed-paragraph",
      type: "suggestion",
      tabId: "main",
      target: { kind: "text", nodeId: nodeIdOf(13), start: 0, end: 2 },
    },
  ];
  const merged = apply(
    state,
    [
      {
        op: "merge_table_cells",
        table: { nodeId: nodeIdOf(1) },
        range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 2 },
      },
    ],
    anchors,
  );
  assert.equal(merged.ok, true, merged.ok ? "" : merged.error.reason);
  if (!merged.ok) return;
  const mergedTable = tableOf(merged.value.state);
  const mergedRow = mergedTable.content[1];
  assert.equal(mergedRow?.content.length, 1);
  assert.equal(mergedRow?.content[0]?.attrs.nodeId, nodeIdOf(10));
  assert.equal(mergedRow?.content[0]?.attrs.colSpan, 3);
  assert.equal(mergedRow?.content[0]?.content.length, 3);
  assert.deepEqual(
    mergedRow?.content[0]?.content.map((block) =>
      block.type === "paragraph" && block.content[0]?.type === "text" ? block.content[0].text : "",
    ),
    ["A2", "B2", "C2"],
  );
  assert.equal(findCell(merged.value.state, nodeIdOf(12)), undefined);
  assert.equal(findCell(merged.value.state, nodeIdOf(14)), undefined);
  assert.deepEqual(merged.value.anchors.map((anchor) => anchor.id).sort(), ["absorbed-paragraph", "origin-cell"]);
  assert.equal(
    merged.value.anchorChanges.removed.some((anchor) => anchor.id === "absorbed-cell"),
    true,
  );
  assert.equal(merged.value.changes[0]?.op, "merge_table_cells");

  const split = apply(
    merged.value.state,
    [
      {
        op: "split_table_cell",
        table: { nodeId: nodeIdOf(1) },
        cell: { nodeId: nodeIdOf(10) },
        newCells: [
          { rowIndex: 1, columnIndex: 1, cell: cell("tableCell", nodeIdOf(30), nodeIdOf(31), "B2") },
          { rowIndex: 1, columnIndex: 2, cell: cell("tableCell", nodeIdOf(32), nodeIdOf(33), "") },
        ],
      },
    ],
    merged.value.anchors,
  );
  assert.equal(split.ok, true, split.ok ? "" : split.error.reason);
  if (!split.ok) return;
  const splitTable = tableOf(split.value.state);
  assert.equal(splitTable.content[1]?.content.length, 3);
  assert.deepEqual(
    splitTable.content[1]?.content.map((entry) => entry.attrs.nodeId),
    [nodeIdOf(10), nodeIdOf(30), nodeIdOf(32)],
  );
  assert.equal(splitTable.content[1]?.content[0]?.attrs.colSpan, undefined);
  assert.equal(splitTable.content[1]?.content[0]?.content.length, 3);
  assert.equal(split.value.anchors.length, 2);

  const vertical = apply(
    clone(state),
    [
      {
        op: "merge_table_cells",
        table: { nodeId: nodeIdOf(1) },
        range: { startRowIndex: 1, startColumnIndex: 2, endRowIndex: 2, endColumnIndex: 2 },
      },
    ],
    anchors,
  );
  assert.equal(vertical.ok, true, vertical.ok ? "" : vertical.error.reason);
  if (!vertical.ok) return;
  const verticalTable = tableOf(vertical.value.state);
  assert.equal(verticalTable.content[1]?.content[2]?.attrs.rowSpan, 2);
  assert.equal(verticalTable.content[2]?.content.length, 2);
  assert.equal(findCell(vertical.value.state, nodeIdOf(21)), undefined);
  const verticalSplit = apply(vertical.value.state, [
    {
      op: "split_table_cell",
      table: { nodeId: nodeIdOf(1) },
      cell: { nodeId: nodeIdOf(14) },
      newCells: [{ rowIndex: 2, columnIndex: 2, cell: cell("tableCell", nodeIdOf(40), nodeIdOf(41), "C3") }],
    },
  ]);
  assert.equal(verticalSplit.ok, true, verticalSplit.ok ? "" : verticalSplit.error.reason);
  if (!verticalSplit.ok) return;
  assert.equal(tableOf(verticalSplit.value.state).content[2]?.content.length, 3);
  assert.equal(tableOf(verticalSplit.value.state).content[2]?.content[2]?.attrs.nodeId, nodeIdOf(40));
  assert.equal(findCell(verticalSplit.value.state, nodeIdOf(14))?.rowSpan, 1);
});

test("merge and split refuse invalid ranges and keep the grid valid", () => {
  const state = baseTableState();
  const headerMerge = apply(state, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 0, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 0 },
    },
  ]);
  assert.equal(headerMerge.ok, false);
  if (!headerMerge.ok) assert.equal(headerMerge.error.reason, "invalid_arguments");

  const single = apply(state, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 0 },
    },
  ]);
  assert.equal(single.ok, false);
  if (!single.ok) assert.equal(single.error.reason, "invalid_arguments");

  const outOfBounds = apply(state, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 3, endColumnIndex: 0 },
    },
  ]);
  assert.equal(outOfBounds.ok, false);
  if (!outOfBounds.ok) assert.equal(outOfBounds.error.reason, "position_out_of_bounds");

  const notMerged = apply(state, [
    { op: "split_table_cell", table: { nodeId: nodeIdOf(1) }, cell: { nodeId: nodeIdOf(10) }, newCells: [] },
  ]);
  assert.equal(notMerged.ok, false);
  if (!notMerged.ok) assert.equal(notMerged.error.reason, "invalid_arguments");

  const merged = apply(state, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 1 },
    },
  ]);
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  const wrongCount = apply(merged.value.state, [
    { op: "split_table_cell", table: { nodeId: nodeIdOf(1) }, cell: { nodeId: nodeIdOf(10) }, newCells: [] },
  ]);
  assert.equal(wrongCount.ok, false);
  if (!wrongCount.ok) assert.equal(wrongCount.error.reason, "invalid_arguments");
  const gapSplit = apply(merged.value.state, [
    {
      op: "split_table_cell",
      table: { nodeId: nodeIdOf(1) },
      cell: { nodeId: nodeIdOf(10) },
      newCells: [{ rowIndex: 2, columnIndex: 1, cell: cell("tableCell", nodeIdOf(50), nodeIdOf(51), "X") }],
    },
  ]);
  assert.equal(gapSplit.ok, false);
  if (!gapSplit.ok) assert.equal(gapSplit.error.reason, "invalid_arguments");

  const headerType = apply(merged.value.state, [
    {
      op: "split_table_cell",
      table: { nodeId: nodeIdOf(1) },
      cell: { nodeId: nodeIdOf(10) },
      newCells: [{ rowIndex: 1, columnIndex: 1, cell: cell("tableHeader", nodeIdOf(52), nodeIdOf(53), "X") }],
    },
  ]);
  assert.equal(headerType.ok, false);
  if (!headerType.ok) assert.equal(headerType.error.reason, "invalid_arguments");

  const columnDelete = apply(merged.value.state, [
    { op: "delete_table_column", table: { nodeId: nodeIdOf(1) }, columnIndex: 0 },
  ]);
  assert.equal(columnDelete.ok, true, columnDelete.ok ? "" : columnDelete.error.reason);
  if (!columnDelete.ok) return;
  const shrunk = tableOf(columnDelete.value.state);
  assert.equal(shrunk.attrs.columns.length, 2);
  assert.equal(shrunk.content[1]?.content[0]?.attrs.nodeId, nodeIdOf(10));
  assert.equal(shrunk.content[1]?.content[0]?.attrs.colSpan, undefined);
  assert.equal(shrunk.content[1]?.content[0]?.content.length, 2);
});

const mergeDoc = (): { state: DocV2State; tableId: string } => {
  const state = baseTableState();
  const merged = apply(state, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 1 },
    },
  ]);
  assert.equal(merged.ok, true);
  if (!merged.ok) throw new Error("merge failed");
  return { state: merged.value.state, tableId: nodeIdOf(1) };
};

test("anchors survive merge and split round-trip on cells and moved paragraphs", () => {
  const { state } = mergeDoc();
  const anchors: DocV2Anchor[] = [
    {
      id: "merged-text",
      type: "comment",
      tabId: "main",
      target: { kind: "text", nodeId: nodeIdOf(13), start: 0, end: 2 },
    },
  ];
  const split = apply(
    state,
    [
      {
        op: "split_table_cell",
        table: { nodeId: nodeIdOf(1) },
        cell: { nodeId: nodeIdOf(10) },
        newCells: [{ rowIndex: 1, columnIndex: 1, cell: cell("tableCell", nodeIdOf(60), nodeIdOf(61), "nuevo") }],
      },
    ],
    anchors,
  );
  assert.equal(split.ok, true, split.ok ? "" : split.error.reason);
  if (!split.ok) return;
  assert.equal(split.value.anchors[0]?.id, "merged-text");
  assert.equal(split.value.anchorChanges.removed.length, 0);
});

test("delete row and column honor spans without losing remaining grid cells", () => {
  const state = okState(
    rawState([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(1),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          row(nodeIdOf(2), [
            cell("tableHeader", nodeIdOf(3), nodeIdOf(4), "A1"),
            cell("tableHeader", nodeIdOf(5), nodeIdOf(6), "B1"),
          ]),
          row(nodeIdOf(7), [
            cell("tableCell", nodeIdOf(8), nodeIdOf(9), "A2", { rowSpan: 2 }),
            cell("tableCell", nodeIdOf(10), nodeIdOf(11), "B2"),
          ]),
          row(nodeIdOf(12), [cell("tableCell", nodeIdOf(13), nodeIdOf(14), "B3")]),
        ],
      },
    ]),
  );
  const deleteRow = apply(state, [
    { op: "delete_table_row", table: { nodeId: nodeIdOf(1) }, row: { nodeId: nodeIdOf(7) } },
  ]);
  assert.equal(deleteRow.ok, false);
  if (!deleteRow.ok) assert.equal(deleteRow.error.reason, "invalid_arguments");
  const deleteCoveredRow = apply(state, [
    { op: "delete_table_row", table: { nodeId: nodeIdOf(1) }, row: { nodeId: nodeIdOf(12) } },
  ]);
  assert.equal(deleteCoveredRow.ok, true, deleteCoveredRow.ok ? "" : deleteCoveredRow.error.reason);
  if (!deleteCoveredRow.ok) return;
  const shrunk = tableOf(deleteCoveredRow.value.state);
  assert.equal(shrunk.content.length, 2);
  assert.equal(shrunk.content[1]?.content[0]?.attrs.rowSpan, undefined);
  assert.equal(shrunk.content[1]?.content[0]?.attrs.nodeId, nodeIdOf(8));

  assert.equal(tableOf(state).content[0]?.content[0]?.type as string | undefined, "tableHeader");
  const typedCell = tableOf(state).content[1]?.content[0] as DocV2TableCellNode | DocV2TableHeaderNode | undefined;
  assert.equal(typedCell?.type, "tableCell");
  assert.equal(typedCell?.content[0]?.type, "paragraph");
});

test("diff round-trips merge and split without passing through an invalid grid", () => {
  const base = baseTableState();
  const merged = apply(base, [
    {
      op: "merge_table_cells",
      table: { nodeId: nodeIdOf(1) },
      range: { startRowIndex: 1, startColumnIndex: 0, endRowIndex: 1, endColumnIndex: 1 },
    },
  ]);
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  const toMerged = diffDocV2States(base, merged.value.state, { tabId: "main" });
  assert.equal(toMerged.ok, true, toMerged.ok ? "" : toMerged.reason);
  if (!toMerged.ok) return;
  const mergedReplay = applyDocV2Operations(base, toMerged.operations, { tabId: "main" });
  assert.equal(mergedReplay.ok, true, mergedReplay.ok ? "" : mergedReplay.error.reason);
  if (!mergedReplay.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(mergedReplay.value.state, merged.value.state), true);

  const split = apply(merged.value.state, [
    {
      op: "split_table_cell",
      table: { nodeId: nodeIdOf(1) },
      cell: { nodeId: nodeIdOf(10) },
      newCells: [{ rowIndex: 1, columnIndex: 1, cell: cell("tableCell", nodeIdOf(60), nodeIdOf(61), "nuevo") }],
    },
  ]);
  assert.equal(split.ok, true, split.ok ? "" : split.error.reason);
  if (!split.ok) return;
  const toSplit = diffDocV2States(merged.value.state, split.value.state, { tabId: "main" });
  assert.equal(toSplit.ok, true, toSplit.ok ? "" : toSplit.reason);
  if (!toSplit.ok) return;
  const splitReplay = applyDocV2Operations(merged.value.state, toSplit.operations, { tabId: "main" });
  assert.equal(splitReplay.ok, true, splitReplay.ok ? "" : splitReplay.error.reason);
  if (!splitReplay.ok) return;
  assert.equal(docV2StatesSemanticallyEqual(splitReplay.value.state, split.value.state), true);
});
