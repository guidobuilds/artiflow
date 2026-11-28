import {
  SCENE_MAX_OVERRIDE_TEXT,
  type AppliedOverride,
  concreteStyleOf,
  elementKeyOf,
  isDesignId,
  isEditableTarget,
  isResolvableLocator,
  isSceneOverrideAlign,
  isSceneOverrideText,
  isStyleColorValue,
  isStyleFontSizeValue,
  isStyleSpacingValue,
  sameStyle,
  targetFits,
  type ConcreteOverrideStyle,
  type DesignSystemLookup,
  type SceneOverrideStyle,
  type SceneOverrideTarget,
} from "./design-values.ts";
import type {
  Scene,
  SceneArtboardFrame,
  SceneArtboardOverrides,
  SceneFrame,
  SceneRefusal,
  SceneRefusalDetail,
} from "./scene.ts";

export {
  DESIGN_MAX_ID_LENGTH,
  SCENE_MAX_OVERRIDE_TEXT,
  SCENE_OVERRIDE_COLOR_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MIN,
  SCENE_OVERRIDE_SPACING_MAX,
  elementKeyOf,
  isEditableTarget,
  isResolvableLocator,
  isSceneOverrideAlign,
  isSceneOverrideColor,
  isSceneOverrideFontSize,
  isSceneOverrideSpacing,
  isSceneOverrideText,
  isStyleColorValue,
  isStyleFontSizeValue,
  isStyleSpacingValue,
  isStyleTokenRef,
  type AppliedOverride,
  type ConcreteOverrideStyle,
  type SceneOverrideStyle,
  type SceneOverrideTarget,
  type StyleColorValue,
  type StyleSizeValue,
  type StyleTokenRef,
} from "./design-values.ts";

export const SCENE_MAX_OVERRIDES = 40;
export const SCENE_MAX_FRAME_COMPONENTS = 8;

export const SCENE_OVERRIDE_FRAME_KEYS = ["sourceRevisionId", "entries", "variant", "componentIds"] as const;
export const SCENE_ARTBOARD_OVERRIDE_KEYS = ["htmlDigest", "entries", "variant", "componentIds"] as const;
export const SCENE_HTML_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
export const SCENE_OVERRIDE_KEYS = ["key", "selector", "textHint", "text", "style"] as const;
export const SCENE_OVERRIDE_STYLE_KEYS = ["color", "fontSize", "align", "spacing"] as const;
export const SCENE_VARIANTS = ["compact", "comfortable", "spacious", "warm", "cool"] as const;

export type SceneVariantId = (typeof SCENE_VARIANTS)[number];

export type SceneOverride = SceneOverrideTarget & {
  key: string;
  text?: string;
  style?: SceneOverrideStyle;
};

export type SceneFrameOverrides = {
  sourceRevisionId: string;
  entries: SceneOverride[];
  variant?: SceneVariantId;
  componentIds?: string[];
};

export type SceneOverridesRecord = SceneFrameOverrides | SceneArtboardOverrides;

export type SceneOverrideStatus = "absent" | "current" | "stale";

export const SCENE_VARIANT_PRESETS: Record<SceneVariantId, SceneOverrideStyle> = {
  compact: { fontSize: 13, spacing: 0 },
  comfortable: { fontSize: 15, spacing: 2 },
  spacious: { fontSize: 17, spacing: 8 },
  warm: { color: "#ff6a2b" },
  cool: { color: "#2f6fed" },
};

export const isSceneVariant = (value: unknown): value is SceneVariantId =>
  typeof value === "string" && (SCENE_VARIANTS as readonly string[]).includes(value);

export const variantStyleOf = (variant: SceneVariantId | undefined): SceneOverrideStyle =>
  variant === undefined ? {} : { ...SCENE_VARIANT_PRESETS[variant] };

export const resolvedStyleOf = (
  entry: Pick<SceneOverride, "style">,
  variant: SceneVariantId | undefined,
  lookup?: DesignSystemLookup,
): ConcreteOverrideStyle => concreteStyleOf({ ...variantStyleOf(variant), ...entry.style }, lookup);

export const overridesStatusOf = (frame: Pick<SceneFrame, "source" | "overrides">): SceneOverrideStatus => {
  if (frame.overrides === undefined) return "absent";
  if (frame.source === undefined) return "stale";
  return frame.source.revisionId === frame.overrides.sourceRevisionId ? "current" : "stale";
};

export type SceneHtmlDigest = (html: string) => string;

export const artboardOverridesStatusOf = (
  frame: Pick<SceneArtboardFrame, "html" | "overrides">,
  htmlDigest: SceneHtmlDigest,
): SceneOverrideStatus => {
  if (frame.overrides === undefined) return "absent";
  return htmlDigest(frame.html) === frame.overrides.htmlDigest ? "current" : "stale";
};

const componentPresetsOf = (overrides: SceneOverridesRecord, lookup?: DesignSystemLookup): SceneOverride[] => {
  if (lookup === undefined) return [];
  const merged = new Map<string, SceneOverride>();
  for (const id of overrides.componentIds ?? []) {
    for (const preset of lookup.component(id) ?? []) {
      const key = elementKeyOf(preset);
      const entry: SceneOverride = { key, selector: preset.selector, textHint: preset.textHint };
      if (preset.text !== undefined) entry.text = preset.text;
      if (preset.style !== undefined) entry.style = preset.style;
      merged.set(key, entry);
    }
  }
  return [...merged.values()];
};

const mergeSceneOverrides = (preset: SceneOverride, local: SceneOverride): SceneOverride => {
  const next: SceneOverride = { key: local.key, selector: local.selector, textHint: local.textHint };
  const text = local.text ?? preset.text;
  if (text !== undefined) next.text = text;
  const style =
    preset.style === undefined || local.style === undefined
      ? (local.style ?? preset.style)
      : { ...preset.style, ...local.style };
  if (style !== undefined) next.style = style;
  return next;
};

const appliedEntriesOf = (overrides: SceneOverridesRecord, lookup?: DesignSystemLookup): AppliedOverride[] => {
  const merged = new Map<string, SceneOverride>();
  for (const entry of componentPresetsOf(overrides, lookup)) merged.set(entry.key, entry);
  for (const entry of overrides.entries) {
    const preset = merged.get(entry.key);
    merged.set(entry.key, preset === undefined ? entry : mergeSceneOverrides(preset, entry));
  }
  return [...merged.values()].map((entry) => ({
    key: entry.key,
    selector: entry.selector,
    textHint: entry.textHint,
    text: entry.text,
    style: resolvedStyleOf(entry, overrides.variant, lookup),
  }));
};

export const appliedOverridesOf = (
  frame: Pick<SceneFrame, "source" | "overrides">,
  lookup?: DesignSystemLookup,
): AppliedOverride[] => {
  if (frame.overrides === undefined || overridesStatusOf(frame) !== "current") return [];
  return appliedEntriesOf(frame.overrides, lookup);
};

export const appliedArtboardOverridesOf = (
  frame: Pick<SceneArtboardFrame, "html" | "overrides">,
  htmlDigest: SceneHtmlDigest,
  lookup?: DesignSystemLookup,
): AppliedOverride[] => {
  if (frame.overrides === undefined || artboardOverridesStatusOf(frame, htmlDigest) !== "current") return [];
  return appliedEntriesOf(frame.overrides, lookup);
};

export type SceneOverrideStyleIssue = "color" | "fontSize" | "align" | "spacing";

export const sceneOverrideStyleIssueOf = (style: SceneOverrideStyle): SceneOverrideStyleIssue | null => {
  if (style.color !== undefined && !isStyleColorValue(style.color)) return "color";
  if (style.fontSize !== undefined && !isStyleFontSizeValue(style.fontSize)) return "fontSize";
  if (style.align !== undefined && !isSceneOverrideAlign(style.align)) return "align";
  if (style.spacing !== undefined && !isStyleSpacingValue(style.spacing)) return "spacing";
  return null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refusal = (reason: SceneRefusal["reason"], path: string, detail: SceneRefusalDetail = {}): SceneRefusal => ({
  ok: false,
  reason,
  path,
  detail,
});

const unknownKeyOf = (record: Record<string, unknown>, allowed: readonly string[]): string | null =>
  Object.keys(record).find((key) => !allowed.includes(key)) ?? null;

function styleRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_override", where, { property: "style" });
  const unknown = unknownKeyOf(value, SCENE_OVERRIDE_STYLE_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (value.color !== undefined && !isStyleColorValue(value.color))
    return refusal("invalid_override", `${where}.color`, { property: "color" });
  if (value.fontSize !== undefined && !isStyleFontSizeValue(value.fontSize))
    return refusal("invalid_override", `${where}.fontSize`, { property: "fontSize" });
  if (value.align !== undefined && !isSceneOverrideAlign(value.align))
    return refusal("invalid_override", `${where}.align`, { property: "align" });
  if (value.spacing !== undefined && !isStyleSpacingValue(value.spacing))
    return refusal("invalid_override", `${where}.spacing`, { property: "spacing" });
  return null;
}

function entryRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_override", where, { property: "entry" });
  const unknown = unknownKeyOf(value, SCENE_OVERRIDE_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  for (const field of ["key", "selector", "textHint"] as const)
    if (typeof value[field] !== "string") return refusal("invalid_override", `${where}.${field}`, { property: field });
  const target = { selector: value.selector as string, textHint: value.textHint as string };
  if (!isEditableTarget(target)) return refusal("invalid_override", `${where}.selector`, { property: "selector" });
  if (!isResolvableLocator(target)) return refusal("invalid_override", `${where}.selector`, { property: "selector" });
  if (!targetFits(target)) return refusal("invalid_override", `${where}.selector`, { property: "selector" });
  if (value.key !== elementKeyOf(target)) return refusal("invalid_override", `${where}.key`, { property: "key" });
  if (value.text !== undefined && !isSceneOverrideText(value.text))
    return refusal("invalid_override", `${where}.text`, { property: "text", limit: SCENE_MAX_OVERRIDE_TEXT });
  if (value.style !== undefined) {
    const style = styleRefusalOf(value.style, `${where}.style`);
    if (style !== null) return style;
  }
  return null;
}

function componentIdsRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!Array.isArray(value)) return refusal("invalid_override", where, { property: "componentIds" });
  if (value.length > SCENE_MAX_FRAME_COMPONENTS)
    return refusal("invalid_override", where, { property: "componentIds", limit: SCENE_MAX_FRAME_COMPONENTS });
  const seen = new Set<string>();
  for (const id of value) {
    if (!isDesignId(id)) return refusal("invalid_override", where, { property: "componentIds" });
    if (seen.has(id)) return refusal("invalid_override", where, { property: id });
    seen.add(id);
  }
  return null;
}

function overridesBodyRefusal(value: Record<string, unknown>, where: string): SceneRefusal | null {
  if (!Array.isArray(value.entries)) return refusal("invalid_override", `${where}.entries`, { property: "entries" });
  if (value.entries.length > SCENE_MAX_OVERRIDES)
    return refusal("invalid_override", `${where}.entries`, { property: "entries", limit: SCENE_MAX_OVERRIDES });
  const keys = new Set<string>();
  for (let index = 0; index < value.entries.length; index += 1) {
    const at = `${where}.entries[${index}]`;
    const issue = entryRefusalOf(value.entries[index], at);
    if (issue !== null) return issue;
    const key = (value.entries[index] as SceneOverride).key;
    if (keys.has(key)) return refusal("invalid_override", `${at}.key`, { property: key });
    keys.add(key);
  }
  if (value.variant !== undefined && !isSceneVariant(value.variant))
    return refusal("invalid_override", `${where}.variant`, { property: "variant" });
  if (value.componentIds !== undefined) {
    const componentIds = componentIdsRefusalOf(value.componentIds, `${where}.componentIds`);
    if (componentIds !== null) return componentIds;
  }
  return null;
}

export function overridesRefusal(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_override", where);
  const unknown = unknownKeyOf(value, SCENE_OVERRIDE_FRAME_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (typeof value.sourceRevisionId !== "string" || value.sourceRevisionId === "")
    return refusal("invalid_override", `${where}.sourceRevisionId`, { property: "sourceRevisionId" });
  return overridesBodyRefusal(value, where);
}

export function artboardOverridesRefusal(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_override", where);
  const unknown = unknownKeyOf(value, SCENE_ARTBOARD_OVERRIDE_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (typeof value.htmlDigest !== "string" || !SCENE_HTML_DIGEST_PATTERN.test(value.htmlDigest))
    return refusal("invalid_html_digest", `${where}.htmlDigest`, { property: "htmlDigest" });
  return overridesBodyRefusal(value, where);
}

const withFrame = (scene: Scene, frameId: string, change: (frame: SceneFrame) => SceneFrame): Scene => {
  const index = scene.frames.findIndex((frame) => frame.id === frameId);
  if (index === -1) return scene;
  const frame = scene.frames[index] as SceneFrame;
  const next = change(frame);
  if (next === frame) return scene;
  const frames = scene.frames.slice();
  frames[index] = next;
  return { ...scene, frames };
};

export const setFrameOverrides = (scene: Scene, frameId: string, overrides: SceneFrameOverrides | null): Scene =>
  withFrame(scene, frameId, (frame) => {
    if (overrides === null) {
      if (frame.overrides === undefined) return frame;
      const cleared: SceneFrame = { ...frame };
      delete cleared.overrides;
      return cleared;
    }
    if (sameOverrides(frame.overrides, overrides)) return frame;
    return { ...frame, overrides };
  });

export const setFrameVariant = (scene: Scene, frameId: string, variant: SceneVariantId | null): Scene =>
  withFrame(scene, frameId, (frame) => {
    if (frame.overrides === undefined) return frame;
    if ((frame.overrides.variant ?? null) === variant) return frame;
    const overrides: SceneFrameOverrides = { ...frame.overrides };
    if (variant === null) delete overrides.variant;
    else overrides.variant = variant;
    return { ...frame, overrides };
  });

const sameIds = (left: readonly string[] | undefined, right: readonly string[] | undefined): boolean => {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((id, index) => id === b[index]);
};

const sameEntry = (left: SceneOverride, right: SceneOverride): boolean =>
  left.key === right.key &&
  left.selector === right.selector &&
  left.textHint === right.textHint &&
  (left.text ?? null) === (right.text ?? null) &&
  sameStyle(left.style ?? {}, right.style ?? {});

const sameOverrides = (left: SceneFrameOverrides | undefined, right: SceneFrameOverrides): boolean =>
  left !== undefined &&
  left.sourceRevisionId === right.sourceRevisionId &&
  (left.variant ?? null) === (right.variant ?? null) &&
  sameIds(left.componentIds, right.componentIds) &&
  left.entries.length === right.entries.length &&
  left.entries.every((entry, index) => {
    const other = right.entries[index];
    return other !== undefined && sameEntry(entry, other);
  });

export const baseOverridesOf = (frame: SceneFrame): SceneFrameOverrides | null => {
  if (frame.source === undefined) return null;
  if (frame.overrides === undefined) return { sourceRevisionId: frame.source.revisionId, entries: [] };
  if (overridesStatusOf(frame) === "stale")
    return {
      sourceRevisionId: frame.source.revisionId,
      entries: frame.overrides.entries,
      ...(frame.overrides.variant === undefined ? {} : { variant: frame.overrides.variant }),
      ...(frame.overrides.componentIds === undefined ? {} : { componentIds: frame.overrides.componentIds }),
    };
  return frame.overrides;
};

export const addFrameOverride = (scene: Scene, frameId: string, target: SceneOverrideTarget): Scene =>
  withFrame(scene, frameId, (frame) => {
    const base = baseOverridesOf(frame);
    if (base === null) return frame;
    if (!isResolvableLocator(target) || !targetFits(target)) return frame;
    const key = elementKeyOf(target);
    if (base.entries.some((entry) => entry.key === key)) return frame;
    if (base.entries.length >= SCENE_MAX_OVERRIDES) return frame;
    const entry: SceneOverride = { key, selector: target.selector, textHint: target.textHint };
    return { ...frame, overrides: { ...base, entries: [...base.entries, entry] } };
  });

const patchedEntry = (entry: SceneOverride, patch: { text?: string; style?: SceneOverrideStyle }): SceneOverride => {
  const next: SceneOverride = { ...entry };
  if (patch.text !== undefined && isSceneOverrideText(patch.text)) next.text = patch.text;
  if (patch.style !== undefined) {
    const style: SceneOverrideStyle = { ...entry.style };
    if (isStyleColorValue(patch.style.color)) style.color = patch.style.color;
    if (isStyleFontSizeValue(patch.style.fontSize)) style.fontSize = patch.style.fontSize;
    if (isSceneOverrideAlign(patch.style.align)) style.align = patch.style.align;
    if (isStyleSpacingValue(patch.style.spacing)) style.spacing = patch.style.spacing;
    if (Object.keys(style).length > 0) next.style = style;
  }
  return next;
};

export const patchFrameOverride = (
  scene: Scene,
  frameId: string,
  key: string,
  patch: { text?: string; style?: SceneOverrideStyle },
): Scene =>
  withFrame(scene, frameId, (frame) => {
    if (frame.overrides === undefined) return frame;
    const entry = frame.overrides.entries.find((candidate) => candidate["key"] === key);
    if (entry === undefined) return frame;
    const next = patchedEntry(entry, patch);
    if (sameEntry(entry, next)) return frame;
    const base = baseOverridesOf(frame);
    if (base === null) return frame;
    return {
      ...frame,
      overrides: { ...base, entries: base.entries.map((candidate) => (candidate["key"] === key ? next : candidate)) },
    };
  });

export const removeFrameOverride = (scene: Scene, frameId: string, key: string): Scene =>
  withFrame(scene, frameId, (frame) => {
    if (frame.overrides === undefined) return frame;
    const entries = frame.overrides.entries.filter((entry) => entry["key"] !== key);
    if (entries.length === frame.overrides.entries.length) return frame;
    if (entries.length > 0 || frame.overrides.variant !== undefined || (frame.overrides.componentIds ?? []).length > 0)
      return { ...frame, overrides: { ...frame.overrides, entries } };
    const next: SceneFrame = { ...frame };
    delete next.overrides;
    return next;
  });
