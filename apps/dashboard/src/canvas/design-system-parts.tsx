import {
  applyDesignComponent,
  componentUsageOf,
  removeDesignComponent,
  removeDesignComponentFromFrame,
  updateDesignComponent,
  type DesignComponent,
  type DesignComponentEntry,
  type DesignToken,
} from "@artiflow/domain/design-system";
import { frameHtmlOf, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import {
  SCENE_OVERRIDE_FONT_SIZE_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MIN,
  SCENE_OVERRIDE_SPACING_MAX,
  isSceneOverrideColor,
  isSceneOverrideFontSize,
  isSceneOverrideSpacing,
  type SceneOverrideStyle,
  type StyleTokenRef,
} from "@artiflow/domain/scene-overrides";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

export const KIND_LABEL: Record<DesignToken["kind"], string> = {
  color: "Colour",
  "font-size": "Type size",
  spacing: "Spacing",
};

export const STARTER_SYSTEM_NOTE =
  "A Design is created empty, so this starter is offered the first time its system opens: one token of each kind, and no components.";

export const slugOf = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

export const isTokenRef = (value: unknown): value is StyleTokenRef =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as StyleTokenRef).token === "string";

export const hexOf = (value: unknown): string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#111111";

export const tokenValueError = (kind: DesignToken["kind"], raw: string): string | null => {
  if (kind === "color")
    return isSceneOverrideColor(raw.trim()) ? null : "Use a colour the artboard accepts: hex, rgb or hsl.";
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) return "Use a number.";
  if (kind === "font-size")
    return isSceneOverrideFontSize(parsed)
      ? null
      : `Type size must be between ${SCENE_OVERRIDE_FONT_SIZE_MIN} and ${SCENE_OVERRIDE_FONT_SIZE_MAX}.`;
  return isSceneOverrideSpacing(parsed) ? null : `Spacing must be between 0 and ${SCENE_OVERRIDE_SPACING_MAX}.`;
};

export const tokenValueInput = (token: DesignToken): string => String(token.value);

export const entriesWithStyle = (
  entries: readonly DesignComponentEntry[],
  index: number,
  style: SceneOverrideStyle,
): DesignComponentEntry[] =>
  entries.map((entry, at) =>
    at === index ? { ...entry, style: Object.keys(style).length === 0 ? undefined : style } : entry,
  );

export function PresetStyleFields({
  style,
  tokens,
  disabled,
  onChange,
}: {
  style: SceneOverrideStyle;
  tokens: readonly DesignToken[];
  disabled: boolean;
  onChange: (style: SceneOverrideStyle) => void;
}) {
  const colorTokens = tokens.filter((token) => token.kind === "color");
  const sizeTokens = tokens.filter((token) => token.kind === "font-size");
  const spacingTokens = tokens.filter((token) => token.kind === "spacing");
  const colorRef = isTokenRef(style.color) ? style.color.token : "";
  const sizeRef = isTokenRef(style.fontSize) ? style.fontSize.token : "";
  const spacingRef = isTokenRef(style.spacing) ? style.spacing.token : "";
  return (
    <div className="canvas-system-style">
      <label className="canvas-field">
        <span>Colour</span>
        <input
          type="color"
          aria-label="Preset colour"
          disabled={disabled || colorRef !== ""}
          value={hexOf(style.color)}
          onChange={(event) => {
            if (!isSceneOverrideColor(event.target.value)) return;
            onChange({ ...style, color: event.target.value });
          }}
        />
      </label>
      {colorTokens.length === 0 ? null : (
        <label className="canvas-field">
          <span>Colour token</span>
          <select
            aria-label="Preset colour token"
            disabled={disabled}
            value={colorRef}
            onChange={(event) =>
              onChange({
                ...style,
                color: event.target.value === "" ? hexOf(style.color) : { token: event.target.value },
              })
            }
          >
            <option value="">No token</option>
            {colorTokens.map((token) => (
              <option key={token.id} value={token.id}>
                {token.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="canvas-field">
        <span>Size</span>
        <input
          type="number"
          aria-label="Preset size"
          min={SCENE_OVERRIDE_FONT_SIZE_MIN}
          max={SCENE_OVERRIDE_FONT_SIZE_MAX}
          disabled={disabled || sizeRef !== ""}
          value={typeof style.fontSize === "number" ? style.fontSize : 16}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (!isSceneOverrideFontSize(next)) return;
            onChange({ ...style, fontSize: next });
          }}
        />
      </label>
      {sizeTokens.length === 0 ? null : (
        <label className="canvas-field">
          <span>Size token</span>
          <select
            aria-label="Preset size token"
            disabled={disabled}
            value={sizeRef}
            onChange={(event) =>
              onChange({
                ...style,
                fontSize:
                  event.target.value === ""
                    ? typeof style.fontSize === "number"
                      ? style.fontSize
                      : 16
                    : { token: event.target.value },
              })
            }
          >
            <option value="">No token</option>
            {sizeTokens.map((token) => (
              <option key={token.id} value={token.id}>
                {token.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="canvas-field">
        <span>Spacing</span>
        <input
          type="number"
          aria-label="Preset spacing"
          min={0}
          max={SCENE_OVERRIDE_SPACING_MAX}
          disabled={disabled || spacingRef !== ""}
          value={typeof style.spacing === "number" ? style.spacing : 0}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (!isSceneOverrideSpacing(next)) return;
            onChange({ ...style, spacing: next });
          }}
        />
      </label>
      {spacingTokens.length === 0 ? null : (
        <label className="canvas-field">
          <span>Spacing token</span>
          <select
            aria-label="Preset spacing token"
            disabled={disabled}
            value={spacingRef}
            onChange={(event) =>
              onChange({
                ...style,
                spacing:
                  event.target.value === ""
                    ? typeof style.spacing === "number"
                      ? style.spacing
                      : 0
                    : { token: event.target.value },
              })
            }
          >
            <option value="">No token</option>
            {spacingTokens.map((token) => (
              <option key={token.id} value={token.id}>
                {token.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export function ComponentBlock({
  component,
  scene,
  frame,
  tokens,
  disabled,
  onChange,
}: {
  component: DesignComponent;
  scene: Scene;
  frame: SceneFrame | null;
  tokens: readonly DesignToken[];
  disabled: boolean;
  onChange: (scene: Scene) => void;
}) {
  const usedBy = componentUsageOf(scene).components.find((entry) => entry.id === component.id)?.usedBy ?? [];
  const bound = frame?.overrides?.componentIds?.includes(component.id) ?? false;
  const canBind = frame !== null && frameHtmlOf(frame) !== null;
  return (
    <article className="canvas-system-component" aria-label={`Component ${component.name}`}>
      <header className="canvas-system-component-head">
        <h3>{component.name}</h3>
        <button
          type="button"
          className="canvas-system-remove"
          aria-label={`Delete component ${component.name}`}
          disabled={disabled}
          onClick={() => onChange(removeDesignComponent(scene, component.id))}
        >
          <Icon name="trash" className="size-3.5" />
        </button>
      </header>
      <p className="canvas-system-usage" role="status">
        {usedBy.length === 0 ? "Not used by any proposal yet." : `Used in ${usedBy.length} proposal(s).`}
      </p>
      <details className="canvas-system-where">
        <summary>Where it is used</summary>
        {usedBy.length === 0 ? (
          <p>Applying it to a proposal lists that proposal here.</p>
        ) : (
          <ul>
            {usedBy.map((entry) => (
              <li key={entry.frameId}>{entry.frameName}</li>
            ))}
          </ul>
        )}
      </details>
      <div className="canvas-system-actions">
        <Button
          size="sm"
          disabled={disabled || !canBind}
          onClick={() => {
            if (frame === null) return;
            onChange(
              bound
                ? removeDesignComponentFromFrame(scene, frame.id, component.id)
                : applyDesignComponent(scene, frame.id, component.id),
            );
          }}
        >
          {bound ? "Unbind from this proposal" : "Apply to this proposal"}
        </Button>
      </div>
      {component.entries.length === 0 ? (
        <p className="canvas-system-note">This component has no elements yet.</p>
      ) : (
        component.entries.map((entry, index) => (
          <div className="canvas-system-entry" key={`${entry.selector}:${entry.textHint}:${index}`}>
            <code>{entry.selector === "" ? `text “${entry.textHint}”` : entry.selector}</code>
            <PresetStyleFields
              style={entry.style ?? {}}
              tokens={tokens}
              disabled={disabled}
              onChange={(style) =>
                onChange(
                  updateDesignComponent(scene, component.id, {
                    entries: entriesWithStyle(component.entries, index, style),
                  }),
                )
              }
            />
          </div>
        ))
      )}
      <p className="canvas-system-note">
        A proposal with its own edit for one of these elements keeps that edit; every other proposal follows the
        component, and the source HTML never changes.
      </p>
    </article>
  );
}
