import { INTERIOR_CHANNEL, INTERIOR_VERSION, interiorPathOf } from "../html/interior-protocol.ts";

export const INTERIOR_APPEARANCE_RULE_KINDS = [
  "color",
  "opacity",
  "length",
  "radius",
  "border-style",
  "shadow",
] as const;

export type InteriorAppearanceRuleKind = (typeof INTERIOR_APPEARANCE_RULE_KINDS)[number];

export type InteriorAppearanceRule = {
  readonly property: string;
  readonly kind: InteriorAppearanceRuleKind;
};

export const INTERIOR_APPEARANCE_SIDES = ["top", "right", "bottom", "left"] as const;

export type InteriorAppearanceSide = (typeof INTERIOR_APPEARANCE_SIDES)[number];

export const INTERIOR_BORDER_STYLES = ["none", "solid", "dashed", "dotted", "double"] as const;

export type InteriorBorderStyle = (typeof INTERIOR_BORDER_STYLES)[number];

const sideRules = (side: InteriorAppearanceSide): readonly InteriorAppearanceRule[] => [
  { property: `border-${side}-width`, kind: "length" },
  { property: `border-${side}-style`, kind: "border-style" },
  { property: `border-${side}-color`, kind: "color" },
];

const CORNER_RULES: readonly InteriorAppearanceRule[] = [
  { property: "border-top-left-radius", kind: "length" },
  { property: "border-top-right-radius", kind: "length" },
  { property: "border-bottom-right-radius", kind: "length" },
  { property: "border-bottom-left-radius", kind: "length" },
];

export const INTERIOR_APPEARANCE_RULES: readonly InteriorAppearanceRule[] = [
  { property: "background-color", kind: "color" },
  { property: "opacity", kind: "opacity" },
  { property: "border-radius", kind: "radius" },
  ...CORNER_RULES,
  { property: "border-width", kind: "length" },
  { property: "border-style", kind: "border-style" },
  { property: "border-color", kind: "color" },
  ...INTERIOR_APPEARANCE_SIDES.flatMap(sideRules),
  { property: "box-shadow", kind: "shadow" },
];

export const INTERIOR_APPEARANCE_LIMITS = {
  maxDeclarations: 32,
  maxValueLength: 128,
  maxLengthPx: 9999,
  maxShadowPx: 512,
  maxNodeDepth: 64,
} as const;

export const INTERIOR_APPEARANCE_PATTERNS: Readonly<Record<InteriorAppearanceRuleKind, string>> = {
  color: "^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$",
  opacity: "^(?:0(?:\\.[0-9]{1,3})?|1(?:\\.0{1,3})?)$",
  length: "^[0-9]{1,4}(?:\\.[0-9]{1,2})?px$",
  radius: "^[0-9]{1,4}(?:\\.[0-9]{1,2})?px(?: [0-9]{1,4}(?:\\.[0-9]{1,2})?px){0,3}$",
  "border-style": "^(?:none|solid|dashed|dotted|double)$",
  shadow:
    "^(?:none|-?[0-9]{1,3}(?:\\.[0-9]{1,2})?px -?[0-9]{1,3}(?:\\.[0-9]{1,2})?px [0-9]{1,3}(?:\\.[0-9]{1,2})?px #(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8}))$",
};

export type InteriorRadius = {
  readonly uniform: boolean;
  readonly topLeft: number;
  readonly topRight: number;
  readonly bottomRight: number;
  readonly bottomLeft: number;
};

export type InteriorBorderMode = "none" | "uniform" | "sides";

export type InteriorBorder = {
  readonly mode: InteriorBorderMode;
  readonly width: number;
  readonly style: InteriorBorderStyle;
  readonly color: string | null;
  readonly sides: readonly InteriorAppearanceSide[];
};

export type InteriorShadow = {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly blur: number;
  readonly color: string;
};

export type InteriorAppearance = {
  readonly fill: string | null;
  readonly opacity: number | null;
  readonly radius: InteriorRadius;
  readonly border: InteriorBorder;
  readonly shadow: InteriorShadow | null;
};

export const INTERIOR_APPEARANCE_DEFAULT: InteriorAppearance = {
  fill: null,
  opacity: null,
  radius: { uniform: true, topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
  border: { mode: "none", width: 0, style: "solid", color: null, sides: [] },
  shadow: null,
};

export type InteriorStylePatch = Readonly<Record<string, string | null>>;

export type InteriorAppearanceSource = {
  readonly styles?: Readonly<Record<string, string>> | undefined;
  readonly inline?: string | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isString = (value: unknown): value is string => typeof value === "string";

const ruleIndexOf = (property: string): InteriorAppearanceRule | null =>
  INTERIOR_APPEARANCE_RULES.find((rule) => rule.property === property) ?? null;

const clampPx = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(INTERIOR_APPEARANCE_LIMITS.maxLengthPx, Math.max(0, Math.round(value)));
};

const clampShadowPx = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(
    INTERIOR_APPEARANCE_LIMITS.maxShadowPx,
    Math.max(-INTERIOR_APPEARANCE_LIMITS.maxShadowPx, Math.round(value)),
  );
};

const pxOf = (value: string): number | null => {
  const match = /^(-?[0-9]{1,4}(?:\.[0-9]{1,2})?)px$/.exec(value);
  return match === null ? null : Number(match[1]);
};

const lengthsWithin = (value: string, ceiling: number): boolean =>
  value.split(" ").every((token) => {
    const px = pxOf(token);
    return px !== null && px <= ceiling;
  });

const shadowWithin = (value: string): boolean => {
  if (value === "none") return true;
  const parts = value.split(" ");
  if (parts.length !== 4) return false;
  const offsets = parts.slice(0, 3).map(pxOf);
  if (offsets.some((px) => px === null)) return false;
  return offsets.every((px) => Math.abs(px as number) <= INTERIOR_APPEARANCE_LIMITS.maxShadowPx);
};

export const interiorAppearanceValueIsValid = (property: string, value: string): boolean => {
  const rule = ruleIndexOf(property);
  if (rule === null) return false;
  if (value.length === 0 || value.length > INTERIOR_APPEARANCE_LIMITS.maxValueLength) return false;
  if (!new RegExp(INTERIOR_APPEARANCE_PATTERNS[rule.kind]).test(value)) return false;
  if (rule.kind === "length" || rule.kind === "radius") {
    return lengthsWithin(value, INTERIOR_APPEARANCE_LIMITS.maxLengthPx);
  }
  if (rule.kind === "shadow") return shadowWithin(value);
  return true;
};

export const interiorStylePatchIsValid = (patch: unknown): patch is InteriorStylePatch => {
  if (!isRecord(patch)) return false;
  const keys = Object.keys(patch);
  if (keys.length > INTERIOR_APPEARANCE_LIMITS.maxDeclarations) return false;
  return keys.every((key) => {
    const value = patch[key];
    if (value === null) return ruleIndexOf(key) !== null;
    return isString(value) && interiorAppearanceValueIsValid(key, value);
  });
};

export const interiorInlineDeclarationsOf = (inline: string): Readonly<Record<string, string>> => {
  const declarations: Record<string, string> = {};
  for (const chunk of inline.split(";")) {
    const separator = chunk.indexOf(":");
    if (separator <= 0) continue;
    const property = chunk.slice(0, separator).trim().toLowerCase();
    const value = chunk.slice(separator + 1).trim();
    if (property === "" || value === "") continue;
    declarations[property] = value;
  }
  return declarations;
};

const RGB = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/;

const channelHex = (value: string): string => Math.min(255, Number(value)).toString(16).padStart(2, "0");

const rgbHexOf = (candidate: string): string | null | undefined => {
  const match = RGB.exec(candidate);
  if (match === null) return undefined;
  const [, r = "0", g = "0", b = "0", alpha] = match;
  if (alpha !== undefined) {
    const amount = alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : Number(alpha);
    if (!(amount > 0)) return null;
  }
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}`;
};

const hexOf = (value: string | undefined): string | null => {
  const candidate = (value ?? "").trim().toLowerCase();
  if (candidate === "" || candidate === "none" || candidate === "transparent") return null;
  return interiorAppearanceValueIsValid("background-color", candidate) ? candidate : null;
};

const inlineColorsAsHex = (inline: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(inline).map(([property, value]) => {
      if (!property.endsWith("color")) return [property, value];
      const rgb = rgbHexOf(value.trim().toLowerCase());
      return [property, rgb === undefined ? value : (rgb ?? "transparent")];
    }),
  );

const opacityPercentOf = (value: string | undefined): number | null => {
  const parsed = Number((value ?? "").trim());
  if (!Number.isFinite(parsed) || parsed < 0 || parsed >= 1) return null;
  return Math.min(99, Math.round(parsed * 100));
};

const borderStyleOf = (value: string | undefined): InteriorBorderStyle => {
  const candidate = (value ?? "").trim().toLowerCase();
  return (INTERIOR_BORDER_STYLES as readonly string[]).includes(candidate)
    ? (candidate as InteriorBorderStyle)
    : "solid";
};

const radiusOf = (
  read: (property: string) => string | undefined,
  inline: Readonly<Record<string, string>>,
): InteriorRadius => {
  const corners = CORNER_RULES.map((rule) => pxOf((inline[rule.property] ?? "").trim()) ?? 0);
  const hasCorners = CORNER_RULES.some((rule) => inline[rule.property] !== undefined);
  if (hasCorners) {
    return {
      uniform: corners.every((px) => px === corners[0]),
      topLeft: clampPx(corners[0] ?? 0),
      topRight: clampPx(corners[1] ?? 0),
      bottomRight: clampPx(corners[2] ?? 0),
      bottomLeft: clampPx(corners[3] ?? 0),
    };
  }
  const tokens = (read("border-radius") ?? "")
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");
  const expanded =
    tokens.length === 0 ? [0, 0, 0, 0] : [0, 1, 2, 3].map((index) => pxOf(tokens[index % tokens.length] ?? "") ?? 0);
  return {
    uniform: expanded.every((px) => px === expanded[0]),
    topLeft: clampPx(expanded[0] ?? 0),
    topRight: clampPx(expanded[1] ?? 0),
    bottomRight: clampPx(expanded[2] ?? 0),
    bottomLeft: clampPx(expanded[3] ?? 0),
  };
};

const borderOf = (
  read: (property: string) => string | undefined,
  inline: Readonly<Record<string, string>>,
): InteriorBorder => {
  const width = clampPx(pxOf((read("border-width") ?? "").trim()) ?? 0);
  const style = borderStyleOf(read("border-style"));
  const color = hexOf(read("border-color"));
  const perSide = INTERIOR_APPEARANCE_SIDES.filter((side) => inline[`border-${side}-width`] !== undefined);
  if (perSide.length === 0) {
    const painted = width > 0 && style !== "none" && color !== null;
    return painted
      ? { mode: "uniform", width, style, color, sides: [...INTERIOR_APPEARANCE_SIDES] }
      : { mode: "none", width, style, color: null, sides: [] };
  }
  const sides = INTERIOR_APPEARANCE_SIDES.filter((side) => {
    const sideWidth = clampPx(pxOf((inline[`border-${side}-width`] ?? "").trim()) ?? 0);
    const sideStyle = borderStyleOf(inline[`border-${side}-style`]);
    const sideColor = hexOf(inline[`border-${side}-color`]);
    return sideWidth > 0 && sideStyle !== "none" && sideColor !== null;
  });
  const base = sides[0] ?? "top";
  const baseWidth = clampPx(pxOf((inline[`border-${base}-width`] ?? "").trim()) ?? 0);
  return {
    mode: sides.length === 0 ? "none" : "sides",
    width: baseWidth,
    style: borderStyleOf(inline[`border-${base}-style`]),
    color: hexOf(inline[`border-${base}-color`]),
    sides,
  };
};

const shadowOf = (value: string | undefined): InteriorShadow | null => {
  const candidate = (value ?? "").trim().toLowerCase();
  if (!interiorAppearanceValueIsValid("box-shadow", candidate) || candidate === "none") return null;
  const parts = candidate.split(" ");
  const offsets = parts.slice(0, 3).map(pxOf);
  if (offsets.some((px) => px === null)) return null;
  return {
    offsetX: offsets[0] as number,
    offsetY: offsets[1] as number,
    blur: offsets[2] as number,
    color: parts[3] as string,
  };
};

export const interiorAppearanceOf = (source: InteriorAppearanceSource): InteriorAppearance => {
  const inline = inlineColorsAsHex(interiorInlineDeclarationsOf(source.inline ?? ""));
  const styles = source.styles ?? {};
  const read = (property: string): string | undefined =>
    inline[property] !== undefined ? inline[property] : styles[property];
  return {
    fill: hexOf(read("background-color")),
    opacity: opacityPercentOf(read("opacity")),
    radius: radiusOf(read, inline),
    border: borderOf(read, inline),
    shadow: shadowOf(inline["box-shadow"]),
  };
};

const radiusTokens = (radius: InteriorRadius): readonly number[] =>
  radius.uniform
    ? [clampPx(radius.topLeft)]
    : [clampPx(radius.topLeft), clampPx(radius.topRight), clampPx(radius.bottomRight), clampPx(radius.bottomLeft)];

const opacityText = (opacity: number | null): string | null => {
  if (opacity === null || !Number.isFinite(opacity)) return null;
  const percent = Math.min(100, Math.max(0, Math.round(opacity)));
  if (percent >= 100) return null;
  return String(Math.round((percent / 100) * 1000) / 1000);
};

const shadowText = (shadow: InteriorShadow | null): string | null => {
  if (shadow === null) return null;
  const color = hexOf(shadow.color);
  if (color === null) return null;
  const offsets = [shadow.offsetX, shadow.offsetY, shadow.blur].map(clampShadowPx);
  return `${offsets[0]}px ${offsets[1]}px ${offsets[2]}px ${color}`;
};

export const interiorAppearancePatchOf = (appearance: InteriorAppearance): InteriorStylePatch => {
  const patch: Record<string, string | null> = {};
  patch["background-color"] = hexOf(appearance.fill ?? undefined);
  patch.opacity = opacityText(appearance.opacity);
  if (appearance.radius.uniform) {
    const px = radiusTokens(appearance.radius)[0] ?? 0;
    patch["border-radius"] = px === 0 ? null : `${px}px`;
    for (const rule of CORNER_RULES) patch[rule.property] = null;
  } else {
    patch["border-radius"] = null;
    const corners = radiusTokens(appearance.radius);
    CORNER_RULES.forEach((rule, index) => {
      patch[rule.property] = `${corners[index] ?? 0}px`;
    });
  }
  const border = appearance.border;
  const color = hexOf(border.color ?? undefined);
  const width = clampPx(border.width);
  const style = borderStyleOf(border.style);
  const uniform = border.mode === "uniform" && width > 0 && style !== "none" && color !== null;
  const sides =
    border.mode === "sides" && color !== null
      ? INTERIOR_APPEARANCE_SIDES.filter((side) => border.sides.includes(side))
      : [];
  const perSide = sides.length > 0 && width > 0;
  patch["border-width"] = uniform ? `${width}px` : null;
  patch["border-style"] = uniform ? style : null;
  patch["border-color"] = uniform ? color : null;
  for (const side of INTERIOR_APPEARANCE_SIDES) {
    const painted = perSide && sides.includes(side);
    patch[`border-${side}-width`] = painted ? `${width}px` : null;
    patch[`border-${side}-style`] = painted ? style : null;
    patch[`border-${side}-color`] = painted ? color : null;
  }
  patch["box-shadow"] = shadowText(appearance.shadow);
  return patch;
};

export type InteriorAppearanceCommand = {
  readonly type: "artboard:patch";
  readonly requestId: string;
  readonly id: string;
  readonly style: InteriorStylePatch;
};

export type InteriorAppearanceReply = {
  readonly type: "artboard:patch:result";
  readonly requestId: string;
  readonly id: string;
  readonly inline: string;
};

export const INTERIOR_APPEARANCE_CHANNEL = INTERIOR_CHANNEL;
export const INTERIOR_APPEARANCE_VERSION = INTERIOR_VERSION;
export const INTERIOR_APPEARANCE_MAX_INLINE = 2048;
export const INTERIOR_APPEARANCE_MAX_REQUEST_ID = 128;

export function encodeInteriorAppearanceCommand(
  command: InteriorAppearanceCommand,
  nonce: string,
): Readonly<Record<string, unknown>> {
  return { channel: INTERIOR_APPEARANCE_CHANNEL, version: INTERIOR_APPEARANCE_VERSION, nonce, ...command };
}

export const interiorAppearanceReplyIsValid = (
  raw: unknown,
): raw is InteriorAppearanceReply & { readonly nonce: string } => {
  if (!isRecord(raw)) return false;
  if (raw.type !== "artboard:patch:result") return false;
  if (!isString(raw.requestId) || raw.requestId.length === 0) return false;
  if (raw.requestId.length > INTERIOR_APPEARANCE_MAX_REQUEST_ID) return false;
  if (!isString(raw.id) || interiorPathOf(raw.id) === null) return false;
  return isString(raw.inline) && raw.inline.length <= INTERIOR_APPEARANCE_MAX_INLINE;
};

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export type InteriorAppearanceBridgeOptions = { nonce: string };

export function interiorAppearanceBridgeBody({ nonce }: InteriorAppearanceBridgeOptions): string {
  return `const CHANNEL = ${literal(INTERIOR_APPEARANCE_CHANNEL)};
  const VERSION = ${literal(INTERIOR_APPEARANCE_VERSION)};
  const NONCE = ${literal(nonce)};
  const RULES = ${literal(Object.fromEntries(INTERIOR_APPEARANCE_RULES.map((rule) => [rule.property, rule.kind])))};
  const PATTERNS = ${literal(INTERIOR_APPEARANCE_PATTERNS)};
  const LIMITS = ${literal(INTERIOR_APPEARANCE_LIMITS)};
  const INLINE_LIMIT = ${literal(INTERIOR_APPEARANCE_MAX_INLINE)};
  const REQUEST_ID_LIMIT = ${literal(INTERIOR_APPEARANCE_MAX_REQUEST_ID)};
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const ruleOf = (property) =>
    Object.prototype.hasOwnProperty.call(RULES, property) ? RULES[property] : null;
  const parsePx = (token) => {
    if (typeof token !== "string" || token.length < 3 || token.slice(-2) !== "px") return null;
    const number = Number(token.slice(0, -2));
    if (!Number.isFinite(number)) return null;
    return number;
  };
  const lengthsWithin = (value) => {
    const tokens = value.split(" ");
    for (const token of tokens) {
      const px = parsePx(token);
      if (px === null || px > LIMITS.maxLengthPx) return false;
    }
    return true;
  };
  const shadowWithin = (value) => {
    const parts = value.split(" ");
    if (parts.length !== 4) return false;
    for (let index = 0; index < 3; index += 1) {
      const px = parsePx(parts[index]);
      if (px === null || Math.abs(px) > LIMITS.maxShadowPx) return false;
    }
    return true;
  };
  const validValue = (property, value) => {
    if (typeof value !== "string") return false;
    const kind = ruleOf(property);
    if (kind === null) return false;
    if (value.length === 0 || value.length > LIMITS.maxValueLength) return false;
    if (!new RegExp(PATTERNS[kind]).test(value)) return false;
    if (kind === "length" || kind === "radius") return lengthsWithin(value);
    if (kind === "shadow") return shadowWithin(value);
    return true;
  };
  const validPatch = (style) => {
    if (!style || typeof style !== "object") return false;
    const properties = Object.keys(style);
    if (properties.length > LIMITS.maxDeclarations) return false;
    for (const property of properties) {
      const value = style[property];
      if (value === null) {
        if (ruleOf(property) === null) return false;
        continue;
      }
      if (!validValue(property, value)) return false;
    }
    return true;
  };
  const elementAt = (id) => {
    if (typeof id !== "string") return null;
    if (id === "0") return document.documentElement;
    if (id.slice(0, 2) !== "0/") return null;
    const segments = id.slice(2).split("/");
    if (segments.length > LIMITS.maxNodeDepth) return null;
    let current = document.documentElement;
    for (const segment of segments) {
      const index = Number(segment);
      if (!Number.isSafeInteger(index) || index < 0 || String(index) !== segment) return null;
      const children = current && current.children ? Array.prototype.slice.call(current.children) : [];
      if (index >= children.length) return null;
      current = children[index];
    }
    return current;
  };
  const applyPatch = (element, style) => {
    const target = element ? element.style : null;
    if (!target) return false;
    const properties = Object.keys(style);
    for (const property of properties) {
      const value = style[property];
      if (value === null) {
        if (typeof target.removeProperty === "function") target.removeProperty(property);
        continue;
      }
      if (typeof target.setProperty !== "function") return false;
      target.setProperty(property, value);
    }
    return true;
  };
  const inlineOf = (element) => {
    try {
      const style = element && element.getAttribute ? element.getAttribute("style") : null;
      return typeof style === "string" ? style.slice(0, INLINE_LIMIT) : "";
    } catch (error) {
      return "";
    }
  };
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (typeof data.requestId !== "string" || data.requestId.length === 0) return;
    if (data.requestId.length > REQUEST_ID_LIMIT) return;
    if (data.type !== "artboard:patch") return;
    if (!validPatch(data.style)) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
      return;
    }
    try {
      const element = elementAt(data.id);
      if (!element) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "out-of-frame" });
        return;
      }
      if (!applyPatch(element, data.style)) {
        post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
        return;
      }
      post({ type: "artboard:patch:result", requestId: data.requestId, id: data.id, inline: inlineOf(element) });
    } catch (error) {
      post({ type: "artboard:error", requestId: data.requestId, reason: "unsupported" });
    }
  });`;
}

export function interiorAppearanceBridgeScript(options: InteriorAppearanceBridgeOptions): string {
  const attribute = (value: string): string =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  return `<script data-artiflow-appearance="${attribute(INTERIOR_APPEARANCE_CHANNEL)}" data-nonce="${attribute(options.nonce)}">
(() => {
  ${interiorAppearanceBridgeBody(options)}
})();
</script>`;
}
