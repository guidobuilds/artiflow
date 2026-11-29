import { createElement, type ReactElement } from "react";
import {
  INTERIOR_APPEARANCE_LIMITS,
  INTERIOR_APPEARANCE_SIDES,
  INTERIOR_BORDER_STYLES,
  type InteriorAppearance,
  type InteriorAppearanceSide,
  type InteriorBorderMode,
  type InteriorBorderStyle,
  type InteriorShadow,
} from "@artiflow/domain/interior-appearance";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { InteriorQuickAction } from "./interior-selection.ts";

export const INTERIOR_APPEARANCE_SECTION_IDS = ["fill", "opacity", "radius", "border", "effects"] as const;

export type InteriorAppearanceSectionId = (typeof INTERIOR_APPEARANCE_SECTION_IDS)[number];

export const INTERIOR_APPEARANCE_DEFAULT_COLOR = "#ffffff";
export const INTERIOR_APPEARANCE_DEFAULT_BORDER_COLOR = "#111111";
export const INTERIOR_APPEARANCE_DEFAULT_SHADOW: InteriorShadow = {
  offsetX: 0,
  offsetY: 4,
  blur: 12,
  color: "#000000",
};

export type InteriorAppearanceRequestKind = "snapshot" | "patch";

export const interiorAppearanceRequestIdOf = (kind: InteriorAppearanceRequestKind, seq: number): string =>
  `appearance:${kind}:${Math.max(0, Math.trunc(seq))}`;

export const interiorAppearanceSectionOf = (action: InteriorQuickAction | null): InteriorAppearanceSectionId | null => {
  if (action === "fill") return "fill";
  if (action === "radius") return "radius";
  if (action === "border") return "border";
  return null;
};

export const interiorSnapshotNodeOf = (snapshot: InteriorSnapshot | null, id: string | null): InteriorNode | null => {
  if (snapshot === null || id === null) return null;
  const walk = (node: InteriorNode): InteriorNode | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const found = walk(child);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(snapshot.root);
};

export type InteriorAppearanceFieldKind = "color" | "number" | "select" | "toggle";

export type InteriorAppearanceOption = { readonly value: string; readonly label: string };

export type InteriorAppearanceField = {
  readonly name: string;
  readonly label: string;
  readonly short: string;
  readonly kind: InteriorAppearanceFieldKind;
  readonly value: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly InteriorAppearanceOption[];
};

export type InteriorAppearanceToggle = { readonly name: string; readonly value: string | boolean };

export type InteriorAppearancePresence = {
  readonly present: boolean;
  readonly add: InteriorAppearanceToggle;
  readonly remove: InteriorAppearanceToggle;
};

export type InteriorAppearanceSection = {
  readonly id: InteriorAppearanceSectionId;
  readonly title: string;
  readonly presence: InteriorAppearancePresence | null;
  readonly fields: readonly InteriorAppearanceField[];
};

const BORDER_MODE_OPTIONS: readonly InteriorAppearanceOption[] = [
  { value: "uniform", label: "All sides" },
  { value: "sides", label: "Per side" },
];

const upperFirst = (value: string): string => `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;

const BORDER_STYLE_OPTIONS: readonly InteriorAppearanceOption[] = INTERIOR_BORDER_STYLES.filter(
  (style) => style !== "none",
).map((style) => ({ value: style, label: upperFirst(style) }));

const RADIUS_MODE_OPTIONS: readonly InteriorAppearanceOption[] = [
  { value: "uniform", label: "All corners" },
  { value: "each", label: "Per corner" },
];

const number = (
  name: string,
  label: string,
  short: string,
  value: number,
  min: number,
  max: number,
  step = 1,
): InteriorAppearanceField => ({
  name,
  label,
  short,
  kind: "number",
  value,
  min,
  max,
  step,
});

const color = (
  name: string,
  label: string,
  short: string,
  value: string | null,
  fallback: string,
): InteriorAppearanceField => ({
  name,
  label,
  short,
  kind: "color",
  value: value ?? fallback,
});

export const interiorAppearanceSectionsOf = (appearance: InteriorAppearance): readonly InteriorAppearanceSection[] => {
  const max = INTERIOR_APPEARANCE_LIMITS.maxLengthPx;
  const shadowMax = INTERIOR_APPEARANCE_LIMITS.maxShadowPx;
  const radius = appearance.radius;
  const border = appearance.border;
  const shadow = appearance.shadow;
  const bordered = border.mode !== "none";
  return [
    {
      id: "fill",
      title: "Fill",
      presence: {
        present: appearance.fill !== null,
        add: { name: "fill.none", value: false },
        remove: { name: "fill.none", value: true },
      },
      fields:
        appearance.fill === null
          ? []
          : [color("fill", "Fill color", "", appearance.fill, INTERIOR_APPEARANCE_DEFAULT_COLOR)],
    },
    {
      id: "opacity",
      title: "Opacity",
      presence: null,
      fields: [number("opacity", "Opacity percent", "", appearance.opacity ?? 100, 0, 100)],
    },
    {
      id: "radius",
      title: "Radius",
      presence: null,
      fields: [
        {
          name: "radius.mode",
          label: "Radius",
          short: "",
          kind: "select",
          value: radius.uniform ? "uniform" : "each",
          options: RADIUS_MODE_OPTIONS,
        },
        ...(radius.uniform
          ? [number("radius", "Radius px", "", radius.topLeft, 0, max)]
          : [
              number("radius.topLeft", "Top left px", "Top left", radius.topLeft, 0, max),
              number("radius.topRight", "Top right px", "Top right", radius.topRight, 0, max),
              number("radius.bottomRight", "Bottom right px", "Bottom right", radius.bottomRight, 0, max),
              number("radius.bottomLeft", "Bottom left px", "Bottom left", radius.bottomLeft, 0, max),
            ]),
      ],
    },
    {
      id: "border",
      title: "Border",
      presence: {
        present: bordered,
        add: { name: "border.mode", value: "uniform" },
        remove: { name: "border.mode", value: "none" },
      },
      fields: bordered
        ? [
            color("border.color", "Border color", "", border.color, INTERIOR_APPEARANCE_DEFAULT_BORDER_COLOR),
            number("border.width", "Border width px", "Width", border.width, 0, max),
            {
              name: "border.style",
              label: "Border style",
              short: "Style",
              kind: "select",
              value: border.style,
              options: BORDER_STYLE_OPTIONS,
            },
            {
              name: "border.mode",
              label: "Border",
              short: "Sides",
              kind: "select",
              value: border.mode,
              options: BORDER_MODE_OPTIONS,
            },
            ...(border.mode === "sides"
              ? INTERIOR_APPEARANCE_SIDES.map((side) => ({
                  name: `border.side.${side}`,
                  label: upperFirst(side),
                  short: upperFirst(side),
                  kind: "toggle" as const,
                  value: border.sides.includes(side),
                }))
              : []),
          ]
        : [],
    },
    {
      id: "effects",
      title: "Shadow",
      presence: {
        present: shadow !== null,
        add: { name: "effects.enabled", value: true },
        remove: { name: "effects.enabled", value: false },
      },
      fields:
        shadow === null
          ? []
          : [
              color("shadow.color", "Shadow color", "", shadow.color, INTERIOR_APPEARANCE_DEFAULT_SHADOW.color),
              number("shadow.offsetX", "Shadow X offset px", "X", shadow.offsetX, -shadowMax, shadowMax),
              number("shadow.offsetY", "Shadow Y offset px", "Y", shadow.offsetY, -shadowMax, shadowMax),
              number("shadow.blur", "Shadow blur px", "Blur", shadow.blur, 0, shadowMax),
            ],
    },
  ];
};

const clampPercent = (value: number): number =>
  Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 100;

const clampPx = (value: number): number =>
  Number.isFinite(value) ? Math.min(INTERIOR_APPEARANCE_LIMITS.maxLengthPx, Math.max(0, Math.round(value))) : 0;

const clampShadowPx = (value: number): number =>
  Number.isFinite(value)
    ? Math.min(
        INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
        Math.max(-INTERIOR_APPEARANCE_LIMITS.maxShadowPx, Math.round(value)),
      )
    : 0;

const hexOrNull = (value: string): string | null => {
  const candidate = value.trim().toLowerCase();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(candidate) ? candidate : null;
};

const toggleSide = (
  sides: readonly InteriorAppearanceSide[],
  side: InteriorAppearanceSide,
  on: boolean,
): readonly InteriorAppearanceSide[] => {
  const next = on ? [...sides, side] : sides.filter((entry) => entry !== side);
  return INTERIOR_APPEARANCE_SIDES.filter((entry) => next.includes(entry));
};

const asNumber = (value: string | number | boolean): number =>
  typeof value === "number" ? value : Number(String(value));

const asText = (value: string | number | boolean): string => String(value);

const asBoolean = (value: string | number | boolean): boolean => value === true || value === "true";

export const interiorAppearanceUpdated = (
  appearance: InteriorAppearance,
  name: string,
  value: string | number | boolean,
): InteriorAppearance => {
  if (name === "fill") return { ...appearance, fill: hexOrNull(asText(value)) };
  if (name === "fill.none")
    return { ...appearance, fill: asBoolean(value) ? null : (appearance.fill ?? INTERIOR_APPEARANCE_DEFAULT_COLOR) };
  if (name === "opacity") return { ...appearance, opacity: clampPercent(asNumber(value)) };
  if (name === "radius.mode") {
    const uniform = asText(value) !== "each";
    return { ...appearance, radius: { ...appearance.radius, uniform } };
  }
  if (name === "radius") {
    const px = clampPx(asNumber(value));
    return {
      ...appearance,
      radius: { uniform: true, topLeft: px, topRight: px, bottomRight: px, bottomLeft: px },
    };
  }
  if (name.startsWith("radius.")) {
    const key = name.slice("radius.".length);
    if (key !== "topLeft" && key !== "topRight" && key !== "bottomRight" && key !== "bottomLeft") return appearance;
    return { ...appearance, radius: { ...appearance.radius, [key]: clampPx(asNumber(value)) } };
  }
  if (name === "border.mode") {
    const mode = asText(value) as InteriorBorderMode;
    if (mode !== "none" && mode !== "uniform" && mode !== "sides") return appearance;
    const width = mode !== "none" && appearance.border.width === 0 ? 1 : appearance.border.width;
    const borderColor =
      mode !== "none" ? (appearance.border.color ?? INTERIOR_APPEARANCE_DEFAULT_BORDER_COLOR) : appearance.border.color;
    const sides =
      mode === "sides" && appearance.border.sides.length === 0
        ? [...INTERIOR_APPEARANCE_SIDES]
        : appearance.border.sides;
    return { ...appearance, border: { ...appearance.border, mode, width, color: borderColor, sides } };
  }
  if (name === "border.width")
    return { ...appearance, border: { ...appearance.border, width: clampPx(asNumber(value)) } };
  if (name === "border.style") {
    const style = asText(value) as InteriorBorderStyle;
    if (!INTERIOR_BORDER_STYLES.includes(style)) return appearance;
    return { ...appearance, border: { ...appearance.border, style } };
  }
  if (name === "border.color")
    return { ...appearance, border: { ...appearance.border, color: hexOrNull(asText(value)) } };
  if (name.startsWith("border.side.")) {
    const side = name.slice("border.side.".length) as InteriorAppearanceSide;
    if (!INTERIOR_APPEARANCE_SIDES.includes(side)) return appearance;
    return {
      ...appearance,
      border: { ...appearance.border, sides: toggleSide(appearance.border.sides, side, asBoolean(value)) },
    };
  }
  if (name === "effects.enabled") {
    const enabled = asBoolean(value);
    const shadow = appearance.shadow;
    if (!enabled) return { ...appearance, shadow: null };
    return {
      ...appearance,
      shadow: shadow === null ? { ...INTERIOR_APPEARANCE_DEFAULT_SHADOW } : shadow,
    };
  }
  if (name === "shadow.offsetX" || name === "shadow.offsetY" || name === "shadow.blur") {
    const key = name.slice("shadow.".length) as "offsetX" | "offsetY" | "blur";
    const shadow: InteriorShadow = {
      ...(appearance.shadow ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW),
      [key]: key === "blur" ? clampPx(asNumber(value)) : clampShadowPx(asNumber(value)),
    };
    return { ...appearance, shadow };
  }
  if (name === "shadow.color") {
    const shadowColor = hexOrNull(asText(value));
    return {
      ...appearance,
      shadow: {
        ...(appearance.shadow ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW),
        color: shadowColor ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW.color,
      },
    };
  }
  return appearance;
};

export type InteriorAppearanceNode = { readonly id: string; readonly tag: string };

export type InteriorAppearanceColorInput = {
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
  const emit = (value: string | number | boolean): void => {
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
      "label",
      common,
      caption(field),
      createElement(
        "select",
        {
          "aria-label": field.label,
          name: field.name,
          value: asText(field.value),
          disabled: props.disabled,
          onChange: (event: { target: { value: string } }) => emit(event.target.value),
        },
        (field.options ?? []).map((option) =>
          createElement("option", { key: option.value, value: option.value }, option.label),
        ),
      ),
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
