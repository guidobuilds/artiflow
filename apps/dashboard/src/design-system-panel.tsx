import { useState } from "react";

import {
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_NAME,
  DESIGN_MAX_TOKENS,
  STARTER_DESIGN_SYSTEM,
  addDesignComponent,
  addDesignToken,
  applyDesignComponent,
  componentFromFrame,
  componentUsageOf,
  danglingTokenRefsOf,
  designComponentsOf,
  designTokenCssName,
  designTokensOf,
  removeDesignComponent,
  removeDesignComponentFromFrame,
  removeDesignToken,
  setDesignSystem,
  updateDesignComponent,
  updateDesignToken,
  type DesignComponent,
  type DesignComponentEntry,
  type DesignToken,
} from "@artiflow/domain/design-system";
import type { Scene, SceneFrame } from "@artiflow/domain/scene";
import {
  SCENE_OVERRIDE_FONT_SIZE_MAX,
  SCENE_OVERRIDE_FONT_SIZE_MIN,
  SCENE_OVERRIDE_SPACING_MAX,
  isResolvableLocator,
  isSceneOverrideColor,
  isSceneOverrideFontSize,
  isSceneOverrideSpacing,
  type SceneOverrideStyle,
  type StyleTokenRef,
} from "@artiflow/domain/scene-overrides";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

const KIND_LABEL: Record<DesignToken["kind"], string> = {
  color: "Colour",
  "font-size": "Type size",
  spacing: "Spacing",
};

const STARTER_SYSTEM_NOTE =
  "A Design is created empty, so this starter is offered the first time its system opens: one token of each kind, and no components.";

const slugOf = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const isTokenRef = (value: unknown): value is StyleTokenRef =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as StyleTokenRef).token === "string";

const hexOf = (value: unknown): string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#111111";

const tokenValueError = (kind: DesignToken["kind"], raw: string): string | null => {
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

const tokenValueInput = (token: DesignToken): string => String(token.value);

const entriesWithStyle = (
  entries: readonly DesignComponentEntry[],
  index: number,
  style: SceneOverrideStyle,
): DesignComponentEntry[] =>
  entries.map((entry, at) =>
    at === index ? { ...entry, style: Object.keys(style).length === 0 ? undefined : style } : entry,
  );

function PresetStyleFields({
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

function ComponentBlock({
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
  const canBind = frame !== null && frame.source !== undefined;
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

export function DesignSystemPanel({
  scene,
  frame,
  disabled,
  onChange,
  onClose,
}: {
  scene: Scene;
  frame: SceneFrame | null;
  disabled: boolean;
  onChange: (scene: Scene) => void;
  onClose: () => void;
}) {
  const tokens = designTokensOf(scene.system);
  const components = designComponentsOf(scene.system);
  const danglingTokens = danglingTokenRefsOf(scene);
  const [kind, setKind] = useState<DesignToken["kind"]>("color");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [componentName, setComponentName] = useState("");
  const [componentError, setComponentError] = useState<string | null>(null);
  const localEntries = frame?.overrides?.entries.length ?? 0;

  const addToken = () => {
    if (name.trim() === "") {
      setError("Give the token a name.");
      return;
    }
    const parsed = kind === "color" ? value.trim() : Number(value);
    const issue = tokenValueError(kind, value);
    if (issue !== null) {
      setError(issue);
      return;
    }
    setError(null);
    onChange(
      addDesignToken(scene, {
        id: slugOf(name),
        kind,
        name: name.trim(),
        value: parsed as string | number,
      }),
    );
    setName("");
    setValue("");
  };

  const saveComponent = () => {
    if (frame === null || componentName.trim() === "") {
      setComponentError("Give the component a name.");
      return;
    }
    const built = componentFromFrame(scene, frame.id, slugOf(componentName), componentName.trim());
    if (built === null) {
      setComponentError("This proposal has no element edits to save yet.");
      return;
    }
    if (!built.entries.every(isResolvableLocator)) {
      setComponentError("One of these elements cannot be located on the artboard.");
      return;
    }
    setComponentError(null);
    onChange(addDesignComponent(scene, built));
    setComponentName("");
  };

  return (
    <section role="dialog" aria-label="Design system" className="canvas-system">
      <div className="canvas-shortcuts-head">
        <h2 className="caps">Design system</h2>
        <button type="button" className="canvas-system-remove" aria-label="Close the design system" onClick={onClose}>
          <Icon name="x" className="size-3.5" />
        </button>
      </div>
      {scene.system === undefined ? (
        <div className="canvas-system-empty">
          <p>This design starts from nothing: no shared tokens and no components.</p>
          <Button size="sm" disabled={disabled} onClick={() => onChange(setDesignSystem(scene, STARTER_DESIGN_SYSTEM))}>
            Start from a starter system
          </Button>
          <p className="canvas-system-note">
            {STARTER_SYSTEM_NOTE} Starting from a system gives every proposal the same colour, type-size and spacing
            values; a design that stays empty renders exactly as before.
          </p>
        </div>
      ) : (
        <>
          <p className="canvas-system-note">
            These values live with the design, never inside a proposal&apos;s HTML. Changing one reaches every proposal
            that uses it.
          </p>
          {danglingTokens.length === 0 ? null : (
            <p className="canvas-system-note" role="status">
              {danglingTokens.length === 1
                ? "One stored style names a token this system no longer declares, so that value falls back to nothing."
                : `${danglingTokens.length} stored styles name tokens this system no longer declares, so those values fall back to nothing.`}
            </p>
          )}
          <h3 className="caps">Tokens</h3>
          <ul className="canvas-system-tokens">
            {tokens.map((token) => (
              <li className="canvas-system-token" key={token.id}>
                <code className="canvas-system-css">{designTokenCssName(token)}</code>
                <span className="canvas-system-kind">{KIND_LABEL[token.kind]}</span>
                <label className="canvas-field">
                  <span>Name</span>
                  <input
                    aria-label={`Name of token ${token.id}`}
                    defaultValue={token.name}
                    maxLength={DESIGN_MAX_NAME}
                    disabled={disabled}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (next === "" || next === token.name) return;
                      onChange(updateDesignToken(scene, token.id, { name: next }));
                    }}
                  />
                </label>
                <label className="canvas-field">
                  <span>Value</span>
                  <input
                    aria-label={`Value of token ${token.id}`}
                    defaultValue={tokenValueInput(token)}
                    inputMode={token.kind === "color" ? "text" : "numeric"}
                    disabled={disabled}
                    onBlur={(event) => {
                      const raw = event.target.value;
                      if (tokenValueError(token.kind, raw) !== null) return;
                      const parsed = token.kind === "color" ? raw.trim() : Number(raw);
                      if (parsed === token.value) return;
                      onChange(updateDesignToken(scene, token.id, { value: parsed as string | number }));
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="canvas-system-remove"
                  aria-label={`Remove token ${token.name}`}
                  disabled={disabled}
                  onClick={() => onChange(removeDesignToken(scene, token.id))}
                >
                  <Icon name="trash" className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
          {tokens.length >= DESIGN_MAX_TOKENS ? (
            <p className="canvas-field-error" role="alert">
              This design already holds the {DESIGN_MAX_TOKENS} tokens it can track.
            </p>
          ) : (
            <div className="canvas-system-add" role="group" aria-label="Add a token">
              <label className="canvas-field">
                <span>Kind</span>
                <select
                  aria-label="Token kind"
                  disabled={disabled}
                  value={kind}
                  onChange={(event) => setKind(event.target.value as DesignToken["kind"])}
                >
                  {Object.entries(KIND_LABEL).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="canvas-field">
                <span>Name</span>
                <input
                  aria-label="Token name"
                  value={name}
                  maxLength={DESIGN_MAX_NAME}
                  disabled={disabled}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="canvas-field">
                <span>Value</span>
                <input
                  aria-label="Token value"
                  aria-invalid={error !== null}
                  placeholder={kind === "color" ? "#ff6a2b" : "16"}
                  value={value}
                  disabled={disabled}
                  onChange={(event) => setValue(event.target.value)}
                />
              </label>
              <Button size="sm" disabled={disabled} onClick={addToken}>
                Add token
              </Button>
            </div>
          )}
          {error === null ? null : (
            <p className="canvas-field-error" role="alert">
              {error}
            </p>
          )}
          <h3 className="caps">Components</h3>
          {components.length === 0 ? (
            <p className="canvas-system-note">
              No components yet. Edit elements on a proposal, then save those edits as a component and apply it to the
              others.
            </p>
          ) : (
            components.map((component) => (
              <ComponentBlock
                key={component.id}
                component={component}
                scene={scene}
                frame={frame}
                tokens={tokens}
                disabled={disabled}
                onChange={onChange}
              />
            ))
          )}
          {frame === null ? null : (
            <div className="canvas-system-add" role="group" aria-label="Save a component">
              <label className="canvas-field">
                <span>Save this proposal&apos;s {localEntries} element edit(s) as</span>
                <input
                  aria-label="Component name"
                  placeholder="Primary button"
                  value={componentName}
                  maxLength={DESIGN_MAX_NAME}
                  disabled={disabled || localEntries === 0 || components.length >= DESIGN_MAX_COMPONENTS}
                  onChange={(event) => setComponentName(event.target.value)}
                />
              </label>
              <Button size="sm" disabled={disabled || localEntries === 0} onClick={saveComponent}>
                Save as component
              </Button>
              <p className="canvas-system-note">
                A component keeps at most {DESIGN_MAX_COMPONENT_ENTRIES} elements, the same locators this proposal
                edits.
              </p>
            </div>
          )}
          {componentError === null ? null : (
            <p className="canvas-field-error" role="alert">
              {componentError}
            </p>
          )}
          <button
            type="button"
            className="canvas-system-reset"
            disabled={disabled}
            onClick={() => onChange(setDesignSystem(scene, null))}
          >
            Remove the design system
          </button>
        </>
      )}
    </section>
  );
}
