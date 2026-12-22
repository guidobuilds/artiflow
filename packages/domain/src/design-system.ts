import {
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_NAME,
  DESIGN_MAX_TOKENS,
} from "@artiflow/contracts/scene-vocabulary";
import {
  DESIGN_MAX_ID_LENGTH,
  elementKeyOf,
  isDesignId,
  isEditableTarget,
  isResolvableLocator,
  isSceneOverrideAlign,
  isSceneOverrideText,
  isStyleColorValue,
  isStyleFontSizeValue,
  isStyleSpacingValue,
  isStyleTokenRef,
  isTokenKind,
  targetFits,
  tokenValueIssueOf,
  type ComponentPreset,
  type DesignSystemLookup,
  type DesignTokenKind,
  type SceneOverrideStyle,
  type SceneOverrideTarget,
  type TokenValue,
} from "./design-values.ts";
import {
  SCENE_MAX_FRAME_COMPONENTS,
  SCENE_OVERRIDE_STYLE_KEYS,
  baseOverridesOf,
  setFrameOverrides,
  type SceneOverride,
  type SceneHtmlDigest,
} from "./scene-overrides.ts";
import type {
  Scene,
  SceneAnyFrame,
  SceneArtboardOverrides,
  SceneFrame,
  SceneRefusal,
  SceneRefusalDetail,
} from "./scene.ts";

export { DESIGN_MAX_COMPONENTS, DESIGN_MAX_COMPONENT_ENTRIES, DESIGN_MAX_NAME, DESIGN_MAX_TOKENS };

export const DESIGN_SYSTEM_KEYS = ["tokens", "components"] as const;
export const DESIGN_TOKEN_KEYS = ["id", "kind", "name", "value"] as const;
export const DESIGN_COMPONENT_KEYS = ["id", "name", "entries"] as const;
export const DESIGN_COMPONENT_ENTRY_KEYS = ["selector", "textHint", "text", "style"] as const;

export type DesignToken = {
  id: string;
  kind: DesignTokenKind;
  name: string;
  value: string | number;
};

export type DesignComponentEntry = SceneOverrideTarget & {
  text?: string;
  style?: SceneOverrideStyle;
};

export type DesignComponent = {
  id: string;
  name: string;
  entries: DesignComponentEntry[];
};

export type DesignSystem = {
  tokens: DesignToken[];
  components: DesignComponent[];
};

export const STARTER_DESIGN_SYSTEM: DesignSystem = {
  tokens: [
    { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
    { id: "text", kind: "color", name: "Text", value: "#111111" },
    { id: "body", kind: "font-size", name: "Body size", value: 15 },
    { id: "gap", kind: "spacing", name: "Gap", value: 8 },
  ],
  components: [],
};

export type ComponentUsage = {
  id: string;
  name: string;
  entries: DesignComponentEntry[];
  usedBy: { frameId: string; frameName: string }[];
};

export type DanglingComponentRef = { frameId: string; frameName: string; componentId: string };

export type TokenStyleKey = "color" | "fontSize" | "spacing";

export type DanglingTokenRef = {
  token: string;
  styleKey: TokenStyleKey;
} & (
  | { where: "frame"; frameId: string; frameName: string; key: string }
  | { where: "component"; componentId: string; componentName: string }
);

export type ComponentUsageReport = {
  components: ComponentUsage[];
  dangling: DanglingComponentRef[];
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

const isName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() !== "" &&
  value.length <= DESIGN_MAX_NAME &&
  !Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  });

const tokenValueOf = (kind: DesignTokenKind, value: unknown): string | number | null => {
  if (kind === "color") return isStyleColorValue(value) && typeof value === "string" ? value : null;
  if (typeof value !== "number" || tokenValueIssueOf(kind, value)) return null;
  return value;
};

function tokenRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_system", where, { property: "token" });
  const unknown = unknownKeyOf(value, DESIGN_TOKEN_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (!isDesignId(value.id)) return refusal("invalid_system", `${where}.id`, { property: "id" });
  if (!isTokenKind(value.kind)) return refusal("invalid_system", `${where}.kind`, { property: "kind" });
  if (!isName(value.name)) return refusal("invalid_system", `${where}.name`, { property: "name" });
  if (tokenValueOf(value.kind, value.value) === null)
    return refusal("invalid_system", `${where}.value`, { property: "value" });
  return null;
}

function componentEntryRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_system", where, { property: "entry" });
  const unknown = unknownKeyOf(value, DESIGN_COMPONENT_ENTRY_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  for (const field of ["selector", "textHint"] as const)
    if (typeof value[field] !== "string") return refusal("invalid_system", `${where}.${field}`, { property: field });
  const target = { selector: value.selector as string, textHint: value.textHint as string };
  if (!isEditableTarget(target)) return refusal("invalid_system", `${where}.selector`, { property: "selector" });
  if (!isResolvableLocator(target)) return refusal("invalid_system", `${where}.selector`, { property: "selector" });
  if (!targetFits(target)) return refusal("invalid_system", `${where}.selector`, { property: "selector" });
  if (value.text !== undefined && !isSceneOverrideText(value.text))
    return refusal("invalid_system", `${where}.text`, { property: "text" });
  if (value.style !== undefined) {
    if (!isRecord(value.style)) return refusal("invalid_system", `${where}.style`, { property: "style" });
    const style = value.style;
    const unknownStyle = Object.keys(style).find(
      (key) => !(SCENE_OVERRIDE_STYLE_KEYS as readonly string[]).includes(key),
    );
    if (unknownStyle !== undefined)
      return refusal("unsupported_property", `${where}.style.${unknownStyle}`, { property: unknownStyle });
    if (style.color !== undefined && !isStyleColorValue(style.color))
      return refusal("invalid_system", `${where}.style.color`, { property: "color" });
    if (style.fontSize !== undefined && !isStyleFontSizeValue(style.fontSize))
      return refusal("invalid_system", `${where}.style.fontSize`, { property: "fontSize" });
    if (style.align !== undefined && !isSceneOverrideAlign(style.align))
      return refusal("invalid_system", `${where}.style.align`, { property: "align" });
    if (style.spacing !== undefined && !isStyleSpacingValue(style.spacing))
      return refusal("invalid_system", `${where}.style.spacing`, { property: "spacing" });
  }
  return null;
}

function componentRefusalOf(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_system", where, { property: "component" });
  const unknown = unknownKeyOf(value, DESIGN_COMPONENT_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (!isDesignId(value.id)) return refusal("invalid_system", `${where}.id`, { property: "id" });
  if (!isName(value.name)) return refusal("invalid_system", `${where}.name`, { property: "name" });
  if (!Array.isArray(value.entries)) return refusal("invalid_system", `${where}.entries`, { property: "entries" });
  if (value.entries.length > DESIGN_MAX_COMPONENT_ENTRIES)
    return refusal("invalid_system", `${where}.entries`, {
      property: "entries",
      limit: DESIGN_MAX_COMPONENT_ENTRIES,
    });
  const keys = new Set<string>();
  for (let index = 0; index < value.entries.length; index += 1) {
    const at = `${where}.entries[${index}]`;
    const issue = componentEntryRefusalOf(value.entries[index], at);
    if (issue !== null) return issue;
    const key = elementKeyOf(value.entries[index] as SceneOverrideTarget);
    if (keys.has(key)) return refusal("invalid_system", at, { property: key });
    keys.add(key);
  }
  return null;
}

export function designSystemRefusal(value: unknown, where: string): SceneRefusal | null {
  if (!isRecord(value)) return refusal("invalid_system", where);
  const unknown = unknownKeyOf(value, DESIGN_SYSTEM_KEYS);
  if (unknown !== null) return refusal("unsupported_property", `${where}.${unknown}`, { property: unknown });
  if (!Array.isArray(value.tokens)) return refusal("invalid_system", `${where}.tokens`, { property: "tokens" });
  if (value.tokens.length > DESIGN_MAX_TOKENS)
    return refusal("invalid_system", `${where}.tokens`, { property: "tokens", limit: DESIGN_MAX_TOKENS });
  if (!Array.isArray(value.components))
    return refusal("invalid_system", `${where}.components`, { property: "components" });
  if (value.components.length > DESIGN_MAX_COMPONENTS)
    return refusal("invalid_system", `${where}.components`, {
      property: "components",
      limit: DESIGN_MAX_COMPONENTS,
    });
  const tokenIds = new Set<string>();
  for (let index = 0; index < value.tokens.length; index += 1) {
    const at = `${where}.tokens[${index}]`;
    const issue = tokenRefusalOf(value.tokens[index], at);
    if (issue !== null) return issue;
    const id = (value.tokens[index] as DesignToken).id;
    if (tokenIds.has(id)) return refusal("invalid_system", `${at}.id`, { property: id });
    tokenIds.add(id);
  }
  const componentIds = new Set<string>();
  for (let index = 0; index < value.components.length; index += 1) {
    const at = `${where}.components[${index}]`;
    const issue = componentRefusalOf(value.components[index], at);
    if (issue !== null) return issue;
    const id = (value.components[index] as DesignComponent).id;
    if (componentIds.has(id)) return refusal("invalid_system", `${at}.id`, { property: id });
    componentIds.add(id);
  }
  return null;
}

export const designTokensOf = (system: DesignSystem | undefined): DesignToken[] =>
  system === undefined || !Array.isArray(system.tokens) ? [] : system.tokens;

export const designComponentsOf = (system: DesignSystem | undefined): DesignComponent[] =>
  system === undefined || !Array.isArray(system.components) ? [] : system.components;

export const designLookupOf = (system: DesignSystem | undefined): DesignSystemLookup => {
  const tokens = new Map<string, TokenValue>();
  for (const token of designTokensOf(system)) tokens.set(token.id, { kind: token.kind, value: token.value });
  const components = new Map<string, readonly ComponentPreset[]>();
  for (const component of designComponentsOf(system)) components.set(component.id, component.entries);
  return {
    token: (id) => tokens.get(id),
    component: (id) => components.get(id),
  };
};

export const designTokenCssName = (token: Pick<DesignToken, "id" | "kind">): string => `--af-${token.kind}-${token.id}`;

const cssValueOf = (token: DesignToken): string | null => {
  if (!isDesignId(token.id) || tokenValueIssueOf(token.kind, token.value)) return null;
  return token.kind === "color" ? String(token.value) : `${token.value}px`;
};

export const designSystemCss = (system: DesignSystem | undefined): string => {
  const declarations = designTokensOf(system).flatMap((token) => {
    const value = cssValueOf(token);
    return value === null ? [] : [`${designTokenCssName(token)}:${value}`];
  });
  return declarations.length === 0 ? "" : `:root{${declarations.join(";")}}`;
};

export const componentUsageOf = (scene: {
  readonly system?: DesignSystem;
  readonly frames: readonly SceneAnyFrame[];
}): ComponentUsageReport => {
  const known = new Set(designComponentsOf(scene.system).map((component) => component.id));
  const components = designComponentsOf(scene.system).map((component) => ({
    id: component.id,
    name: component.name,
    entries: component.entries,
    usedBy: scene.frames.flatMap((frame) =>
      (frame.overrides?.componentIds ?? []).includes(component.id)
        ? [{ frameId: frame.id, frameName: frame.name }]
        : [],
    ),
  }));
  const dangling = scene.frames.flatMap((frame) =>
    (frame.overrides?.componentIds ?? []).flatMap((componentId: string) =>
      known.has(componentId) ? [] : [{ frameId: frame.id, frameName: frame.name, componentId }],
    ),
  );
  return { components, dangling };
};

export const danglingTokenRefsOf = (scene: Scene): DanglingTokenRef[] => {
  const known = new Set(designTokensOf(scene.system).map((token) => token.id));
  const refsOf = (style: SceneOverrideStyle | undefined): { token: string; styleKey: TokenStyleKey }[] => {
    if (style === undefined) return [];
    return TOKEN_STYLE_KEYS.flatMap((styleKey) => {
      const value = style[styleKey];
      return isStyleTokenRef(value) && !known.has(value.token.trim()) ? [{ token: value.token.trim(), styleKey }] : [];
    });
  };
  return [
    ...scene.frames.flatMap((frame) =>
      (frame.overrides?.entries ?? []).flatMap((entry) =>
        refsOf(entry.style).map((ref) => ({
          where: "frame" as const,
          frameId: frame.id,
          frameName: frame.name,
          key: entry.key,
          ...ref,
        })),
      ),
    ),
    ...designComponentsOf(scene.system).flatMap((component) =>
      component.entries.flatMap((entry) =>
        refsOf(entry.style).map((ref) => ({
          where: "component" as const,
          componentId: component.id,
          componentName: component.name,
          ...ref,
        })),
      ),
    ),
  ];
};

const withSystem = (scene: Scene, system: DesignSystem | null): Scene => {
  if (system === null || (system.tokens.length === 0 && system.components.length === 0)) {
    if (scene.system === undefined) return scene;
    const next: Scene = { ...scene };
    delete next.system;
    return next;
  }
  if (designSystemRefusal(system, "system") !== null) return scene;
  return { ...scene, system };
};

const systemOf = (scene: Scene): DesignSystem => ({
  tokens: [...designTokensOf(scene.system)],
  components: [...designComponentsOf(scene.system)],
});

export const setDesignSystem = (scene: Scene, system: DesignSystem | null): Scene => withSystem(scene, system);

const nextFreeId = (wanted: string, taken: readonly string[], fallback: string): string => {
  const base = isDesignId(wanted) ? wanted : fallback;
  if (!isDesignId(base)) return "";
  if (!taken.includes(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`;
    if (candidate.length <= DESIGN_MAX_ID_LENGTH && !taken.includes(candidate)) return candidate;
  }
  return "";
};

export const addDesignToken = (scene: Scene, token: DesignToken): Scene => {
  const system = systemOf(scene);
  if (system.tokens.length >= DESIGN_MAX_TOKENS) return scene;
  const id = nextFreeId(
    token.id,
    system.tokens.map((entry) => entry.id),
    "token",
  );
  if (id === "") return scene;
  return withSystem(scene, { ...system, tokens: [...system.tokens, { ...token, id }] });
};

export type DesignTokenPatch = { name?: string; value?: string | number };

export const updateDesignToken = (scene: Scene, id: string, patch: DesignTokenPatch): Scene => {
  const system = systemOf(scene);
  const token = system.tokens.find((entry) => entry.id === id);
  if (token === undefined) return scene;
  const next: DesignToken = {
    ...token,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.value === undefined ? {} : { value: patch.value }),
  };
  if (next.name === token.name && next.value === token.value) return scene;
  return withSystem(scene, {
    ...system,
    tokens: system.tokens.map((entry) => (entry.id === id ? next : entry)),
  });
};

export const TOKEN_STYLE_KEYS = ["color", "fontSize", "spacing"] as const;

const referencesToken = (value: unknown, id: string): boolean => isStyleTokenRef(value) && value.token.trim() === id;

const styleWithoutTokenRef = (style: SceneOverrideStyle, id: string): SceneOverrideStyle | null => {
  let changed = false;
  const next: SceneOverrideStyle = { ...style };
  if (referencesToken(style.color, id)) {
    delete next.color;
    changed = true;
  }
  if (referencesToken(style.fontSize, id)) {
    delete next.fontSize;
    changed = true;
  }
  if (referencesToken(style.spacing, id)) {
    delete next.spacing;
    changed = true;
  }
  return changed ? next : null;
};

const stripTokenRefFromFrame = (scene: Scene, frameId: string, id: string): Scene => {
  const frame = scene.frames.find((candidate) => candidate.id === frameId);
  if (frame === undefined || frame.overrides === undefined) return scene;
  const entries = frame.overrides.entries.map((entry) => {
    const style = entry.style === undefined ? null : styleWithoutTokenRef(entry.style, id);
    if (style === null) return entry;
    const next: SceneOverride = { ...entry };
    if (Object.keys(style).length === 0) delete next.style;
    else next.style = style;
    return next;
  });
  if (entries.every((entry, index) => entry === frame.overrides?.entries[index])) return scene;
  return setFrameOverrides(scene, frameId, { ...frame.overrides, entries });
};

export const removeDesignToken = (scene: Scene, id: string): Scene => {
  const system = systemOf(scene);
  if (!system.tokens.some((entry) => entry.id === id)) return scene;
  const components = system.components.map((component) => {
    const entries = component.entries.map((entry) => {
      const style = entry.style === undefined ? null : styleWithoutTokenRef(entry.style, id);
      if (style === null) return entry;
      const next: DesignComponentEntry = { selector: entry.selector, textHint: entry.textHint };
      if (entry.text !== undefined) next.text = entry.text;
      if (Object.keys(style).length > 0) next.style = style;
      return next;
    });
    return entries.some((entry, index) => entry !== component.entries[index]) ? { ...component, entries } : component;
  });
  const cleared = withSystem(scene, {
    ...system,
    tokens: system.tokens.filter((entry) => entry.id !== id),
    components,
  });
  return cleared.frames.reduce((next, frame) => stripTokenRefFromFrame(next, frame.id, id), cleared);
};

export const addDesignComponent = (scene: Scene, component: DesignComponent): Scene => {
  const system = systemOf(scene);
  if (system.components.length >= DESIGN_MAX_COMPONENTS) return scene;
  const id = nextFreeId(
    component.id,
    system.components.map((entry) => entry.id),
    "component",
  );
  if (id === "") return scene;
  return withSystem(scene, { ...system, components: [...system.components, { ...component, id }] });
};

export const updateDesignComponent = (
  scene: Scene,
  id: string,
  patch: { name?: string; entries?: readonly DesignComponentEntry[] },
): Scene => {
  const system = systemOf(scene);
  const component = system.components.find((entry) => entry.id === id);
  if (component === undefined) return scene;
  const next: DesignComponent = {
    ...component,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.entries === undefined ? {} : { entries: [...patch.entries] }),
  };
  if (next.name === component.name && JSON.stringify(next.entries) === JSON.stringify(component.entries)) return scene;
  return withSystem(scene, {
    ...system,
    components: system.components.map((entry) => (entry.id === id ? next : entry)),
  });
};

export const removeDesignComponent = (scene: Scene, id: string): Scene => {
  const system = systemOf(scene);
  if (!system.components.some((entry) => entry.id === id)) return scene;
  const cleared = withSystem(scene, {
    ...system,
    components: system.components.filter((entry) => entry.id !== id),
  });
  return cleared.frames.reduce((next, frame) => removeDesignComponentFromFrame(next, frame.id, id), cleared);
};

export const componentFromFrame = (scene: Scene, frameId: string, id: string, name: string): DesignComponent | null => {
  const frame = scene.frames.find((entry) => entry.id === frameId);
  if (frame === undefined || frame.overrides === undefined) return null;
  const entries = frame.overrides.entries.map((entry) => {
    const preset: DesignComponentEntry = { selector: entry.selector, textHint: entry.textHint };
    if (entry.text !== undefined) preset.text = entry.text;
    if (entry.style !== undefined) preset.style = entry.style;
    return preset;
  });
  if (entries.length === 0) return null;
  return { id, name, entries };
};

export const applyDesignComponent = (
  scene: Scene,
  frameId: string,
  componentId: string,
  htmlDigest?: SceneHtmlDigest,
): Scene => {
  if (!designComponentsOf(scene.system).some((component) => component.id === componentId)) return scene;
  const frame = scene.frames.find((entry) => entry.id === frameId);
  if (frame === undefined) return scene;
  const base = baseOverridesOf(frame, htmlDigest);
  if (base === null) return scene;
  if ((base.componentIds ?? []).includes(componentId)) return scene;
  if ((base.componentIds ?? []).length >= SCENE_MAX_FRAME_COMPONENTS) return scene;
  return setFrameOverrides(scene, frameId, { ...base, componentIds: [...(base.componentIds ?? []), componentId] });
};

export const removeDesignComponentFromFrame = (scene: Scene, frameId: string, componentId: string): Scene => {
  const frame = scene.frames.find((entry) => entry.id === frameId);
  if (frame === undefined || frame.overrides === undefined) return scene;
  const componentIds = frame.overrides.componentIds ?? [];
  if (!componentIds.includes(componentId)) return scene;
  const remaining: SceneArtboardOverrides = { ...frame.overrides };
  const next = componentIds.filter((id) => id !== componentId);
  if (next.length === 0) delete remaining.componentIds;
  else remaining.componentIds = next;
  if (remaining.entries.length === 0 && remaining.variant === undefined && remaining.componentIds === undefined)
    return setFrameOverrides(scene, frameId, null);
  return setFrameOverrides(scene, frameId, remaining);
};

export const localOverrideKeysOf = (frame: SceneFrame): string[] =>
  (frame.overrides?.entries ?? []).map((entry) => entry.key);
