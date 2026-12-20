import type {
  DocV2Column,
  DocV2TableCellNode,
  DocV2TableHeaderNode,
  DocV2TableNode,
  DocV2TableRowNode,
} from "./doc-v2.ts";

export type DocV2TableGridCell = {
  readonly cell: DocV2TableCellNode | DocV2TableHeaderNode;
  readonly kind: "tableHeader" | "tableCell";
  readonly nodeId: string;
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowSpan: number;
  readonly colSpan: number;
};

export type DocV2TableGrid = {
  readonly table: DocV2TableNode;
  readonly columns: readonly DocV2Column[];
  readonly rows: readonly DocV2TableRowNode[];
  readonly rowCount: number;
  readonly columnCount: number;
  readonly cells: readonly DocV2TableGridCell[];
  readonly origins: ReadonlyMap<string, DocV2TableGridCell>;
  readonly occupancy: ReadonlyMap<string, DocV2TableGridCell>;
};

export const docV2TableGridKey = (rowIndex: number, columnIndex: number): string => `${rowIndex}:${columnIndex}`;

export const docV2TableCellSpans = (
  cell: DocV2TableCellNode | DocV2TableHeaderNode,
): { rowSpan: number; colSpan: number } => ({
  rowSpan: cell.attrs.rowSpan ?? 1,
  colSpan: cell.attrs.colSpan ?? 1,
});

export function buildDocV2TableGrid(table: DocV2TableNode): DocV2TableGrid {
  const rows = table.content;
  const columns = table.attrs.columns;
  const rowCount = rows.length;
  const columnCount = columns.length;
  const origins = new Map<string, DocV2TableGridCell>();
  const occupancy = new Map<string, DocV2TableGridCell>();
  const cells: DocV2TableGridCell[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row = rows[rowIndex] as DocV2TableRowNode;
    let columnIndex = 0;
    for (const cell of row.content) {
      while (occupancy.has(docV2TableGridKey(rowIndex, columnIndex))) columnIndex += 1;
      const spans = docV2TableCellSpans(cell);
      const rowSpan = Math.min(spans.rowSpan, rowCount - rowIndex);
      const colSpan = Math.min(spans.colSpan, columnCount - columnIndex);
      const entry: DocV2TableGridCell = {
        cell,
        kind: cell.type,
        nodeId: cell.attrs.nodeId,
        rowIndex,
        columnIndex,
        rowSpan,
        colSpan,
      };
      origins.set(docV2TableGridKey(rowIndex, columnIndex), entry);
      cells.push(entry);
      for (let row = rowIndex; row < rowIndex + rowSpan; row += 1) {
        for (let column = columnIndex; column < columnIndex + colSpan; column += 1) {
          occupancy.set(docV2TableGridKey(row, column), entry);
        }
      }
      columnIndex += colSpan;
    }
  }
  return { table, columns, rows, rowCount, columnCount, cells, origins, occupancy };
}

export const docV2TableGridCellAt = (
  grid: DocV2TableGrid,
  rowIndex: number,
  columnIndex: number,
): DocV2TableGridCell | undefined => grid.occupancy.get(docV2TableGridKey(rowIndex, columnIndex));

export const docV2TableGridOriginAt = (
  grid: DocV2TableGrid,
  rowIndex: number,
  columnIndex: number,
): DocV2TableGridCell | undefined => grid.origins.get(docV2TableGridKey(rowIndex, columnIndex));

export function docV2TableGridCellByNodeId(grid: DocV2TableGrid, nodeId: string): DocV2TableGridCell | undefined {
  return grid.cells.find((entry) => entry.nodeId === nodeId);
}

export const docV2TableHasSpans = (grid: DocV2TableGrid): boolean =>
  grid.cells.some((entry) => entry.rowSpan > 1 || entry.colSpan > 1);
