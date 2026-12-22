import { DESIGN_TOKEN_KINDS } from "@artiflow/contracts/scene-vocabulary";
import { MAX_SELECTION_HINT, MAX_SELECTION_SELECTOR } from "../bridge/html-bridge.ts";
import type { TextAlign } from "./scene.ts";

export { DESIGN_TOKEN_KINDS };

export const SCENE_MAX_OVERRIDE_TEXT = 400;
export const SCENE_OVERRIDE_SPACING_MAX = 96;
export const SCENE_OVERRIDE_FONT_SIZE_MIN = 6;
export const SCENE_OVERRIDE_FONT_SIZE_MAX = 200;
export const SCENE_OVERRIDE_COLOR_MAX = 32;

export type DesignTokenKind = (typeof DESIGN_TOKEN_KINDS)[number];

export type StyleTokenRef = { readonly token: string };
export type StyleColorValue = string | StyleTokenRef;
export type StyleSizeValue = number | StyleTokenRef;

export type SceneOverrideStyle = {
  color?: StyleColorValue;
  fontSize?: StyleSizeValue;
  align?: TextAlign;
  spacing?: StyleSizeValue;
};

export type ConcreteOverrideStyle = {
  color?: string;
  fontSize?: number;
  align?: TextAlign;
  spacing?: number;
};

export type SceneOverrideTarget = { selector: string; textHint: string };

export type ComponentPreset = SceneOverrideTarget & {
  text?: string;
  style?: SceneOverrideStyle;
};

export type TokenValue = { kind: DesignTokenKind; value: string | number };

export type DesignSystemLookup = {
  token: (id: string) => TokenValue | undefined;
  component: (id: string) => readonly ComponentPreset[] | undefined;
};

export type AppliedOverride = {
  key: string;
  selector: string;
  textHint: string;
  text?: string;
  style: ConcreteOverrideStyle;
};

export const isStyleTokenRef = (value: unknown): value is StyleTokenRef =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  typeof (value as { token?: unknown }).token === "string" &&
  (value as { token: string }).token.trim() !== "";

export const elementKeyOf = (target: SceneOverrideTarget): string => {
  const selector = target.selector.trim();
  return selector === "" ? `text:${target.textHint.trim()}` : `node:${selector}`;
};

export const isEditableTarget = (target: SceneOverrideTarget): boolean =>
  target.selector.trim() !== "" || target.textHint.trim() !== "";

const RESOLVABLE_ID = /^#[A-Za-z_\u0080-\uffff][-A-Za-z0-9_\u0080-\uffff]*$/;
const RESOLVABLE_ATTRIBUTE = /^\[\s*[A-Za-z_][-A-Za-z0-9_:.]*\s*(?:=\s*"[^"\\]*"\s*)?\]$/;

export const isResolvableLocator = (target: SceneOverrideTarget): boolean => {
  const selector = target.selector.trim();
  if (selector !== "") return RESOLVABLE_ID.test(selector) || RESOLVABLE_ATTRIBUTE.test(selector);
  return target.textHint.trim() !== "";
};

export const targetFits = (target: SceneOverrideTarget): boolean =>
  target.selector.length <= MAX_SELECTION_SELECTOR && target.textHint.length <= MAX_SELECTION_HINT;

const COLOR_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_FUNCTION =
  /^(?:rgba?|hsla?)\(\s*-?[0-9]+(?:\.[0-9]+)?(?:deg|%)?(?:\s*[,\s]\s*-?[0-9]+(?:\.[0-9]+)?(?:deg|%)?){2,3}\s*\)$/i;
const COLOR_KEYWORDS = new Set(["transparent", "currentcolor", "black", "white"]);

export const isSceneOverrideColor = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= SCENE_OVERRIDE_COLOR_MAX &&
  (COLOR_HEX.test(value) || COLOR_FUNCTION.test(value) || COLOR_KEYWORDS.has(value.toLowerCase()));

export const isSceneOverrideText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= SCENE_MAX_OVERRIDE_TEXT;

export const isSceneOverrideFontSize = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= SCENE_OVERRIDE_FONT_SIZE_MIN &&
  value <= SCENE_OVERRIDE_FONT_SIZE_MAX;

export const isSceneOverrideSpacing = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= SCENE_OVERRIDE_SPACING_MAX;

export const isSceneOverrideAlign = (value: unknown): value is TextAlign =>
  value === "left" || value === "center" || value === "right";

export const isStyleColorValue = (value: unknown): value is StyleColorValue =>
  isSceneOverrideColor(value) || isStyleTokenRef(value);

export const isStyleFontSizeValue = (value: unknown): value is StyleSizeValue =>
  isSceneOverrideFontSize(value) || isStyleTokenRef(value);

export const isStyleSpacingValue = (value: unknown): value is StyleSizeValue =>
  isSceneOverrideSpacing(value) || isStyleTokenRef(value);

export const DESIGN_MAX_ID_LENGTH = 40;
const DESIGN_ID = /^[a-z][a-z0-9-]*$/;

export const isDesignId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= DESIGN_MAX_ID_LENGTH && DESIGN_ID.test(value);

export const isTokenKind = (value: unknown): value is DesignTokenKind =>
  typeof value === "string" && (DESIGN_TOKEN_KINDS as readonly string[]).includes(value);

export const tokenValueIssueOf = (kind: DesignTokenKind, value: unknown): boolean => {
  if (kind === "color") return !isSceneOverrideColor(value);
  if (kind === "font-size") return !isSceneOverrideFontSize(value);
  return !isSceneOverrideSpacing(value);
};

export const sameStyleValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

export const sameStyle = (left: SceneOverrideStyle, right: SceneOverrideStyle): boolean =>
  sameStyleValue(left.color, right.color) &&
  sameStyleValue(left.fontSize, right.fontSize) &&
  sameStyleValue(left.align, right.align) &&
  sameStyleValue(left.spacing, right.spacing);

const tokenOf = (value: StyleTokenRef, lookup?: DesignSystemLookup): TokenValue | undefined =>
  lookup === undefined ? undefined : lookup.token(value.token.trim());

export const concreteColorOf = (value: unknown, lookup?: DesignSystemLookup): string | undefined => {
  if (isSceneOverrideColor(value)) return value;
  if (!isStyleTokenRef(value)) return undefined;
  const token = tokenOf(value, lookup);
  return token !== undefined && token.kind === "color" && isSceneOverrideColor(token.value) ? token.value : undefined;
};

export const concreteFontSizeOf = (value: unknown, lookup?: DesignSystemLookup): number | undefined => {
  if (isSceneOverrideFontSize(value)) return value;
  if (!isStyleTokenRef(value)) return undefined;
  const token = tokenOf(value, lookup);
  return token !== undefined && token.kind === "font-size" && isSceneOverrideFontSize(token.value)
    ? token.value
    : undefined;
};

export const concreteSpacingOf = (value: unknown, lookup?: DesignSystemLookup): number | undefined => {
  if (isSceneOverrideSpacing(value)) return value;
  if (!isStyleTokenRef(value)) return undefined;
  const token = tokenOf(value, lookup);
  return token !== undefined && token.kind === "spacing" && isSceneOverrideSpacing(token.value)
    ? token.value
    : undefined;
};

export const concreteStyleOf = (style: SceneOverrideStyle, lookup?: DesignSystemLookup): ConcreteOverrideStyle => {
  const concrete: ConcreteOverrideStyle = {};
  const color = concreteColorOf(style.color, lookup);
  if (color !== undefined) concrete.color = color;
  const fontSize = concreteFontSizeOf(style.fontSize, lookup);
  if (fontSize !== undefined) concrete.fontSize = fontSize;
  if (isSceneOverrideAlign(style.align)) concrete.align = style.align;
  const spacing = concreteSpacingOf(style.spacing, lookup);
  if (spacing !== undefined) concrete.spacing = spacing;
  return concrete;
};

export const emptyLookup: DesignSystemLookup = { token: () => undefined, component: () => undefined };
