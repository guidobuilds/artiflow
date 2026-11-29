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
export const INTERIOR_APPEARANCE_NO_ELEMENT = "Select an element in the artboard to edit its appearance.";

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
  readonly kind: InteriorAppearanceFieldKind;
  readonly value: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly InteriorAppearanceOption[];
};

export type InteriorAppearanceSection = {
  readonly id: InteriorAppearanceSectionId;
  readonly title: string;
  readonly fields: readonly InteriorAppearanceField[];
};

const BORDER_MODE_OPTIONS: readonly InteriorAppearanceOption[] = [
  { value: "none", label: "None" },
  { value: "uniform", label: "Uniform" },
  { value: "sides", label: "Per side" },
];

const upperFirst = (value: string): string => `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;

const BORDER_STYLE_OPTIONS: readonly InteriorAppearanceOption[] = INTERIOR_BORDER_STYLES.filter(
  (style) => style !== "none",
).map((style) => ({ value: style, label: upperFirst(style) }));

const RADIUS_MODE_OPTIONS: readonly InteriorAppearanceOption[] = [
  { value: "uniform", label: "Uniform" },
  { value: "each", label: "Four corners" },
];

const number = (
  name: string,
  label: string,
  value: number,
  min: number,
  max: number,
  step = 1,
): InteriorAppearanceField => ({
  name,
  label,
  kind: "number",
  value,
  min,
  max,
  step,
});

const color = (name: string, label: string, value: string | null, fallback: string): InteriorAppearanceField => ({
  name,
  label,
  kind: "color",
  value: value ?? fallback,
});

export const interiorAppearanceSectionsOf = (appearance: InteriorAppearance): readonly InteriorAppearanceSection[] => {
  const max = INTERIOR_APPEARANCE_LIMITS.maxLengthPx;
  const radius = appearance.radius;
  const border = appearance.border;
  const shadow = appearance.shadow;
  return [
    {
      id: "fill",
      title: "Fill",
      fields: [
        color("fill", "Fill color", appearance.fill, INTERIOR_APPEARANCE_DEFAULT_COLOR),
        { name: "fill.none", label: "None", kind: "toggle", value: appearance.fill === null },
      ],
    },
    {
      id: "opacity",
      title: "Opacity",
      fields: [number("opacity", "Opacity percent", appearance.opacity ?? 100, 0, 100)],
    },
    {
      id: "radius",
      title: "Radius",
      fields: [
        {
          name: "radius.mode",
          label: "Radius",
          kind: "select",
          value: radius.uniform ? "uniform" : "each",
          options: RADIUS_MODE_OPTIONS,
        },
        ...(radius.uniform
          ? [number("radius", "Radius px", radius.topLeft, 0, max)]
          : [
              number("radius.topLeft", "Top left px", radius.topLeft, 0, max),
              number("radius.topRight", "Top right px", radius.topRight, 0, max),
              number("radius.bottomRight", "Bottom right px", radius.bottomRight, 0, max),
              number("radius.bottomLeft", "Bottom left px", radius.bottomLeft, 0, max),
            ]),
      ],
    },
    {
      id: "border",
      title: "Border",
      fields: [
        { name: "border.mode", label: "Border", kind: "select", value: border.mode, options: BORDER_MODE_OPTIONS },
        number("border.width", "Border width px", border.width, 0, max),
        {
          name: "border.style",
          label: "Border style",
          kind: "select",
          value: border.style,
          options: BORDER_STYLE_OPTIONS,
        },
        color("border.color", "Border color", border.color, INTERIOR_APPEARANCE_DEFAULT_BORDER_COLOR),
        ...(border.mode === "sides"
          ? INTERIOR_APPEARANCE_SIDES.map((side) => ({
              name: `border.side.${side}`,
              label: upperFirst(side),
              kind: "toggle" as const,
              value: border.sides.includes(side),
            }))
          : []),
      ],
    },
    {
      id: "effects",
      title: "Effects",
      fields: [
        { name: "effects.enabled", label: "Shadow", kind: "toggle", value: shadow !== null },
        number(
          "shadow.offsetX",
          "Shadow X offset px",
          shadow?.offsetX ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW.offsetX,
          -INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
          INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
        ),
        number(
          "shadow.offsetY",
          "Shadow Y offset px",
          shadow?.offsetY ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW.offsetY,
          -INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
          INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
        ),
        number(
          "shadow.blur",
          "Shadow blur px",
          shadow?.blur ?? INTERIOR_APPEARANCE_DEFAULT_SHADOW.blur,
          0,
          INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
        ),
        color("shadow.color", "Shadow color", shadow?.color ?? null, INTERIOR_APPEARANCE_DEFAULT_SHADOW.color),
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

export type InteriorAppearancePanelProps = {
  readonly appearance: InteriorAppearance;
  readonly node: InteriorAppearanceNode;
  readonly focus: InteriorAppearanceSectionId | null;
  readonly disabled: boolean;
  readonly onChange: (next: InteriorAppearance) => void;
};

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
      createElement("span", null, field.label),
    );
  }
  if (field.kind === "select") {
    return createElement(
      "label",
      common,
      createElement("span", null, field.label),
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
    return createElement(
      "label",
      common,
      createElement("span", null, field.label),
      createElement("input", {
        type: "color",
        "aria-label": field.label,
        name: field.name,
        value: asText(field.value),
        disabled: props.disabled,
        onChange: (event: { target: { value: string } }) => emit(event.target.value),
      }),
    );
  }
  return createElement(
    "label",
    common,
    createElement("span", null, field.label),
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
        },
        createElement("legend", { className: "canvas-appearance-title" }, section.title),
        section.fields.map((field) => fieldElement(field, props)),
      ),
    ),
  );
