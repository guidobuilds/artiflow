import { useEffect, useState, type CSSProperties } from "react";

import {
  INTERIOR_TEXT_DEFAULT_COLOR,
  INTERIOR_TEXT_TOOLBAR,
  interiorTextControlStateOf,
  interiorTextFormatOfControl,
  type InteriorTextControl,
  type InteriorTextControlId,
  type InteriorTextFormat,
  type InteriorTextState,
} from "@artiflow/domain/interior-text";

import { Button } from "@/components/ui/button.tsx";
import { Icon } from "@/components/ui/icon.tsx";

import type { InteriorTextEdit, InteriorTextToolbarGeometry } from "./interior-selection.ts";

const GLYPHS: Partial<Record<InteriorTextControlId, string>> = {
  underline: "U",
  numbers: "1.",
  "align-left": "L",
  "align-center": "C",
  "align-right": "R",
  "align-justify": "J",
};

const ICONS: Partial<Record<InteriorTextControlId, "bold" | "italic" | "strike" | "list" | "link">> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  bullets: "list",
  link: "link",
};

const SECTIONS = [
  { group: "marks", label: "Text marks" },
  { group: "color", label: "Colour" },
  { group: "link", label: "Link" },
  { group: "list", label: "Lists" },
  { group: "align", label: "Alignment" },
] as const;

const hexOf = (value: string): string => {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short === null) return INTERIOR_TEXT_DEFAULT_COLOR;
  const [, red = "", green = "", blue = ""] = short;
  return `#${red}${red}${green}${green}${blue}${blue}`;
};

export function InteriorTextToolbar({
  edit,
  geometry,
  onFormat,
  onStop,
}: {
  edit: InteriorTextEdit;
  geometry: InteriorTextToolbarGeometry;
  onFormat: (format: InteriorTextFormat) => void;
  onStop: () => void;
}) {
  const state: InteriorTextState | null = edit.state;
  const [colour, setColour] = useState(state === null ? INTERIOR_TEXT_DEFAULT_COLOR : hexOf(state.color));
  const [href, setHref] = useState(state === null ? "" : state.href);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (state === null) return;
    setColour(hexOf(state.color));
    setHref(state.href);
  }, [state?.color, state?.href]);
  if (state === null) {
    return (
      <div
        role="toolbar"
        aria-label="Text editing"
        className="canvas-text-toolbar"
        data-anchor={geometry.anchor}
        style={
          {
            left: geometry.left,
            top: geometry.top,
            "--canvas-interior-inverse": String(geometry.inverse),
          } as CSSProperties
        }
        onPointerDown={(event) => event.stopPropagation()}
      >
        <p className="canvas-text-toolbar-hint" role="status">
          Opening the text of this element…
        </p>
      </div>
    );
  }
  const apply = (id: InteriorTextControlId, value: string) => {
    const format = interiorTextFormatOfControl(id, value, state);
    if (format === null) {
      setError(
        id === "link"
          ? "That link is not allowed. Use https, mailto, tel or a local path."
          : "Use a hex colour, such as #1a1a1a.",
      );
      return;
    }
    setError(null);
    onFormat(format);
  };
  const control = (id: InteriorTextControlId): InteriorTextControl => {
    const found = INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`no toolbar control ${id}`);
    return found;
  };
  const style = control("style");
  const styleState = interiorTextControlStateOf("style", state);
  return (
    <div
      role="toolbar"
      aria-label="Text editing"
      aria-describedby="canvas-text-toolbar-hint"
      className="canvas-text-toolbar"
      data-anchor={geometry.anchor}
      style={
        {
          left: geometry.left,
          top: geometry.top,
          "--canvas-interior-inverse": String(geometry.inverse),
        } as CSSProperties
      }
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="canvas-text-toolbar-group" role="group" aria-label="Style">
        <select
          aria-label="Style"
          className="canvas-text-toolbar-select"
          value={styleState.value === "" ? "p" : styleState.value}
          onChange={(event) => apply("style", event.target.value)}
        >
          {styleState.value === "" ? <option value="p">{`${state.tag} (as it is)`}</option> : null}
          {(style.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {SECTIONS.map((section) => (
        <div key={section.group} className="canvas-text-toolbar-group" role="group" aria-label={section.label}>
          {INTERIOR_TEXT_TOOLBAR.filter((entry) => entry.group === section.group).map((entry) => {
            const shown = interiorTextControlStateOf(entry.id, state);
            if (entry.kind === "color") {
              return (
                <span key={entry.id} className="canvas-text-toolbar-colour">
                  <input
                    type="color"
                    aria-label={entry.label}
                    className="canvas-text-toolbar-swatch"
                    value={colour}
                    onChange={(event) => {
                      setColour(event.target.value);
                      apply("color", event.target.value);
                    }}
                  />
                  <input
                    type="text"
                    aria-label="Colour hex"
                    className="canvas-text-toolbar-hex"
                    inputMode="text"
                    maxLength={7}
                    placeholder="#1a1a1a"
                    value={colour}
                    onChange={(event) => setColour(event.target.value)}
                    onBlur={() => apply("color", colour)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        apply("color", colour);
                      }
                    }}
                  />
                </span>
              );
            }
            if (entry.kind === "url") {
              return (
                <span key={entry.id} className="canvas-text-toolbar-link">
                  <input
                    type="text"
                    aria-label="Link URL"
                    className="canvas-text-toolbar-url"
                    inputMode="url"
                    maxLength={512}
                    placeholder="https://…"
                    value={href}
                    onChange={(event) => setHref(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      apply("link", href);
                    }}
                  />
                  <button
                    type="button"
                    className="canvas-interior-action"
                    aria-label="Apply link"
                    title="Apply link"
                    onClick={() => apply("link", href)}
                  >
                    <Icon name="check" className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    className="canvas-interior-action"
                    aria-label="Remove link"
                    title="Remove link"
                    aria-pressed={shown.pressed}
                    disabled={!shown.pressed}
                    onClick={() => apply("link", "")}
                  >
                    <Icon name="x" className="size-3.5" />
                  </button>
                </span>
              );
            }
            const icon = ICONS[entry.id];
            return (
              <button
                key={entry.id}
                type="button"
                className="canvas-interior-action canvas-text-toolbar-toggle"
                aria-label={entry.label}
                title={entry.label}
                aria-pressed={shown.pressed}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => apply(entry.id, shown.value)}
              >
                {icon === undefined ? (
                  <span aria-hidden="true" className="canvas-text-toolbar-glyph">
                    {GLYPHS[entry.id] ?? "?"}
                  </span>
                ) : (
                  <Icon name={icon} className="size-3.5" />
                )}
              </button>
            );
          })}
        </div>
      ))}
      <div className="canvas-text-toolbar-group">
        <Button size="sm" variant="secondary" onClick={onStop}>
          Done
        </Button>
      </div>
      <p
        id="canvas-text-toolbar-hint"
        className="canvas-text-toolbar-hint"
        role={edit.notice === null && error === null ? undefined : "alert"}
      >
        {error ?? edit.notice ?? "Escape finishes editing. Enter adds a line break inside the element."}
      </p>
    </div>
  );
}
