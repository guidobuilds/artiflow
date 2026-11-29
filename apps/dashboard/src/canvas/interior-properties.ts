import { createElement, useEffect, useState, type ReactElement } from "react";
import type { InteriorFailure, InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import {
  INTERIOR_EDIT_MAX_TEXT_BYTES,
  interiorTextValueIsAllowed,
  type InteriorPatchOp,
} from "@artiflow/domain/interior-edit";
import {
  INTERIOR_ELEMENT_PROPERTIES,
  INTERIOR_PROPERTIES_STALE,
  type InteriorPanelTarget,
} from "./interior-selection.ts";
import {
  ARTBOARD_EXPORT_PENDING,
  ARTBOARD_EXPORT_SCALES,
  ARTBOARD_EXPORT_SELECTION,
  ARTBOARD_EXPORT_TITLE,
  ARTBOARD_EXPORT_WHOLE,
  type ArtboardExportScale,
  type ArtboardExportTarget,
} from "./artboard-export.ts";

export const INTERIOR_PROPERTIES_MAX_PIXELS = 10_000;
export const INTERIOR_PROPERTIES_UNAVAILABLE = "Select an element inside the artboard to edit its properties.";
export const INTERIOR_PROPERTIES_APPLIED = "Applied to the artboard.";
export const INTERIOR_PROPERTIES_PENDING = "Applying to the artboard…";
export const INTERIOR_EXPORT_CAPTION = "Exports the PNG from the artboard composition, 1x or 2x.";

export const INTERIOR_PROPERTIES_ALIGNS = ["", "flex-start", "center", "flex-end", "stretch", "baseline"] as const;
export const INTERIOR_PROPERTIES_JUSTIFIES = [
  "",
  "flex-start",
  "center",
  "flex-end",
  "space-between",
  "space-around",
  "space-evenly",
] as const;
export const INTERIOR_PROPERTIES_DIRECTIONS = ["row", "column", "row-reverse", "column-reverse"] as const;

const PIXELS = /^(\d+(?:\.\d+)?)\s*(?:px)?$/;

export type InteriorPropertiesEditable = {
  readonly text: boolean;
  readonly size: boolean;
  readonly layout: boolean;
};

export type InteriorPropertiesDraft = {
  readonly text: string;
  readonly width: string;
  readonly height: string;
  readonly direction: string;
  readonly gap: string;
  readonly align: string;
  readonly justify: string;
  readonly paddingTop: string;
  readonly paddingRight: string;
  readonly paddingBottom: string;
  readonly paddingLeft: string;
};

export type InteriorLength =
  { readonly status: "none" } | { readonly status: "invalid" } | { readonly status: "value"; readonly value: string };

export type InteriorPropertiesCommit =
  | { readonly status: "none" }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "patch"; readonly ops: readonly InteriorPatchOp[] };

export const interiorPropertiesNodeOf = (snapshot: InteriorSnapshot | null, nodeId: string): InteriorNode | null => {
  if (snapshot === null) return null;
  const stack: InteriorNode[] = [snapshot.root];
  while (stack.length > 0) {
    const node = stack.pop() as InteriorNode;
    if (node.id === nodeId) return node;
    for (const child of node.children) stack.push(child);
  }
  return null;
};

export const interiorComingSoonPanelOf = (target: InteriorPanelTarget | null): InteriorPanelTarget | null =>
  target !== null && target.comingSoon ? target : null;

export const interiorPixelsOf = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  const match = PIXELS.exec(value.trim());
  return match === null ? null : String(Number(match[1]));
};

export const interiorLengthOf = (raw: string): InteriorLength => {
  const trimmed = raw.trim();
  if (trimmed === "") return { status: "none" };
  const match = PIXELS.exec(trimmed);
  if (match === null) return { status: "invalid" };
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > INTERIOR_PROPERTIES_MAX_PIXELS) return { status: "invalid" };
  return { status: "value", value: `${value}px` };
};

const pixelDraftOf = (value: string | undefined): string => interiorPixelsOf(value) ?? "";

export const interiorPropertiesEditableOf = (node: InteriorNode): InteriorPropertiesEditable => {
  const display = (node.styles.display ?? "").toLowerCase();
  return {
    text: node.children.length === 0 && node.role !== "graphic",
    size: true,
    layout: display === "flex" || display === "inline-flex",
  };
};

export const interiorPropertiesDraftOf = (node: InteriorNode): InteriorPropertiesDraft => ({
  text: node.text,
  width: String(Math.round(node.box.width)),
  height: String(Math.round(node.box.height)),
  direction: (node.styles["flex-direction"] ?? "row").trim(),
  gap: pixelDraftOf(node.styles.gap),
  align: (node.styles["align-items"] ?? "").trim(),
  justify: (node.styles["justify-content"] ?? "").trim(),
  paddingTop: pixelDraftOf(node.styles["padding-top"]),
  paddingRight: pixelDraftOf(node.styles["padding-right"]),
  paddingBottom: pixelDraftOf(node.styles["padding-bottom"]),
  paddingLeft: pixelDraftOf(node.styles["padding-left"]),
});

const lengthOp = (
  name: string,
  raw: string,
  base: string,
): { readonly op: InteriorPatchOp | null; readonly invalid: boolean } => {
  const trimmed = raw.trim();
  if (trimmed === base.trim()) return { op: null, invalid: false };
  const length = interiorLengthOf(trimmed);
  if (length.status === "invalid") return { op: null, invalid: true };
  return {
    op: { kind: "inline-style", name, value: length.status === "none" ? null : length.value },
    invalid: false,
  };
};

const keywordOp = (name: string, value: string, base: string): InteriorPatchOp | null =>
  value.trim() === base.trim()
    ? null
    : { kind: "inline-style", name, value: value.trim() === "" ? null : value.trim() };

export const interiorPropertiesCommitOf = (
  node: InteriorNode,
  draft: InteriorPropertiesDraft,
): InteriorPropertiesCommit => {
  const base = interiorPropertiesDraftOf(node);
  const editable = interiorPropertiesEditableOf(node);
  const ops: InteriorPatchOp[] = [];
  if (editable.text && draft.text !== base.text) {
    if (!interiorTextValueIsAllowed(draft.text)) {
      return { status: "invalid", message: `Text must be at most ${INTERIOR_EDIT_MAX_TEXT_BYTES} bytes.` };
    }
    ops.push({ kind: "text", value: draft.text });
  }
  const fields: [string, string, string, string][] = [
    ["width", draft.width, base.width, "Width"],
    ["height", draft.height, base.height, "Height"],
  ];
  if (editable.layout) fields.push(["gap", draft.gap, base.gap, "Gap"]);
  fields.push(
    ["padding-top", draft.paddingTop, base.paddingTop, "Top padding"],
    ["padding-right", draft.paddingRight, base.paddingRight, "Right padding"],
    ["padding-bottom", draft.paddingBottom, base.paddingBottom, "Bottom padding"],
    ["padding-left", draft.paddingLeft, base.paddingLeft, "Left padding"],
  );
  for (const [name, raw, previous, label] of fields) {
    const length = lengthOp(name, raw, previous);
    if (length.invalid) return { status: "invalid", message: `${label} must be a non-negative number of pixels.` };
    if (length.op !== null) ops.push(length.op);
  }
  if (editable.layout) {
    const direction = keywordOp("flex-direction", draft.direction, base.direction);
    if (direction !== null) ops.push(direction);
    const align = keywordOp("align-items", draft.align, base.align);
    if (align !== null) ops.push(align);
    const justify = keywordOp("justify-content", draft.justify, base.justify);
    if (justify !== null) ops.push(justify);
  }
  if (ops.length === 0) return { status: "none" };
  return { status: "patch", ops };
};

export type InteriorPropertiesView = {
  readonly node: InteriorNode;
  readonly editable: InteriorPropertiesEditable;
  readonly draft: InteriorPropertiesDraft;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly notice: string | null;
  readonly error: string | null;
};

export type InteriorExportView = {
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
  readonly pending: boolean;
  readonly notice: string | null;
  readonly error: string | null;
};

export type InteriorExportRequest = {
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
};

export type InteriorPropertiesMarkupProps = {
  readonly view: InteriorPropertiesView;
  readonly exportView: InteriorExportView;
  readonly onDraft: (patch: Partial<InteriorPropertiesDraft>) => void;
  readonly onCommit: () => void;
  readonly onDiscard: () => void;
  readonly onClose: () => void;
  readonly onExportTarget: (target: ArtboardExportTarget) => void;
  readonly onExportScale: (scale: ArtboardExportScale) => void;
  readonly onExport: () => void;
};

const fieldOf = (
  props: InteriorPropertiesMarkupProps,
  key: keyof InteriorPropertiesDraft,
  label: string,
  hint: string,
): ReactElement =>
  createElement(
    "label",
    { className: "canvas-field", key },
    createElement("span", null, label),
    createElement("input", {
      type: "text",
      inputMode: "decimal",
      "aria-label": label,
      placeholder: hint,
      disabled: props.view.disabled,
      value: props.view.draft[key],
      onChange: (event: { target: { value: string } }) => props.onDraft({ [key]: event.target.value }),
      onBlur: () => props.onCommit(),
    }),
  );

const selectOf = (
  props: InteriorPropertiesMarkupProps,
  key: "direction" | "align" | "justify",
  label: string,
  options: readonly string[],
): ReactElement =>
  createElement(
    "label",
    { className: "canvas-field", key },
    createElement("span", null, label),
    createElement(
      "select",
      {
        "aria-label": label,
        disabled: props.view.disabled,
        value: props.view.draft[key],
        onChange: (event: { target: { value: string } }) => {
          props.onDraft({ [key]: event.target.value });
          props.onCommit();
        },
      },
      options.map((option) =>
        createElement(
          "option",
          { key: option === "" ? "none" : option, value: option },
          option === "" ? "From artboard" : option,
        ),
      ),
    ),
  );

export const interiorPropertiesViewOf = (input: {
  readonly node: InteriorNode;
  readonly draft: InteriorPropertiesDraft;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly notice: string | null;
  readonly error: string | null;
}): InteriorPropertiesView => ({
  node: input.node,
  editable: interiorPropertiesEditableOf(input.node),
  draft: input.draft,
  disabled: input.disabled,
  pending: input.pending,
  notice: input.notice,
  error: input.error,
});

export const interiorPropertiesMarkup = (props: InteriorPropertiesMarkupProps): ReactElement => {
  const { view } = props;
  return createElement(
    "section",
    {
      className: "canvas-artboard-inspector",
      "aria-label": INTERIOR_ELEMENT_PROPERTIES,
      "data-interior-inspector": "properties",
      "data-interior-node": view.node.id,
      "data-interior-tag": view.node.tag,
    },
    createElement(
      "div",
      { className: "canvas-artboard-inspector-head" },
      createElement("h2", { className: "caps" }, INTERIOR_ELEMENT_PROPERTIES),
      createElement(
        "button",
        {
          type: "button",
          className: "canvas-artboard-inspector-close",
          "aria-label": "Close element properties",
          onClick: () => props.onClose(),
        },
        "Close",
      ),
    ),
    createElement(
      "p",
      { className: "canvas-artboard-inspector-target" },
      createElement("code", null, `${view.node.tag} · ${view.node.id}`),
    ),
    view.notice === null
      ? null
      : createElement("p", { className: "canvas-interior-note", role: "status" }, view.notice),
    view.pending
      ? createElement("p", { className: "canvas-interior-note", role: "status" }, INTERIOR_PROPERTIES_PENDING)
      : null,
    view.error === null ? null : createElement("p", { className: "canvas-field-error", role: "alert" }, view.error),
    view.editable.text
      ? createElement(
          "div",
          { className: "canvas-artboard-inspector-group", "data-interior-group": "text" },
          createElement("p", { className: "canvas-panel-heading" }, "Text"),
          createElement(
            "label",
            { className: "canvas-field" },
            createElement("span", null, "Content"),
            createElement("textarea", {
              "aria-label": "Element text",
              rows: 3,
              disabled: view.disabled,
              value: view.draft.text,
              onChange: (event: { target: { value: string } }) => props.onDraft({ text: event.target.value }),
              onBlur: () => props.onCommit(),
            }),
          ),
        )
      : null,
    createElement(
      "div",
      { className: "canvas-artboard-inspector-group", "data-interior-group": "size" },
      createElement("p", { className: "canvas-panel-heading" }, "Size"),
      fieldOf(props, "width", "Width", "auto"),
      fieldOf(props, "height", "Height", "auto"),
      createElement(
        "p",
        { className: "canvas-artboard-inspector-from" },
        `From the artboard: ${view.node.styles["font-family"] ?? "inherited"} · ${view.node.styles["font-size"] ?? "inherited"}`,
      ),
    ),
    createElement(
      "div",
      { className: "canvas-artboard-inspector-group", "data-interior-group": "layout" },
      createElement("p", { className: "canvas-panel-heading" }, "Layout"),
      view.editable.layout
        ? createElement(
            "div",
            { className: "canvas-artboard-inspector-row" },
            selectOf(props, "direction", "Direction", INTERIOR_PROPERTIES_DIRECTIONS),
            fieldOf(props, "gap", "Gap", "auto"),
          )
        : createElement("p", { className: "canvas-interior-note" }, "This element is not a flex container."),
      view.editable.layout ? selectOf(props, "align", "Align items", INTERIOR_PROPERTIES_ALIGNS) : null,
      view.editable.layout ? selectOf(props, "justify", "Justify content", INTERIOR_PROPERTIES_JUSTIFIES) : null,
      createElement(
        "div",
        { className: "canvas-artboard-inspector-grid" },
        fieldOf(props, "paddingTop", "Top padding", "0"),
        fieldOf(props, "paddingRight", "Right padding", "0"),
        fieldOf(props, "paddingBottom", "Bottom padding", "0"),
        fieldOf(props, "paddingLeft", "Left padding", "0"),
      ),
    ),
    interiorExportMarkup(props),
    createElement(
      "button",
      { type: "button", className: "canvas-artboard-inspector-discard", onClick: () => props.onDiscard() },
      "Discard changes",
    ),
  );
};

const interiorExportChoice = (
  props: InteriorPropertiesMarkupProps,
  input: {
    readonly key: string;
    readonly label: string;
    readonly text: string;
    readonly pressed: boolean;
    readonly onSelect: () => void;
  },
): ReactElement =>
  createElement(
    "button",
    {
      key: input.key,
      type: "button",
      className: "canvas-artboard-inspector-choice",
      "aria-label": input.label,
      "aria-pressed": input.pressed,
      disabled: props.exportView.pending,
      onClick: () => input.onSelect(),
    },
    input.text,
  );

const interiorExportMarkup = (props: InteriorPropertiesMarkupProps): ReactElement => {
  const view = props.exportView;
  return createElement(
    "div",
    {
      className: "canvas-artboard-inspector-group",
      "data-interior-group": "export",
      "data-interior-export-target": view.target,
    },
    createElement("p", { className: "canvas-panel-heading" }, ARTBOARD_EXPORT_TITLE),
    createElement("p", { className: "canvas-artboard-inspector-from" }, INTERIOR_EXPORT_CAPTION),
    createElement(
      "div",
      { className: "canvas-artboard-inspector-exports", role: "group", "aria-label": "Export scale" },
      ARTBOARD_EXPORT_SCALES.map((scale) =>
        interiorExportChoice(props, {
          key: `scale-${scale}`,
          label: `Export scale ${scale}x`,
          text: `${scale}x`,
          pressed: view.scale === scale,
          onSelect: () => props.onExportScale(scale),
        }),
      ),
    ),
    createElement(
      "div",
      { className: "canvas-artboard-inspector-exports", role: "group", "aria-label": "Export target" },
      interiorExportChoice(props, {
        key: "export-selection",
        label: ARTBOARD_EXPORT_SELECTION,
        text: "Selection",
        pressed: view.target === "selection",
        onSelect: () => props.onExportTarget("selection"),
      }),
      interiorExportChoice(props, {
        key: "export-artboard",
        label: ARTBOARD_EXPORT_WHOLE,
        text: "Artboard",
        pressed: view.target === "artboard",
        onSelect: () => props.onExportTarget("artboard"),
      }),
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "canvas-artboard-inspector-export",
        "data-interior-export": "run",
        disabled: view.pending,
        onClick: () => props.onExport(),
      },
      view.pending ? ARTBOARD_EXPORT_PENDING : "Export PNG",
    ),
    view.notice === null
      ? null
      : createElement("p", { className: "canvas-interior-note", role: "status" }, view.notice),
    view.error === null ? null : createElement("p", { className: "canvas-field-error", role: "alert" }, view.error),
  );
};

export const interiorPropertiesRefusalOf = (reason: InteriorFailure | null): string | null => {
  if (reason === null) return null;
  if (reason === "stale") return INTERIOR_PROPERTIES_STALE;
  if (reason === "missing-node") return "That element is no longer in the artboard.";
  if (reason === "invalid-edit")
    return "The artboard refused that edit: only text, size, layout and padding change here.";
  return "The artboard could not be changed.";
};

export type InteriorPropertiesProps = {
  readonly node: InteriorNode | null;
  readonly digest: string | null;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly refusal: InteriorFailure | null;
  readonly exportPending: boolean;
  readonly exportNotice: string | null;
  readonly exportError: string | null;
  readonly onPatch: (ops: readonly InteriorPatchOp[]) => void;
  readonly onClose: () => void;
  readonly onExport: (request: InteriorExportRequest) => void;
};

export function InteriorProperties({
  node,
  digest,
  disabled,
  pending,
  refusal,
  exportPending,
  exportNotice,
  exportError,
  onPatch,
  onClose,
  onExport,
}: InteriorPropertiesProps): ReactElement | null {
  const [draft, setDraft] = useState<InteriorPropertiesDraft | null>(() =>
    node === null ? null : interiorPropertiesDraftOf(node),
  );
  const [exportTarget, setExportTarget] = useState<ArtboardExportTarget>("selection");
  const [exportScale, setExportScale] = useState<ArtboardExportScale>(1);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(node === null ? null : interiorPropertiesDraftOf(node));
    setError(null);
  }, [node, digest]);
  if (node === null || draft === null) return null;
  const commit = () => {
    const result = interiorPropertiesCommitOf(node, draft);
    if (result.status === "invalid") {
      setError(result.message);
      return;
    }
    setError(null);
    if (result.status === "patch") onPatch(result.ops);
  };
  const shown = error ?? interiorPropertiesRefusalOf(refusal);
  return interiorPropertiesMarkup({
    view: interiorPropertiesViewOf({ node, draft, disabled, pending, notice: null, error: shown }),
    exportView: {
      target: exportTarget,
      scale: exportScale,
      pending: exportPending,
      notice: exportNotice,
      error: exportError,
    },
    onDraft: (patch) => {
      setError(null);
      setDraft((current) => (current === null ? current : { ...current, ...patch }));
    },
    onCommit: commit,
    onDiscard: () => {
      setError(null);
      setDraft(interiorPropertiesDraftOf(node));
    },
    onClose,
    onExportTarget: setExportTarget,
    onExportScale: setExportScale,
    onExport: () => onExport({ target: exportTarget, scale: exportScale }),
  });
}
