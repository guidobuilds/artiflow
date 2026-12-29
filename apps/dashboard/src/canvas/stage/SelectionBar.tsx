import {
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { InteriorInsertKind, InteriorStructureOp } from "@artiflow/domain/interior-insert";

import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton, toolbarButtonClass } from "@/components/ui/toolbar.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

import type { SurfaceArea } from "../canvas-zoom.ts";
import { INTERIOR_INSERT_ACTIONS } from "../interior-selection.ts";
import { PROPERTIES_PANEL_ID } from "../properties-target.ts";
import { SELECTION_LEAVE_ORDER, selectionOverflowOf, type SelectionOverflowAction } from "../selection-overflow.ts";
import type { SelectionAction, SelectionActionId, SelectionBarModel } from "../selection-actions.ts";
import type { ArtboardCommands } from "../hooks/useArtboardCommands.ts";
import { BAR_MARGIN, useBarPlacement } from "../hooks/useBarPlacement.ts";

const BUTTON_TOUCH = "@max-[681px]:h-11 @max-[681px]:min-w-11";

const LABEL: Record<SelectionActionId, string> = {
  "edit-text": "Edit text",
  insert: "Insert",
  duplicate: "Duplicate",
  "select-parent": "Select parent",
  delete: "Delete",
  properties: "Properties",
  lock: "Lock artboard",
  "move-page": "Move to page",
  "copy-link": "Copy link to this artboard",
  download: "Download PNG",
  front: "Bring to front",
  back: "Send to back",
};

const ICON: Record<SelectionActionId, Parameters<typeof Icon>[0]["name"]> = {
  "edit-text": "pencil",
  insert: "plus",
  duplicate: "copy",
  "select-parent": "parent",
  delete: "trash",
  properties: "sliders",
  lock: "lock",
  "move-page": "layers",
  "copy-link": "link",
  download: "down",
  front: "front",
  back: "back",
};

const duplicateShortcut = (): string =>
  typeof navigator !== "undefined" && /Win/i.test(navigator.platform ?? "") ? "Ctrl+D" : "⌘D";

const shortcutOf = (id: SelectionActionId): string | undefined =>
  id === "edit-text"
    ? "Enter"
    : id === "duplicate"
      ? duplicateShortcut()
      : id === "delete"
        ? "Del"
        : id === "properties"
          ? "I"
          : undefined;

const blockedReasonOf = (action: SelectionAction): string | undefined =>
  action.control.kind === "blocked" ? action.control.reason : undefined;

const isMenuAction = (id: SelectionActionId): boolean => id === "insert" || id === "move-page" || id === "download";

export type SelectionBarHandlers = {
  readonly onEditText: () => void;
  readonly onInsert: (kind: InteriorInsertKind) => void;
  readonly onStructure: (op: InteriorStructureOp) => void;
  readonly onSelectParent: () => void;
  readonly onToggleProperties: () => void;
  readonly onBringToFront: () => void;
  readonly onSendToBack: () => void;
  readonly onDelete: () => void;
  readonly onFocusStage: () => void;
};

type RenderedEntry =
  { readonly kind: "action"; readonly action: SelectionAction } | { readonly kind: "more"; readonly group: number };

export function SelectionBar({
  model,
  stage,
  selection,
  header = 0,
  hidden = false,
  busy = false,
  commands,
  handlers,
}: {
  readonly model: SelectionBarModel;
  readonly stage: RefObject<HTMLElement | null>;
  readonly selection: SurfaceArea | null;
  readonly header?: number;
  readonly hidden?: boolean;
  readonly busy?: boolean;
  readonly commands: ArtboardCommands | null;
  readonly handlers: SelectionBarHandlers;
}) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const moreProbeRef = useRef<HTMLSpanElement | null>(null);
  const separatorProbeRef = useRef<HTMLSpanElement | null>(null);
  const [stageWidth, setStageWidth] = useState<number | null>(null);
  const [layout, setLayout] = useState<{
    readonly key: string;
    readonly shown: readonly string[];
    readonly overflow: readonly string[];
  } | null>(null);
  const [focusInside, setFocusInside] = useState(false);
  const placementSide = useBarPlacement({
    stage,
    element: shellRef,
    selection,
    header,
    hidden,
  });
  useDismissLayer(focusInside, handlers.onFocusStage, DISMISS_LEVEL.selectionBar);

  useLayoutEffect(() => {
    const stageElement = stage.current;
    if (stageElement === null) return;
    const measure = () => {
      const next = stageElement.clientWidth;
      setStageWidth((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stageElement);
    return () => observer.disconnect();
  }, [stage]);

  const labels = model.actions.map((action) => `${action.id}:${LABEL[action.id]}`).join("|");
  const narrow = stageWidth !== null && stageWidth <= 680;
  const measureKey = `${labels}|${stageWidth ?? "none"}|${narrow ? "narrow" : "wide"}`;
  const needsMeasure = stageWidth !== null && (layout === null || layout.key !== measureKey);
  const allIds = model.actions.map((action) => action.id);
  const shownIds = needsMeasure ? allIds : (layout?.shown ?? allIds);
  const overflowIds = needsMeasure ? [] : (layout?.overflow ?? []);
  const shownSet = new Set(shownIds);
  const shownActions = model.actions.filter((action) => shownSet.has(action.id));
  const overflowActions = overflowIds.flatMap((id) => {
    const action = model.actions.find((entry) => entry.id === id);
    return action === undefined ? [] : [action];
  });

  useLayoutEffect(() => {
    if (!needsMeasure || stageWidth === null) return;
    const toolbar = toolbarRef.current;
    if (toolbar === null) return;
    const widths: Record<string, number> = {};
    for (const element of toolbar.querySelectorAll<HTMLElement>("[data-selection-action]")) {
      const id = element.dataset.selectionAction;
      if (id !== undefined) widths[id] = element.getBoundingClientRect().width;
    }
    const computed = getComputedStyle(toolbar);
    const gap = parseFloat(computed.columnGap || computed.gap || "0") || 0;
    const padding =
      (parseFloat(computed.paddingLeft || "0") || 0) +
      (parseFloat(computed.paddingRight || "0") || 0) +
      (parseFloat(computed.borderLeftWidth || "0") || 0) +
      (parseFloat(computed.borderRightWidth || "0") || 0);
    const separatorElement = separatorProbeRef.current?.firstElementChild;
    const separatorOuter =
      separatorElement instanceof HTMLElement
        ? separatorElement.getBoundingClientRect().width +
          (parseFloat(getComputedStyle(separatorElement).marginLeft || "0") || 0) +
          (parseFloat(getComputedStyle(separatorElement).marginRight || "0") || 0)
        : 7;
    const moreButton = moreProbeRef.current?.querySelector<HTMLButtonElement>("button") ?? null;
    const moreWidth = moreButton === null ? 32 : moreButton.getBoundingClientRect().width;
    const countElement = toolbar.querySelector<HTMLElement>("[data-selection-count]");
    const countWidth = countElement === null ? 0 : countElement.getBoundingClientRect().width + gap;
    const actions: SelectionOverflowAction[] = model.actions.map((action) => ({
      id: action.id,
      group: action.group,
      width: widths[action.id] ?? 0,
    }));
    const result = selectionOverflowOf({
      actions,
      gap,
      separatorWidth: separatorOuter + gap,
      padding: padding + countWidth,
      moreWidth,
      availableWidth: Math.max(0, stageWidth - BAR_MARGIN * 2),
      leaveOrder: SELECTION_LEAVE_ORDER[model.kind],
    });
    const same =
      layout !== null &&
      layout.key === measureKey &&
      layout.shown.length === result.shown.length &&
      layout.shown.every((id, index) => id === result.shown[index]) &&
      layout.overflow.length === result.overflow.length &&
      layout.overflow.every((id, index) => id === result.overflow[index]);
    if (!same) setLayout({ key: measureKey, shown: result.shown, overflow: result.overflow });
  }, [layout, measureKey, model.actions, model.kind, needsMeasure, stageWidth]);

  const several = model.kind === "items" && model.count !== null && model.count >= 2;
  const toolbarLabel = several ? `Actions for ${model.count} selected items` : `Actions for ${model.name}`;
  const menuSide = placementSide === "below" ? "bottom" : "top";
  const propertiesOpen = model.actions.some((action) => action.id === "properties" && action.pressed === true);
  const statusLine =
    commands === null || propertiesOpen
      ? null
      : commands.download.error !== null
        ? { role: "alert" as const, text: commands.download.error }
        : commands.download.pending
          ? { role: "status" as const, text: "Exporting…" }
          : commands.download.notice !== null
            ? { role: "status" as const, text: commands.download.notice }
            : commands.copyLink.notice !== null
              ? { role: "status" as const, text: commands.copyLink.notice }
              : null;

  const focusStageAfter = (run: () => void) => () => {
    run();
    handlers.onFocusStage();
  };

  const simpleAction = (action: SelectionAction): (() => void) => {
    if (action.id === "edit-text") return handlers.onEditText;
    if (action.id === "duplicate") return () => handlers.onStructure("duplicate");
    if (action.id === "select-parent") return handlers.onSelectParent;
    if (action.id === "delete") return focusStageAfter(handlers.onDelete);
    if (action.id === "properties") return handlers.onToggleProperties;
    if (action.id === "lock") return () => commands?.lock.run();
    if (action.id === "copy-link") return () => void commands?.copyLink.run();
    if (action.id === "front") return handlers.onBringToFront;
    if (action.id === "back") return handlers.onSendToBack;
    return () => {};
  };

  const insertItems = (disabledReason: string | undefined) =>
    INTERIOR_INSERT_ACTIONS.map((entry) => (
      <DropdownMenuItem
        key={entry.id}
        icon={entry.icon}
        disabledReason={disabledReason}
        onSelect={() => handlers.onInsert(entry.id)}
      >
        {entry.label}
      </DropdownMenuItem>
    ));

  const movePageItems = () => (
    <DropdownMenuRadioGroup value={commands?.move.pageId ?? ""}>
      {(commands?.move.pages ?? []).map((page) => (
        <DropdownMenuRadioItem
          key={page.id}
          value={page.id}
          onSelect={focusStageAfter(() => commands?.move.run(page.id))}
        >
          {page.name}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );

  const downloadItems = (disabledReason: string | undefined) =>
    ([1, 2] as const).map((scale) => (
      <DropdownMenuItem key={scale} disabledReason={disabledReason} onSelect={() => void commands?.download.run(scale)}>
        {scale}x
      </DropdownMenuItem>
    ));

  const menuDisabled = (action: SelectionAction): string | undefined => {
    const blocked = blockedReasonOf(action);
    if (blocked !== undefined) return blocked;
    if (action.id === "download" && commands?.download.pending === true) return "Exporting…";
    return undefined;
  };

  const renderMenu = (action: SelectionAction, trigger: ReactElement) => {
    const disabled = menuDisabled(action);
    const children =
      action.id === "insert"
        ? insertItems(disabled)
        : action.id === "move-page"
          ? movePageItems()
          : downloadItems(disabled);
    const label = LABEL[action.id];
    return (
      <DropdownMenu key={action.id} label={label} side={menuSide} trigger={trigger}>
        {children}
      </DropdownMenu>
    );
  };

  const renderTrigger = (action: SelectionAction, inMore: boolean) => {
    const label = LABEL[action.id];
    const disabled = menuDisabled(action);
    if (inMore) {
      return (
        <DropdownMenuSub key={action.id}>
          <DropdownMenuSubTrigger
            icon={ICON[action.id]}
            disabled={action.control.kind !== "enabled"}
            disabledReason={disabled}
          >
            {label}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent label={label}>
            {action.id === "insert"
              ? insertItems(disabled)
              : action.id === "move-page"
                ? movePageItems()
                : downloadItems(disabled)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      );
    }
    const trigger = (
      <ToolbarButton
        data-selection-action={action.id}
        label={label}
        icon={ICON[action.id]}
        trailing={<Icon name="chev" className="size-3" />}
        size="sm"
        className={BUTTON_TOUCH}
        disabledReason={disabled}
      />
    );
    return renderMenu(action, trigger);
  };

  const entries: RenderedEntry[] = shownActions.map((action) => ({ kind: "action" as const, action }));
  if (overflowActions.length > 0) {
    const propertiesIndex = entries.findIndex((entry) => entry.kind === "action" && entry.action.id === "properties");
    const group =
      propertiesIndex >= 0 && entries[propertiesIndex]?.kind === "action"
        ? (entries[propertiesIndex] as { readonly action: SelectionAction }).action.group
        : entries[entries.length - 1]?.kind === "action"
          ? (entries[entries.length - 1] as { readonly action: SelectionAction }).action.group
          : 0;
    const moreEntry: RenderedEntry = { kind: "more", group };
    if (propertiesIndex >= 0) entries.splice(propertiesIndex, 0, moreEntry);
    else entries.push(moreEntry);
  }

  const rendered = entries.flatMap((entry, index) => {
    const group = entry.kind === "action" ? entry.action.group : entry.group;
    const previous = entries[index - 1];
    const previousGroup =
      previous === undefined ? null : previous.kind === "action" ? previous.action.group : previous.group;
    const separator =
      previous !== undefined && previousGroup !== group ? (
        <span key={`separator-${index}`} aria-hidden="true" className="mx-[3px] h-5 w-px shrink-0 bg-line-strong" />
      ) : null;
    if (entry.kind === "more") {
      const more = (
        <DropdownMenu
          key="more"
          label="More"
          side={menuSide}
          trigger={
            <ToolbarButton
              label="More"
              icon="more"
              size="sm"
              className={BUTTON_TOUCH}
              trailing={<Icon name="chev" className="size-3" />}
            />
          }
        >
          {overflowActions.map((action) =>
            isMenuAction(action.id) ? (
              renderTrigger(action, true)
            ) : (
              <DropdownMenuItem
                key={action.id}
                icon={ICON[action.id]}
                shortcut={shortcutOf(action.id)}
                danger={action.id === "delete"}
                disabledReason={blockedReasonOf(action)}
                onSelect={simpleAction(action)}
              >
                {LABEL[action.id]}
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenu>
      );
      return separator === null ? [more] : [separator, more];
    }
    const action = entry.action;
    const disabled = blockedReasonOf(action);
    const button = isMenuAction(action.id) ? (
      renderTrigger(action, false)
    ) : (
      <ToolbarButton
        key={action.id}
        data-selection-action={action.id}
        label={LABEL[action.id]}
        icon={ICON[action.id]}
        shortcut={shortcutOf(action.id)}
        tone={action.id === "delete" ? "danger" : "default"}
        pressed={action.pressed}
        size="sm"
        className={BUTTON_TOUCH}
        disabledReason={disabled}
        onClick={simpleAction(action)}
        aria-controls={action.id === "properties" ? PROPERTIES_PANEL_ID : undefined}
      />
    );
    return separator === null ? [button] : [separator, button];
  });

  const wrapperProps = {
    ref: shellRef,
    "data-selection-bar": model.kind,
    className: "canvas-selection-bar-shell pointer-events-auto absolute z-[4] w-max max-w-full",
    style: { visibility: "hidden" as const },
    inert: placementSide === null ? true : undefined,
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => event.stopPropagation(),
    onDoubleClick: (event: MouseEvent<HTMLDivElement>) => event.stopPropagation(),
    onFocus: () => setFocusInside(true),
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setFocusInside(false);
    },
  };

  const statusNode =
    statusLine === null ? null : (
      <p
        role={statusLine.role}
        className={cn(
          "m-0 w-fit max-w-[260px] rounded-[7px] bg-bg-raised px-2 py-1 text-[12px] shadow-floating",
          statusLine.role === "alert" ? "text-danger-text" : "text-fg-muted",
        )}
      >
        {statusLine.text}
      </p>
    );

  return (
    <div {...wrapperProps}>
      {placementSide === "above" ? statusNode : null}
      <Toolbar
        ref={toolbarRef}
        label={toolbarLabel}
        floating
        className="canvas-selection-bar"
        aria-busy={busy ? true : undefined}
      >
        {several ? (
          <span
            data-selection-count=""
            className="inline-flex h-8 shrink-0 items-center px-1.5 text-[13px] text-fg-muted tabular-nums @max-[681px]:h-11"
          >
            {model.count} selected
          </span>
        ) : null}
        {rendered}
      </Toolbar>
      {placementSide !== "above" ? statusNode : null}
      {needsMeasure ? (
        <div
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 flex items-center gap-0.5"
        >
          <span ref={moreProbeRef} className="inline-flex">
            <button type="button" tabIndex={-1} className={cn(toolbarButtonClass("sm"), BUTTON_TOUCH)}>
              <Icon name="more" className="size-[18px]" />
            </button>
          </span>
          <span ref={separatorProbeRef} className="inline-flex">
            <span className="mx-[3px] h-5 w-px shrink-0 bg-line-strong" />
          </span>
        </div>
      ) : null}
    </div>
  );
}
