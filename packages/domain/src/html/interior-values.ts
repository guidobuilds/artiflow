import { interiorColorValueOf, interiorStyleDeclarationsOf, type InteriorPatchOp } from "./interior-edit.ts";

export type InteriorValueSource = {
  readonly styles: Readonly<Record<string, string>>;
  readonly inline: string;
  readonly devicePixelRatio?: number;
};

export type InteriorValueOrigin = "override" | "authored" | "artboard";

export type InteriorColor = {
  readonly hex: string;
  readonly alpha: number;
};

export type InteriorValue<T> =
  | { readonly state: "none"; readonly origin: InteriorValueOrigin }
  | { readonly state: "value"; readonly value: T; readonly origin: InteriorValueOrigin }
  | { readonly state: "unsupported"; readonly label: string; readonly origin: InteriorValueOrigin };

export type InteriorBorderSide = "top" | "right" | "bottom" | "left";

export type InteriorBorderValue = {
  readonly width: number;
  readonly style: string;
  readonly color: InteriorColor;
  readonly sides: readonly InteriorBorderSide[];
};

export type InteriorRadiusValue = {
  readonly topLeft: number;
  readonly topRight: number;
  readonly bottomRight: number;
  readonly bottomLeft: number;
};

export type InteriorShadowValue = {
  readonly color: InteriorColor;
  readonly x: number;
  readonly y: number;
  readonly blur: number;
};

export type InteriorTextStyleName = "size" | "weight" | "color" | "align";

export type InteriorTextStyle = {
  readonly size: InteriorValue<number>;
  readonly weight: InteriorValue<string>;
  readonly color: InteriorValue<InteriorColor>;
  readonly align: InteriorValue<string>;
};

export type InteriorLayoutDisplay = "flex" | "grid" | "other";

export type InteriorLayoutName = "direction" | "gap" | "align" | "justify";

export type InteriorLayout = {
  readonly display: InteriorLayoutDisplay;
  readonly direction: InteriorValue<string>;
  readonly gap: InteriorValue<number>;
  readonly align: InteriorValue<string>;
  readonly justify: InteriorValue<string>;
  readonly columns: number | null;
  readonly rows: number | null;
};

export type InteriorPaddingSide = "top" | "right" | "bottom" | "left";

export type InteriorPadding = {
  readonly top: InteriorValue<number>;
  readonly right: InteriorValue<number>;
  readonly bottom: InteriorValue<number>;
  readonly left: InteriorValue<number>;
};

export type InteriorSizeName = "width" | "height";

export type InteriorResetProperty =
  | "fill"
  | "opacity"
  | "radius"
  | "border"
  | "shadow"
  | "font-size"
  | "font-weight"
  | "color"
  | "text-align"
  | "flex-direction"
  | "gap"
  | "align-items"
  | "justify-content"
  | "padding-top"
  | "padding-right"
  | "padding-bottom"
  | "padding-left"
  | "width"
  | "height";

type InlineDeclaration = { readonly name: string; readonly value: string };

type InlineInfo = {
  readonly names: ReadonlySet<string>;
  readonly last: ReadonlyMap<string, string>;
};

const inlineDeclarationsOf = (inline: string): readonly InlineDeclaration[] => {
  const declarations: InlineDeclaration[] = [];
  for (const part of interiorStyleDeclarationsOf(inline)) {
    const separator = part.indexOf(":");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).trim();
    if (name !== "" && value !== "") declarations.push({ name, value });
  }
  return declarations;
};

const inlineInfoOf = (inline: string): InlineInfo => {
  const names = new Set<string>();
  const last = new Map<string, string>();
  for (const declaration of inlineDeclarationsOf(inline)) {
    names.add(declaration.name);
    last.set(declaration.name, declaration.value);
  }
  return { names, last };
};

const styleValueOf = (source: InteriorValueSource, property: string, info: InlineInfo): string => {
  const computed = source.styles?.[property];
  if (typeof computed === "string" && computed.trim() !== "") return computed.trim();
  return info.last.get(property) ?? "";
};

type OriginRule = {
  readonly override: readonly string[];
  readonly affecting: readonly string[];
};

const originOf = (info: InlineInfo, rule: OriginRule): InteriorValueOrigin => {
  if (rule.override.some((name) => info.names.has(name))) return "override";
  if (rule.affecting.some((name) => info.names.has(name))) return "authored";
  return "artboard";
};

const SIDES: readonly InteriorBorderSide[] = ["top", "right", "bottom", "left"];
const CORNER_PROPERTIES = [
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
] as const;
const BORDER_SIDE_PROPERTIES = SIDES.flatMap((side) => [
  `border-${side}-width`,
  `border-${side}-style`,
  `border-${side}-color`,
]);
const BORDER_OVERRIDE = ["border-width", "border-style", "border-color", ...BORDER_SIDE_PROPERTIES];
const BORDER_RULE: OriginRule = {
  override: BORDER_OVERRIDE,
  affecting: [...BORDER_OVERRIDE, "border", ...SIDES.map((side) => `border-${side}`), "all"],
};
const RADIUS_RULE: OriginRule = {
  override: ["border-radius", ...CORNER_PROPERTIES],
  affecting: ["border-radius", ...CORNER_PROPERTIES, "all"],
};
const FILL_RULE: OriginRule = {
  override: ["background-color"],
  affecting: ["background-color", "background-image", "background", "all"],
};
const OPACITY_RULE: OriginRule = { override: ["opacity"], affecting: ["opacity", "all"] };
const SHADOW_RULE: OriginRule = { override: ["box-shadow"], affecting: ["box-shadow", "all"] };

const textStyleRuleOf = (name: InteriorTextStyleName): OriginRule => {
  if (name === "size") {
    return { override: ["font-size"], affecting: ["font-size", "font", "all"] };
  }
  if (name === "weight") {
    return { override: ["font-weight"], affecting: ["font-weight", "font", "all"] };
  }
  if (name === "color") return { override: ["color"], affecting: ["color", "all"] };
  return { override: ["text-align"], affecting: ["text-align", "all"] };
};

const layoutRuleOf = (name: InteriorLayoutName): OriginRule => {
  if (name === "direction") {
    return { override: ["flex-direction"], affecting: ["flex-direction", "flex-flow", "all"] };
  }
  if (name === "gap") {
    return { override: ["gap"], affecting: ["gap", "row-gap", "column-gap", "all"] };
  }
  if (name === "align") {
    return { override: ["align-items"], affecting: ["align-items", "place-items", "all"] };
  }
  return { override: ["justify-content"], affecting: ["justify-content", "place-content", "all"] };
};

const paddingRuleOf = (side: InteriorPaddingSide): OriginRule => ({
  override: [`padding-${side}`],
  affecting: [`padding-${side}`, "padding", "all"],
});

export const interiorColorOf = (raw: string): InteriorColor | null => interiorColorValueOf(raw);

export const interiorColorText = (color: InteriorColor): string => {
  const alpha = Math.min(100, Math.max(0, Math.round(color.alpha)));
  const hex = color.hex.toLowerCase();
  if (alpha === 100) return hex;
  const byte = Math.round((alpha / 100) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${hex}${byte}`;
};

const splitTokens = (value: string, brackets = false): string[] => {
  const tokens: string[] = [];
  let current = "";
  let parentheses = 0;
  let square = 0;
  for (const character of value) {
    if (character === "(") parentheses += 1;
    if (character === ")") parentheses = Math.max(0, parentheses - 1);
    if (character === "[") square += 1;
    if (character === "]") square = Math.max(0, square - 1);
    if (/\s/.test(character) && parentheses === 0 && (!brackets || square === 0)) {
      if (current !== "") {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current !== "") tokens.push(current);
  return tokens;
};

const splitTopLevel = (value: string, separator: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const character of value) {
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (character === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current.trim());
  return parts;
};

const fourTokens = <T>(tokens: readonly T[]): (T | undefined)[] => {
  if (tokens.length === 0) return [undefined, undefined, undefined, undefined];
  if (tokens.length === 1) return [tokens[0], tokens[0], tokens[0], tokens[0]];
  if (tokens.length === 2) return [tokens[0], tokens[1], tokens[0], tokens[1]];
  if (tokens.length === 3) return [tokens[0], tokens[1], tokens[2], tokens[1]];
  return [tokens[0], tokens[1], tokens[2], tokens[3]];
};

const PX_TOKEN = /^(-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+))px$/;

const pxOf = (raw: string): number | null => {
  const text = raw.trim();
  if (text === "0") return 0;
  const match = PX_TOKEN.exec(text);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
};

const nonNegativePxOf = (raw: string): number | null => {
  const value = pxOf(raw);
  return value !== null && value >= 0 ? value : null;
};

const resolveDevicePx = (value: number, ratio: number): number => {
  if (!Number.isFinite(ratio) || ratio <= 0) return value;
  const estimate = value * ratio;
  const integerStart = Math.max(0, Math.floor(estimate) - 2);
  const integerEnd = Math.floor(estimate) + 3;
  for (let candidate = integerStart; candidate <= integerEnd; candidate += 1) {
    if (Math.abs(Math.floor(candidate * ratio) / ratio - value) <= 0.001) return candidate;
  }
  const doubledEstimate = estimate * 2;
  const halfStart = Math.max(1, Math.floor(doubledEstimate) - 4);
  const halfEnd = Math.floor(doubledEstimate) + 4;
  for (let doubled = halfStart; doubled <= halfEnd; doubled += 1) {
    if (doubled % 2 === 0) continue;
    const candidate = doubled / 2;
    if (Math.abs(Math.floor(candidate * ratio) / ratio - value) <= 0.001) return candidate;
  }
  return Math.round(value * 100) / 100;
};

const resolvedPxOf = (raw: string, ratio?: number): number | null => {
  const text = raw.trim();
  if (text === "0") return 0;
  const match = PX_TOKEN.exec(text);
  if (match === null) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return value;
  return resolveDevicePx(value, ratio);
};

const nonNegativeResolvedPxOf = (raw: string, ratio?: number): number | null => {
  const value = resolvedPxOf(raw, ratio);
  return value !== null && value >= 0 ? value : null;
};

export const interiorFillOf = (source: InteriorValueSource): InteriorValue<InteriorColor> => {
  const info = inlineInfoOf(source.inline);
  const origin = originOf(info, FILL_RULE);
  const image = styleValueOf(source, "background-image", info).toLowerCase();
  if (/gradient\(/i.test(image)) return { state: "unsupported", label: "Gradient", origin };
  if (image.includes("url(")) return { state: "unsupported", label: "Background image", origin };
  const raw = styleValueOf(source, "background-color", info);
  if (raw === "") return { state: "none", origin };
  const color = interiorColorValueOf(raw);
  if (color === null) return { state: "unsupported", label: raw.slice(0, 40), origin };
  if (color.alpha === 0) return { state: "none", origin };
  return { state: "value", value: color, origin };
};

const BORDER_STYLES: ReadonlySet<string> = new Set(["none", "solid", "dashed", "dotted", "double"]);

export const interiorBorderOf = (source: InteriorValueSource): InteriorValue<InteriorBorderValue> => {
  const info = inlineInfoOf(source.inline);
  const origin = originOf(info, BORDER_RULE);
  const widthTokens = fourTokens(splitTokens(styleValueOf(source, "border-width", info)));
  const inlineWidth = info.last.get("border-width");
  const inlineWidthTokens = inlineWidth === undefined ? null : fourTokens(splitTokens(inlineWidth));
  const styleTokens = fourTokens(splitTokens(styleValueOf(source, "border-style", info)));
  const colorTokens = fourTokens(splitTokens(styleValueOf(source, "border-color", info)));
  const styles = styleTokens.map((token) => (token ?? "none").toLowerCase());
  const widths = SIDES.map((side, index) => {
    const writtenSide = info.last.get(`border-${side}-width`);
    if (writtenSide !== undefined) return nonNegativeResolvedPxOf(writtenSide) ?? 0;
    if (inlineWidthTokens !== null) return nonNegativeResolvedPxOf(inlineWidthTokens[index] ?? "") ?? 0;
    return nonNegativeResolvedPxOf(widthTokens[index] ?? "", source.devicePixelRatio) ?? 0;
  });
  const colors = colorTokens.map((token) => (token === undefined ? null : interiorColorValueOf(token)));
  const painted: ({ readonly width: number; readonly style: string; readonly color: InteriorColor } | null)[] =
    SIDES.map((side, index) => {
      const width = widths[index] ?? 0;
      const style = styles[index] ?? "none";
      const color = colors[index] ?? null;
      return width > 0 && style !== "none" && style !== "hidden" && color !== null && color.alpha > 0
        ? { width, style, color }
        : null;
    });
  const active = painted
    .map((entry, index) => ({ entry, index }))
    .filter((item): item is { entry: NonNullable<(typeof painted)[number]>; index: number } => item.entry !== null);
  if (active.length === 0) return { state: "none", origin };
  for (const item of active) {
    if (!BORDER_STYLES.has(item.entry.style)) return { state: "unsupported", label: item.entry.style, origin };
  }
  const first = active[0]?.entry as NonNullable<(typeof painted)[number]>;
  for (const item of active) {
    const entry = item.entry;
    if (
      entry.width !== first.width ||
      entry.style !== first.style ||
      entry.color.hex !== first.color.hex ||
      entry.color.alpha !== first.color.alpha
    )
      return { state: "unsupported", label: "Differs by side", origin };
  }
  return {
    state: "value",
    value: {
      width: first.width,
      style: first.style,
      color: first.color,
      sides: active.map((item) => SIDES[item.index] as InteriorBorderSide),
    },
    origin,
  };
};

export const interiorRadiusOf = (source: InteriorValueSource): InteriorValue<InteriorRadiusValue> => {
  const info = inlineInfoOf(source.inline);
  const origin = originOf(info, RADIUS_RULE);
  const raw = styleValueOf(source, "border-radius", info);
  if (raw === "") {
    return { state: "value", value: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 }, origin };
  }
  if (raw.includes("%") || raw.includes("/")) return { state: "unsupported", label: raw, origin };
  const tokens = splitTokens(raw);
  if (tokens.length === 0 || tokens.length > 4) return { state: "unsupported", label: raw, origin };
  const numbers = fourTokens(tokens).map((token) => nonNegativePxOf(token ?? ""));
  if (numbers.some((value) => value === null)) return { state: "unsupported", label: raw, origin };
  const [topLeft, topRight, bottomRight, bottomLeft] = numbers as number[];
  return {
    state: "value",
    value: {
      topLeft: topLeft as number,
      topRight: topRight as number,
      bottomRight: bottomRight as number,
      bottomLeft: bottomLeft as number,
    },
    origin,
  };
};

export const interiorShadowOf = (source: InteriorValueSource): InteriorValue<InteriorShadowValue> => {
  const info = inlineInfoOf(source.inline);
  const origin = originOf(info, SHADOW_RULE);
  const raw = styleValueOf(source, "box-shadow", info);
  if (raw === "") return { state: "unsupported", label: "Not available", origin };
  if (raw.toLowerCase() === "none") return { state: "none", origin };
  const shadows = splitTopLevel(raw, ",");
  if (shadows.length !== 1) return { state: "unsupported", label: `${shadows.length} shadows`, origin };
  const tokens = splitTokens(shadows[0] ?? "");
  if (tokens.some((token) => token.toLowerCase() === "inset")) {
    return { state: "unsupported", label: "Inset shadow", origin };
  }
  let color: InteriorColor | null = null;
  const lengths: number[] = [];
  for (const token of tokens) {
    const parsed = interiorColorValueOf(token);
    if (parsed !== null) {
      if (color !== null) return { state: "unsupported", label: raw.slice(0, 40), origin };
      color = parsed;
      continue;
    }
    const px = pxOf(token);
    if (px === null) return { state: "unsupported", label: raw.slice(0, 40), origin };
    lengths.push(px);
  }
  if (color === null || (lengths.length !== 3 && lengths.length !== 4)) {
    return { state: "unsupported", label: raw.slice(0, 40), origin };
  }
  if (lengths.length === 4 && lengths[3] !== 0) {
    return { state: "unsupported", label: "Shadow with spread", origin };
  }
  const [x = 0, y = 0, blur = 0] = lengths;
  if (blur < 0) return { state: "unsupported", label: raw.slice(0, 40), origin };
  return { state: "value", value: { color, x, y, blur }, origin };
};

export const interiorOpacityOf = (source: InteriorValueSource): InteriorValue<number> => {
  const info = inlineInfoOf(source.inline);
  const origin = originOf(info, OPACITY_RULE);
  const raw = styleValueOf(source, "opacity", info);
  if (raw === "") return { state: "value", value: 100, origin };
  const trimmed = raw.trim();
  const parsed = trimmed.endsWith("%") ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed);
  const value = Number.isFinite(parsed) ? parsed : 1;
  const percent = Math.min(100, Math.max(0, Math.round(value * 100)));
  return { state: "value", value: percent, origin };
};

const textSizeOf = (source: InteriorValueSource, info: InlineInfo): InteriorValue<number> => {
  const origin = originOf(info, textStyleRuleOf("size"));
  const raw = styleValueOf(source, "font-size", info);
  if (raw === "") return { state: "none", origin };
  const px = nonNegativePxOf(raw);
  if (px === null) return { state: "unsupported", label: raw, origin };
  return { state: "value", value: px, origin };
};

const textWeightOf = (source: InteriorValueSource, info: InlineInfo): InteriorValue<string> => {
  const origin = originOf(info, textStyleRuleOf("weight"));
  const raw = styleValueOf(source, "font-weight", info);
  if (raw === "") return { state: "none", origin };
  const lower = raw.toLowerCase();
  if (lower === "normal") return { state: "value", value: "400", origin };
  if (lower === "bold") return { state: "value", value: "700", origin };
  const numeric = Number(lower);
  if (
    /^[0-9]+(?:\.[0-9]+)?$/.test(lower) &&
    Number.isFinite(numeric) &&
    numeric >= 100 &&
    numeric <= 900 &&
    numeric % 100 === 0
  ) {
    return { state: "value", value: String(numeric), origin };
  }
  return { state: "unsupported", label: raw, origin };
};

const textColorOf = (source: InteriorValueSource, info: InlineInfo): InteriorValue<InteriorColor> => {
  const origin = originOf(info, textStyleRuleOf("color"));
  const raw = styleValueOf(source, "color", info);
  if (raw === "") return { state: "none", origin };
  const color = interiorColorValueOf(raw);
  if (color === null) return { state: "unsupported", label: raw, origin };
  return { state: "value", value: color, origin };
};

const textAlignOf = (source: InteriorValueSource, info: InlineInfo): InteriorValue<string> => {
  const origin = originOf(info, textStyleRuleOf("align"));
  const raw = styleValueOf(source, "text-align", info);
  if (raw === "") return { state: "none", origin };
  const lower = raw.toLowerCase();
  const mapped = lower === "start" ? "left" : lower === "end" ? "right" : lower;
  if (mapped !== "left" && mapped !== "center" && mapped !== "right" && mapped !== "justify") {
    return { state: "unsupported", label: lower, origin };
  }
  return { state: "value", value: mapped, origin };
};

export const interiorTextStyleOf = (source: InteriorValueSource): InteriorTextStyle => {
  const info = inlineInfoOf(source.inline);
  return {
    size: textSizeOf(source, info),
    weight: textWeightOf(source, info),
    color: textColorOf(source, info),
    align: textAlignOf(source, info),
  };
};

const countTracks = (raw: string): number | null => {
  const text = raw.trim();
  if (text === "" || text.toLowerCase() === "none") return null;
  let count = 0;
  for (const token of splitTokens(text, true)) {
    const stripped = token.replace(/^(?:\[[^\]]*\])+/, "");
    if (stripped !== "") count += 1;
  }
  return count;
};

const gapValueOf = (source: InteriorValueSource, info: InlineInfo): InteriorValue<number> => {
  const origin = originOf(info, layoutRuleOf("gap"));
  const gapTokens = splitTokens(styleValueOf(source, "gap", info));
  const gapRow = gapTokens[0] ?? "";
  const gapColumn = gapTokens[1] ?? gapTokens[0] ?? "";
  const rowRaw = styleValueOf(source, "row-gap", info);
  const columnRaw = styleValueOf(source, "column-gap", info);
  const parseGap = (token: string, fallback: string): number | null => {
    const text = token.trim() === "" ? fallback.trim() : token.trim();
    const lower = text.toLowerCase();
    if (lower === "" || lower === "normal") return 0;
    return nonNegativePxOf(lower);
  };
  const row = parseGap(rowRaw, gapRow);
  if (row === null) return { state: "unsupported", label: rowRaw.trim() === "" ? gapRow : rowRaw, origin };
  const column = parseGap(columnRaw, gapColumn);
  if (column === null) return { state: "unsupported", label: columnRaw.trim() === "" ? gapColumn : columnRaw, origin };
  if (row !== column) return { state: "unsupported", label: "Differs by axis", origin };
  return { state: "value", value: row, origin };
};

export const interiorLayoutOf = (source: InteriorValueSource): InteriorLayout => {
  const info = inlineInfoOf(source.inline);
  const displayRaw = styleValueOf(source, "display", info).toLowerCase();
  const display: InteriorLayoutDisplay =
    displayRaw === "flex" || displayRaw === "inline-flex"
      ? "flex"
      : displayRaw === "grid" || displayRaw === "inline-grid"
        ? "grid"
        : "other";
  const directionRaw = styleValueOf(source, "flex-direction", info).toLowerCase();
  const directionOrigin = originOf(info, layoutRuleOf("direction"));
  const direction: InteriorValue<string> =
    directionRaw === ""
      ? { state: "none", origin: directionOrigin }
      : { state: "value", value: directionRaw, origin: directionOrigin };
  const alignRaw = styleValueOf(source, "align-items", info).toLowerCase();
  const alignOrigin = originOf(info, layoutRuleOf("align"));
  const align: InteriorValue<string> =
    alignRaw === "" ? { state: "none", origin: alignOrigin } : { state: "value", value: alignRaw, origin: alignOrigin };
  const justifyRaw = styleValueOf(source, "justify-content", info).toLowerCase();
  const justifyOrigin = originOf(info, layoutRuleOf("justify"));
  const justify: InteriorValue<string> =
    justifyRaw === ""
      ? { state: "none", origin: justifyOrigin }
      : { state: "value", value: justifyRaw, origin: justifyOrigin };
  return {
    display,
    direction,
    gap: gapValueOf(source, info),
    align,
    justify,
    columns: countTracks(styleValueOf(source, "grid-template-columns", info)),
    rows: countTracks(styleValueOf(source, "grid-template-rows", info)),
  };
};

export const interiorPaddingOf = (source: InteriorValueSource): InteriorPadding => {
  const info = inlineInfoOf(source.inline);
  const sideValueOf = (side: InteriorPaddingSide): InteriorValue<number> => {
    const origin = originOf(info, paddingRuleOf(side));
    const raw = styleValueOf(source, `padding-${side}`, info);
    if (raw === "") return { state: "value", value: 0, origin };
    const px = nonNegativePxOf(raw);
    if (px === null) return { state: "unsupported", label: raw, origin };
    return { state: "value", value: px, origin };
  };
  return {
    top: sideValueOf("top"),
    right: sideValueOf("right"),
    bottom: sideValueOf("bottom"),
    left: sideValueOf("left"),
  };
};

export const interiorSizeOriginOf = (source: InteriorValueSource, name: InteriorSizeName): InteriorValueOrigin =>
  originOf(inlineInfoOf(source.inline), { override: [name], affecting: [name, "all"] });

const pxTextOf = (value: number, min = 0, max = 1_000_000): string => {
  const finite = Number.isFinite(value) ? value : 0;
  const clamped = Math.min(max, Math.max(min, finite));
  const rounded = Math.round(clamped * 100) / 100;
  return `${rounded}px`;
};

const opacityValueOf = (percent: number): string => {
  const finite = Number.isFinite(percent) ? percent : 100;
  const rounded = Math.min(100, Math.max(0, Math.round(finite)));
  return String(rounded / 100);
};

const colorOfValue = (color: InteriorColor | string | null): InteriorColor | null => {
  if (color === null) return null;
  if (typeof color === "string") return interiorColorValueOf(color);
  return color;
};

export const interiorFillChange = (color: InteriorColor | null): readonly InteriorPatchOp[] => {
  const parsed = colorOfValue(color);
  return [
    {
      kind: "inline-style",
      name: "background-color",
      value: parsed === null ? null : interiorColorText(parsed),
    },
  ];
};

export const interiorOpacityChange = (percent: number): readonly InteriorPatchOp[] => [
  { kind: "inline-style", name: "opacity", value: opacityValueOf(percent) },
];

export const interiorRadiusChange = (
  source: InteriorValueSource,
  corners: InteriorRadiusValue,
): readonly InteriorPatchOp[] => {
  const info = inlineInfoOf(source.inline);
  const values = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft].map((value) =>
    pxTextOf(value, 0, 9999),
  );
  const uniform = values.every((value) => value === values[0]);
  const shorthand = uniform ? (values[0] as string) : values.join(" ");
  const ops: InteriorPatchOp[] = [{ kind: "inline-style", name: "border-radius", value: shorthand }];
  for (const property of CORNER_PROPERTIES) {
    if (info.names.has(property)) ops.push({ kind: "inline-style", name: property, value: null });
  }
  return ops;
};

export const interiorBorderChange = (
  source: InteriorValueSource,
  border: InteriorBorderValue,
): readonly InteriorPatchOp[] => {
  const info = inlineInfoOf(source.inline);
  const width = pxTextOf(border.width, 0, 9999);
  const style = border.style.toLowerCase();
  const color = interiorColorText(border.color);
  const selected = SIDES.filter((side) => border.sides.includes(side));
  const ops: InteriorPatchOp[] = [];
  if (selected.length === SIDES.length) {
    ops.push({ kind: "inline-style", name: "border-width", value: width });
    ops.push({ kind: "inline-style", name: "border-style", value: style });
  } else {
    const widths = SIDES.map((side) => (selected.includes(side) ? width : "0px"));
    const styles = SIDES.map((side) => (selected.includes(side) ? style : "none"));
    ops.push({ kind: "inline-style", name: "border-width", value: widths.join(" ") });
    ops.push({ kind: "inline-style", name: "border-style", value: styles.join(" ") });
  }
  ops.push({ kind: "inline-style", name: "border-color", value: color });
  for (const property of BORDER_SIDE_PROPERTIES) {
    if (info.names.has(property)) ops.push({ kind: "inline-style", name: property, value: null });
  }
  return ops;
};

export const interiorShadowChange = (shadow: InteriorShadowValue | null): readonly InteriorPatchOp[] => {
  if (shadow === null) return [{ kind: "inline-style", name: "box-shadow", value: null }];
  const x = pxTextOf(shadow.x, -512, 512);
  const y = pxTextOf(shadow.y, -512, 512);
  const blur = pxTextOf(shadow.blur, 0, 512);
  const color = interiorColorText(shadow.color);
  return [{ kind: "inline-style", name: "box-shadow", value: `${x} ${y} ${blur} ${color}` }];
};

const TEXT_STYLE_PROPERTY: Readonly<Record<InteriorTextStyleName, string>> = {
  size: "font-size",
  weight: "font-weight",
  color: "color",
  align: "text-align",
};

const TEXT_STYLE_NAMES: ReadonlySet<string> = new Set(["size", "weight", "color", "align"]);

export const interiorTextStyleChange = (
  name: InteriorTextStyleName,
  value: number | string | InteriorColor | null,
): readonly InteriorPatchOp[] => {
  if (!TEXT_STYLE_NAMES.has(name)) return [];
  const property = TEXT_STYLE_PROPERTY[name];
  if (value === null) return [{ kind: "inline-style", name: property, value: null }];
  if (name === "size") {
    const px = typeof value === "number" ? value : Number(value);
    return [{ kind: "inline-style", name: property, value: pxTextOf(px, 0, 9999) }];
  }
  if (name === "weight") {
    const weight = typeof value === "string" ? value.trim() : String(value);
    return [{ kind: "inline-style", name: property, value: weight === "" ? null : weight }];
  }
  if (name === "color") {
    const parsed = typeof value === "number" ? null : colorOfValue(value);
    return [{ kind: "inline-style", name: property, value: parsed === null ? null : interiorColorText(parsed) }];
  }
  const align = String(value).trim().toLowerCase();
  const mapped = align === "start" ? "left" : align === "end" ? "right" : align;
  return [{ kind: "inline-style", name: property, value: mapped === "" ? null : mapped }];
};

const LAYOUT_PROPERTY: Readonly<Record<InteriorLayoutName, string>> = {
  direction: "flex-direction",
  gap: "gap",
  align: "align-items",
  justify: "justify-content",
};

const LAYOUT_NAMES: ReadonlySet<string> = new Set(["direction", "gap", "align", "justify"]);

const lengthValueOf = (value: string | number): string => {
  if (typeof value === "number") return pxTextOf(value, 0, 1_000_000);
  const trimmed = value.trim();
  if (trimmed.endsWith("px")) {
    const px = Number(trimmed.slice(0, -2));
    if (Number.isFinite(px)) return pxTextOf(px, 0, 1_000_000);
  }
  const px = Number(trimmed);
  return Number.isFinite(px) ? pxTextOf(px, 0, 1_000_000) : trimmed;
};

export const interiorLayoutChange = (
  name: InteriorLayoutName,
  value: string | number | null,
): readonly InteriorPatchOp[] => {
  if (!LAYOUT_NAMES.has(name)) return [];
  const property = LAYOUT_PROPERTY[name];
  if (value === null) return [{ kind: "inline-style", name: property, value: null }];
  if (name === "gap") {
    return [{ kind: "inline-style", name: property, value: lengthValueOf(value) }];
  }
  const text = String(value).trim();
  return [{ kind: "inline-style", name: property, value: text === "" ? null : text }];
};

export const interiorPaddingChange = (side: InteriorPaddingSide, px: number | null): readonly InteriorPatchOp[] => {
  if (side !== "top" && side !== "right" && side !== "bottom" && side !== "left") return [];
  const property = `padding-${side}`;
  if (px === null) return [{ kind: "inline-style", name: property, value: null }];
  return [{ kind: "inline-style", name: property, value: pxTextOf(px, 0, 1_000_000) }];
};

export const interiorSizeChange = (name: InteriorSizeName, px: number | null): readonly InteriorPatchOp[] => {
  if (name !== "width" && name !== "height") return [];
  if (px === null) return [{ kind: "inline-style", name, value: null }];
  return [{ kind: "inline-style", name, value: pxTextOf(px, 0, 1_000_000) }];
};

type ResetSpec = {
  readonly origin: OriginRule;
  readonly declarations: readonly string[];
};

const resetSpecOf = (property: InteriorResetProperty): ResetSpec | null => {
  switch (property) {
    case "fill":
      return { origin: FILL_RULE, declarations: ["background-color"] };
    case "opacity":
      return { origin: OPACITY_RULE, declarations: ["opacity"] };
    case "radius":
      return { origin: RADIUS_RULE, declarations: ["border-radius", ...CORNER_PROPERTIES] };
    case "border":
      return {
        origin: BORDER_RULE,
        declarations: ["border-width", "border-style", "border-color", ...BORDER_SIDE_PROPERTIES],
      };
    case "shadow":
      return { origin: SHADOW_RULE, declarations: ["box-shadow"] };
    case "font-size":
      return { origin: textStyleRuleOf("size"), declarations: ["font-size"] };
    case "font-weight":
      return { origin: textStyleRuleOf("weight"), declarations: ["font-weight"] };
    case "color":
      return { origin: textStyleRuleOf("color"), declarations: ["color"] };
    case "text-align":
      return { origin: textStyleRuleOf("align"), declarations: ["text-align"] };
    case "flex-direction":
      return { origin: layoutRuleOf("direction"), declarations: ["flex-direction"] };
    case "gap":
      return { origin: layoutRuleOf("gap"), declarations: ["gap"] };
    case "align-items":
      return { origin: layoutRuleOf("align"), declarations: ["align-items"] };
    case "justify-content":
      return { origin: layoutRuleOf("justify"), declarations: ["justify-content"] };
    case "width":
    case "height":
      return { origin: { override: [property], affecting: [property, "all"] }, declarations: [property] };
    case "padding-top":
    case "padding-right":
    case "padding-bottom":
    case "padding-left": {
      const side = property.slice("padding-".length) as InteriorPaddingSide;
      return { origin: paddingRuleOf(side), declarations: [property] };
    }
    default:
      return null;
  }
};

export const interiorResetChange = (
  source: InteriorValueSource,
  property: InteriorResetProperty,
): readonly InteriorPatchOp[] => {
  const info = inlineInfoOf(source.inline);
  const spec = resetSpecOf(property);
  if (spec === null) return [];
  if (originOf(info, spec.origin) !== "override") return [];
  return spec.declarations
    .filter((declaration) => info.names.has(declaration))
    .map((declaration) => ({ kind: "inline-style", name: declaration, value: null }));
};
