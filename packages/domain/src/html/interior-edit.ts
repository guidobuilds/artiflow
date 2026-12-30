import { INTERIOR_EDIT_MAX_OPS } from "@artiflow/contracts/scene-vocabulary";

export { INTERIOR_EDIT_MAX_OPS };

const encoder = new TextEncoder();

const byteLength = (text: string): number => encoder.encode(text).length;

export const INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES = 120;
export const INTERIOR_EDIT_MAX_TEXT_BYTES = 2000;
export const INTERIOR_EDIT_MAX_PATCH_BYTES = 8192;

export const INTERIOR_EDIT_STYLE_PROPERTIES = [
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "flex-direction",
  "flex-wrap",
  "gap",
  "row-gap",
  "column-gap",
  "align-items",
  "align-content",
  "justify-content",
  "justify-items",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "background-color",
  "color",
  "border-radius",
  "font-size",
  "font-weight",
  "text-align",
  "opacity",
  "border-width",
  "border-style",
  "border-color",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "box-shadow",
] as const;

export type InteriorEditStyleProperty = (typeof INTERIOR_EDIT_STYLE_PROPERTIES)[number];

export type InteriorPatchOp =
  | { readonly kind: "inline-style"; readonly name: string; readonly value: string | null }
  | { readonly kind: "text"; readonly value: string };

export type InteriorPatchRequest = {
  readonly nodeId: string;
  readonly digest: string;
  readonly ops: readonly InteriorPatchOp[];
};

export type InteriorPatchFailure =
  | "invalid-node"
  | "invalid-digest"
  | "empty-ops"
  | "too-many-ops"
  | "unknown-op"
  | "unknown-property"
  | "invalid-value"
  | "too-long";

const STYLE_PROPERTIES = new Set<string>(INTERIOR_EDIT_STYLE_PROPERTIES);

export const INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE =
  "[;{}<>\\\\]|url\\s*\\(|expression\\s*\\(|javascript:|@import|behavior\\s*:|\\/\\*";

export const INTERIOR_EDIT_DIGEST_SOURCE = "^[0-9a-f]{16}$";

export const INTERIOR_EDIT_PATH_SOURCE = "^0(\\/\\d+)+$";

export const INTERIOR_EDIT_STYLE_RULE_KINDS = ["color", "length", "lengths", "style", "styles", "shadow"] as const;

export type InteriorEditStyleRuleKind = (typeof INTERIOR_EDIT_STYLE_RULE_KINDS)[number];

export const INTERIOR_EDIT_STYLE_RULE_LIMITS = {
  maxPx: 9999,
  maxShadowPx: 512,
  maxColorChannel: 255,
  maxAlpha: 1,
} as const;

const COLOR_RULE_SOURCE = "(?:#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|transparent|rgba?\\([0-9.,%/ ]+\\))";
const LENGTH_RULE_SOURCE = "(?:0|[0-9]{1,4}(?:\\.[0-9]{1,2})?px)";
const STYLE_RULE_SOURCE = "(?:none|solid|dashed|dotted|double)";
const SHADOW_LENGTH_SOURCE = "-?[0-9]{1,4}(?:\\.[0-9]{1,2})?px";
const SHADOW_COLOR_SOURCE = "(?:#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\\([0-9.,%/ ]+\\))";

export const INTERIOR_EDIT_STYLE_RULE_PATTERNS: Readonly<Record<InteriorEditStyleRuleKind, string>> = {
  color: `^${COLOR_RULE_SOURCE}$`,
  length: `^${LENGTH_RULE_SOURCE}$`,
  lengths: `^${LENGTH_RULE_SOURCE}(?: ${LENGTH_RULE_SOURCE}){0,3}$`,
  style: `^${STYLE_RULE_SOURCE}$`,
  styles: `^${STYLE_RULE_SOURCE}(?: ${STYLE_RULE_SOURCE}){0,3}$`,
  shadow: `^(?:none|${SHADOW_COLOR_SOURCE}(?: ${SHADOW_LENGTH_SOURCE}){3,4}|${SHADOW_LENGTH_SOURCE}(?: ${SHADOW_LENGTH_SOURCE}){2,3} ${SHADOW_COLOR_SOURCE})$`,
};

const SIDE_NAMES = ["top", "right", "bottom", "left"] as const;
const CORNER_RULE_NAMES = [
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
] as const;

export const INTERIOR_EDIT_STYLE_RULES: Readonly<Record<string, InteriorEditStyleRuleKind>> = {
  "border-width": "lengths",
  "border-style": "styles",
  "border-color": "color",
  "border-top-width": "length",
  "border-right-width": "length",
  "border-bottom-width": "length",
  "border-left-width": "length",
  "border-top-style": "style",
  "border-right-style": "style",
  "border-bottom-style": "style",
  "border-left-style": "style",
  "border-top-color": "color",
  "border-right-color": "color",
  "border-bottom-color": "color",
  "border-left-color": "color",
  "border-top-left-radius": "length",
  "border-top-right-radius": "length",
  "border-bottom-right-radius": "length",
  "border-bottom-left-radius": "length",
  "box-shadow": "shadow",
};

export type InteriorColorValue = { readonly hex: string; readonly alpha: number };

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const RGB_COLOR = /^(rgba?)\(([\s\S]*)\)$/;
const NUMBER_TOKEN = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/;

const numberToken = (token: string): number | null => {
  if (!NUMBER_TOKEN.test(token)) return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
};

const channelOf = (token: string): number | null => {
  if (token.endsWith("%")) {
    const percent = numberToken(token.slice(0, -1));
    if (percent === null || percent < 0 || percent > 100) return null;
    return Math.round((percent * 255) / 100);
  }
  const value = numberToken(token);
  if (value === null || value < 0 || value > INTERIOR_EDIT_STYLE_RULE_LIMITS.maxColorChannel) return null;
  return Math.round(value);
};

const alphaPercentOf = (token: string): number | null => {
  if (token.endsWith("%")) {
    const percent = numberToken(token.slice(0, -1));
    if (percent === null || percent < 0 || percent > 100) return null;
    return Math.round(percent);
  }
  const value = numberToken(token);
  if (value === null || value < 0 || value > INTERIOR_EDIT_STYLE_RULE_LIMITS.maxAlpha) return null;
  return Math.round(value * 100);
};

const channelHex = (value: number): string => value.toString(16).padStart(2, "0");

export const interiorColorValueOf = (raw: string): InteriorColorValue | null => {
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (text === "transparent") return { hex: "#000000", alpha: 0 };
  const hex = HEX_COLOR.exec(text);
  if (hex !== null) {
    const digits = hex[1] as string;
    const expand = (value: string): string => `${value}${value}`;
    const parts =
      digits.length === 3
        ? [expand(digits[0] as string), expand(digits[1] as string), expand(digits[2] as string), "ff"]
        : digits.length === 4
          ? [
              expand(digits[0] as string),
              expand(digits[1] as string),
              expand(digits[2] as string),
              expand(digits[3] as string),
            ]
          : digits.length === 6
            ? [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6), "ff"]
            : [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6), digits.slice(6, 8)];
    const alpha = Math.round((parseInt(parts[3] as string, 16) / 255) * 100);
    return { hex: `#${parts[0]}${parts[1]}${parts[2]}`, alpha };
  }
  const color = RGB_COLOR.exec(text);
  if (color === null) return null;
  const body = (color[2] ?? "").trim();
  if (body === "") return null;
  let channelTokens: string[];
  let alphaToken: string | undefined;
  if (body.includes(",")) {
    if (body.includes("/")) return null;
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    channelTokens = parts.slice(0, 3);
    alphaToken = parts[3];
  } else {
    const slash = body.split("/");
    if (slash.length > 2) return null;
    channelTokens = (slash[0] ?? "")
      .trim()
      .split(/\s+/)
      .filter((part) => part !== "");
    if (channelTokens.length !== 3) return null;
    alphaToken = slash.length === 2 ? (slash[1] ?? "").trim() : undefined;
  }
  if (alphaToken !== undefined && alphaToken === "") return null;
  const channels = channelTokens.map(channelOf);
  if (channels.some((channel) => channel === null)) return null;
  const alpha = alphaToken === undefined ? 100 : alphaPercentOf(alphaToken);
  if (alpha === null) return null;
  const [r, g, b] = channels as number[];
  return { hex: `#${channelHex(r as number)}${channelHex(g as number)}${channelHex(b as number)}`, alpha };
};

const splitParenthesesTokens = (value: string): string[] => {
  const tokens: string[] = [];
  let current = "";
  let depth = 0;
  for (const character of value) {
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(character) && depth === 0) {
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

const LENGTH_PX_TOKEN = /^([0-9]{1,4}(?:\.[0-9]{1,2})?)px$/;
const SHADOW_PX_TOKEN = /^(-?[0-9]{1,4}(?:\.[0-9]{1,2})?)px$/;

const lengthPxOf = (token: string): number | null => {
  if (token === "0") return 0;
  const match = LENGTH_PX_TOKEN.exec(token);
  return match === null ? null : Number(match[1]);
};

const lengthTokenWithinLimit = (token: string): boolean => {
  const px = lengthPxOf(token);
  return px !== null && px <= INTERIOR_EDIT_STYLE_RULE_LIMITS.maxPx;
};

const shadowValueIsValid = (value: string): boolean => {
  if (value.toLowerCase() === "none") return true;
  const tokens = splitParenthesesTokens(value);
  const colorTokens = tokens.filter((token) => token.startsWith("#") || /^rgba?\(/i.test(token));
  if (colorTokens.length !== 1) return false;
  const colorToken = colorTokens[0] as string;
  if (colorToken.toLowerCase() === "transparent") return false;
  if (interiorColorValueOf(colorToken) === null) return false;
  const lengthTokens = tokens.filter((token) => token !== colorToken);
  if (lengthTokens.length !== 3 && lengthTokens.length !== 4) return false;
  const lengths: number[] = [];
  for (const token of lengthTokens) {
    const match = SHADOW_PX_TOKEN.exec(token);
    if (match === null) return false;
    lengths.push(Number(match[1]));
  }
  const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
  const limit = INTERIOR_EDIT_STYLE_RULE_LIMITS.maxShadowPx;
  if (Math.abs(x) > limit || Math.abs(y) > limit) return false;
  if (blur < 0 || blur > limit) return false;
  if (lengths.length === 4 && Math.abs(spread) > limit) return false;
  return true;
};

export const interiorEditStyleRuleValueIsValid = (kind: InteriorEditStyleRuleKind, value: string): boolean => {
  const pattern = INTERIOR_EDIT_STYLE_RULE_PATTERNS[kind];
  if (!new RegExp(pattern, "i").test(value)) return false;
  if (kind === "color") return interiorColorValueOf(value) !== null;
  if (kind === "length") return lengthTokenWithinLimit(value);
  if (kind === "lengths") return value.split(" ").every(lengthTokenWithinLimit);
  if (kind === "shadow") return shadowValueIsValid(value);
  return true;
};

export const INTERIOR_EDIT_SHORTHAND_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  "background-color": ["background", "all"],
  ...Object.fromEntries(
    (["width", "style", "color"] as const).map((aspect) => [
      `border-${aspect}`,
      [
        "border",
        ...SIDE_NAMES.map((side) => `border-${side}`),
        ...SIDE_NAMES.map((side) => `border-${side}-${aspect}`),
        "all",
      ],
    ]),
  ),
  ...Object.fromEntries(
    SIDE_NAMES.flatMap((side) => [
      [`border-${side}-width`, ["border", `border-${side}`, "border-width", "all"]],
      [`border-${side}-style`, ["border", `border-${side}`, "border-style", "all"]],
      [`border-${side}-color`, ["border", `border-${side}`, "border-color", "all"]],
    ]),
  ),
  ...Object.fromEntries(CORNER_RULE_NAMES.map((name) => [name, ["border-radius", "all"]])),
  "padding-top": ["padding", "all"],
  "padding-right": ["padding", "all"],
  "padding-bottom": ["padding", "all"],
  "padding-left": ["padding", "all"],
  "margin-top": ["margin", "all"],
  "margin-right": ["margin", "all"],
  "margin-bottom": ["margin", "all"],
  "margin-left": ["margin", "all"],
  "row-gap": ["gap", "all"],
  "column-gap": ["gap", "all"],
  "flex-direction": ["flex-flow", "all"],
  "flex-wrap": ["flex-flow", "all"],
  "align-items": ["place-items", "all"],
  "justify-items": ["place-items", "all"],
  "align-content": ["place-content", "all"],
  "justify-content": ["place-content", "all"],
  "font-size": ["font", "all"],
  "font-weight": ["font", "all"],
};

export const interiorEditShorthandFamilyOf = (name: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(INTERIOR_EDIT_SHORTHAND_FAMILIES, name)
    ? (INTERIOR_EDIT_SHORTHAND_FAMILIES[name] as readonly string[])
    : ["all"];

export const interiorEditHasLaterShorthand = (
  name: string,
  parts: readonly (string | null)[],
  index: number,
  nameOf: (part: string) => string | null,
): boolean => {
  const family = interiorEditShorthandFamilyOf(name);
  for (let cursor = index + 1; cursor < parts.length; cursor += 1) {
    const part = parts[cursor];
    if (part === null || part === undefined) continue;
    const other = nameOf(part);
    if (other !== null && family.includes(other)) return true;
  }
  return false;
};

export const interiorEditLastNameIndexesOf = (names: readonly (string | null)[]): ReadonlyMap<string, number> => {
  const lastIndex = new Map<string, number>();
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    if (name === null || name === undefined) continue;
    lastIndex.set(name, index);
  }
  return lastIndex;
};

export const interiorEditHasLaterShorthandIn = (
  name: string,
  lastIndex: ReadonlyMap<string, number>,
  index: number,
): boolean => {
  const family = interiorEditShorthandFamilyOf(name);
  for (const member of family) {
    const last = lastIndex.get(member);
    if (last !== undefined && last > index) return true;
  }
  return false;
};

const FORBIDDEN_VALUE = new RegExp(INTERIOR_EDIT_FORBIDDEN_VALUE_SOURCE, "i");

const DIGEST = new RegExp(INTERIOR_EDIT_DIGEST_SOURCE);

const PATH = new RegExp(INTERIOR_EDIT_PATH_SOURCE);

export const interiorEditNodeIdIsValid = (value: unknown): value is string =>
  value === "0" || (typeof value === "string" && PATH.test(value));

export const interiorEditDigestIsValid = (value: unknown): value is string =>
  typeof value === "string" && DIGEST.test(value);

export const interiorStyleValueIsAllowed = (name: unknown, value: unknown): boolean => {
  if (typeof name !== "string" || !STYLE_PROPERTIES.has(name)) return false;
  if (typeof value !== "string" || value.trim() === "" || FORBIDDEN_VALUE.test(value)) return false;
  if (byteLength(value) > INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES) return false;
  const kind = Object.prototype.hasOwnProperty.call(INTERIOR_EDIT_STYLE_RULES, name)
    ? (INTERIOR_EDIT_STYLE_RULES[name] as InteriorEditStyleRuleKind)
    : null;
  return kind === null || interiorEditStyleRuleValueIsValid(kind, value);
};

export const interiorTextValueIsAllowed = (value: unknown): boolean =>
  typeof value === "string" && byteLength(value) <= INTERIOR_EDIT_MAX_TEXT_BYTES && !value.includes("\u0000");

const opsBytesOf = (ops: readonly InteriorPatchOp[]): number => byteLength(JSON.stringify(ops));

export const interiorPatchFailureOf = (patch: unknown): InteriorPatchFailure | null => {
  if (typeof patch !== "object" || patch === null) return "invalid-node";
  const record = patch as Record<string, unknown>;
  if (!interiorEditNodeIdIsValid(record.nodeId)) return "invalid-node";
  if (!interiorEditDigestIsValid(record.digest)) return "invalid-digest";
  if (!Array.isArray(record.ops)) return "unknown-op";
  if (record.ops.length === 0) return "empty-ops";
  if (record.ops.length > INTERIOR_EDIT_MAX_OPS) return "too-many-ops";
  for (const op of record.ops) {
    if (typeof op !== "object" || op === null) return "unknown-op";
    const entry = op as Record<string, unknown>;
    if (entry.kind === "text") {
      if (Object.keys(entry).length !== 2) return "unknown-op";
      if (!interiorTextValueIsAllowed(entry.value)) return "too-long";
      continue;
    }
    if (entry.kind !== "inline-style") return "unknown-op";
    if (Object.keys(entry).length !== 3) return "unknown-op";
    if (typeof entry.name !== "string" || !STYLE_PROPERTIES.has(entry.name)) return "unknown-property";
    if (entry.value === null) continue;
    if (typeof entry.value !== "string") return "invalid-value";
    if (entry.value.trim() === "" || FORBIDDEN_VALUE.test(entry.value)) return "invalid-value";
    if (byteLength(entry.value) > INTERIOR_EDIT_MAX_STYLE_VALUE_BYTES) return "too-long";
    if (!interiorStyleValueIsAllowed(entry.name, entry.value)) return "invalid-value";
  }
  if (opsBytesOf(record.ops as readonly InteriorPatchOp[]) > INTERIOR_EDIT_MAX_PATCH_BYTES) return "too-long";
  return null;
};

export const interiorDigestOf = (text: string): string => {
  let first = 0x811c9dc5;
  let second = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x00000101) >>> 0;
    second = (second + code) >>> 0;
  }
  const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, "0");
  return `${hex(first)}${hex(second)}`;
};

export const interiorStyleDeclarationsOf = (raw: string): string[] => {
  const parts: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let start = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (character === ";" && depth === 0) {
      parts.push(raw.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
};

const DECLARATION_HEAD = /^\s*([-\w]+)\s*:\s*/;

export const interiorInlineStyleOf = (raw: string, ops: readonly InteriorPatchOp[]): string => {
  const pending = new Map<string, string | null>();
  for (const op of ops) {
    if (op.kind !== "inline-style") continue;
    pending.set(op.name.trim().toLowerCase(), op.value);
  }
  if (pending.size === 0) return raw;
  if (raw.trim() === "") {
    return [...pending.entries()]
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${name}: ${String(value).trim()}`)
      .join("; ");
  }
  const parts: (string | null)[] = interiorStyleDeclarationsOf(raw);
  const parsed = parts.map((part) => {
    if (part === null || part === undefined) return null;
    const match = DECLARATION_HEAD.exec(part);
    if (match === null) return null;
    const name = match[1]?.toLowerCase();
    return name === undefined ? null : { match, name };
  });
  const lastIndex = interiorEditLastNameIndexesOf(parsed.map((declaration) => declaration?.name ?? null));
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const declaration = parsed[index];
    if (part === null || part === undefined || declaration === null || declaration === undefined) continue;
    const { match, name } = declaration;
    if (!pending.has(name)) continue;
    const value = pending.get(name) ?? null;
    if (value === null) {
      pending.delete(name);
      parts[index] = null;
      continue;
    }
    if (interiorEditHasLaterShorthandIn(name, lastIndex, index)) {
      parts[index] = null;
      continue;
    }
    pending.delete(name);
    const trimmed = value.trim();
    const written = part.slice(match[0].length);
    const current = written.trimEnd();
    if (trimmed === current) continue;
    parts[index] = `${match[0]}${trimmed}${written.slice(current.length)}`;
  }
  const added = [...pending.entries()]
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}: ${String(value).trim()}`);
  if (added.length > 0) {
    const trailing = parts.length > 1 && parts[parts.length - 1]?.trim() === "";
    const anchor = trailing ? parts.length - 1 : parts.length;
    parts.splice(anchor, 0, ...added.map((entry) => ` ${entry}`));
  }
  const merged = parts.filter((part): part is string => part !== null).join(";");
  return merged.trim() === "" ? "" : merged;
};

export const interiorPatchedStylesOf = (
  raw: string,
  ops: readonly InteriorPatchOp[],
): Readonly<Record<string, string | null>> => {
  const declarations: Record<string, string | null> = {};
  for (const op of ops) {
    if (op.kind !== "inline-style") continue;
    declarations[op.name.trim().toLowerCase()] = op.value;
  }
  return declarations;
};
