import { useState, type CSSProperties, type PointerEvent } from "react";

import {
  INTERIOR_TEXT_DEFAULT_COLOR,
  INTERIOR_TEXT_TOOLBAR,
  interiorTextControlStateOf,
  interiorTextFormatOfControl,
  type InteriorTextControlId,
  type InteriorTextFormat,
  type InteriorTextState,
} from "@artiflow/domain/interior-text";

import { Button } from "@/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";

import { COLOR_SWATCHES } from "./inspector/ColorField.tsx";
import { interiorColorHexOf } from "./interior-appearance-markup.ts";
import type { InteriorTextEdit, InteriorTextToolbarGeometry } from "./interior-selection.ts";

const MARKS: readonly { id: InteriorTextControlId; icon: IconName }[] = [
  { id: "bold", icon: "bold" },
  { id: "italic", icon: "italic" },
  { id: "underline", icon: "underline" },
  { id: "strike", icon: "strike" },
];

const ALIGN: readonly { id: InteriorTextControlId; icon: IconName }[] = [
  { id: "align-left", icon: "align-left" },
  { id: "align-center", icon: "align-center" },
  { id: "align-right", icon: "align-right" },
  { id: "align-justify", icon: "align-justify" },
];

const LISTS: readonly { id: InteriorTextControlId; icon: IconName }[] = [
  { id: "bullets", icon: "list" },
  { id: "numbers", icon: "numbers" },
];

const labelOf = (id: InteriorTextControlId): string =>
  INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === id)?.label ?? id;

const hexOf = (value: string): string => interiorColorHexOf(value) ?? INTERIOR_TEXT_DEFAULT_COLOR;

const keepTextFocus = (event: PointerEvent) => event.preventDefault();

const inputClass =
  "h-8 min-w-0 flex-1 rounded-[7px] border border-line-strong bg-bg px-2 text-[12.5px] text-fg outline-none focus:border-fg-muted";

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
  const [error, setError] = useState<string | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const position = {
    left: geometry.left,
    top: geometry.top,
    "--canvas-interior-inverse": String(geometry.inverse),
  } as CSSProperties;
  if (state === null) {
    return (
      <Toolbar
        label="Text editing"
        floating
        className="canvas-element-bar"
        data-anchor={geometry.anchor}
        style={position}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span role="status" className="px-2 text-[12.5px] text-fg-muted">
          Opening the text…
        </span>
        <ToolbarButton label="Done" icon="check" shortcut="Esc" onClick={onStop} size="sm" />
      </Toolbar>
    );
  }
  const apply = (id: InteriorTextControlId, value: string): boolean => {
    const format = interiorTextFormatOfControl(id, value, state);
    if (format === null) {
      setError(
        id === "link"
          ? "That link is not allowed. Use https, mailto, tel or a local path."
          : "Use a hex colour, such as #1a1a1a.",
      );
      return false;
    }
    setError(null);
    onFormat(format);
    return true;
  };
  const style = INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === "style");
  const styleValue = interiorTextControlStateOf("style", state).value;
  const styleLabel = style?.options?.find((option) => option.value === styleValue)?.label ?? state.tag;
  const colour = hexOf(state.color);
  const linked = interiorTextControlStateOf("link", state).pressed;
  const align = ALIGN.find((entry) => interiorTextControlStateOf(entry.id, state).pressed) ?? ALIGN[0]!;
  const list = LISTS.find((entry) => interiorTextControlStateOf(entry.id, state).pressed);
  return (
    <Toolbar
      label="Text editing"
      floating
      className="canvas-element-bar"
      data-anchor={geometry.anchor}
      style={position}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <DropdownMenu
        label="Text style"
        trigger={
          <ToolbarButton
            label="Text style"
            showLabel={false}
            className="w-auto px-2"
            trailing={
              <>
                <span className="max-w-24 truncate text-fg">{styleLabel}</span>
                <Icon name="chev" className="size-3" />
              </>
            }
            size="sm"
          />
        }
      >
        <DropdownMenuRadioGroup value={styleValue}>
          {(style?.options ?? []).map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              onSelect={() => apply("style", option.value)}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenu>
      <ToolbarSeparator />
      {MARKS.map((mark) => (
        <ToolbarButton
          key={mark.id}
          label={labelOf(mark.id)}
          icon={mark.icon}
          pressed={interiorTextControlStateOf(mark.id, state).pressed}
          onPointerDown={keepTextFocus}
          onClick={() => apply(mark.id, "")}
          size="sm"
        />
      ))}
      <ToolbarSeparator />
      <Popover
        label="Text colour"
        open={colorOpen}
        onOpenChange={setColorOpen}
        className="w-[188px]"
        trigger={
          <ToolbarButton
            label="Text colour"
            trailing={
              <span
                aria-hidden="true"
                className="size-4 rounded-full border border-line-strong"
                style={{ background: colour }}
              />
            }
            size="sm"
          />
        }
      >
        <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Swatches">
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              aria-label={swatch}
              aria-pressed={swatch === colour}
              className={cn(
                "size-6 cursor-pointer rounded-[5px] border border-line-strong",
                swatch === colour && "outline-2 outline-offset-1 outline-fg",
              )}
              style={{ background: swatch }}
              onClick={() => {
                if (apply("color", swatch)) setColorOpen(false);
              }}
            />
          ))}
        </div>
        <input
          key={colour}
          type="text"
          aria-label="Colour hex"
          defaultValue={colour}
          maxLength={7}
          spellCheck={false}
          className={cn(inputClass, "mt-2.5 w-full font-mono uppercase")}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (apply("color", event.currentTarget.value)) setColorOpen(false);
          }}
        />
      </Popover>
      <Popover
        label="Link"
        open={linkOpen}
        onOpenChange={setLinkOpen}
        className="w-[280px]"
        trigger={<ToolbarButton label={linked ? "Edit link" : "Add link"} icon="link" pressed={linked} size="sm" />}
      >
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const field = event.currentTarget.elements.namedItem("href");
            if (field instanceof HTMLInputElement && apply("link", field.value)) setLinkOpen(false);
          }}
        >
          <input
            name="href"
            type="text"
            aria-label="Link URL"
            inputMode="url"
            maxLength={512}
            placeholder="https://…"
            defaultValue={state.href}
            autoFocus
            className={inputClass}
          />
          <Button size="sm" type="submit">
            Apply
          </Button>
        </form>
        {linked ? (
          <button
            type="button"
            className="mt-2 cursor-pointer text-[12px] text-danger-text hover:underline"
            onClick={() => {
              if (apply("link", "")) setLinkOpen(false);
            }}
          >
            Remove link
          </button>
        ) : null}
      </Popover>
      <ToolbarSeparator />
      <DropdownMenu
        label="Alignment"
        trigger={
          <ToolbarButton
            label="Alignment"
            icon={align.icon}
            trailing={<Icon name="chev" className="size-3" />}
            size="sm"
          />
        }
      >
        <DropdownMenuRadioGroup value={align.id}>
          {ALIGN.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} onSelect={() => apply(entry.id, "")}>
              {labelOf(entry.id)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenu>
      <DropdownMenu
        label="Lists"
        trigger={
          <ToolbarButton
            label="Lists"
            icon={list?.icon ?? "list"}
            pressed={list !== undefined}
            trailing={<Icon name="chev" className="size-3" />}
            size="sm"
          />
        }
      >
        <DropdownMenuRadioGroup value={list?.id ?? ""}>
          {LISTS.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} onSelect={() => apply(entry.id, "")}>
              {labelOf(entry.id)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenu>
      <ToolbarSeparator />
      <ToolbarButton label="Done" icon="check" shortcut="Esc" showLabel onClick={onStop} size="sm" />
      {(error ?? edit.notice) ? (
        <p
          role="alert"
          className="absolute top-full left-0 mt-1.5 rounded-[7px] bg-bg-raised px-2 py-1 text-[12px] text-danger-text shadow-floating"
        >
          {error ?? edit.notice}
        </p>
      ) : null}
    </Toolbar>
  );
}
