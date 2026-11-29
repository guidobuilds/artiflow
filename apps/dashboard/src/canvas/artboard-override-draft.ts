import {
  SCENE_OVERRIDE_FONT_SIZE_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MIN,
  SCENE_OVERRIDE_SPACING_MAX,
  appliedOverridesOf,
  isSceneOverrideColor,
  isSceneOverrideFontSize,
  isSceneOverrideSpacing,
  type ConcreteOverrideStyle,
  type SceneOverride,
  type SceneOverrideStyle,
} from "@artiflow/domain/scene-overrides";
import type { DesignSystemLookup } from "@artiflow/domain/design-values";
import type { SceneFrame } from "@artiflow/domain/scene";

export type ElementDraft = { text: string; fontSize: string; spacing: string };

export const overrideShownStylesOf = (
  frame: SceneFrame,
  lookup: DesignSystemLookup,
): Map<string, ConcreteOverrideStyle> =>
  new Map(appliedOverridesOf(frame, lookup).map((applied) => [applied.key, applied.style]));

export const overrideDraftOf = (entry: SceneOverride, shown: ConcreteOverrideStyle): ElementDraft => ({
  text: entry.text ?? "",
  fontSize: String(shown.fontSize ?? 16),
  spacing: String(shown.spacing ?? 0),
});

export type NumberField = "size" | "spacing";

export type NumberCommit =
  { status: "keep" } | { status: "invalid"; message: string } | { status: "patch"; style: SceneOverrideStyle };

const shownNumberOf = (shown: ConcreteOverrideStyle, field: NumberField): number => {
  if (field === "size") return shown.fontSize ?? 16;
  return shown.spacing ?? 0;
};

export const overrideNumberCommit = (shown: ConcreteOverrideStyle, field: NumberField, raw: string): NumberCommit => {
  const trimmed = raw.trim();
  const value = trimmed === "" ? Number.NaN : Number(trimmed);
  if (field === "size" && !isSceneOverrideFontSize(value))
    return {
      status: "invalid",
      message: `Size must be between ${SCENE_OVERRIDE_FONT_SIZE_MIN} and ${SCENE_OVERRIDE_FONT_SIZE_MAX}.`,
    };
  if (field === "spacing" && !isSceneOverrideSpacing(value))
    return { status: "invalid", message: `Spacing must be between 0 and ${SCENE_OVERRIDE_SPACING_MAX}.` };
  if (value === shownNumberOf(shown, field)) return { status: "keep" };
  return { status: "patch", style: field === "size" ? { fontSize: value } : { spacing: value } };
};

export const overrideColorCommit = (shown: ConcreteOverrideStyle, value: string): SceneOverrideStyle | null => {
  if (!isSceneOverrideColor(value)) return null;
  if (value.toLowerCase() === (shown.color ?? "").toLowerCase()) return null;
  return { color: value };
};
