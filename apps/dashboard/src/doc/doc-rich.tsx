import { useState } from "react";

import { DOC_CALLOUT_KINDS, type DocCalloutKind } from "@artiflow/domain/doc-rich";

export type RichDialogId = "callout" | "toggle" | "localSelect";

export type RichInsertPayload =
  | { kind: "callout"; calloutKind: DocCalloutKind; title: string | null }
  | { kind: "toggle"; title: string; open: boolean }
  | { kind: "localSelect"; options: string[]; multiple: boolean };

const CALLOUT_LABELS: Readonly<Record<DocCalloutKind, string>> = {
  info: "Information",
  warning: "Warning",
  error: "Error",
  success: "Success",
  note: "Note",
  custom: "Custom",
};

const DIALOG_LABEL: Readonly<Record<RichDialogId, string>> = {
  callout: "Insert callout",
  toggle: "Insert toggle",
  localSelect: "Insert local select",
};

const parseOptions = (raw: string): string[] => {
  const out: string[] = [];
  for (const piece of raw.split(/[\n,]/)) {
    const option = piece.trim();
    if (option !== "" && !out.includes(option)) out.push(option);
  }
  return out;
};

export type DocRichInsertDialogProps = {
  kind: RichDialogId;
  onInsert: (payload: RichInsertPayload) => void;
  onCancel: () => void;
};

export function DocRichInsertDialog({ kind, onInsert, onCancel }: DocRichInsertDialogProps) {
  const [calloutKind, setCalloutKind] = useState<DocCalloutKind>("info");
  const [title, setTitle] = useState("");
  const [open, setOpen] = useState(true);
  const [optionsRaw, setOptionsRaw] = useState("Pendiente, En progreso, Completado");
  const [multiple, setMultiple] = useState(false);
  const [error, setError] = useState("");

  const submit = (): void => {
    setError("");
    if (kind === "callout") {
      const trimmed = title.trim();
      onInsert({
        kind: "callout",
        calloutKind,
        title: trimmed === "" ? null : trimmed,
      });
      return;
    }
    if (kind === "toggle") {
      const trimmed = title.trim();
      onInsert({ kind: "toggle", title: trimmed === "" ? "Toggle" : trimmed, open });
      return;
    }
    const options = parseOptions(optionsRaw);
    if (options.length === 0) {
      setError("Add at least one local option.");
      return;
    }
    onInsert({ kind: "localSelect", options, multiple });
  };

  const labelId = `doc-rich-${kind}-dialog`;
  return (
    <div className="doc-table-dialog-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={DIALOG_LABEL[kind]}
        className="doc-table-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <p className="doc-table-dialog-title">{DIALOG_LABEL[kind]}</p>
        {kind === "callout" ? (
          <>
            <label className="doc-table-dialog-field" htmlFor={`${labelId}-kind`}>
              <span>Callout type</span>
              <select
                id={`${labelId}-kind`}
                aria-label="Callout type"
                value={calloutKind}
                onChange={(event) => setCalloutKind(event.target.value as DocCalloutKind)}
              >
                {DOC_CALLOUT_KINDS.map((value) => (
                  <option key={value} value={value}>
                    {CALLOUT_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="doc-table-dialog-field" htmlFor={`${labelId}-title`}>
              <span>Title</span>
              <input
                id={`${labelId}-title`}
                aria-label="Callout title"
                value={title}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
          </>
        ) : null}
        {kind === "toggle" ? (
          <>
            <label className="doc-table-dialog-field" htmlFor={`${labelId}-title`}>
              <span>Title</span>
              <input
                id={`${labelId}-title`}
                aria-label="Toggle title"
                value={title}
                autoFocus
                placeholder="Toggle"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="doc-table-dialog-inline">
              <input
                type="checkbox"
                aria-label="Open by default"
                checked={open}
                onChange={(event) => setOpen(event.target.checked)}
              />
              <span>Open by default</span>
            </label>
          </>
        ) : null}
        {kind === "localSelect" ? (
          <>
            <label className="doc-table-dialog-field" htmlFor={`${labelId}-options`}>
              <span>Options</span>
              <textarea
                id={`${labelId}-options`}
                aria-label="Local options"
                rows={3}
                value={optionsRaw}
                autoFocus
                onChange={(event) => setOptionsRaw(event.target.value)}
              />
            </label>
            <label className="doc-table-dialog-inline">
              <input
                type="checkbox"
                aria-label="Allow multiple selections"
                checked={multiple}
                onChange={(event) => setMultiple(event.target.checked)}
              />
              <span>Allow multiple selections</span>
            </label>
          </>
        ) : null}
        {error === "" ? null : (
          <p role="alert" className="doc-rich-error">
            {error}
          </p>
        )}
        <div className="doc-table-dialog-actions">
          <button type="button" className="doc-secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="doc-primary-button" onClick={submit}>
            {DIALOG_LABEL[kind]}
          </button>
        </div>
      </div>
    </div>
  );
}
