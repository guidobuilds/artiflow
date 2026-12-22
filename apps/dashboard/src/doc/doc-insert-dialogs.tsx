import { useState } from "react";

export type DocInsertTableDialogProps = {
  onInsert: (rows: number, columns: number) => void;
  onCancel: () => void;
};

export function DocInsertTableDialog({ onInsert, onCancel }: DocInsertTableDialogProps) {
  const [rows, setRowsValue] = useState("2");
  const [columns, setColumnsValue] = useState("2");
  const [hovered, setHovered] = useState<{ rows: number; columns: number } | null>(null);
  const parsedRows = Number.parseInt(rows, 10);
  const parsedColumns = Number.parseInt(columns, 10);
  const previewRows = hovered?.rows ?? (Number.isFinite(parsedRows) && parsedRows > 0 ? parsedRows : 0);
  const previewColumns = hovered?.columns ?? (Number.isFinite(parsedColumns) && parsedColumns > 0 ? parsedColumns : 0);
  const submit = (): void => {
    const nextRows = Number.parseInt(rows, 10);
    const nextColumns = Number.parseInt(columns, 10);
    if (!Number.isFinite(nextRows) || !Number.isFinite(nextColumns) || nextRows < 1 || nextColumns < 1) return;
    onInsert(nextRows, nextColumns);
  };
  const pick = (nextRows: number, nextColumns: number): void => {
    setRowsValue(String(nextRows));
    setColumnsValue(String(nextColumns));
    setHovered(null);
  };
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Insert table"
        className="doc-table-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="doc-table-dialog-title">Insert table</p>
        <div role="group" aria-label="Table size grid" className="doc-table-grid" onMouseLeave={() => setHovered(null)}>
          {Array.from({ length: 6 }, (_, rowIndex) => rowIndex + 1).map((rowNumber) => (
            <div key={rowNumber} className="doc-table-grid-row" role="presentation">
              {Array.from({ length: 8 }, (_, columnIndex) => columnIndex + 1).map((columnNumber) => {
                const active =
                  previewRows >= rowNumber && previewColumns >= columnNumber && previewRows > 0 && previewColumns > 0;
                return (
                  <button
                    key={columnNumber}
                    type="button"
                    className={`doc-table-grid-cell${active ? " is-active" : ""}`}
                    aria-label={`${rowNumber} rows, ${columnNumber} columns`}
                    onMouseEnter={() => setHovered({ rows: rowNumber, columns: columnNumber })}
                    onFocus={() => setHovered({ rows: rowNumber, columns: columnNumber })}
                    onClick={() => pick(rowNumber, columnNumber)}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <p className="doc-table-grid-status" role="status">
          {previewRows > 0 && previewColumns > 0
            ? `${previewRows} row${previewRows === 1 ? "" : "s"}, ${previewColumns} column${previewColumns === 1 ? "" : "s"}`
            : "Pick rows and columns"}
        </p>
        <label className="doc-table-dialog-field" htmlFor="doc-table-rows">
          <span>Rows</span>
          <input
            id="doc-table-rows"
            aria-label="Rows"
            type="number"
            min={1}
            max={200}
            value={rows}
            autoFocus
            onChange={(event) => setRowsValue(event.target.value)}
          />
        </label>
        <label className="doc-table-dialog-field" htmlFor="doc-table-columns">
          <span>Columns</span>
          <input
            id="doc-table-columns"
            aria-label="Columns"
            type="number"
            min={1}
            max={50}
            value={columns}
            onChange={(event) => setColumnsValue(event.target.value)}
          />
        </label>
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="doc-primary-button" onClick={submit}>
            Insert table
          </button>
        </div>
      </div>
    </div>
  );
}

export type DocInsertImageDialogProps = {
  onInsert: (file: File, alt: string) => Promise<string | null>;
  onCancel: () => void;
};

export function DocInsertImageDialog({ onInsert, onCancel }: DocInsertImageDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    if (file === null || busy) return;
    setBusy(true);
    setError(null);
    const failure = await onInsert(file, alt.trim());
    if (failure !== null) {
      setError(failure);
      setBusy(false);
    }
  };
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Insert image"
        className="doc-table-dialog doc-image-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="doc-table-dialog-title">Insert image</p>
        <label className="doc-table-dialog-field" htmlFor="doc-image-file">
          <span>Image file</span>
          <input
            id="doc-image-file"
            aria-label="Image file"
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            autoFocus
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setError(null);
            }}
          />
        </label>
        <label className="doc-table-dialog-field" htmlFor="doc-image-alt">
          <span>Alt text</span>
          <input
            id="doc-image-alt"
            aria-label="Alt text"
            type="text"
            value={alt}
            onChange={(event) => setAlt(event.target.value)}
          />
        </label>
        {error === null ? null : (
          <p role="alert" className="text-[12px] text-danger-text">
            {error}
          </p>
        )}
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="doc-primary-button"
            disabled={file === null || busy}
            onClick={() => void submit()}
          >
            {busy ? "Uploading…" : "Insert image"}
          </button>
        </div>
      </div>
    </div>
  );
}
