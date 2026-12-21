import { Extension } from "@tiptap/core";
import type { DocV2TableNode } from "@artiflow/domain/doc-v2";
import { computeDocV2TableData, type DocV2TableDataCell } from "@artiflow/domain/doc-v2-table-data";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const docV2TableDataKey = new PluginKey("docV2TableData");

type CellPosition = { nodeId: string; pos: number; size: number; rowIndex: number };

const collectCellPositions = (table: ProseMirrorNode, tablePos: number): CellPosition[] => {
  const positions: CellPosition[] = [];
  table.forEach((row, rowOffset, rowIndex) => {
    row.forEach((cell, cellOffset) => {
      const nodeId = typeof cell.attrs.nodeId === "string" ? cell.attrs.nodeId : "";
      if (nodeId === "") return;
      positions.push({
        nodeId,
        pos: tablePos + 1 + rowOffset + 1 + cellOffset,
        size: cell.nodeSize,
        rowIndex,
      });
    });
  });
  return positions;
};

const formulaWidget = (cell: DocV2TableDataCell): HTMLElement => {
  const span = document.createElement("span");
  span.className = "docv2-formula-value";
  span.setAttribute("contenteditable", "false");
  span.setAttribute("data-formula-value", cell.display);
  if (cell.error !== null) {
    span.setAttribute("data-formula-error", cell.error.reason);
    span.setAttribute("title", cell.error.message);
    span.setAttribute("aria-label", `Calculation error: ${cell.error.message}`);
  }
  span.textContent = cell.display;
  return span;
};

const totalsWidget = (data: {
  columns: readonly { key: string; label: string }[];
  totals: readonly {
    columnKey: string;
    display: string;
    error: { reason: string; message: string } | null;
  }[];
}): HTMLElement => {
  const container = document.createElement("div");
  container.className = "docv2-table-totals";
  container.setAttribute("contenteditable", "false");
  container.setAttribute("role", "group");
  container.setAttribute("aria-label", "Table totals");
  container.setAttribute("data-table-totals", "true");
  for (const total of data.totals) {
    if (total.display === "" && total.error === null) continue;
    const column = data.columns.find((entry) => entry.key === total.columnKey);
    const entry = document.createElement("span");
    entry.className = "docv2-table-total";
    entry.setAttribute("data-total-column", total.columnKey);
    if (total.error !== null) {
      entry.setAttribute("data-aggregate-error", total.error.reason);
      entry.setAttribute("title", total.error.message);
    }
    entry.textContent = `${column?.label || total.columnKey}: ${total.display || "—"}`;
    container.append(entry);
  }
  return container;
};

const buildDecorations = (doc: ProseMirrorNode): DecorationSet => {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "table") return true;
    const columns = node.attrs.columns;
    if (!Array.isArray(columns)) return false;
    let tableNode: DocV2TableNode;
    try {
      tableNode = node.toJSON() as DocV2TableNode;
    } catch {
      return false;
    }
    let data;
    try {
      data = computeDocV2TableData(tableNode);
    } catch {
      return false;
    }
    const dataCells = new Map<string, DocV2TableDataCell>();
    for (const row of data.rows) {
      for (const cell of row.cells) {
        if (cell.isOrigin) dataCells.set(cell.nodeId, cell);
      }
    }
    for (const position of collectCellPositions(node, pos)) {
      if (position.rowIndex === 0) continue;
      const cell = dataCells.get(position.nodeId);
      if (cell === undefined) continue;
      if (cell.computed) {
        decorations.push(
          Decoration.node(position.pos, position.pos + position.size, {
            class: "docv2-cell-formula",
            "data-column-key": cell.columnKey,
            "data-formula-cell": "true",
            "aria-readonly": "true",
            ...(cell.error === null ? {} : { "data-formula-error": cell.error.reason, title: cell.error.message }),
          }),
        );
        decorations.push(
          Decoration.widget(position.pos + 1, () => formulaWidget(cell), {
            side: -1,
            key: `docv2-formula-${cell.nodeId}-${cell.display}-${cell.error?.reason ?? ""}`,
          }),
        );
        continue;
      }
      if (cell.error !== null) {
        decorations.push(
          Decoration.node(position.pos, position.pos + position.size, {
            class: "docv2-cell-error",
            "data-column-key": cell.columnKey,
            "data-cell-error": cell.error.reason,
            title: cell.error.message,
            "aria-invalid": "true",
          }),
        );
      }
    }
    const totals = data.totals.filter((entry) => entry.aggregate !== "none");
    if (totals.length > 0) {
      const signature = totals.map((entry) => `${entry.columnKey}:${entry.display}`).join("|");
      decorations.push(
        Decoration.widget(pos + node.nodeSize, () => totalsWidget({ columns: data.columns, totals }), {
          side: 1,
          key: `docv2-table-totals-${String(node.attrs.nodeId ?? pos)}-${signature}`,
        }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
};

export const DocV2TableDataExtension = Extension.create({
  name: "docV2TableData",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: docV2TableDataKey,
        props: {
          decorations: (state) => buildDecorations(state.doc),
        },
      }),
    ];
  },
});
