import { useId, useState } from "react";

import { interiorColorOf, interiorColorText } from "@artiflow/domain/interior-values";

import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/utils.ts";

import { usePropertyRow } from "./PropertyRow.tsx";
import { useFieldDismiss, useFieldDraft } from "./useFieldDraft.ts";

const HEX = /^#[0-9a-f]{6}$/i;
const RGB = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/][^)]*)?\)$/i;

export const interiorColorHexOf = (raw: string): string | null => {
  const trimmed = raw.trim();
  const rgb = RGB.exec(trimmed);
  if (rgb !== null) {
    const [, ...channels] = rgb;
    return `#${channels.map((channel) => Math.min(255, Number(channel)).toString(16).padStart(2, "0")).join("")}`;
  }
  const value = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [, r = "", g = "", b = ""] = value;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return HEX.test(value) ? value.toLowerCase() : null;
};

export type ColorFieldProps = {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly property?: string;
  readonly onChange: (value: string) => void;
};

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

const FIELD_CLASS = "h-auto min-h-10 min-w-0 flex-1 px-2 py-2 font-mono text-[12px] uppercase";
const ERROR_CLASS = "mt-1 mb-0 text-[12px] leading-[1.4] text-danger-text";

const parseHex = (raw: string): string | null => {
  const trimmed = raw.trim();
  const nested = interiorColorOf(trimmed);
  if (nested !== null && nested.alpha === 100) return nested.hex;
  return interiorColorHexOf(trimmed);
};

export function ColorField({
  name,
  label,
  value,
  disabled = false,
  invalid = false,
  property,
  onChange,
}: ColorFieldProps) {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState<"hex" | "alpha" | null>(null);
  const row = usePropertyRow();
  const hexErrorId = useId();
  const alphaErrorId = useId();
  const color = interiorColorOf(value) ?? { hex: "#000000", alpha: 100 };
  const hexField = useFieldDraft<string>({
    fieldKey: `color:${name}:hex`,
    label: `${label} hex`,
    value: color.hex,
    display: color.hex,
    parse: (raw) => {
      const hex = parseHex(raw);
      return hex === null ? { ok: false, message: `${label} must be a hex color.` } : { ok: true, value: hex };
    },
    onCommit: (hex) => onChange(interiorColorText({ hex, alpha: color.alpha })),
  });
  const alphaField = useFieldDraft<number>({
    fieldKey: `color:${name}:alpha`,
    label: `${label} alpha`,
    value: color.alpha,
    display: `${color.alpha}%`,
    parse: (raw) => {
      const trimmed = raw.trim().replace(/%$/, "");
      if (trimmed === "") return { ok: false, message: `${label} alpha must be a percentage.` };
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return { ok: false, message: `${label} alpha must be a percentage.` };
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
          label={`${label} swatches`}
          open={open}
          onOpenChange={setOpen}
          className="w-[188px] max-[681px]:w-auto"
          trigger={
            <button
              type="button"
              aria-label={label}
              aria-invalid={invalid || undefined}
              aria-describedby={row.describedBy}
              data-inspector-property={property}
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
          aria-label={`${label} hex`}
          data-inspector-field=""
          data-inspector-property={property}
          aria-invalid={invalid || hexField.invalid || undefined}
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
          aria-label={`${label} alpha`}
          data-inspector-field=""
          data-inspector-property={property}
          aria-invalid={invalid || alphaField.invalid || undefined}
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
