import { useId, useState } from "react";

import { interiorColorOf, interiorColorText } from "@artiflow/domain/interior-values";

import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils.ts";

import { interiorColorHexOf, type InteriorAppearanceColorInput } from "../interior-appearance-markup.ts";
import { usePropertyRow } from "./PropertyRow.tsx";
import { useFieldDismiss, useFieldDraft } from "./useFieldDraft.ts";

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

const FIELD_CLASS = "h-auto min-h-10 min-w-0 flex-1 py-2 font-mono text-[12px] uppercase";
const ERROR_CLASS = "mt-1 mb-0 text-[12px] leading-[1.4] text-danger-text";

const parseHex = (raw: string): string | null => {
  const trimmed = raw.trim();
  const nested = interiorColorOf(trimmed);
  if (nested !== null && nested.alpha === 100) return nested.hex;
  return interiorColorHexOf(trimmed);
};

export function ColorField({ field, value, disabled, onChange }: InteriorAppearanceColorInput) {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState<"hex" | "alpha" | null>(null);
  const row = usePropertyRow();
  const hexErrorId = useId();
  const alphaErrorId = useId();
  const color = interiorColorOf(value) ?? { hex: "#000000", alpha: 100 };
  const hexField = useFieldDraft<string>({
    fieldKey: `color:${field.name}:hex`,
    label: `${field.label} hex`,
    value: color.hex,
    display: color.hex,
    parse: (raw) => {
      const hex = parseHex(raw);
      return hex === null ? { ok: false, message: `${field.label} must be a hex color.` } : { ok: true, value: hex };
    },
    onCommit: (hex) => onChange(interiorColorText({ hex, alpha: color.alpha })),
  });
  const alphaField = useFieldDraft<number>({
    fieldKey: `color:${field.name}:alpha`,
    label: `${field.label} alpha`,
    value: color.alpha,
    display: `${color.alpha}%`,
    parse: (raw) => {
      const trimmed = raw.trim().replace(/%$/, "");
      if (trimmed === "") return { ok: false, message: `${field.label} alpha must be a percentage.` };
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return { ok: false, message: `${field.label} alpha must be a percentage.` };
      return { ok: true, value: Math.round(Math.min(100, Math.max(0, parsed))) };
    },
    onCommit: (alpha) => onChange(interiorColorText({ hex: color.hex, alpha })),
  });
  useFieldDismiss(focused !== null, () => {
    if (focused === "hex") hexField.reset();
    if (focused === "alpha") alphaField.reset();
  });
  const hexDescribedBy =
    [row.describedBy, hexField.invalid ? hexErrorId : undefined]
      .filter((entry): entry is string => entry !== undefined)
      .join(" ") || undefined;
  const alphaDescribedBy =
    [row.describedBy, alphaField.invalid ? alphaErrorId : undefined]
      .filter((entry): entry is string => entry !== undefined)
      .join(" ") || undefined;
  const pick = (hex: string) => {
    onChange(interiorColorText({ hex, alpha: color.alpha }));
    setOpen(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <Popover
          label={`${field.label} swatches`}
          open={open}
          onOpenChange={setOpen}
          className="w-[188px] max-[681px]:w-auto"
          trigger={
            <button
              type="button"
              aria-label={field.label}
              disabled={disabled}
              className="size-9 shrink-0 cursor-pointer rounded-[6px] border border-line-strong shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)] disabled:cursor-default disabled:opacity-50"
              style={{ background: interiorColorText(color) }}
            />
          }
        >
          <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Swatches">
            {COLOR_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                aria-label={swatch}
                aria-pressed={swatch === color.hex}
                className={cn(
                  "size-6 cursor-pointer rounded-[5px] border border-line-strong max-[681px]:size-11",
                  swatch === color.hex && "outline-2 outline-offset-1 outline-fg",
                )}
                style={{ background: swatch }}
                onClick={() => pick(swatch)}
              />
            ))}
          </div>
        </Popover>
        <Input
          type="text"
          aria-label={`${field.label} hex`}
          data-inspector-field=""
          aria-invalid={hexField.invalid || undefined}
          aria-describedby={hexDescribedBy}
          value={hexField.text}
          placeholder={hexField.mixed ? "Mixed" : undefined}
          disabled={disabled}
          spellCheck={false}
          maxLength={9}
          className={FIELD_CLASS}
          onChange={(event) => hexField.updateDraft(event.target.value)}
          onFocus={() => setFocused("hex")}
          onBlur={() => {
            setFocused(null);
            if (!disabled) hexField.commit();
          }}
          onKeyDown={(event) => {
            if (disabled) return;
            if (event.key === "Enter") {
              event.preventDefault();
              hexField.commit();
            }
          }}
        />
      </div>
      {hexField.error === null ? null : (
        <p id={hexErrorId} className={ERROR_CLASS}>
          {hexField.error}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <span className="w-10 shrink-0 text-[12px] text-fg-muted">Alpha</span>
        <Input
          type="text"
          inputMode="decimal"
          aria-label={`${field.label} alpha`}
          data-inspector-field=""
          aria-invalid={alphaField.invalid || undefined}
          aria-describedby={alphaDescribedBy}
          value={alphaField.text}
          placeholder={alphaField.mixed ? "Mixed" : undefined}
          disabled={disabled}
          spellCheck={false}
          className={cn(FIELD_CLASS, "font-mono text-[13px]")}
          onChange={(event) => alphaField.updateDraft(event.target.value)}
          onFocus={() => setFocused("alpha")}
          onBlur={() => {
            setFocused(null);
            if (!disabled) alphaField.commit();
          }}
          onKeyDown={(event) => {
            if (disabled) return;
            if (event.key === "Enter") {
              event.preventDefault();
              alphaField.commit();
            }
          }}
        />
      </div>
      {alphaField.error === null ? null : (
        <p id={alphaErrorId} className={ERROR_CLASS}>
          {alphaField.error}
        </p>
      )}
    </div>
  );
}
