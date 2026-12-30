import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  INTERIOR_TEXT_LIMIT,
  interiorAncestorsOf,
  type InteriorHitTest,
  type InteriorNode,
  type InteriorSnapshot,
} from "@artiflow/domain/interior-protocol";
import {
  interiorBorderOf,
  interiorColorOf,
  interiorColorText,
  interiorFillOf,
  interiorLayoutOf,
  interiorOpacityOf,
  interiorPaddingOf,
  interiorRadiusOf,
  interiorShadowOf,
  interiorSizeOriginOf,
  interiorTextStyleOf,
  type InteriorBorderSide,
  type InteriorBorderValue,
  type InteriorColor,
  type InteriorPaddingSide,
  type InteriorRadiusValue,
  type InteriorShadowValue,
  type InteriorValue,
  type InteriorValueSource,
  type InteriorValueOrigin,
} from "@artiflow/domain/interior-values";
import type { InteriorPatchOp } from "@artiflow/domain/interior-edit";
import type { Scene } from "@artiflow/domain/scene";

import { Button } from "@/components/ui/button.tsx";
import { Segmented, SegmentedItem } from "@/components/ui/segmented.tsx";
import { MultiSelect, Select, type MultiSelectProps, type SelectProps } from "@/components/ui/select.tsx";
import { cn } from "@/lib/utils.ts";

import {
  ARTBOARD_EXPORT_PENDING,
  ARTBOARD_EXPORT_SCALES,
  type ArtboardExportRequest,
  type ArtboardExportScale,
} from "../artboard-export.ts";
import type { CanvasAccess } from "../canvas-access.ts";
import type { InteriorHistoryQueue } from "../interior-edit-history.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorWriteRefusalTextOf } from "../interior-write.ts";
import { interiorLayerLabelOf } from "../interior-layer-name.ts";
import { elementTargetNameOf } from "./selection-name.ts";
import type { InspectorLayoutCode, InspectorSectionId, InspectorState, LocatedHtmlNode } from "./inspector-layout.ts";
import { InspectorSection } from "./InspectorSection.tsx";
import { ColorField } from "./ColorField.tsx";
import { ContentField, NumberField } from "./NumberField.tsx";
import { PropertyGrid, PropertyRow, ReadOnlyValue, usePropertyRow } from "./PropertyRow.tsx";
import {
  HTML_DEFAULT_BORDER,
  HTML_DEFAULT_FILL,
  HTML_DEFAULT_RADIUS,
  HTML_DEFAULT_SHADOW,
  HTML_DEFAULT_TEXT_COLOR,
  HTML_DEFAULT_TEXT_SIZE,
  htmlBorderOps,
  htmlBorderTextOf,
  htmlFillOps,
  htmlLayoutOps,
  htmlOpacityOps,
  htmlOpacityTextOf,
  htmlPaddingOps,
  htmlPxTextOf,
  htmlRadiusOps,
  htmlRadiusTextOf,
  htmlResetOps,
  htmlShadowOps,
  htmlShadowTextOf,
  htmlSizeOps,
  htmlTextStyleOps,
  htmlValueSourceOf,
} from "./html-inspector-edits.ts";

export type HtmlInspectorEditMeta = {
  readonly property: string;
  readonly label: string;
  readonly savedText: string;
  readonly savedInline?: string;
  readonly attempted?: unknown;
};

export type HtmlInspectorInterior = Partial<InteriorSession> & {
  readonly requestInteriorPatch?: InteriorSession["requestInteriorPatch"];
  readonly beginTextEdit?: InteriorSession["beginTextEdit"];
  readonly historyQueue?: InteriorHistoryQueue;
};

export type HtmlInspectorProps = {
  readonly node: InteriorNode;
  readonly located: LocatedHtmlNode;
  readonly snapshot: InteriorSnapshot | null;
  readonly layout: InspectorLayoutCode;
  readonly state: InspectorState;
  readonly sections: readonly InspectorSectionId[];
  readonly scene: Scene;
  readonly access: CanvasAccess;
  readonly oldVersion: boolean;
  readonly locked: boolean;
  readonly elementFrameId?: string | null;
  readonly frameName?: string | null;
  readonly artboardName?: string | null;
  readonly pageName?: string;
  readonly interior?: HtmlInspectorInterior | null;
  readonly runInteriorExport?: (request: ArtboardExportRequest) => void | Promise<void>;
  readonly onSelectGraphic?: (nodeId: string) => void;
};

const SECTION_TITLES = {
  content: "Content",
  typography: "Typography",
  size: "Size",
  layout: "Layout",
  padding: "Padding",
  appearance: "Appearance",
  export: "Export",
  technical: "Technical details",
  explanation: "Explanation",
} as const;

const BORDER_SIDES: readonly InteriorBorderSide[] = ["top", "right", "bottom", "left"];
const BORDER_SIDE_LABELS: Record<InteriorBorderSide, string> = {
  top: "Top",
  right: "Right",
  bottom: "Bottom",
  left: "Left",
};
const DIRECTION_OPTIONS = ["row", "column", "row-reverse", "column-reverse"] as const;
const ALIGN_OPTIONS = ["flex-start", "center", "flex-end", "stretch", "baseline", "start", "end", "normal"] as const;
const JUSTIFY_OPTIONS = [
  "flex-start",
  "center",
  "flex-end",
  "space-between",
  "space-around",
  "space-evenly",
  "start",
  "end",
  "normal",
] as const;
const BORDER_STYLE_OPTIONS = ["solid", "dashed", "dotted", "double"] as const;
const TEXT_ALIGN_OPTIONS = ["left", "center", "right", "justify"] as const;
const WEIGHT_OPTIONS = ["100", "200", "300", "400", "500", "600", "700", "800", "900"] as const;

type Target = { readonly frameId: string; readonly nodeId: string; readonly name: string };

type EditContext = {
  readonly node: InteriorNode;
  readonly source: InteriorValueSource;
  readonly readOnly: boolean;
  readonly disabled: boolean;
  readonly target: Target;
  readonly interior: HtmlInspectorInterior | null;
  readonly attempted: Readonly<Record<string, unknown>>;
  readonly setAttempted: (property: string, value: unknown | undefined) => void;
  readonly refusal: InteriorSession["interiorWriteRefusal"] | null;
  readonly refusalFor: (property: string) => boolean;
  readonly inlineRefusalFor: (property: string) => boolean;
  readonly refusalIdOf: (property: string) => string;
  readonly retryRefusal: (property: string) => void;
  readonly useSavedRefusal: (property: string) => void;
  readonly commit: (
    property: string,
    label: string,
    savedText: string,
    attempted: unknown | undefined,
    ops: readonly InteriorPatchOp[],
  ) => void;
};

const originLabel = (origin: InteriorValueOrigin): boolean => origin !== "override";

const fieldOf = (scope: HTMLElement, property: string): HTMLElement | null => {
  const holders = Array.from(scope.querySelectorAll<HTMLElement>("[data-inspector-property]")).filter(
    (entry) => entry.getAttribute("data-inspector-property") === property,
  );
  const holder = holders.find((entry) => entry.matches("input, textarea, select, [role='combobox']")) ?? holders[0];
  if (holder === undefined) return null;
  const selector = "input, textarea, select, [role='combobox'], button";
  return holder.matches(selector) ? holder : holder.querySelector<HTMLElement>(selector);
};

const panelScrollerOf = (element: HTMLElement): HTMLElement | null => {
  const panel = element.closest("[data-artifact-floating-panel]");
  if (!(panel instanceof HTMLElement)) return null;
  return (
    Array.from(panel.children).find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.contains(element),
    ) ?? null
  );
};

const revealNoticeInPanel = (root: HTMLElement, property: string, messageId: string): void => {
  const status = Array.from(root.querySelectorAll<HTMLElement>('p[role="status"]')).find(
    (entry) => entry.id === messageId,
  );
  const notice = status?.parentElement ?? null;
  const field = fieldOf(root, property);
  const scroller = panelScrollerOf(root);
  if (notice === null || field === null || scroller === null) return;
  const view = scroller.getBoundingClientRect();
  const fieldRect = field.getBoundingClientRect();
  const noticeRect = notice.getBoundingClientRect();
  const top = Math.min(fieldRect.top, noticeRect.top);
  const bottom = Math.max(fieldRect.bottom, noticeRect.bottom);
  const down = bottom > view.bottom ? bottom - view.bottom : 0;
  const up = top < view.top ? top - view.top : 0;
  const delta = down > 0 ? down : up;
  if (delta === 0) return;
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const target = scroller.scrollTop + delta;
  const targetTop = delta > 0 ? Math.ceil(target) : Math.floor(target);
  scroller.scrollTo({ top: targetTop, behavior: reduced ? "instant" : "smooth" });
};

export function RefusalNotice({
  messageId,
  message,
  onTryAgain,
  onUseSaved,
  className,
}: {
  readonly messageId: string;
  readonly message: string;
  readonly onTryAgain: () => void;
  readonly onUseSaved: () => void;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 rounded-[8px] bg-surface px-3 py-2.5", className)}>
      <p id={messageId} role="status" className="m-0 text-[13px] leading-[1.45] break-words text-fg">
        {message}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
          onClick={onTryAgain}
        >
          Try again
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
          onClick={onUseSaved}
        >
          Use saved value
        </Button>
      </div>
    </div>
  );
}

const inlineRefusalNotice = (ctx: EditContext, property: string, className?: string): ReactNode => {
  if (!ctx.inlineRefusalFor(property)) return null;
  const refusal = ctx.refusal;
  if (refusal === null) return null;
  return (
    <RefusalNotice
      messageId={ctx.refusalIdOf(property)}
      message={interiorWriteRefusalTextOf(refusal.label, refusal.savedText, refusal.reason)}
      onTryAgain={() => ctx.retryRefusal(property)}
      onUseSaved={() => ctx.useSavedRefusal(property)}
      className={className}
    />
  );
};

const inlineDescribedBy = (ctx: EditContext, property: string): string | undefined =>
  ctx.inlineRefusalFor(property) ? ctx.refusalIdOf(property) : undefined;

function PropertyField({ property, children }: { readonly property: string; readonly children: ReactNode }) {
  return (
    <div className="contents" data-inspector-property={property}>
      {children}
    </div>
  );
}

function RowSelect<V extends string>(props: SelectProps<V>) {
  const row = usePropertyRow();
  return (
    <Select
      {...props}
      describedBy={
        [row.describedBy, props.describedBy].filter((entry): entry is string => entry !== undefined).join(" ") ||
        undefined
      }
    />
  );
}

function RowMultiSelect<V extends string>(props: MultiSelectProps<V>) {
  const row = usePropertyRow();
  return (
    <MultiSelect
      {...props}
      describedBy={
        [row.describedBy, props.describedBy].filter((entry): entry is string => entry !== undefined).join(" ") ||
        undefined
      }
    />
  );
}

function AddButton({
  label,
  disabled,
  onAdd,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onAdd: () => void;
}) {
  return (
    <Button variant="secondary" size="sm" aria-label={`Add ${label.toLowerCase()}`} disabled={disabled} onClick={onAdd}>
      Add
    </Button>
  );
}

function NoneRow({
  ctx,
  label,
  onAdd,
  disabled,
  wide = false,
}: {
  readonly ctx: EditContext;
  readonly label: string;
  readonly onAdd: () => void;
  readonly disabled?: boolean;
  readonly wide?: boolean;
}) {
  if (ctx.readOnly) {
    return (
      <PropertyRow label={label} readOnly wide={wide}>
        <ReadOnlyValue value="None" />
      </PropertyRow>
    );
  }
  return (
    <PropertyRow label={label} wide={wide}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ReadOnlyValue value="None" />
        <AddButton label={label} disabled={ctx.disabled || disabled === true} onAdd={onAdd} />
      </div>
    </PropertyRow>
  );
}

function UnsupportedRow({
  label,
  value,
  wide = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly wide?: boolean;
}) {
  return (
    <PropertyRow label={label} readOnly wide={wide}>
      <ReadOnlyValue value={value} />
    </PropertyRow>
  );
}

type Presence = "reset" | "remove";

function NumericRow({
  ctx,
  property,
  label,
  value,
  resetProperty,
  format,
  min,
  max,
  change,
  noneDefault,
  presence = "reset",
  readOnlyValue,
}: {
  readonly ctx: EditContext;
  readonly property: string;
  readonly label: string;
  readonly value: InteriorValue<number> | null;
  readonly resetProperty: Parameters<typeof htmlResetOps>[1];
  readonly format: (value: number) => string;
  readonly min?: number;
  readonly max?: number;
  readonly change: (value: number) => readonly InteriorPatchOp[];
  readonly noneDefault?: number;
  readonly presence?: Presence;
  readonly readOnlyValue?: string;
}) {
  const attempted = ctx.attempted[property];
  if (value === null) {
    const shown = readOnlyValue ?? "";
    if (ctx.readOnly) {
      return (
        <PropertyRow label={label} readOnly>
          <ReadOnlyValue value={shown} />
        </PropertyRow>
      );
    }
    const number = typeof attempted === "number" ? attempted : undefined;
    return (
      <>
        <PropertyRow label={label} describedBy={inlineDescribedBy(ctx, property)}>
          <NumberField
            fieldKey={`html:${ctx.node.id}:${property}`}
            label={label}
            property={property}
            value={number ?? 0}
            min={min}
            max={max}
            disabled={ctx.disabled}
            invalid={ctx.refusalFor(property)}
            onCommit={(next) => ctx.commit(property, label, shown, next, change(next))}
          />
        </PropertyRow>
        {inlineRefusalNotice(ctx, property, "col-span-full")}
      </>
    );
  }
  if (value.state === "unsupported") return <UnsupportedRow label={label} value={value.label} />;
  if (value.state === "none") {
    if (ctx.readOnly) {
      return (
        <PropertyRow label={label} readOnly origin={originLabel(value.origin)}>
          <ReadOnlyValue value="None" />
        </PropertyRow>
      );
    }
    const fallback = noneDefault ?? 0;
    return (
      <>
        <NoneRow
          ctx={ctx}
          label={label}
          onAdd={() => ctx.commit(property, label, "None", undefined, change(fallback))}
        />
        {inlineRefusalNotice(ctx, property, "col-span-full")}
      </>
    );
  }
  if (ctx.readOnly) {
    return (
      <PropertyRow label={label} readOnly origin={originLabel(value.origin)}>
        <ReadOnlyValue value={format(value.value)} />
      </PropertyRow>
    );
  }
  const attemptedNumber = typeof attempted === "number" ? attempted : null;
  const shownValue = attemptedNumber ?? value.value;
  const savedText = format(value.value);
  return (
    <>
      <PropertyRow
        label={label}
        origin={originLabel(value.origin)}
        describedBy={inlineDescribedBy(ctx, property)}
        onReset={
          value.origin === "override"
            ? () => ctx.commit(property, label, savedText, undefined, htmlResetOps(ctx.node, resetProperty))
            : undefined
        }
        resetLabel={presence === "remove" ? "Remove" : "Reset"}
        resetDisabled={ctx.disabled}
      >
        <NumberField
          fieldKey={`html:${ctx.node.id}:${property}`}
          label={label}
          property={property}
          value={shownValue}
          min={min}
          max={max}
          disabled={ctx.disabled}
          invalid={ctx.refusalFor(property)}
          onCommit={(next) => ctx.commit(property, label, savedText, next, change(next))}
        />
      </PropertyRow>
      {inlineRefusalNotice(ctx, property, "col-span-full")}
    </>
  );
}

function ColorRow({
  ctx,
  property,
  label,
  value,
  resetProperty,
  change,
  defaultColor,
  presence = "reset",
}: {
  readonly ctx: EditContext;
  readonly property: string;
  readonly label: string;
  readonly value: InteriorValue<InteriorColor>;
  readonly resetProperty: Parameters<typeof htmlResetOps>[1];
  readonly change: (color: string) => readonly InteriorPatchOp[];
  readonly defaultColor: InteriorColor;
  readonly presence?: Presence;
}) {
  const attempted = ctx.attempted[property];
  if (value.state === "unsupported") return <UnsupportedRow label={label} value={value.label} />;
  if (value.state === "none") {
    if (ctx.readOnly) return <NoneRow ctx={ctx} label={label} onAdd={() => undefined} disabled={ctx.disabled} />;
    return (
      <>
        <NoneRow
          ctx={ctx}
          label={label}
          onAdd={() =>
            ctx.commit(
              property,
              label,
              "None",
              interiorColorText(defaultColor),
              change(interiorColorText(defaultColor)),
            )
          }
        />
        {inlineRefusalNotice(ctx, property, "col-span-full")}
      </>
    );
  }
  const realText = interiorColorText(value.value);
  if (ctx.readOnly) {
    return (
      <PropertyRow label={label} readOnly origin={originLabel(value.origin)}>
        <ReadOnlyValue value={realText} />
      </PropertyRow>
    );
  }
  const shown = typeof attempted === "string" ? attempted : realText;
  return (
    <>
      <PropertyRow
        label={label}
        origin={originLabel(value.origin)}
        describedBy={inlineDescribedBy(ctx, property)}
        onReset={
          value.origin === "override"
            ? () => ctx.commit(property, label, realText, undefined, htmlResetOps(ctx.node, resetProperty))
            : undefined
        }
        resetLabel={presence === "remove" ? "Remove" : "Reset"}
        resetDisabled={ctx.disabled}
      >
        <ColorField
          name={`${ctx.node.id}:${property}`}
          label={label}
          property={property}
          value={shown}
          disabled={ctx.disabled}
          invalid={ctx.refusalFor(property)}
          onChange={(next) => {
            const parsed = interiorColorOf(next);
            if (parsed === null) return;
            ctx.commit(property, label, realText, next, change(next));
          }}
        />
      </PropertyRow>
      {inlineRefusalNotice(ctx, property, "col-span-full")}
    </>
  );
}

function SelectRow({
  ctx,
  property,
  label,
  value,
  resetProperty,
  options,
  change,
  displayLabel,
}: {
  readonly ctx: EditContext;
  readonly property: string;
  readonly label: string;
  readonly value: InteriorValue<string>;
  readonly resetProperty: Parameters<typeof htmlResetOps>[1];
  readonly options: readonly string[];
  readonly change: (value: string) => readonly InteriorPatchOp[];
  readonly displayLabel?: (value: string) => string;
}) {
  const attempted = ctx.attempted[property];
  if (value.state === "unsupported") return <UnsupportedRow label={label} value={value.label} />;
  const real = value.state === "value" ? value.value : "";
  if (ctx.readOnly) {
    return (
      <PropertyRow label={label} readOnly origin={value.state === "value" && originLabel(value.origin)}>
        <ReadOnlyValue value={real === "" ? "From artboard" : (displayLabel?.(real) ?? real)} />
      </PropertyRow>
    );
  }
  const shown = typeof attempted === "string" ? attempted : real;
  const allOptions = options.includes(shown) || shown === "" ? options : [shown, ...options];
  const selectOptions = [
    { value: "", label: "From artboard", separated: true, muted: true },
    ...allOptions.map((option) => ({ value: option, label: displayLabel?.(option) ?? option })),
  ];
  return (
    <>
      <PropertyRow
        label={label}
        origin={value.state === "value" && originLabel(value.origin)}
        describedBy={inlineDescribedBy(ctx, property)}
        onReset={
          value.state === "value" && value.origin === "override"
            ? () => ctx.commit(property, label, real, undefined, htmlResetOps(ctx.node, resetProperty))
            : undefined
        }
        resetDisabled={ctx.disabled}
      >
        <PropertyField property={property}>
          <RowSelect
            label={label}
            value={shown}
            options={selectOptions}
            disabled={ctx.disabled}
            invalid={ctx.refusalFor(property)}
            onChange={(next) => {
              if (next === "") {
                ctx.commit(property, label, real, undefined, htmlResetOps(ctx.node, resetProperty));
                return;
              }
              ctx.commit(property, label, real, next, change(next));
            }}
          />
        </PropertyField>
      </PropertyRow>
      {inlineRefusalNotice(ctx, property, "col-span-full")}
    </>
  );
}

function DimensionsReadOnly({ node }: { readonly node: InteriorNode }) {
  return (
    <PropertyGrid>
      <PropertyRow label="W">
        <ReadOnlyValue value={Math.round(node.box.width)} />
      </PropertyRow>
      <PropertyRow label="H">
        <ReadOnlyValue value={Math.round(node.box.height)} />
      </PropertyRow>
    </PropertyGrid>
  );
}

function SizeSection({ ctx, layout }: { readonly ctx: EditContext; readonly layout: InspectorLayoutCode }) {
  if (layout === "H7") {
    return (
      <InspectorSection id="size" title={SECTION_TITLES.size} readOnly>
        <DimensionsReadOnly node={ctx.node} />
      </InspectorSection>
    );
  }
  const width = Math.round(ctx.node.box.width);
  const height = Math.round(ctx.node.box.height);
  const widthOrigin = interiorSizeOriginOf(ctx.source, "width");
  const heightOrigin = interiorSizeOriginOf(ctx.source, "height");
  if (ctx.readOnly) {
    return (
      <InspectorSection id="size" title={SECTION_TITLES.size} readOnly>
        <PropertyGrid>
          <PropertyRow label="W" origin={originLabel(widthOrigin)}>
            <ReadOnlyValue value={width} />
          </PropertyRow>
          <PropertyRow label="H" origin={originLabel(heightOrigin)}>
            <ReadOnlyValue value={height} />
          </PropertyRow>
        </PropertyGrid>
      </InspectorSection>
    );
  }
  return (
    <InspectorSection id="size" title={SECTION_TITLES.size} readOnly={false}>
      <PropertyGrid>
        <>
          <PropertyRow
            label="W"
            origin={originLabel(widthOrigin)}
            describedBy={inlineDescribedBy(ctx, "width")}
            onReset={
              widthOrigin === "override"
                ? () => ctx.commit("width", "W", htmlPxTextOf(width), undefined, htmlResetOps(ctx.node, "width"))
                : undefined
            }
            resetDisabled={ctx.disabled}
          >
            <NumberField
              fieldKey={`html:${ctx.node.id}:width`}
              label="W"
              property="width"
              value={typeof ctx.attempted.width === "number" ? ctx.attempted.width : width}
              min={0}
              disabled={ctx.disabled}
              invalid={ctx.refusalFor("width")}
              onCommit={(next) => ctx.commit("width", "W", htmlPxTextOf(width), next, htmlSizeOps("width", next))}
            />
          </PropertyRow>
          {inlineRefusalNotice(ctx, "width", "col-span-full")}
        </>
        <>
          <PropertyRow
            label="H"
            origin={originLabel(heightOrigin)}
            describedBy={inlineDescribedBy(ctx, "height")}
            onReset={
              heightOrigin === "override"
                ? () => ctx.commit("height", "H", htmlPxTextOf(height), undefined, htmlResetOps(ctx.node, "height"))
                : undefined
            }
            resetDisabled={ctx.disabled}
          >
            <NumberField
              fieldKey={`html:${ctx.node.id}:height`}
              label="H"
              property="height"
              value={typeof ctx.attempted.height === "number" ? ctx.attempted.height : height}
              min={0}
              disabled={ctx.disabled}
              invalid={ctx.refusalFor("height")}
              onCommit={(next) => ctx.commit("height", "H", htmlPxTextOf(height), next, htmlSizeOps("height", next))}
            />
          </PropertyRow>
          {inlineRefusalNotice(ctx, "height", "col-span-full")}
        </>
      </PropertyGrid>
    </InspectorSection>
  );
}

function LayoutSection({ ctx }: { readonly ctx: EditContext }) {
  const value = interiorLayoutOf(ctx.source);
  if (value.display === "grid") return <GridLayoutSection ctx={ctx} value={value} />;
  return (
    <InspectorSection id="layout" title={SECTION_TITLES.layout} readOnly={ctx.readOnly}>
      <PropertyGrid>
        <SelectRow
          ctx={ctx}
          property="direction"
          label="Direction"
          value={value.direction}
          resetProperty="flex-direction"
          options={DIRECTION_OPTIONS}
          change={(next) => htmlLayoutOps("direction", next)}
        />
        <NumericRow
          ctx={ctx}
          property="gap"
          label="Gap"
          value={value.gap}
          resetProperty="gap"
          format={htmlPxTextOf}
          min={0}
          change={(next) => htmlLayoutOps("gap", next)}
          noneDefault={0}
        />
        <SelectRow
          ctx={ctx}
          property="align"
          label="Align"
          value={value.align}
          resetProperty="align-items"
          options={ALIGN_OPTIONS}
          change={(next) => htmlLayoutOps("align", next)}
        />
        <SelectRow
          ctx={ctx}
          property="justify"
          label="Justify"
          value={value.justify}
          resetProperty="justify-content"
          options={JUSTIFY_OPTIONS}
          change={(next) => htmlLayoutOps("justify", next)}
        />
      </PropertyGrid>
    </InspectorSection>
  );
}

function GridLayoutSection({
  ctx,
  value,
}: {
  readonly ctx: EditContext;
  readonly value: ReturnType<typeof interiorLayoutOf>;
}) {
  return (
    <InspectorSection id="layout" title={SECTION_TITLES.layout} readOnly={ctx.readOnly}>
      <PropertyGrid>
        <PropertyRow label="Columns" readOnly>
          <ReadOnlyValue value={value.columns === null ? "None" : value.columns} />
        </PropertyRow>
        <PropertyRow label="Rows" readOnly>
          <ReadOnlyValue value={value.rows === null ? "None" : value.rows} />
        </PropertyRow>
        <NumericRow
          ctx={ctx}
          property="gap"
          label="Gap"
          value={value.gap}
          resetProperty="gap"
          format={htmlPxTextOf}
          min={0}
          change={(next) => htmlLayoutOps("gap", next)}
          noneDefault={0}
        />
      </PropertyGrid>
    </InspectorSection>
  );
}

function PaddingSection({ ctx }: { readonly ctx: EditContext }) {
  const padding = interiorPaddingOf(ctx.source);
  const sides: readonly { side: InteriorPaddingSide; label: string; reset: Parameters<typeof htmlResetOps>[1] }[] = [
    { side: "top", label: "Top", reset: "padding-top" },
    { side: "right", label: "Right", reset: "padding-right" },
    { side: "bottom", label: "Bottom", reset: "padding-bottom" },
    { side: "left", label: "Left", reset: "padding-left" },
  ];
  return (
    <InspectorSection id="padding" title={SECTION_TITLES.padding} readOnly={ctx.readOnly}>
      <PropertyGrid>
        {sides.map(({ side, label, reset }) => (
          <NumericRow
            key={side}
            ctx={ctx}
            property={`padding-${side}`}
            label={label}
            value={padding[side]}
            resetProperty={reset}
            format={htmlPxTextOf}
            min={0}
            change={(next) => htmlPaddingOps(side, next)}
          />
        ))}
      </PropertyGrid>
    </InspectorSection>
  );
}

function TypographySection({ ctx }: { readonly ctx: EditContext }) {
  const style = interiorTextStyleOf(ctx.source);
  return (
    <InspectorSection id="typography" title={SECTION_TITLES.typography} readOnly={ctx.readOnly}>
      <PropertyGrid>
        <NumericRow
          ctx={ctx}
          property="font-size"
          label="Size"
          value={style.size}
          resetProperty="font-size"
          format={htmlPxTextOf}
          min={0}
          change={(next) => htmlTextStyleOps("size", next)}
          noneDefault={HTML_DEFAULT_TEXT_SIZE}
        />
        <SelectRow
          ctx={ctx}
          property="font-weight"
          label="Weight"
          value={style.weight}
          resetProperty="font-weight"
          options={WEIGHT_OPTIONS}
          change={(next) => htmlTextStyleOps("weight", next)}
        />
        <ColorRow
          ctx={ctx}
          property="color"
          label="Color"
          value={style.color}
          resetProperty="color"
          defaultColor={HTML_DEFAULT_TEXT_COLOR}
          change={(next) => htmlTextStyleOps("color", next)}
        />
        <SelectRow
          ctx={ctx}
          property="text-align"
          label="Align"
          value={style.align}
          resetProperty="text-align"
          options={TEXT_ALIGN_OPTIONS}
          change={(next) => htmlTextStyleOps("align", next)}
        />
      </PropertyGrid>
    </InspectorSection>
  );
}

const asBorderAttempt = (value: unknown): InteriorBorderValue | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Partial<InteriorBorderValue>;
  if (typeof record.width !== "number" || typeof record.style !== "string") return null;
  if (typeof record.color !== "object" || record.color === null) return null;
  if (!Array.isArray(record.sides)) return null;
  return record as InteriorBorderValue;
};

const asRadiusAttempt = (value: unknown): InteriorRadiusValue | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Partial<InteriorRadiusValue>;
  if (
    typeof record.topLeft !== "number" ||
    typeof record.topRight !== "number" ||
    typeof record.bottomRight !== "number" ||
    typeof record.bottomLeft !== "number"
  )
    return null;
  return record as InteriorRadiusValue;
};

const asShadowAttempt = (value: unknown): InteriorShadowValue | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Partial<InteriorShadowValue>;
  if (typeof record.x !== "number" || typeof record.y !== "number" || typeof record.blur !== "number") return null;
  if (typeof record.color !== "object" || record.color === null) return null;
  return record as InteriorShadowValue;
};

type BorderSubfield = "color" | "width" | "style" | "sides";
type ShadowSubfield = "color" | "x" | "y" | "blur";

const borderSubfieldOf = (attempted: InteriorBorderValue | null, real: InteriorBorderValue): BorderSubfield | null => {
  if (attempted === null) return null;
  if (interiorColorText(attempted.color) !== interiorColorText(real.color)) return "color";
  if (attempted.width !== real.width) return "width";
  if (attempted.style !== real.style) return "style";
  if (attempted.sides.length !== real.sides.length || attempted.sides.some((side, index) => side !== real.sides[index]))
    return "sides";
  return null;
};

const shadowSubfieldOf = (attempted: InteriorShadowValue | null, real: InteriorShadowValue): ShadowSubfield | null => {
  if (attempted === null) return null;
  if (interiorColorText(attempted.color) !== interiorColorText(real.color)) return "color";
  if (attempted.x !== real.x) return "x";
  if (attempted.y !== real.y) return "y";
  if (attempted.blur !== real.blur) return "blur";
  return null;
};

function ToggleButton({
  label,
  expanded,
  disabled,
  invalid,
  describedBy,
  property,
  onToggle,
  children,
}: {
  readonly label: string;
  readonly expanded: boolean;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly describedBy?: string;
  readonly property?: string;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      aria-expanded={expanded}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      data-inspector-property={property}
      disabled={disabled}
      onClick={onToggle}
    >
      {children ?? label}
    </Button>
  );
}

function BorderRow({ ctx }: { readonly ctx: EditContext }) {
  const value = interiorBorderOf(ctx.source);
  const [open, setOpen] = useState(false);
  const active = ctx.inlineRefusalFor("border");
  const noticeId = active ? ctx.refusalIdOf("border") : undefined;
  const attempted = asBorderAttempt(ctx.attempted.border ?? (active ? ctx.refusal?.attempted : undefined));
  if (value.state === "unsupported") return <UnsupportedRow label="Border" value={value.label} wide />;
  if (value.state === "none") {
    if (ctx.readOnly) {
      return (
        <PropertyRow label="Border" readOnly wide origin={originLabel(value.origin)}>
          <ReadOnlyValue value="None" />
        </PropertyRow>
      );
    }
    return (
      <>
        <NoneRow
          ctx={ctx}
          label="Border"
          wide
          onAdd={() => ctx.commit("border", "Border", "None", undefined, htmlBorderOps(ctx.node, HTML_DEFAULT_BORDER))}
        />
        {inlineRefusalNotice(ctx, "border", "col-span-full")}
      </>
    );
  }
  const real = value.value;
  if (ctx.readOnly) {
    return (
      <PropertyRow label="Border" readOnly wide origin={originLabel(value.origin)}>
        <ReadOnlyValue value={htmlBorderTextOf(real)} />
      </PropertyRow>
    );
  }
  const current = attempted ?? real;
  const savedText = htmlBorderTextOf(real);
  const subfield = open ? borderSubfieldOf(attempted, real) : null;
  const noticeAfter = (key: BorderSubfield): ReactNode =>
    active && subfield === key ? inlineRefusalNotice(ctx, "border", "col-span-full") : null;
  const update = (next: InteriorBorderValue) =>
    ctx.commit("border", "Border", savedText, next, htmlBorderOps(ctx.node, next));
  return (
    <PropertyRow
      label="Border"
      wide
      origin={originLabel(value.origin)}
      describedBy={noticeId}
      onReset={
        value.origin === "override"
          ? () => ctx.commit("border", "Border", savedText, undefined, htmlResetOps(ctx.node, "border"))
          : undefined
      }
      resetLabel="Remove"
      resetDisabled={ctx.disabled}
      aside={
        <ToggleButton
          label="Border details"
          expanded={open}
          invalid={active}
          describedBy={noticeId}
          property="border"
          onToggle={() => setOpen((currentOpen) => !currentOpen)}
        >
          {open ? "Hide" : "Expand"}
        </ToggleButton>
      }
    >
      <div className="flex min-w-0 flex-col gap-2">
        <ReadOnlyValue value={htmlBorderTextOf(current)} />
        {open ? (
          <PropertyGrid>
            <PropertyRow label="Color">
              <ColorField
                name={`${ctx.node.id}:border:color`}
                label="Border color"
                property="border"
                value={interiorColorText(current.color)}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("border")}
                onChange={(next) => {
                  const parsed = interiorColorOf(next);
                  if (parsed === null) return;
                  update({ ...current, color: parsed });
                }}
              />
            </PropertyRow>
            {noticeAfter("color")}
            <PropertyRow label="Width">
              <NumberField
                fieldKey={`html:${ctx.node.id}:border:width`}
                label="Width"
                property="border"
                value={current.width}
                min={0}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("border")}
                onCommit={(next) => update({ ...current, width: next })}
              />
            </PropertyRow>
            {noticeAfter("width")}
            <PropertyRow label="Style">
              <PropertyField property="border">
                <RowSelect
                  label="Style"
                  value={current.style}
                  options={[
                    { value: "", label: "From artboard", separated: true, muted: true },
                    ...BORDER_STYLE_OPTIONS.map((style) => ({ value: style, label: style })),
                  ]}
                  disabled={ctx.disabled}
                  invalid={ctx.refusalFor("border")}
                  onChange={(next) => {
                    if (next === "") {
                      ctx.commit("border", "Border", savedText, undefined, htmlResetOps(ctx.node, "border"));
                      return;
                    }
                    update({ ...current, style: next });
                  }}
                />
              </PropertyField>
            </PropertyRow>
            {noticeAfter("style")}
            <PropertyRow label="Sides">
              <PropertyField property="border">
                <RowMultiSelect
                  label="Sides"
                  values={[...current.sides]}
                  options={BORDER_SIDES.map((side) => ({ value: side, label: BORDER_SIDE_LABELS[side] }))}
                  allLabel="All sides"
                  emptyLabel="No sides"
                  minSelected={1}
                  disabled={ctx.disabled}
                  invalid={ctx.refusalFor("border")}
                  onChange={(next) => update({ ...current, sides: BORDER_SIDES.filter((side) => next.includes(side)) })}
                />
              </PropertyField>
            </PropertyRow>
            {noticeAfter("sides")}
          </PropertyGrid>
        ) : null}
        {active && (!open || subfield === null) ? inlineRefusalNotice(ctx, "border") : null}
      </div>
    </PropertyRow>
  );
}

function RadiusRow({ ctx }: { readonly ctx: EditContext }) {
  const value = interiorRadiusOf(ctx.source);
  const [editEach, setEditEach] = useState(false);
  const active = ctx.inlineRefusalFor("radius");
  const noticeId = active ? ctx.refusalIdOf("radius") : undefined;
  const attempted = asRadiusAttempt(ctx.attempted.radius ?? (active ? ctx.refusal?.attempted : undefined));
  if (value.state === "unsupported") return <UnsupportedRow label="Radius" value={value.label} wide />;
  const real = value.state === "value" ? value.value : HTML_DEFAULT_RADIUS;
  if (ctx.readOnly) {
    return (
      <PropertyRow label="Radius" readOnly wide origin={originLabel(value.origin)}>
        <ReadOnlyValue value={htmlRadiusTextOf(real)} />
      </PropertyRow>
    );
  }
  const current = attempted ?? real;
  const values = [current.topLeft, current.topRight, current.bottomRight, current.bottomLeft];
  const uniform = values.every((entry) => entry === values[0]);
  const savedText = htmlRadiusTextOf(real);
  const update = (next: InteriorRadiusValue) =>
    ctx.commit("radius", "Radius", savedText, next, htmlRadiusOps(ctx.node, next));
  const corners: readonly { key: keyof InteriorRadiusValue; label: string }[] = [
    { key: "topLeft", label: "Top left" },
    { key: "topRight", label: "Top right" },
    { key: "bottomRight", label: "Bottom right" },
    { key: "bottomLeft", label: "Bottom left" },
  ];
  const matchedCorner =
    attempted === null ? null : (corners.find((corner) => attempted[corner.key] !== real[corner.key])?.key ?? null);
  return (
    <PropertyRow
      label="Radius"
      wide
      mixed={!uniform && !editEach}
      origin={originLabel(value.origin)}
      describedBy={noticeId}
      onReset={
        value.origin === "override"
          ? () => ctx.commit("radius", "Radius", savedText, undefined, htmlResetOps(ctx.node, "radius"))
          : undefined
      }
      resetDisabled={ctx.disabled}
      aside={
        <ToggleButton
          label="Edit each corner"
          expanded={editEach}
          property="radius"
          onToggle={() => setEditEach((currentEach) => !currentEach)}
        >
          Edit each
        </ToggleButton>
      }
    >
      {editEach ? (
        <>
          <PropertyGrid>
            {corners.map((corner) => (
              <Fragment key={corner.key}>
                <PropertyRow label={corner.label}>
                  <NumberField
                    fieldKey={`html:${ctx.node.id}:radius:${corner.key}`}
                    label={corner.label}
                    property="radius"
                    value={current[corner.key]}
                    min={0}
                    disabled={ctx.disabled}
                    invalid={ctx.refusalFor("radius")}
                    onCommit={(next) => update({ ...current, [corner.key]: next })}
                  />
                </PropertyRow>
                {active && matchedCorner === corner.key ? inlineRefusalNotice(ctx, "radius", "col-span-full") : null}
              </Fragment>
            ))}
          </PropertyGrid>
          {active && matchedCorner === null ? inlineRefusalNotice(ctx, "radius") : null}
        </>
      ) : (
        <>
          <NumberField
            fieldKey={`html:${ctx.node.id}:radius`}
            label="Radius"
            property="radius"
            value={uniform ? current.topLeft : 0}
            min={0}
            disabled={ctx.disabled}
            invalid={ctx.refusalFor("radius")}
            onCommit={(next) => update({ topLeft: next, topRight: next, bottomRight: next, bottomLeft: next })}
          />
          {active ? inlineRefusalNotice(ctx, "radius") : null}
        </>
      )}
    </PropertyRow>
  );
}

function ShadowRow({ ctx }: { readonly ctx: EditContext }) {
  const value = interiorShadowOf(ctx.source);
  const [open, setOpen] = useState(false);
  const active = ctx.inlineRefusalFor("shadow");
  const noticeId = active ? ctx.refusalIdOf("shadow") : undefined;
  const attempted = asShadowAttempt(ctx.attempted.shadow ?? (active ? ctx.refusal?.attempted : undefined));
  if (value.state === "unsupported") return <UnsupportedRow label="Shadow" value={value.label} wide />;
  if (value.state === "none") {
    if (ctx.readOnly) {
      return (
        <PropertyRow label="Shadow" readOnly wide origin={originLabel(value.origin)}>
          <ReadOnlyValue value="None" />
        </PropertyRow>
      );
    }
    return (
      <>
        <NoneRow
          ctx={ctx}
          label="Shadow"
          wide
          onAdd={() => ctx.commit("shadow", "Shadow", "None", undefined, htmlShadowOps(HTML_DEFAULT_SHADOW))}
        />
        {inlineRefusalNotice(ctx, "shadow", "col-span-full")}
      </>
    );
  }
  const real = value.value;
  if (ctx.readOnly) {
    return (
      <PropertyRow label="Shadow" readOnly wide origin={originLabel(value.origin)}>
        <ReadOnlyValue value={htmlShadowTextOf(real)} />
      </PropertyRow>
    );
  }
  const current = attempted ?? real;
  const savedText = htmlShadowTextOf(real);
  const subfield = open ? shadowSubfieldOf(attempted, real) : null;
  const noticeAfter = (key: ShadowSubfield): ReactNode =>
    active && subfield === key ? inlineRefusalNotice(ctx, "shadow", "col-span-full") : null;
  const update = (next: InteriorShadowValue) => ctx.commit("shadow", "Shadow", savedText, next, htmlShadowOps(next));
  return (
    <PropertyRow
      label="Shadow"
      wide
      origin={originLabel(value.origin)}
      describedBy={noticeId}
      onReset={
        value.origin === "override"
          ? () => ctx.commit("shadow", "Shadow", savedText, undefined, htmlResetOps(ctx.node, "shadow"))
          : undefined
      }
      resetLabel="Remove"
      resetDisabled={ctx.disabled}
      aside={
        <ToggleButton
          label="Shadow details"
          expanded={open}
          invalid={active}
          describedBy={noticeId}
          property="shadow"
          onToggle={() => setOpen((currentOpen) => !currentOpen)}
        >
          {open ? "Hide" : "Expand"}
        </ToggleButton>
      }
    >
      <div className="flex min-w-0 flex-col gap-2">
        <ReadOnlyValue value={htmlShadowTextOf(current)} />
        {open ? (
          <PropertyGrid>
            <PropertyRow label="Color">
              <ColorField
                name={`${ctx.node.id}:shadow:color`}
                label="Shadow color"
                property="shadow"
                value={interiorColorText(current.color)}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("shadow")}
                onChange={(next) => {
                  const parsed = interiorColorOf(next);
                  if (parsed === null) return;
                  update({ ...current, color: parsed });
                }}
              />
            </PropertyRow>
            {noticeAfter("color")}
            <PropertyRow label="X">
              <NumberField
                fieldKey={`html:${ctx.node.id}:shadow:x`}
                label="X"
                property="shadow"
                value={current.x}
                min={-512}
                max={512}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("shadow")}
                onCommit={(next) => update({ ...current, x: next })}
              />
            </PropertyRow>
            {noticeAfter("x")}
            <PropertyRow label="Y">
              <NumberField
                fieldKey={`html:${ctx.node.id}:shadow:y`}
                label="Y"
                property="shadow"
                value={current.y}
                min={-512}
                max={512}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("shadow")}
                onCommit={(next) => update({ ...current, y: next })}
              />
            </PropertyRow>
            {noticeAfter("y")}
            <PropertyRow label="Blur">
              <NumberField
                fieldKey={`html:${ctx.node.id}:shadow:blur`}
                label="Blur"
                property="shadow"
                value={current.blur}
                min={0}
                max={512}
                disabled={ctx.disabled}
                invalid={ctx.refusalFor("shadow")}
                onCommit={(next) => update({ ...current, blur: next })}
              />
            </PropertyRow>
            {noticeAfter("blur")}
          </PropertyGrid>
        ) : null}
        {active && (!open || subfield === null) ? inlineRefusalNotice(ctx, "shadow") : null}
      </div>
    </PropertyRow>
  );
}

function AppearanceSection({ ctx }: { readonly ctx: EditContext }) {
  const fill = interiorFillOf(ctx.source);
  const opacity = interiorOpacityOf(ctx.source);
  return (
    <InspectorSection id="appearance" title={SECTION_TITLES.appearance} readOnly={ctx.readOnly}>
      <PropertyGrid>
        <ColorRow
          ctx={ctx}
          property="fill"
          label="Fill"
          value={fill}
          resetProperty="fill"
          defaultColor={HTML_DEFAULT_FILL}
          change={(next) => htmlFillOps(next)}
          presence="remove"
        />
        <BorderRow ctx={ctx} />
        <RadiusRow ctx={ctx} />
        <NumericRow
          ctx={ctx}
          property="opacity"
          label="Opacity"
          value={opacity}
          resetProperty="opacity"
          format={htmlOpacityTextOf}
          min={0}
          max={100}
          change={(next) => htmlOpacityOps(next)}
        />
        <ShadowRow ctx={ctx} />
      </PropertyGrid>
    </InspectorSection>
  );
}

function ContentPreview({ text }: { readonly text: string }) {
  return (
    <div
      className="min-h-10 rounded-md border border-line-strong bg-bg px-3 py-2 text-[13px] leading-[1.5] break-words whitespace-pre-wrap text-fg"
      data-inspector-preview=""
    >
      {text}
    </div>
  );
}

function ContentSection({
  ctx,
  layout,
  onBeginTextEdit,
}: {
  readonly ctx: EditContext;
  readonly layout: InspectorLayoutCode;
  readonly onBeginTextEdit: (element: HTMLElement) => void;
}) {
  const long = ctx.node.text.length >= INTERIOR_TEXT_LIMIT;
  const previewOnly = layout === "H5" || long;
  if (layout !== "H4" && layout !== "H5") return null;
  const attempted = ctx.attempted.text;
  const shownText = typeof attempted === "string" ? attempted : ctx.node.text;
  if (ctx.readOnly) {
    return (
      <InspectorSection id="content" title={SECTION_TITLES.content} readOnly>
        <PropertyRow label="Content" readOnly>
          {previewOnly ? <ContentPreview text={ctx.node.text} /> : <ReadOnlyValue value={ctx.node.text} />}
        </PropertyRow>
      </InspectorSection>
    );
  }
  if (previewOnly) {
    return (
      <InspectorSection id="content" title={SECTION_TITLES.content}>
        <PropertyRow label="Content">
          <div className="flex flex-col gap-2">
            <ContentPreview text={ctx.node.text} />
            <Button
              variant="secondary"
              size="sm"
              disabled={ctx.disabled}
              onClick={(event) => onBeginTextEdit(event.currentTarget)}
            >
              Edit text on canvas
            </Button>
          </div>
        </PropertyRow>
      </InspectorSection>
    );
  }
  return (
    <InspectorSection id="content" title={SECTION_TITLES.content}>
      <PropertyRow label="Content" describedBy={inlineDescribedBy(ctx, "text")}>
        <ContentField
          fieldKey={`html:${ctx.node.id}:content`}
          label="Content"
          property="text"
          value={shownText}
          disabled={ctx.disabled}
          invalid={ctx.refusalFor("text")}
          onCommit={(next) => ctx.commit("text", "Content", ctx.node.text, next, [{ kind: "text", value: next }])}
        />
      </PropertyRow>
      {inlineRefusalNotice(ctx, "text")}
    </InspectorSection>
  );
}

function ExportSection({
  ctx,
  runInteriorExport,
}: {
  readonly ctx: EditContext;
  readonly runInteriorExport?: (request: ArtboardExportRequest) => void | Promise<void>;
}) {
  const [scale, setScale] = useState<ArtboardExportScale>(1);
  const pending = ctx.interior?.interiorExport?.pending === true;
  const notice = ctx.interior?.interiorExport?.notice ?? null;
  const error = ctx.interior?.interiorExport?.error ?? null;
  return (
    <InspectorSection id="export" title={SECTION_TITLES.export}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Export scale" className="grid min-w-0 flex-1 grid-cols-2">
            {ARTBOARD_EXPORT_SCALES.map((entry) => (
              <SegmentedItem
                key={entry}
                pressed={scale === entry}
                className="w-full justify-center @max-[681px]:h-11"
                onClick={() => setScale(entry)}
              >
                {entry}x
              </SegmentedItem>
            ))}
          </Segmented>
          <Button
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => void runInteriorExport?.({ target: "selection", scale })}
          >
            {pending ? ARTBOARD_EXPORT_PENDING : "Export PNG"}
          </Button>
        </div>
        {notice === null ? null : (
          <p role="status" className="m-0 text-[12px] text-fg-muted">
            {notice}
          </p>
        )}
        {error === null ? null : (
          <p role="alert" className="m-0 text-[12px] text-danger-text">
            {error}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}

function TechnicalSection({ node }: { readonly node: InteriorNode }) {
  return (
    <InspectorSection id="technical" title={SECTION_TITLES.technical}>
      <details className="flex flex-col gap-2">
        <summary className="cursor-pointer text-[12px] text-fg-muted">Show technical details</summary>
        <PropertyGrid>
          <PropertyRow label="Tag" readOnly>
            <ReadOnlyValue value={node.tag} />
          </PropertyRow>
          <PropertyRow label="Path" readOnly>
            <ReadOnlyValue value={node.id} />
          </PropertyRow>
          <PropertyRow label="Role" readOnly>
            <ReadOnlyValue value={node.role} />
          </PropertyRow>
        </PropertyGrid>
      </details>
    </InspectorSection>
  );
}

function ExplanationSection({
  located,
  snapshot,
  elementFrameId,
  frameName,
  artboardName,
  interior,
  onSelectGraphic,
}: {
  readonly located: LocatedHtmlNode;
  readonly snapshot: InteriorSnapshot | null;
  readonly elementFrameId?: string | null;
  readonly frameName?: string | null;
  readonly artboardName?: string | null;
  readonly interior?: HtmlInspectorInterior | null;
  readonly onSelectGraphic?: (nodeId: string) => void;
}) {
  const svg =
    [...located.ancestors].reverse().find((entry) => entry.tag.toLowerCase() === "svg") ??
    (located.node.tag.toLowerCase() === "svg" ? located.node : null);
  const name =
    svg === null
      ? null
      : (interiorLayerLabelOf(snapshot, svg.id, artboardName ?? frameName ?? undefined)?.name ?? null);
  const label = name === null ? "Select whole graphic" : `Select ${name}`;
  const select = () => {
    if (svg === null) return;
    if (onSelectGraphic !== undefined) {
      onSelectGraphic(svg.id);
      return;
    }
    if (interior?.setInteriorSelection === undefined || elementFrameId === null || elementFrameId === undefined) return;
    interior.setInteriorSelection({
      frameId: elementFrameId,
      pageId: interior.interiorView?.current?.pageId ?? null,
      hit: {
        id: svg.id,
        ancestors: interiorAncestorsOf(svg.id),
        tag: svg.tag,
        box: svg.box,
      },
    });
  };
  return (
    <InspectorSection id="explanation" title={SECTION_TITLES.explanation}>
      <div className="flex flex-col gap-2">
        <p className="m-0 text-[13px] leading-[1.45] text-fg-muted">
          This shape is part of a vector graphic. To edit its properties, select the whole graphic.
        </p>
        <Button variant="secondary" size="sm" onClick={select}>
          {label}
        </Button>
      </div>
    </InspectorSection>
  );
}

export function HtmlInspector({
  node,
  located,
  snapshot,
  layout,
  state,
  sections,
  access,
  oldVersion,
  locked,
  elementFrameId,
  frameName,
  artboardName,
  interior,
  runInteriorExport,
  onSelectGraphic,
}: HtmlInspectorProps) {
  const readOnly = access !== "edit" || oldVersion || state === "read-only" || state === "old-version";
  const disabled = locked || state === "locked" || access !== "edit";
  const source = htmlValueSourceOf(node, snapshot?.devicePixelRatio);
  const frameId = elementFrameId ?? "";
  const target: Target = {
    frameId,
    nodeId: node.id,
    name: elementTargetNameOf(snapshot, node.id, frameName ?? artboardName ?? null),
  };
  const refusal = interior?.interiorWriteRefusal ?? null;
  const hereRefusal = refusal !== null && refusal.nodeId === node.id && (frameId === "" || refusal.frameId === frameId);
  const refusalFor = (property: string): boolean => hereRefusal && refusal.property === property;
  const refusalIdPrefix = useId().replace(/:/g, "");
  const inlineRefusalFor = (property: string): boolean => refusalFor(property) && !readOnly && !disabled;
  const refusalIdOf = (property: string): string => `${refusalIdPrefix}-${property.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastFieldRef = useRef<{ readonly property: string; readonly element: HTMLElement } | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const revealedRefusalKey = useRef<string | null>(null);
  const focusRefusalField = (property: string): void => {
    const last = lastFieldRef.current;
    if (
      last !== null &&
      last.property === property &&
      last.element.isConnected &&
      !last.element.hasAttribute("disabled")
    ) {
      last.element.focus({ preventScroll: true });
      return;
    }
    const scope = rootRef.current;
    if (scope === null) return;
    fieldOf(scope, property)?.focus({ preventScroll: true });
  };
  const retryRefusal = (property: string): void => {
    pendingFocusRef.current = property;
    void interior?.retryInteriorWrite?.();
  };
  const useSavedRefusal = (property: string): void => {
    pendingFocusRef.current = property;
    interior?.useSavedInteriorValue?.();
  };
  const [attempted, setAttemptedState] = useState<Record<string, unknown>>({});
  const setAttempted = (property: string, value: unknown | undefined) => {
    setAttemptedState((current) => {
      if (value === undefined) {
        if (!(property in current)) return current;
        const next = { ...current };
        delete next[property];
        return next;
      }
      return { ...current, [property]: value };
    });
  };
  const snapshotDigest = snapshot?.digest ?? "";
  const refusalProperty = refusal?.property ?? null;
  useEffect(() => {
    setAttemptedState((current) => {
      const keys = Object.keys(current);
      if (keys.length === 0) return current;
      const next: Record<string, unknown> = {};
      let changed = false;
      for (const key of keys) {
        if (hereRefusal && refusalProperty === key) next[key] = current[key];
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [snapshotDigest, hereRefusal, refusalProperty]);
  useEffect(() => {
    if (refusal !== null) return;
    const property = pendingFocusRef.current;
    if (property === null) return;
    pendingFocusRef.current = null;
    focusRefusalField(property);
  }, [refusal]);
  const inlineRefusalShown = refusal !== null && hereRefusal && !readOnly && !disabled;
  useEffect(() => {
    if (refusal === null || !inlineRefusalShown) {
      revealedRefusalKey.current = null;
      return;
    }
    const key = [refusal.frameId, refusal.nodeId, refusal.property, refusal.label, refusal.savedText].join("\u0000");
    if (revealedRefusalKey.current === key) return;
    const root = rootRef.current;
    if (root === null) return;
    revealedRefusalKey.current = key;
    const messageId = `${refusalIdPrefix}-${refusal.property.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    revealNoticeInPanel(root, refusal.property, messageId);
  }, [refusal, inlineRefusalShown, refusalIdPrefix]);
  const commit = (
    property: string,
    label: string,
    savedText: string,
    attemptedValue: unknown | undefined,
    ops: readonly InteriorPatchOp[],
  ) => {
    if (disabled || ops.length === 0) return;
    setAttempted(property, attemptedValue);
    if (frameId === "") return;
    interior?.requestInteriorPatch?.(target, ops, {
      property,
      label,
      savedText,
      savedInline: node.inline,
      attempted: attemptedValue,
    });
  };
  const ctx: EditContext = {
    node,
    source,
    readOnly,
    disabled,
    target,
    interior: interior ?? null,
    attempted,
    setAttempted,
    refusal,
    refusalFor,
    inlineRefusalFor,
    refusalIdOf,
    retryRefusal,
    useSavedRefusal,
    commit,
  };
  const beginTextEdit = (element: HTMLElement) => {
    if (disabled) return;
    interior?.beginTextEdit?.(
      {
        id: node.id,
        ancestors: interiorAncestorsOf(node.id),
        tag: node.tag,
        box: node.box,
      } satisfies InteriorHitTest,
      { kind: "properties", element },
    );
  };
  const sectionBody = (section: InspectorSectionId): ReactNode => {
    if (section === "content")
      return <ContentSection key={section} ctx={ctx} layout={layout} onBeginTextEdit={beginTextEdit} />;
    if (section === "typography") return <TypographySection key={section} ctx={ctx} />;
    if (section === "size") return <SizeSection key={section} ctx={ctx} layout={layout} />;
    if (section === "layout") return <LayoutSection key={section} ctx={ctx} />;
    if (section === "padding") return <PaddingSection key={section} ctx={ctx} />;
    if (section === "appearance") return <AppearanceSection key={section} ctx={ctx} />;
    if (section === "export") return <ExportSection key={section} ctx={ctx} runInteriorExport={runInteriorExport} />;
    if (section === "technical") return <TechnicalSection key={section} node={node} />;
    if (section === "explanation")
      return (
        <ExplanationSection
          key={section}
          located={located}
          snapshot={snapshot}
          elementFrameId={elementFrameId}
          frameName={frameName}
          artboardName={artboardName}
          interior={interior}
          onSelectGraphic={onSelectGraphic}
        />
      );
    return null;
  };
  return (
    <div
      ref={rootRef}
      className="flex flex-col gap-4"
      onFocusCapture={(event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const holder = target.closest("[data-inspector-property]");
        const property = holder?.getAttribute("data-inspector-property") ?? null;
        if (property !== null) lastFieldRef.current = { property, element: target };
      }}
    >
      {sections.map(sectionBody)}
    </div>
  );
}
