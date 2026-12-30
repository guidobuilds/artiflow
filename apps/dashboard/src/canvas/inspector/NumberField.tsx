import { useId, useRef, useState, type KeyboardEvent } from "react";

import { Input, Textarea } from "@/components/ui/input.tsx";
import { cn } from "@/lib/utils.ts";

import { useFieldDismiss, useFieldDraft } from "./useFieldDraft.ts";
import { usePropertyRow } from "./PropertyRow.tsx";

const FIELD_CLASS = "h-auto min-h-10 py-2 font-mono text-[13px]";
const ERROR_CLASS = "mt-1 mb-0 text-[12px] leading-[1.4] text-danger-text";

export function NumberField({
  fieldKey,
  label,
  value,
  min,
  max,
  disabled = false,
  invalid = false,
  property,
  onCommit,
}: {
  readonly fieldKey: string;
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly property?: string;
  readonly onCommit: (value: number) => void;
}) {
  const row = usePropertyRow();
  const errorId = useId();
  const arrowPending = useRef(false);
  const [focused, setFocused] = useState(false);
  const field = useFieldDraft<number>({
    fieldKey,
    label,
    value,
    display: String(value),
    parse: (raw) => {
      const trimmed = raw.trim();
      if (trimmed === "") return { ok: false, message: `${label} must be a number.` };
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return { ok: false, message: `${label} must be a number.` };
      const clamped =
        min === undefined && max === undefined
          ? parsed
          : Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, parsed));
      return { ok: true, value: clamped };
    },
    onCommit,
  });
  useFieldDismiss(focused, field.reset);
  const describedBy =
    [row.describedBy, field.invalid ? errorId : undefined]
      .filter((entry): entry is string => entry !== undefined)
      .join(" ") || undefined;
  const step = (direction: 1 | -1, event: KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const base = field.parsed ?? (field.mixed ? (min ?? 0) : value);
    const delta = (event.shiftKey ? 10 : 1) * direction;
    const nextRaw = base + delta;
    const next =
      min === undefined && max === undefined
        ? nextRaw
        : Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, nextRaw));
    field.updateDraft(String(next));
    arrowPending.current = true;
  };
  return (
    <>
      <Input
        type="text"
        inputMode="decimal"
        aria-label={label}
        data-inspector-field=""
        data-inspector-property={property}
        aria-invalid={invalid || field.invalid || undefined}
        aria-describedby={describedBy}
        value={field.text}
        placeholder={field.mixed ? "Mixed" : undefined}
        disabled={disabled}
        spellCheck={false}
        className={FIELD_CLASS}
        onChange={(event) => field.updateDraft(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          if (!disabled) field.commit();
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "Enter") {
            event.preventDefault();
            field.commit();
            return;
          }
          if (event.key === "ArrowUp") {
            step(1, event);
            return;
          }
          if (event.key === "ArrowDown") {
            step(-1, event);
          }
        }}
        onKeyUp={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          if (!arrowPending.current) return;
          arrowPending.current = false;
          field.commit();
        }}
      />
      {field.error === null ? null : (
        <p id={errorId} className={ERROR_CLASS}>
          {field.error}
        </p>
      )}
    </>
  );
}

export function TextField({
  fieldKey,
  label,
  value,
  disabled = false,
  invalid = false,
  onCommit,
  className,
}: {
  readonly fieldKey: string;
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly onCommit: (value: string) => void;
  readonly className?: string;
}) {
  const row = usePropertyRow();
  const [focused, setFocused] = useState(false);
  const field = useFieldDraft<string>({
    fieldKey,
    label,
    value,
    display: value,
    parse: (raw) => ({ ok: true, value: raw }),
    onCommit,
  });
  useFieldDismiss(focused, field.reset);
  return (
    <Input
      type="text"
      aria-label={label}
      data-inspector-field=""
      aria-invalid={invalid || undefined}
      aria-describedby={row.describedBy}
      value={field.text}
      placeholder={field.mixed ? "Mixed" : undefined}
      disabled={disabled}
      spellCheck={false}
      className={cn(FIELD_CLASS, className)}
      onChange={(event) => field.updateDraft(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (!disabled) field.commit();
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === "Enter") {
          event.preventDefault();
          field.commit();
        }
      }}
    />
  );
}

export function ContentField({
  fieldKey,
  label,
  value,
  disabled = false,
  invalid = false,
  property,
  onCommit,
}: {
  readonly fieldKey: string;
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly property?: string;
  readonly onCommit: (value: string) => void;
}) {
  const row = usePropertyRow();
  const [focused, setFocused] = useState(false);
  const field = useFieldDraft<string>({
    fieldKey,
    label,
    value,
    display: value,
    parse: (raw) => ({ ok: true, value: raw }),
    onCommit,
  });
  useFieldDismiss(focused, field.reset);
  return (
    <Textarea
      aria-label={label}
      data-inspector-field=""
      data-inspector-property={property}
      aria-invalid={invalid || undefined}
      aria-describedby={row.describedBy}
      rows={3}
      value={field.text}
      disabled={disabled}
      spellCheck={false}
      className="min-h-[96px] py-2.5 font-sans text-[13px]"
      onChange={(event) => field.updateDraft(event.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (!disabled) field.commit();
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          field.commit();
        }
      }}
    />
  );
}
