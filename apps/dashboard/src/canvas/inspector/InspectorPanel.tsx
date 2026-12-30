import { useEffect, useId, useRef, useState } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import {
  frameArtboardModeOf,
  frameNodesOf,
  type Scene,
  type SceneCanvasNode,
  type SceneFrame,
  type SceneNode,
  type TextAlign,
} from "@artiflow/domain/scene";

import { Button } from "@/components/ui/button.tsx";
import { Segmented, SegmentedItem } from "@/components/ui/segmented.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";

import { ARTBOARD_EXPORT_SCALES, type ArtboardExportRequest, type ArtboardExportScale } from "../artboard-export.ts";
import type { CanvasAccess } from "../canvas-access.ts";
import { ARTBOARD_LOCKED_REASON, frameEditControlOf, nodesEditControlOf } from "../canvas-lock.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import type { InteriorSession } from "../hooks/useInteriorSession.ts";
import { interiorWriteRefusalTextOf } from "../interior-write.ts";
import { STROKE_WIDTH } from "../pencil.ts";
import { annotationKindOf, textNodeDefaultsOf, textNodeStyleOf, textNodeStyleUnsetOf } from "../text-defaults.ts";
import { ColorField } from "./ColorField.tsx";
import { HtmlInspector, RefusalNotice, type HtmlInspectorInterior } from "./HtmlInspector.tsx";
import { InspectorSection } from "./InspectorSection.tsx";
import {
  PATH_WIDTH_MAX,
  PATH_WIDTH_MIN,
  RADIUS_MIN,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  frameWritable,
  setPathStroke,
  setPathStrokeWidth,
  setRectFill,
  setRectRadius,
  setTextAlign,
  setTextColor,
  setTextContent,
  setTextSize,
  setTextWeight,
} from "./inspector-edits.ts";
import {
  htmlNodeAt,
  htmlRefusalRowOf,
  inspectorActionsOf,
  inspectorLayoutOf,
  type InspectorLayoutCode,
  type InspectorLoadStatus,
  type InspectorSectionId,
  type InspectorSelection,
  type InspectorState,
  type InspectorUnavailableReason,
  inspectorUnavailableMessageOf,
} from "./inspector-layout.ts";
import { ContentField, NumberField } from "./NumberField.tsx";
import { PropertyGrid, PropertyRow, ReadOnlyValue, usePropertyRow } from "./PropertyRow.tsx";

export type InspectorPanelProps = {
  readonly selection: InspectorSelection;
  readonly scene: Scene;
  readonly access: CanvasAccess;
  readonly oldVersion: boolean;
  readonly locked: boolean;
  readonly load: InspectorLoadStatus;
  readonly commands: ArtboardCommands | null;
  readonly arrange: ControlState;
  readonly elementSize?: { readonly w: number; readonly h: number } | null;
  readonly editScene: (next: Scene) => void;
  readonly liveScene?: () => Scene;
  readonly onGoToCurrentVersion?: () => void;
  readonly onTryAgain?: () => void;
  readonly onSelectArtboard?: () => void;
  readonly onPlay?: (frameId: string) => void;
  readonly onBringToFront?: () => void;
  readonly onSendToBack?: () => void;
  readonly onDelete?: () => void;
  readonly interior?: Partial<InteriorSession> | null;
  readonly elementFrameId?: string | null;
  readonly runInteriorExport?: (request: ArtboardExportRequest) => void | Promise<void>;
  readonly writeCode?: string | null;
  readonly onSelectGraphic?: (nodeId: string) => void;
};

const SECTION_TITLES: Record<InspectorSectionId, string> = {
  content: "Content",
  image: "Image",
  typography: "Typography",
  size: "Size",
  position: "Position and size",
  layout: "Layout",
  padding: "Padding",
  appearance: "Appearance",
  stroke: "Stroke",
  arrange: "Arrange",
  export: "Export",
  annotation: "Annotation",
  summary: "Summary",
  explanation: "Explanation",
  actions: "Actions",
  technical: "Technical",
};

const blockedReasonOf = (control: ControlState): string | null => (control.kind === "blocked" ? control.reason : null);

const sharedValueOf = <T,>(values: readonly T[]): { readonly mixed: boolean; readonly value: T | undefined } => {
  if (values.length === 0) return { mixed: false, value: undefined };
  const first = values[0] as T;
  return values.every((entry) => Object.is(entry, first))
    ? { mixed: false, value: first }
    : { mixed: true, value: undefined };
};

const selectionKeyOf = (selection: InspectorSelection): string => {
  if (selection.kind === "artboard") return `artboard:${selection.frame.id}`;
  if (selection.kind === "nodes") return `nodes:${selection.nodes.map((node) => node.id).join(",")}`;
  if (selection.kind === "element") return `element:${selection.nodeId ?? ""}`;
  return "none";
};

const defaultsLabelOf = (nodes: readonly SceneCanvasNode[]): string | null => {
  if (nodes.length === 0) return null;
  const texts = nodes.filter((node): node is SceneCanvasNode & { type: "text" } => node.type === "text");
  if (texts.length !== nodes.length) return null;
  if (!texts.every((node) => textNodeStyleUnsetOf(node))) return null;
  const kinds = new Set(texts.map((node) => annotationKindOf(node)));
  if (kinds.size !== 1) return null;
  const only = [...kinds][0];
  if (only === "note") return "Note defaults";
  if (only === "title") return "Title defaults";
  return null;
};

const scrollParentOf = (element: HTMLElement | null): HTMLElement | null => {
  let node = element?.parentElement ?? null;
  while (node !== null) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return null;
};

const focusNeedsScroll = (target: HTMLElement): boolean => {
  const scroller = scrollParentOf(target);
  const rect = target.getBoundingClientRect();
  const bounds =
    scroller === null
      ? { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }
      : scroller.getBoundingClientRect();
  if (rect.top < bounds.top || rect.left < bounds.left || rect.bottom > bounds.bottom || rect.right > bounds.right)
    return true;
  if (rect.width === 0 || rect.height === 0) return true;
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return hit !== null && !target.contains(hit) && !hit.contains(target);
};

const readOnlySectionOf = (access: CanvasAccess, state: InspectorState): boolean =>
  access !== "edit" || state === "old-version";

function WeightSelect({
  value,
  mixed,
  disabled,
  onChange,
}: {
  readonly value: number;
  readonly mixed: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  const row = usePropertyRow();
  const options = Array.from({ length: 9 }, (_, index) => (index + 1) * 100);
  return (
    <Select
      label="Weight"
      describedBy={row.describedBy}
      value={mixed ? "" : String(value)}
      placeholder={mixed ? "Mixed" : undefined}
      options={options.map((option) => ({ value: String(option), label: String(option) }))}
      className="h-auto min-h-10 py-2"
      disabled={disabled}
      onChange={(next) => {
        if (next !== "") onChange(Number(next));
      }}
    />
  );
}

function AlignSegmented({
  value,
  mixed,
  disabled,
  onChange,
}: {
  readonly value: TextAlign;
  readonly mixed: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: TextAlign) => void;
}) {
  const row = usePropertyRow();
  const options: readonly TextAlign[] = ["left", "center", "right"];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Segmented
        label="Align"
        aria-disabled={disabled || undefined}
        aria-describedby={row.describedBy}
        className="grid w-full grid-cols-3"
      >
        {options.map((option) => (
          <SegmentedItem
            key={option}
            pressed={!mixed && value === option}
            disabled={disabled}
            className="w-full justify-center @max-[681px]:h-11"
            onClick={() => onChange(option)}
          >
            {option}
          </SegmentedItem>
        ))}
      </Segmented>
      {mixed ? <span className="text-[11px] text-fg-subtle">Mixed</span> : null}
    </div>
  );
}

function TextFieldRows({
  nodes,
  disabled,
  readOnly,
  fieldPrefix,
  onChange,
}: {
  readonly nodes: readonly SceneCanvasNode[];
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly fieldPrefix: string;
  readonly onChange: (field: "size" | "weight" | "color" | "align", value: number | string) => void;
}) {
  const effective = nodes.map((node) => textNodeStyleOf(node as Extract<SceneNode, { type: "text" }>));
  const sizes = sharedValueOf(effective.map((style) => style.fontSize));
  const weights = sharedValueOf(effective.map((style) => style.fontWeight));
  const colors = sharedValueOf(effective.map((style) => style.color));
  const aligns = sharedValueOf(effective.map((style) => style.align));
  if (readOnly) {
    return (
      <PropertyGrid>
        <PropertyRow label="Size">
          <ReadOnlyValue value={sizes.mixed ? "Mixed" : sizes.value} />
        </PropertyRow>
        <PropertyRow label="Weight">
          <ReadOnlyValue value={weights.mixed ? "Mixed" : weights.value} />
        </PropertyRow>
        <PropertyRow label="Color">
          <ReadOnlyValue value={colors.mixed ? "Mixed" : colors.value} />
        </PropertyRow>
        <PropertyRow label="Align">
          <ReadOnlyValue value={aligns.mixed ? "Mixed" : aligns.value} />
        </PropertyRow>
      </PropertyGrid>
    );
  }
  return (
    <PropertyGrid>
      <PropertyRow label="Size" mixed={sizes.mixed}>
        <NumberField
          fieldKey={`text-size:${fieldPrefix}`}
          label="Size"
          value={sizes.value ?? TEXT_NODE_FONT_SIZE_FALLBACK}
          min={TEXT_SIZE_MIN}
          max={TEXT_SIZE_MAX}
          disabled={disabled}
          onCommit={(value) => onChange("size", value)}
        />
      </PropertyRow>
      <PropertyRow label="Weight" mixed={weights.mixed}>
        <WeightSelect
          value={weights.value ?? 400}
          mixed={weights.mixed}
          disabled={disabled}
          onChange={(value) => onChange("weight", value)}
        />
      </PropertyRow>
      <PropertyRow label="Color" mixed={colors.mixed}>
        <ColorField
          name={`color:${fieldPrefix}`}
          label="Color"
          value={colors.mixed ? "" : (colors.value ?? "#111111")}
          disabled={disabled}
          onChange={(value) => onChange("color", value)}
        />
      </PropertyRow>
      <PropertyRow label="Align" mixed={aligns.mixed}>
        <AlignSegmented
          value={aligns.value ?? "left"}
          mixed={aligns.mixed}
          disabled={disabled}
          onChange={(value) => onChange("align", value)}
        />
      </PropertyRow>
    </PropertyGrid>
  );
}

const TEXT_NODE_FONT_SIZE_FALLBACK = textNodeDefaultsOf({ type: "text" }).fontSize;

function ArtboardSections({
  layout,
  state,
  sections,
  frame,
  scene,
  commands,
  arrange,
  onPlay,
}: {
  readonly layout: InspectorLayoutCode;
  readonly state: InspectorState;
  readonly sections: readonly InspectorSectionId[];
  readonly frame: SceneFrame;
  readonly scene: Scene;
  readonly commands: ArtboardCommands | null;
  readonly arrange: ControlState;
  readonly onPlay?: (frameId: string) => void;
}) {
  const [scale, setScale] = useState<ArtboardExportScale>(2);
  const moveControl: ControlState =
    commands === null ? { kind: "absent" } : frameEditControlOf(commands.move.control, frame);
  const moveReason = blockedReasonOf(moveControl);
  const lockControl: ControlState = commands?.lock.control ?? { kind: "absent" };
  const lockReason = blockedReasonOf(lockControl);
  const canToggleLock =
    commands !== null && lockControl.kind === "enabled" && (commands.lock.pressed || frameWritable(lockControl, frame));
  const downloadControl: ControlState = commands?.download.control ?? { kind: "absent" };
  const downloadReason = blockedReasonOf(downloadControl);
  const copyControl: ControlState = commands?.copyLink.control ?? { kind: "absent" };
  const copyReason = blockedReasonOf(copyControl);
  const actions = inspectorActionsOf(layout, state);
  const playable = frameArtboardModeOf(frame) !== null && onPlay !== undefined;
  const pageName =
    commands?.move.pages.find((entry) => entry.id === commands.move.pageId)?.name ??
    scene.pages?.find((entry) => entry.id === frame.page)?.name ??
    scene.pages?.[0]?.name ??
    "Page 1";
  const lockValue = (commands?.lock.pressed ?? frame.locked === true) ? "Locked" : "Not locked";
  return (
    <>
      {sections.includes("size") ? (
        <InspectorSection id="size" title={SECTION_TITLES.size} readOnly>
          <PropertyGrid>
            <PropertyRow label="W">
              <ReadOnlyValue value={frame.w} />
            </PropertyRow>
            <PropertyRow label="H">
              <ReadOnlyValue value={frame.h} />
            </PropertyRow>
          </PropertyGrid>
        </InspectorSection>
      ) : null}
      {sections.includes("arrange") ? (
        <InspectorSection id="arrange" title={SECTION_TITLES.arrange} readOnly={state === "old-version"}>
          {state === "old-version" ? (
            <PropertyGrid>
              <PropertyRow label="Page">
                <ReadOnlyValue value={pageName} />
              </PropertyRow>
              <PropertyRow label="Lock artboard">
                <ReadOnlyValue value={lockValue} />
              </PropertyRow>
            </PropertyGrid>
          ) : (
            <div className="flex flex-col gap-3">
              {moveControl.kind === "absent" ? null : (
                <PropertyRow label="Page">
                  <Select
                    label="Page"
                    value={commands?.move.pageId ?? ""}
                    options={(commands?.move.pages ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
                    search={(commands?.move.pages.length ?? 0) > 8 ? "Search pages" : undefined}
                    disabled={commands === null || moveControl.kind !== "enabled" || commands.move.pages.length < 2}
                    onChange={(next) => {
                      if (commands !== null && moveControl.kind === "enabled") commands.move.run(next);
                    }}
                  />
                  {moveReason === null ? null : <p className="mt-1 mb-0 text-[12px] text-fg-subtle">{moveReason}</p>}
                </PropertyRow>
              )}
              <LockSwitch
                checked={commands?.lock.pressed ?? false}
                disabled={!canToggleLock}
                reason={lockReason}
                onChange={() => {
                  if (canToggleLock && commands !== null) commands.lock.run();
                }}
              />
            </div>
          )}
        </InspectorSection>
      ) : null}
      {sections.includes("export") && layout === "A1" && downloadControl.kind !== "absent" ? (
        <InspectorSection id="export" title={SECTION_TITLES.export}>
          <div className="flex flex-col gap-2">
            <div className="flex min-w-0 items-center gap-2">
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
              <ToolbarButton
                label="Download PNG"
                icon="down"
                size="sm"
                showLabel
                className="@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3"
                disabledReason={commands?.download.pending ? "Exporting…" : (downloadReason ?? undefined)}
                onClick={() => commands?.download.run(scale)}
              />
            </div>
            {downloadReason === null ? null : <p className="m-0 text-[12px] text-fg-subtle">{downloadReason}</p>}
            {(commands?.download.notice ?? null) === null ? null : (
              <p role="status" className="m-0 text-[12px] text-fg-muted">
                {commands?.download.notice}
              </p>
            )}
            {(commands?.download.error ?? null) === null ? null : (
              <p role="alert" className="m-0 text-[12px] text-danger-text">
                {commands?.download.error}
              </p>
            )}
          </div>
        </InspectorSection>
      ) : null}
      {!sections.includes("actions") || actions.length === 0 ? null : (
        <InspectorSection id="actions" title={SECTION_TITLES.actions}>
          <ActionRows
            actions={actions}
            orderReason={blockedReasonOf(arrange)}
            copyReason={copyReason}
            copyNotice={commands?.copyLink.notice ?? null}
            onCopy={() => {
              if (commands !== null && commands.copyLink.control.kind === "enabled") void commands.copyLink.run();
            }}
            playable={playable}
            onPlay={() => {
              if (frameArtboardModeOf(frame) !== null) onPlay?.(frame.id);
            }}
          />
        </InspectorSection>
      )}
    </>
  );
}

function LockSwitch({
  checked,
  disabled,
  reason,
  onChange,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly reason: string | null;
  readonly onChange: () => void;
}) {
  const labelId = useId();
  const reasonId = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span id={labelId} className="text-[12px] text-fg-muted">
          Lock artboard
        </span>
        <Switch
          aria-labelledby={labelId}
          aria-describedby={reason === null ? undefined : reasonId}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      </div>
      {reason === null ? null : (
        <p id={reasonId} className="m-0 text-[12px] text-fg-subtle">
          {reason}
        </p>
      )}
    </div>
  );
}

function ActionRows({
  actions,
  orderReason,
  copyReason,
  copyNotice,
  onCopy,
  playable,
  onPlay,
  onBringToFront,
  onSendToBack,
  onDelete,
}: {
  readonly actions: readonly string[];
  readonly orderReason: string | null;
  readonly copyReason: string | null;
  readonly copyNotice?: string | null;
  readonly onCopy?: () => void;
  readonly playable?: boolean;
  readonly onPlay?: () => void;
  readonly onBringToFront?: () => void;
  readonly onSendToBack?: () => void;
  readonly onDelete?: () => void;
}) {
  const hasOrder = actions.includes("order");
  const hasDelete = actions.includes("delete");
  const hasCopy = actions.includes("copy-link");
  const hasPlay = actions.includes("play");
  const reason = hasOrder || hasDelete ? orderReason : copyReason;
  const size = "@max-[681px]:h-11 @max-[681px]:min-w-11 @max-[681px]:px-3";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {hasCopy ? (
          <ToolbarButton
            label="Copy link"
            icon="link"
            size="sm"
            showLabel
            className={size}
            disabledReason={copyReason ?? undefined}
            onClick={onCopy}
          />
        ) : null}
        {hasPlay && playable === true ? (
          <ToolbarButton label="Play" icon="play" size="sm" showLabel className={size} onClick={onPlay} />
        ) : null}
        {hasOrder ? (
          <>
            <ToolbarButton
              label="Bring to front"
              icon="front"
              size="sm"
              showLabel
              className={size}
              disabledReason={orderReason ?? undefined}
              onClick={onBringToFront}
            />
            <ToolbarButton
              label="Send to back"
              icon="back"
              size="sm"
              showLabel
              className={size}
              disabledReason={orderReason ?? undefined}
              onClick={onSendToBack}
            />
          </>
        ) : null}
        {hasDelete ? (
          <ToolbarButton
            label="Delete"
            icon="trash"
            tone="danger"
            shortcut="Del"
            size="sm"
            showLabel
            className={size}
            disabledReason={orderReason ?? undefined}
            onClick={onDelete}
          />
        ) : null}
      </div>
      {copyNotice === null || copyNotice === undefined ? null : (
        <p role="status" className="m-0 text-[12px] text-fg-muted">
          {copyNotice}
        </p>
      )}
      {reason === null ? null : <p className="m-0 text-[12px] text-fg-subtle">{reason}</p>}
    </div>
  );
}

function PositionSection({ nodes }: { readonly nodes: readonly SceneCanvasNode[] }) {
  const x = sharedValueOf(nodes.map((node) => node.x));
  const y = sharedValueOf(nodes.map((node) => node.y));
  const w = sharedValueOf(nodes.map((node) => node.w));
  const h = sharedValueOf(nodes.map((node) => node.h));
  return (
    <InspectorSection id="position" title={SECTION_TITLES.position} readOnly>
      <PropertyGrid>
        {(
          [
            ["X", x],
            ["Y", y],
            ["W", w],
            ["H", h],
          ] as const
        ).map(([label, value]) => (
          <PropertyRow key={label} label={label} mixed={value.mixed}>
            <ReadOnlyValue value={value.mixed ? "Mixed" : value.value} />
          </PropertyRow>
        ))}
      </PropertyGrid>
    </InspectorSection>
  );
}

function AnnotationSection({
  node,
  scene,
}: {
  readonly node: SceneCanvasNode & { type: "text" };
  readonly scene: Scene;
}) {
  const annotation = (
    node as { readonly annotation?: { readonly kind?: string; readonly targets?: readonly string[] } }
  ).annotation;
  const kind = annotation?.kind === "title" ? "Title" : "Note";
  const names = (annotation?.targets ?? []).flatMap((id) => {
    const frame = scene.frames.find((entry) => entry.id === id);
    return frame === undefined ? [] : [frame.name];
  });
  return (
    <InspectorSection id="annotation" title={SECTION_TITLES.annotation} readOnly>
      <PropertyGrid>
        <PropertyRow label="Kind">
          <ReadOnlyValue value={kind} />
        </PropertyRow>
        <PropertyRow label="Artboards">
          <ReadOnlyValue value={names.length === 0 ? "None" : names.join(", ")} />
        </PropertyRow>
      </PropertyGrid>
    </InspectorSection>
  );
}

function RectSections({
  nodes,
  write,
  access,
  state,
  control,
}: {
  readonly nodes: readonly SceneCanvasNode[];
  readonly write: (edit: (scene: Scene, control: ControlState) => Scene | null) => void;
  readonly access: CanvasAccess;
  readonly state: InspectorState;
  readonly control: ControlState;
}) {
  const rects = nodes.filter((node): node is SceneCanvasNode & { type: "rect" } => node.type === "rect");
  const fills = sharedValueOf(rects.map((node) => node.fill));
  const radii = sharedValueOf(rects.map((node) => node.radius ?? 0));
  const ids = rects.map((node) => node.id);
  const fieldPrefix = ids.join(",");
  const maxRadius = Math.min(...rects.map((node) => Math.min(node.w, node.h) / 2));
  const readOnly = readOnlySectionOf(access, state);
  const disabled = control.kind !== "enabled";
  return (
    <InspectorSection id="appearance" title={SECTION_TITLES.appearance} readOnly={readOnly}>
      {readOnly ? (
        <PropertyGrid>
          <PropertyRow label="Fill" mixed={fills.mixed}>
            <ReadOnlyValue value={fills.mixed ? "Mixed" : fills.value} />
          </PropertyRow>
          <PropertyRow label="Radius" mixed={radii.mixed}>
            <ReadOnlyValue value={radii.mixed ? "Mixed" : radii.value} />
          </PropertyRow>
        </PropertyGrid>
      ) : (
        <PropertyGrid>
          <PropertyRow label="Fill" mixed={fills.mixed}>
            <ColorField
              name={`fill:${fieldPrefix}`}
              label="Fill"
              value={fills.mixed ? "" : (fills.value ?? "#000000")}
              disabled={disabled}
              onChange={(value) => write((scene, editControl) => setRectFill(scene, ids, value, editControl))}
            />
          </PropertyRow>
          <PropertyRow label="Radius" mixed={radii.mixed}>
            <NumberField
              fieldKey={`radius:${fieldPrefix}`}
              label="Radius"
              value={radii.value ?? 0}
              min={RADIUS_MIN}
              max={Number.isFinite(maxRadius) ? maxRadius : undefined}
              disabled={disabled}
              onCommit={(value) => write((scene, editControl) => setRectRadius(scene, ids, value, editControl))}
            />
          </PropertyRow>
        </PropertyGrid>
      )}
    </InspectorSection>
  );
}

function ContentSection({
  texts,
  write,
  access,
  state,
  control,
}: {
  readonly texts: readonly (SceneCanvasNode & { type: "text" })[];
  readonly write: (edit: (scene: Scene, control: ControlState) => Scene | null) => void;
  readonly access: CanvasAccess;
  readonly state: InspectorState;
  readonly control: ControlState;
}) {
  const readOnly = readOnlySectionOf(access, state);
  const single = texts.length === 1 ? (texts[0] as SceneCanvasNode & { type: "text" }) : null;
  if (single === null) return null;
  const ids = texts.map((node) => node.id);
  const fieldPrefix = ids.join(",");
  return (
    <InspectorSection id="content" title={SECTION_TITLES.content} readOnly={readOnly}>
      {readOnly ? (
        <PropertyRow label="Content">
          <ReadOnlyValue value={single.text} />
        </PropertyRow>
      ) : (
        <PropertyRow label="Content">
          <ContentField
            fieldKey={`text-content:${fieldPrefix}`}
            label="Content"
            value={single.text}
            disabled={control.kind !== "enabled"}
            onCommit={(value) => write((sc, editControl) => setTextContent(sc, ids, value, editControl))}
          />
        </PropertyRow>
      )}
    </InspectorSection>
  );
}

function TypographySection({
  nodes,
  write,
  access,
  state,
  control,
}: {
  readonly nodes: readonly SceneCanvasNode[];
  readonly write: (edit: (scene: Scene, control: ControlState) => Scene | null) => void;
  readonly access: CanvasAccess;
  readonly state: InspectorState;
  readonly control: ControlState;
}) {
  const texts = nodes.filter((node): node is SceneCanvasNode & { type: "text" } => node.type === "text");
  const ids = texts.map((node) => node.id);
  const fieldPrefix = ids.join(",");
  const readOnly = readOnlySectionOf(access, state);
  const defaults = defaultsLabelOf(nodes);
  const disabled = control.kind !== "enabled";
  return (
    <InspectorSection id="typography" title={SECTION_TITLES.typography} readOnly={readOnly} defaultsLabel={defaults}>
      {texts.length > 1 ? (
        <p className="m-0 mb-2 text-[12px] leading-[1.45] text-fg-muted">
          Content differs. Select one object to edit its text.
        </p>
      ) : null}
      <TextFieldRows
        nodes={texts}
        disabled={disabled}
        readOnly={readOnly}
        fieldPrefix={fieldPrefix}
        onChange={(field, value) => {
          if (field === "size") write((sc, editControl) => setTextSize(sc, ids, Number(value), editControl));
          else if (field === "weight") write((sc, editControl) => setTextWeight(sc, ids, Number(value), editControl));
          else if (field === "color") write((sc, editControl) => setTextColor(sc, ids, String(value), editControl));
          else write((sc, editControl) => setTextAlign(sc, ids, value as TextAlign, editControl));
        }}
      />
    </InspectorSection>
  );
}

function ImageSections({ nodes }: { readonly nodes: readonly SceneCanvasNode[] }) {
  const images = nodes.filter((node): node is SceneCanvasNode & { type: "image" } => node.type === "image");
  const assets = sharedValueOf(
    images.map((node) => {
      const name = (node as { readonly name?: unknown }).name;
      return typeof name === "string" && name.trim() !== "" ? name.trim() : node.assetId.slice(0, 12);
    }),
  );
  return (
    <InspectorSection id="image" title={SECTION_TITLES.image} readOnly>
      <PropertyGrid>
        <PropertyRow label="Asset" mixed={assets.mixed}>
          <ReadOnlyValue value={assets.mixed ? "Mixed" : assets.value} />
        </PropertyRow>
      </PropertyGrid>
    </InspectorSection>
  );
}

function PathSections({
  nodes,
  write,
  access,
  state,
  control,
}: {
  readonly nodes: readonly SceneCanvasNode[];
  readonly write: (edit: (scene: Scene, control: ControlState) => Scene | null) => void;
  readonly access: CanvasAccess;
  readonly state: InspectorState;
  readonly control: ControlState;
}) {
  const paths = nodes.filter((node): node is SceneCanvasNode & { type: "path" } => node.type === "path");
  const ids = paths.map((node) => node.id);
  const fieldPrefix = ids.join(",");
  const colors = sharedValueOf(paths.map((node) => node.stroke ?? "#111111"));
  const widths = sharedValueOf(paths.map((node) => node.strokeWidth ?? STROKE_WIDTH));
  const hasFill = paths.some((node) => node.fill !== undefined);
  const fill = sharedValueOf(paths.map((node) => node.fill ?? "None"));
  const readOnly = readOnlySectionOf(access, state);
  const disabled = control.kind !== "enabled";
  return (
    <InspectorSection id="stroke" title={SECTION_TITLES.stroke} readOnly={readOnly}>
      {readOnly ? (
        <PropertyGrid>
          <PropertyRow label="Stroke color" mixed={colors.mixed}>
            <ReadOnlyValue value={colors.mixed ? "Mixed" : colors.value} />
          </PropertyRow>
          <PropertyRow label="Stroke width" mixed={widths.mixed}>
            <ReadOnlyValue value={widths.mixed ? "Mixed" : widths.value} />
          </PropertyRow>
          {!hasFill ? null : (
            <PropertyRow label="Fill" mixed={fill.mixed}>
              <ReadOnlyValue value={fill.mixed ? "Mixed" : fill.value} />
            </PropertyRow>
          )}
        </PropertyGrid>
      ) : (
        <PropertyGrid>
          <PropertyRow label="Stroke color" mixed={colors.mixed}>
            <ColorField
              name={`stroke:${fieldPrefix}`}
              label="Stroke color"
              value={colors.mixed ? "" : (colors.value ?? "")}
              disabled={disabled}
              onChange={(value) => write((scene, editControl) => setPathStroke(scene, ids, value, editControl))}
            />
          </PropertyRow>
          <PropertyRow label="Stroke width" mixed={widths.mixed}>
            <NumberField
              fieldKey={`stroke-width:${fieldPrefix}`}
              label="Stroke width"
              value={widths.value ?? STROKE_WIDTH}
              min={PATH_WIDTH_MIN}
              max={PATH_WIDTH_MAX}
              disabled={disabled}
              onCommit={(value) => write((scene, editControl) => setPathStrokeWidth(scene, ids, value, editControl))}
            />
          </PropertyRow>
          {!hasFill ? null : (
            <PropertyRow label="Fill" mixed={fill.mixed}>
              <ReadOnlyValue value={fill.mixed ? "Mixed" : fill.value} />
            </PropertyRow>
          )}
        </PropertyGrid>
      )}
    </InspectorSection>
  );
}

function LoadingBody({ size }: { readonly size: { readonly w: number; readonly h: number } | null }) {
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="sr-only">
        Reading properties…
      </p>
      {size === null ? null : (
        <InspectorSection id="size" title={SECTION_TITLES.size} readOnly>
          <PropertyGrid>
            <PropertyRow label="W">
              <ReadOnlyValue value={size.w} />
            </PropertyRow>
            <PropertyRow label="H">
              <ReadOnlyValue value={size.h} />
            </PropertyRow>
          </PropertyGrid>
        </InspectorSection>
      )}
      <h3 className="m-0 text-[13px] font-semibold text-fg">Reading properties…</h3>
      <div aria-hidden="true" className="grid gap-3">
        {["w-full", "w-3/4", "w-full"].map((width, index) => (
          <span key={index} className={`inspector-skeleton-row block h-7 rounded-[8px] bg-surface ${width}`} />
        ))}
      </div>
    </div>
  );
}

function UnavailableNotice({
  reason,
  onTryAgain,
  onSelectArtboard,
}: {
  readonly reason: InspectorUnavailableReason;
  readonly onTryAgain?: () => void;
  readonly onSelectArtboard?: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-[8px] bg-surface px-3 py-2.5">
      <p className="m-0 text-[13px] text-fg">{inspectorUnavailableMessageOf(reason)}</p>
      <div className="flex flex-wrap gap-2">
        {reason === "deleted" ? null : (
          <Button variant="secondary" size="sm" onClick={onTryAgain}>
            Try again
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onSelectArtboard}>
          Select artboard
        </Button>
      </div>
    </div>
  );
}

export function InspectorPanel({
  selection,
  scene,
  access,
  oldVersion,
  locked,
  load,
  commands,
  arrange,
  elementSize = null,
  editScene,
  liveScene,
  onGoToCurrentVersion,
  onTryAgain,
  onSelectArtboard,
  onPlay,
  onBringToFront,
  onSendToBack,
  onDelete,
  interior = null,
  elementFrameId = null,
  runInteriorExport,
  writeCode = null,
  onSelectGraphic,
}: InspectorPanelProps) {
  const refusal = interior?.interiorWriteRefusal ?? null;
  const effectiveLocked = locked || writeCode === "frame_locked" || refusal?.reason === "frame_locked";
  const layout = inspectorLayoutOf({ selection, access, oldVersion, locked: effectiveLocked, load });
  const locatedElement = selection.kind === "element" ? htmlNodeAt(selection.snapshot, selection.nodeId) : null;
  const hereRefusal =
    refusal !== null &&
    selection.kind === "element" &&
    refusal.nodeId === selection.nodeId &&
    (elementFrameId === null || refusal.frameId === elementFrameId);
  const inlineRefusal =
    refusal !== null &&
    hereRefusal &&
    layout.state === "ready" &&
    layout.layout !== null &&
    htmlRefusalRowOf(layout.layout, layout.sections, refusal.property, locatedElement?.node.text.length ?? 0);
  const showRefusal = refusal !== null && refusal.reason !== "frame_locked" && !inlineRefusal;
  const refusalMessageId = useId().replace(/:/g, "");
  const pendingRefusalFocus = useRef<string | null>(null);
  useEffect(() => {
    if (refusal !== null) return;
    const property = pendingRefusalFocus.current;
    if (property === null) return;
    pendingRefusalFocus.current = null;
    if (selection.kind !== "element") return;
    const holders = Array.from(document.querySelectorAll<HTMLElement>("[data-inspector-property]")).filter(
      (entry) => entry.getAttribute("data-inspector-property") === property,
    );
    const holder = holders.find((entry) => entry.matches("input, textarea, select, [role='combobox']")) ?? holders[0];
    if (holder === undefined) return;
    const selector = "input, textarea, select, [role='combobox'], button";
    const target = holder.matches(selector) ? holder : holder.querySelector<HTMLElement>(selector);
    target?.focus({ preventScroll: true });
  }, [refusal, selection.kind]);
  const nodes = selection.kind === "nodes" ? selection.nodes : [];
  const ids = nodes.map((node) => node.id);
  const nodeBaseControl: ControlState =
    effectiveLocked && access === "edit" ? { kind: "blocked", reason: ARTBOARD_LOCKED_REASON } : arrange;
  const nodeControl = nodesEditControlOf(nodeBaseControl, scene, ids);
  const nodeReason = blockedReasonOf(nodeControl);
  const frame =
    selection.kind === "artboard"
      ? (selection.frame as SceneFrame)
      : selection.kind === "nodes" && nodes.length > 0
        ? ((scene.frames.find((entry) => frameNodesOf(entry).some((node) => node.id === nodes[0]?.id)) ??
            null) as SceneFrame | null)
        : null;
  const write = (edit: (sc: Scene) => Scene | null) => {
    const base = liveScene?.() ?? scene;
    const next = edit(base);
    if (next !== null) editScene(next);
  };
  const nodeWrite = (edit: (sc: Scene, control: ControlState) => Scene | null) => {
    write((base) => edit(base, nodeControl));
  };
  const actionsForNodes = inspectorActionsOf(layout.layout ?? "N2", layout.state);
  const frameActions =
    layout.layout === "A1" || layout.layout === "N1" ? inspectorActionsOf(layout.layout, layout.state) : [];
  const activeActions = selection.kind === "artboard" ? frameActions : actionsForNodes;
  const actionReason =
    selection.kind === "artboard"
      ? frame === null
        ? null
        : blockedReasonOf(frameEditControlOf(arrange, frame))
      : (nodeReason ?? blockedReasonOf(frame === null ? nodeControl : frameEditControlOf(arrange, frame)));
  const sizeKnown =
    elementSize !== null
      ? elementSize
      : selection.kind === "element"
        ? (() => {
            const located = htmlNodeAt(selection.snapshot, selection.nodeId);
            return located === null
              ? null
              : { w: Math.round(located.node.box.width), h: Math.round(located.node.box.height) };
          })()
        : layout.state === "loading" && selection.kind === "artboard"
          ? { w: selection.frame.w, h: selection.frame.h }
          : null;
  const body = () => {
    if (layout.state === "nothing" || selection.kind === "none")
      return <p className="m-0 text-[13px] text-fg-muted">Select an artboard or an element to see its properties.</p>;
    if (layout.state === "loading") return <LoadingBody size={sizeKnown} />;
    if (layout.layout === null) return null;
    if (selection.kind === "artboard") {
      return (
        <ArtboardSections
          layout={layout.layout}
          state={layout.state}
          sections={layout.sections}
          frame={selection.frame as SceneFrame}
          scene={scene}
          commands={commands}
          arrange={arrange}
          onPlay={onPlay}
        />
      );
    }
    if (selection.kind === "element") {
      const located = htmlNodeAt(selection.snapshot, selection.nodeId);
      if (located === null) return null;
      const elementFrame =
        elementFrameId === null ? null : (scene.frames.find((entry) => entry.id === elementFrameId) ?? null);
      const pageName =
        scene.pages?.find((page) => page.id === elementFrame?.page)?.name ?? scene.pages?.[0]?.name ?? "Canvas";
      return (
        <HtmlInspector
          node={located.node}
          located={located}
          snapshot={selection.snapshot}
          layout={layout.layout as never}
          state={layout.state}
          sections={layout.sections}
          scene={scene}
          access={access}
          oldVersion={oldVersion}
          locked={effectiveLocked}
          elementFrameId={elementFrameId}
          frameName={elementFrame?.name ?? null}
          artboardName={elementFrame?.name ?? null}
          pageName={pageName}
          interior={interior as HtmlInspectorInterior}
          runInteriorExport={runInteriorExport}
          onSelectGraphic={onSelectGraphic}
        />
      );
    }
    const sections = layout.sections;
    const singleText =
      nodes.length === 1 && nodes[0]?.type === "text" ? (nodes[0] as SceneCanvasNode & { type: "text" }) : null;
    const texts = nodes.filter((node): node is SceneCanvasNode & { type: "text" } => node.type === "text");
    return (
      <div className="flex flex-col gap-4">
        {sections.map((section) => {
          if (section === "position") return <PositionSection key={section} nodes={nodes} />;
          if (section === "appearance")
            return (
              <RectSections
                key={section}
                nodes={nodes}
                access={access}
                state={layout.state}
                control={nodeControl}
                write={nodeWrite}
              />
            );
          if (section === "content")
            return (
              <ContentSection
                key={section}
                texts={texts}
                access={access}
                state={layout.state}
                control={nodeControl}
                write={nodeWrite}
              />
            );
          if (section === "typography")
            return (
              <TypographySection
                key={section}
                nodes={nodes}
                access={access}
                state={layout.state}
                control={nodeControl}
                write={nodeWrite}
              />
            );
          if (section === "annotation")
            return singleText !== null && annotationKindOf(singleText) !== null ? (
              <AnnotationSection key={section} node={singleText} scene={scene} />
            ) : null;
          if (section === "image") return <ImageSections key={section} nodes={nodes} />;
          if (section === "stroke")
            return (
              <PathSections
                key={section}
                nodes={nodes}
                access={access}
                state={layout.state}
                control={nodeControl}
                write={nodeWrite}
              />
            );
          if (section === "summary")
            return (
              <InspectorSection key={section} id="summary" title={SECTION_TITLES.summary} readOnly>
                <p className="m-0 text-[13px] text-fg-muted">These objects have no properties in common.</p>
              </InspectorSection>
            );
          if (section === "actions")
            return (
              <InspectorSection key={section} id="actions" title={SECTION_TITLES.actions}>
                <ActionRows
                  actions={activeActions}
                  orderReason={actionReason}
                  copyReason={null}
                  onBringToFront={onBringToFront}
                  onSendToBack={onSendToBack}
                  onDelete={onDelete}
                />
              </InspectorSection>
            );
          return null;
        })}
      </div>
    );
  };
  return (
    <div
      key={selectionKeyOf(selection)}
      className="flex flex-col gap-4 pb-2"
      onFocusCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement && focusNeedsScroll(target)) target.scrollIntoView({ block: "nearest" });
      }}
    >
      {layout.state === "old-version" ? (
        <div className="flex flex-col gap-2 rounded-[8px] bg-surface px-3 py-2.5">
          <p className="m-0 text-[13px] text-fg">You’re viewing an old version.</p>
          <Button variant="secondary" size="sm" onClick={onGoToCurrentVersion}>
            Go to current version
          </Button>
        </div>
      ) : null}
      {layout.state === "locked" ? (
        <div className="flex flex-col gap-2 rounded-[8px] bg-surface px-3 py-2.5">
          <p className="m-0 text-[13px] text-fg">This artboard is locked.</p>
          {access === "edit" && commands !== null && commands.lock.control.kind === "enabled" ? (
            <Button variant="secondary" size="sm" onClick={() => commands.lock.run()}>
              Unlock artboard
            </Button>
          ) : null}
        </div>
      ) : null}
      {layout.state === "unavailable" && load.status === "unavailable" ? (
        <UnavailableNotice reason={load.reason} onTryAgain={onTryAgain} onSelectArtboard={onSelectArtboard} />
      ) : null}
      {showRefusal && refusal !== null ? (
        <RefusalNotice
          messageId={`${refusalMessageId}-top`}
          message={(() => {
            const message = interiorWriteRefusalTextOf(refusal.label, refusal.savedText, refusal.reason);
            return hereRefusal ? message : `${refusal.targetName}: ${message}`;
          })()}
          onTryAgain={() => {
            pendingRefusalFocus.current = refusal.property;
            void interior?.retryInteriorWrite?.();
          }}
          onUseSaved={() => {
            pendingRefusalFocus.current = refusal.property;
            interior?.useSavedInteriorValue?.();
          }}
        />
      ) : null}
      {body()}
    </div>
  );
}
