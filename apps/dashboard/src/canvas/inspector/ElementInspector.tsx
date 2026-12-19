import type { ReactNode } from "react";

import type { InteriorAppearance } from "@artiflow/domain/interior-appearance";

import { MultiSelect, Select } from "@/components/ui/select.tsx";
import { Segmented, SegmentedItem } from "@/components/ui/segmented.tsx";
import { cn } from "@/lib/utils.ts";

import { InspectorPanel } from "./InspectorPanel.tsx";
import { ColorField } from "./ColorField.tsx";
import {
  interiorAppearancePanelMarkup,
  type InteriorAppearanceMultiSelectInput,
  type InteriorAppearanceSegmentedInput,
  type InteriorAppearanceSelectInput,
} from "../interior-appearance-markup.ts";

const BORDER_STYLE_DASH: Record<string, string | undefined> = {
  solid: undefined,
  dashed: "4 3",
  dotted: "1.5 3",
  double: undefined,
};

function BorderStyleLead({ style }: { style: string }) {
  if (style === "double") {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" className="size-4">
        <path d="M1.5 5.5h13M1.5 10.5h13" strokeWidth={1} />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" className="size-4">
      <path d="M1.5 8h13" strokeWidth={1.5} strokeDasharray={BORDER_STYLE_DASH[style]} />
    </svg>
  );
}

const renderAppearanceSelect = ({ field, value, disabled, onChange }: InteriorAppearanceSelectInput) => (
  <Select
    label={field.label}
    value={value}
    options={(field.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
      ...(field.name === "border.style" ? { lead: <BorderStyleLead style={option.value} /> } : {}),
    }))}
    disabled={disabled}
    onChange={onChange}
  />
);

const renderAppearanceMultiSelect = ({ field, values, disabled, onChange }: InteriorAppearanceMultiSelectInput) => (
  <MultiSelect
    label={field.label}
    values={values}
    options={(field.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
    allLabel={field.allLabel}
    emptyLabel={field.emptyLabel}
    minSelected={field.minSelected}
    disabled={disabled}
    onChange={(next) => onChange(next)}
  />
);

const renderAppearanceSegmented = ({ field, value, disabled, onChange }: InteriorAppearanceSegmentedInput) => (
  <Segmented label={field.label} aria-disabled={disabled || undefined} className="grid w-full grid-cols-2">
    {(field.options ?? []).map((option) => (
      <SegmentedItem
        key={option.value}
        pressed={value === option.value}
        disabled={disabled}
        className={cn("w-full justify-center @max-[681px]:h-11", disabled && "cursor-not-allowed opacity-50")}
        onClick={() => onChange(option.value)}
      >
        {option.label}
      </SegmentedItem>
    ))}
  </Segmented>
);

export function ElementInspector({
  node,
  disabled,
  interiorAppearance,
  onInteriorAppearance,
  onClose,
  children,
}: {
  node: { readonly id: string; readonly tag: string; readonly text?: string };
  disabled: boolean;
  interiorAppearance: InteriorAppearance | null;
  onInteriorAppearance: (next: InteriorAppearance) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const text = node.text?.trim() ?? "";
  return (
    <InspectorPanel
      label="Element inspector"
      title={`<${node.tag}>`}
      detail={text === "" ? undefined : text.slice(0, 48)}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        {interiorAppearance === null
          ? null
          : interiorAppearancePanelMarkup({
              appearance: interiorAppearance,
              node,
              focus: null,
              disabled,
              onChange: onInteriorAppearance,
              renderColor: (input) => <ColorField {...input} />,
              renderSelect: renderAppearanceSelect,
              renderMultiSelect: renderAppearanceMultiSelect,
              renderSegmented: renderAppearanceSegmented,
            })}
        {children}
      </div>
    </InspectorPanel>
  );
}
