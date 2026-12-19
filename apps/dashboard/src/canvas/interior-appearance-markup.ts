import { createElement, type ReactElement } from "react";
import { type InteriorAppearance } from "@artiflow/domain/interior-appearance";
import {
  type InteriorAppearanceField,
  type InteriorAppearanceSection,
  type InteriorAppearanceSectionId,
  type InteriorAppearanceValue,
  asList,
  asNumber,
  asText,
  interiorAppearanceSectionsOf,
  interiorAppearanceUpdated,
} from "./interior-appearance-panel.ts";

export type InteriorAppearanceNode = { readonly id: string; readonly tag: string };

export type InteriorAppearanceColorInput = {
  readonly field: InteriorAppearanceField;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
};

export type InteriorAppearanceSelectInput = {
  readonly field: InteriorAppearanceField;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
};

export type InteriorAppearanceMultiSelectInput = {
  readonly field: InteriorAppearanceField;
  readonly values: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (values: readonly string[]) => void;
};

export type InteriorAppearanceSegmentedInput = {
  readonly field: InteriorAppearanceField;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
};

export type InteriorAppearancePanelProps = {
  readonly appearance: InteriorAppearance;
  readonly node: InteriorAppearanceNode;
  readonly focus: InteriorAppearanceSectionId | null;
  readonly disabled: boolean;
  readonly onChange: (next: InteriorAppearance) => void;
  readonly renderColor?: (input: InteriorAppearanceColorInput) => ReactElement;
  readonly renderSelect: (input: InteriorAppearanceSelectInput) => ReactElement;
  readonly renderMultiSelect: (input: InteriorAppearanceMultiSelectInput) => ReactElement;
  readonly renderSegmented: (input: InteriorAppearanceSegmentedInput) => ReactElement;
};

const HEX = /^#[0-9a-f]{6}$/i;

const RGB = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/][^)]*)?\)$/i;

export const interiorColorHexOf = (raw: string): string | null => {
  const trimmed = raw.trim();
  const rgb = RGB.exec(trimmed);
  if (rgb !== null) {
    const [, ...channels] = rgb;
    return `#${channels.map((channel) => Math.min(255, Number(channel)).toString(16).padStart(2, "0")).join("")}`;
  }
  const value = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [, r = "", g = "", b = ""] = value;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return HEX.test(value) ? value.toLowerCase() : null;
};

const defaultColor = (input: InteriorAppearanceColorInput): ReactElement =>
  createElement(
    "span",
    { className: "canvas-appearance-color" },
    createElement("input", {
      type: "color",
      "aria-label": input.field.label,
      name: input.field.name,
      value: input.value,
      disabled: input.disabled,
      onChange: (event: { target: { value: string } }) => input.onChange(event.target.value),
    }),
    createElement("input", {
      type: "text",
      "aria-label": `${input.field.label} hex`,
      className: "canvas-appearance-hex",
      defaultValue: input.value,
      key: input.value,
      spellCheck: false,
      maxLength: 7,
      disabled: input.disabled,
      onBlur: (event: { target: { value: string } }) => {
        const hex = interiorColorHexOf(event.target.value);
        if (hex !== null && hex !== input.value) input.onChange(hex);
      },
      onKeyDown: (event: { key: string; currentTarget: { blur: () => void } }) => {
        if (event.key === "Enter") event.currentTarget.blur();
      },
    }),
  );

const caption = (field: InteriorAppearanceField): ReactElement | null =>
  field.short === "" ? null : createElement("span", null, field.short);

const fieldElement = (field: InteriorAppearanceField, props: InteriorAppearancePanelProps): ReactElement => {
  const emit = (value: InteriorAppearanceValue): void => {
    props.onChange(interiorAppearanceUpdated(props.appearance, field.name, value));
  };
  const common = {
    key: field.name,
    className: "canvas-field canvas-appearance-field",
    "data-appearance-field": field.name,
    "data-appearance-kind": field.kind,
  };
  if (field.kind === "toggle") {
    return createElement(
      "label",
      { ...common, className: `${common.className} canvas-appearance-toggle` },
      createElement("input", {
        type: "checkbox",
        "aria-label": field.label,
        name: field.name,
        checked: field.value === true,
        disabled: props.disabled,
        onChange: (event: { target: { checked: boolean } }) => emit(event.target.checked),
      }),
      caption(field),
    );
  }
  if (field.kind === "select") {
    return createElement(
      "div",
      common,
      caption(field),
      props.renderSelect({
        field,
        value: asText(field.value),
        disabled: props.disabled,
        onChange: (value) => emit(value),
      }),
    );
  }
  if (field.kind === "multi") {
    return createElement(
      "div",
      common,
      caption(field),
      props.renderMultiSelect({
        field,
        values: asList(field.value),
        disabled: props.disabled,
        onChange: (values) => emit(values),
      }),
    );
  }
  if (field.kind === "segmented") {
    return createElement(
      "div",
      common,
      caption(field),
      props.renderSegmented({
        field,
        value: asText(field.value),
        disabled: props.disabled,
        onChange: (value) => emit(value),
      }),
    );
  }
  if (field.kind === "color") {
    const input: InteriorAppearanceColorInput = {
      field,
      value: asText(field.value),
      disabled: props.disabled,
      onChange: (value) => emit(value),
    };
    return createElement(
      "div",
      { ...common, className: `${common.className} canvas-appearance-field-wide` },
      caption(field),
      (props.renderColor ?? defaultColor)(input),
    );
  }
  return createElement(
    "label",
    common,
    caption(field),
    createElement("input", {
      type: "number",
      "aria-label": field.label,
      name: field.name,
      value: asNumber(field.value),
      min: field.min,
      max: field.max,
      step: field.step ?? 1,
      disabled: props.disabled,
      onChange: (event: { target: { value: string } }) => emit(event.target.value),
    }),
  );
};

const presenceButton = (
  section: InteriorAppearanceSection,
  props: InteriorAppearancePanelProps,
): ReactElement | null => {
  const presence = section.presence;
  if (presence === null) return null;
  const toggle = presence.present ? presence.remove : presence.add;
  const noun = section.title.toLowerCase();
  return createElement(
    "button",
    {
      type: "button",
      className: "canvas-appearance-presence",
      "aria-label": presence.present ? `Remove ${noun}` : `Add ${noun}`,
      disabled: props.disabled,
      onClick: () => props.onChange(interiorAppearanceUpdated(props.appearance, toggle.name, toggle.value)),
    },
    presence.present ? "−" : "+",
  );
};

export const interiorAppearancePanelMarkup = (props: InteriorAppearancePanelProps): ReactElement =>
  createElement(
    "div",
    {
      className: "canvas-interior-appearance",
      "data-interior-appearance-node": props.node.id,
      "data-interior-appearance-tag": props.node.tag,
      "data-interior-appearance-focus": props.focus ?? "",
    },
    interiorAppearanceSectionsOf(props.appearance).map((section) =>
      createElement(
        "fieldset",
        {
          key: section.id,
          className: "canvas-appearance-section",
          "data-appearance-section": section.id,
          "data-appearance-focused": section.id === props.focus ? "true" : "false",
          "data-appearance-present": section.presence === null || section.presence.present ? "true" : "false",
        },
        createElement(
          "div",
          { className: "canvas-appearance-head" },
          createElement("legend", { className: "canvas-appearance-title" }, section.title),
          presenceButton(section, props),
        ),
        section.fields.length === 0
          ? null
          : createElement(
              "div",
              { className: "canvas-appearance-fields" },
              section.fields.map((field) => fieldElement(field, props)),
            ),
      ),
    ),
  );
