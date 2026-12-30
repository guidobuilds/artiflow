import { useState } from "react";

import {
  DESIGN_MAX_COMPONENTS,
  DESIGN_MAX_COMPONENT_ENTRIES,
  DESIGN_MAX_NAME,
  DESIGN_MAX_TOKENS,
  STARTER_DESIGN_SYSTEM,
  addDesignComponent,
  addDesignToken,
  componentFromFrame,
  danglingTokenRefsOf,
  designComponentsOf,
  designTokenCssName,
  designTokensOf,
  removeDesignToken,
  setDesignSystem,
  updateDesignToken,
  type DesignToken,
} from "@artiflow/domain/design-system";
import type { Scene, SceneFrame } from "@artiflow/domain/scene";
import { isResolvableLocator } from "@artiflow/domain/scene-overrides";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Select } from "@/components/ui/select.tsx";

import { ARTBOARD_LOCKED_REASON } from "./canvas-lock.ts";
import { frameIsLocked } from "./scene-api.ts";

import {
  KIND_LABEL,
  STARTER_SYSTEM_NOTE,
  slugOf,
  tokenValueError,
  tokenValueInput,
  ComponentBlock,
} from "./design-system-parts.tsx";

const KIND_OPTIONS = Object.entries(KIND_LABEL).map(([value, label]) => ({
  value: value as DesignToken["kind"],
  label,
}));

export function DesignSystemPanel({
  scene,
  frame,
  disabled,
  onChange,
}: {
  scene: Scene;
  frame: SceneFrame | null;
  disabled: boolean;
  onChange: (scene: Scene) => void;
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
  const overrideReason = frameIsLocked(frame) ? ARTBOARD_LOCKED_REASON : null;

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
    <div className="canvas-system">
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
              <div className="canvas-field">
                <span>Kind</span>
                <Select
                  label="Token kind"
                  disabled={disabled}
                  value={kind}
                  options={KIND_OPTIONS}
                  onChange={(next) => setKind(next)}
                />
              </div>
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
          {overrideReason === null ? null : (
            <p className="canvas-system-note" role="status">
              {overrideReason}
            </p>
          )}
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
                overrideDisabledReason={overrideReason}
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
    </div>
  );
}
