import { createElement, type ReactElement } from "react";
import {
  ARTBOARD_EXPORT_PENDING,
  ARTBOARD_EXPORT_SCALES,
  ARTBOARD_EXPORT_SELECTION,
  ARTBOARD_EXPORT_TITLE,
  ARTBOARD_EXPORT_WHOLE,
} from "./artboard-export.ts";
import type { InteriorPropertiesMarkupProps } from "./interior-properties.ts";

export const INTERIOR_EXPORT_CAPTION = "Exports the PNG from the artboard composition, 1x or 2x.";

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

export const interiorExportMarkup = (props: InteriorPropertiesMarkupProps): ReactElement => {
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
