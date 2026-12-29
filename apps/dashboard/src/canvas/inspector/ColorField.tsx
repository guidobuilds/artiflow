import { useState } from "react";

import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils.ts";

import { usePropertyEdits } from "../property-edits.ts";
import { interiorColorHexOf, type InteriorAppearanceColorInput } from "../interior-appearance-markup.ts";

export const COLOR_SWATCHES = [
  "#ffffff",
  "#f4f4f5",
  "#a1a1aa",
  "#52525b",
  "#18181b",
  "#000000",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#3b82f6",
  "#8b5cf6",
] as const;

export function ColorField({ field, value, disabled, onChange }: InteriorAppearanceColorInput) {
  const [open, setOpen] = useState(false);
  const edits = usePropertyEdits();
  const held = `color:${field.name}`;
  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <span className="flex items-center gap-2">
      <Popover
        label={`${field.label} swatches`}
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            aria-label={field.label}
            disabled={disabled}
            className="size-7 shrink-0 cursor-pointer rounded-[6px] border border-line-strong shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)] disabled:cursor-default disabled:opacity-50"
            style={{ background: value }}
          />
        }
        className="w-[188px] max-[681px]:w-auto"
      >
        <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Swatches">
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              aria-label={swatch}
              aria-pressed={swatch === value}
              className={cn(
                "size-6 cursor-pointer rounded-[5px] border border-line-strong max-[681px]:size-11",
                swatch === value && "outline-2 outline-offset-1 outline-fg",
              )}
              style={{ background: swatch }}
              onClick={() => pick(swatch)}
            />
          ))}
        </div>
        <label className="mt-2.5 flex items-center justify-between gap-2 text-[12px] text-fg-muted">
          Custom
          <input
            type="color"
            aria-label={`${field.label} picker`}
            value={value}
            className="h-6 w-10 cursor-pointer max-[681px]:h-11 max-[681px]:w-11"
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      </Popover>
      <input
        key={value}
        type="text"
        aria-label={`${field.label} hex`}
        defaultValue={value}
        spellCheck={false}
        maxLength={7}
        disabled={disabled}
        className="h-7 min-w-0 flex-1 rounded-[6px] border border-line-strong bg-bg px-2 font-mono text-[12px] text-fg uppercase"
        onChange={(event) => {
          const hex = interiorColorHexOf(event.target.value);
          if (hex === null || hex === value) edits?.release(held);
          else edits?.hold(held, () => onChange(hex));
        }}
        onBlur={(event) => {
          edits?.release(held);
          const hex = interiorColorHexOf(event.target.value);
          if (hex !== null && hex !== value) onChange(hex);
          else event.target.value = value;
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </span>
  );
}
