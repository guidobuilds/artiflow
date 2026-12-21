import type {
  DocColumn,
  DocTableCellNode,
  DocTableHeaderNode,
  DocTableNode,
  DocTableRowNode,
} from "./doc.ts";

export type DocTableGridCell = {
  readonly cell: DocTableCellNode | DocTableHeaderNode;
  readonly kind: "tableHeader" | "tableCell";
  readonly nodeId: string;
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowSpan: number;
  readonly colSpan: number;
};

export type DocTableGrid = {
  readonly table: DocTableNode;
  readonly columns: readonly DocColumn[];
  readonly rows: readonly DocTableRowNode[];
  readonly rowCount: number;
  readonly columnCount: number;
  readonly cells: readonly DocTableGridCell[];
  readonly origins: ReadonlyMap<string, DocTableGridCell>;
  readonly occupancy: ReadonlyMap<string, DocTableGridCell>;
};

export const docTableGridKey = (rowIndex: number, columnIndex: number): string => `${rowIndex}:${columnIndex}`;

export const docTableCellSpans = (
  cell: DocTableCellNode | DocTableHeaderNode,
): { rowSpan: number; colSpan: number } => ({
  rowSpan: cell.attrs.rowSpan ?? 1,
  colSpan: cell.attrs.colSpan ?? 1,
});

export function buildDocTableGrid(table: DocTableNode): DocTableGrid {
  const rows = table.content;
  const columns = table.attrs.columns;
  const rowCount = rows.length;
  const columnCount = columns.length;
  const origins = new Map<string, DocTableGridCell>();
  const occupancy = new Map<string, DocTableGridCell>();
  const cells: DocTableGridCell[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row = rows[rowIndex] as DocTableRowNode;
    let columnIndex = 0;
    for (const cell of row.content) {
      while (occupancy.has(docTableGridKey(rowIndex, columnIndex))) columnIndex += 1;
      const spans = docTableCellSpans(cell);
      const rowSpan = Math.min(spans.rowSpan, rowCount - rowIndex);
      const colSpan = Math.min(spans.colSpan, columnCount - columnIndex);
      const entry: DocTableGridCell = {
        cell,
        kind: cell.type,
        nodeId: cell.attrs.nodeId,
        rowIndex,
        columnIndex,
        rowSpan,
        colSpan,
      };
      origins.set(docTableGridKey(rowIndex, columnIndex), entry);
      cells.push(entry);
      for (let row = rowIndex; row < rowIndex + rowSpan; row += 1) {
        for (let column = columnIndex; column < columnIndex + colSpan; column += 1) {
          occupancy.set(docTableGridKey(row, column), entry);
        }
      }
      columnIndex += colSpan;
    }
  }
  return { table, columns, rows, rowCount, columnCount, cells, origins, occupancy };
}

export const docTableGridCellAt = (
  grid: DocTableGrid,
  rowIndex: number,
  columnIndex: number,
): DocTableGridCell | undefined => grid.occupancy.get(docTableGridKey(rowIndex, columnIndex));

export const docTableGridOriginAt = (
  grid: DocTableGrid,
  rowIndex: number,
  columnIndex: number,
): DocTableGridCell | undefined => grid.origins.get(docTableGridKey(rowIndex, columnIndex));

export function docTableGridCellByNodeId(grid: DocTableGrid, nodeId: string): DocTableGridCell | undefined {
  return grid.cells.find((entry) => entry.nodeId === nodeId);
}

export const docTableHasSpans = (grid: DocTableGrid): boolean =>
  grid.cells.some((entry) => entry.rowSpan > 1 || entry.colSpan > 1);
