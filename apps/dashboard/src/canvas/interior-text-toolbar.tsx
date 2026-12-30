import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";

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
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Toolbar, ToolbarButton, toolbarButtonClass } from "@/components/ui/toolbar.tsx";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

import type { SurfaceArea } from "./canvas-zoom.ts";
import { useActionOverflow } from "./hooks/useActionOverflow.ts";
import { useBarPlacement } from "./hooks/useBarPlacement.ts";
import { COLOR_SWATCHES } from "./inspector/ColorField.tsx";
import { interiorColorHexOf } from "./interior-appearance-markup.ts";
import type { InteriorTextEdit } from "./interior-selection.ts";
import { SELECTION_LEAVE_ORDER } from "./selection-overflow.ts";

const BUTTON_TOUCH = "@max-[681px]:h-11 @max-[681px]:min-w-11";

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

type TextActionId =
  "style" | "bold" | "italic" | "underline" | "strike" | "color" | "link" | "alignment" | "lists" | "done";

type TextActionDescriptor = { readonly id: TextActionId; readonly group: number };

const TEXT_ACTIONS: readonly TextActionDescriptor[] = [
  { id: "style", group: 0 },
  { id: "bold", group: 1 },
  { id: "italic", group: 1 },
  { id: "underline", group: 1 },
  { id: "strike", group: 1 },
  { id: "color", group: 2 },
  { id: "link", group: 2 },
  { id: "alignment", group: 3 },
  { id: "lists", group: 3 },
  { id: "done", group: 4 },
];

const labelOf = (id: InteriorTextControlId): string =>
  INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === id)?.label ?? id;

const hexOf = (value: string): string => interiorColorHexOf(value) ?? INTERIOR_TEXT_DEFAULT_COLOR;

const keepTextFocus = (event: PointerEvent) => event.preventDefault();

const inputClass =
  "h-8 min-w-0 flex-1 rounded-[7px] border border-line-strong bg-bg px-2 text-[12.5px] text-fg outline-none focus:border-fg-muted";

export function InteriorTextToolbar({
  edit,
  stage,
  selection,
  onFormat,
  onStop,
}: {
  edit: InteriorTextEdit;
  stage: RefObject<HTMLElement | null>;
  selection: SurfaceArea | null;
  onFormat: (format: InteriorTextFormat) => void;
  onStop: () => void;
}) {
  const state: InteriorTextState | null = edit.state;
  const [error, setError] = useState<string | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const colorButtonRef = useRef<HTMLButtonElement | null>(null);
  const linkButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const colorReturnRef = useRef<HTMLElement | null>(null);
  const linkReturnRef = useRef<HTMLElement | null>(null);
  const placementSide = useBarPlacement({ stage, element: shellRef, selection });
  const styleValue = state === null ? "" : interiorTextControlStateOf("style", state).value;
  const styleLabel =
    state === null
      ? ""
      : (INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === "style")?.options?.find(
          (option) => option.value === styleValue,
        )?.label ?? state.tag);
  const linked = state !== null && interiorTextControlStateOf("link", state).pressed;
  const overflow = useActionOverflow({
    stage,
    attribute: "data-text-action",
    actions: TEXT_ACTIONS,
    leaveOrder: SELECTION_LEAVE_ORDER.text,
    labelKey: state === null ? "opening" : `${styleLabel}|${linked ? "linked" : "plain"}`,
    ready: state !== null,
  });
  const narrow = overflow.narrow;
  const needsMeasure = overflow.needsMeasure;
  const overflowIds = overflow.overflow;
  const shownSet = new Set(overflow.shown);
  const overflowSet = new Set(overflowIds);

  const wrapperProps = {
    ref: shellRef,
    "data-text-bar": state === null ? "opening" : "editing",
    className: "canvas-text-bar-shell pointer-events-auto absolute z-[4] w-max max-w-full",
    style: { visibility: "hidden" as const },
    inert: placementSide === null ? true : undefined,
    tabIndex: -1,
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => event.stopPropagation(),
    onDoubleClick: (event: MouseEvent<HTMLDivElement>) => event.stopPropagation(),
  };

  if (state === null) {
    return (
      <FloatingDismissLevel.Provider value={DISMISS_LEVEL.textEditPopover}>
        <div {...wrapperProps}>
          <Toolbar label="Text editing" floating className="canvas-text-bar">
            <span role="status" className="px-2 text-[12.5px] text-fg-muted">
              Opening the text…
            </span>
            <ToolbarButton
              label="Done"
              icon="check"
              shortcut="Esc"
              showLabel={!narrow}
              onClick={onStop}
              size="sm"
              className={BUTTON_TOUCH}
            />
          </Toolbar>
        </div>
      </FloatingDismissLevel.Provider>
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

  const colour = hexOf(state.color);
  const align = ALIGN.find((entry) => interiorTextControlStateOf(entry.id, state).pressed) ?? ALIGN[0]!;
  const list = LISTS.find((entry) => interiorTextControlStateOf(entry.id, state).pressed);
  const linkLabel = linked ? "Edit link" : "Add link";
  const menuSide: "top" | "bottom" =
    placementSide === "below" ? "bottom" : placementSide === "above" ? "top" : "bottom";

  const markOf = (id: InteriorTextControlId): IconName => MARKS.find((entry) => entry.id === id)?.icon ?? "bold";

  const colorForm = (
    <>
      <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Swatches">
        {COLOR_SWATCHES.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={swatch}
            aria-pressed={swatch === colour}
            className={cn(
              "cursor-pointer rounded-[5px] border border-line-strong",
              narrow ? "size-11" : "size-6",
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
        className={cn(inputClass, narrow && "h-11", "mt-2.5 w-full font-mono uppercase")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (apply("color", event.currentTarget.value)) setColorOpen(false);
        }}
      />
    </>
  );

  const linkForm = (
    <>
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
          className={cn(inputClass, narrow && "h-11")}
        />
        <Button size="sm" type="submit" className={narrow ? "h-11" : undefined}>
          Apply
        </Button>
      </form>
      {linked ? (
        <button
          type="button"
          className={cn(
            "mt-2 cursor-pointer text-[12px] text-danger-text hover:underline",
            narrow && "min-h-11 min-w-11",
          )}
          onClick={() => {
            if (apply("link", "")) setLinkOpen(false);
          }}
        >
          Remove link
        </button>
      ) : null}
    </>
  );

  const openColorFromMore = () => {
    colorReturnRef.current = moreButtonRef.current ?? shellRef.current;
    setColorOpen(true);
  };

  const openLinkFromMore = () => {
    linkReturnRef.current = moreButtonRef.current ?? shellRef.current;
    setLinkOpen(true);
  };

  const colorPopoverProps = {
    label: "Text colour",
    open: colorOpen,
    onOpenChange: setColorOpen,
    side: menuSide,
    returnFocus: colorReturnRef,
    className: "w-[188px]",
    children: colorForm,
  };
  const linkPopoverProps = {
    label: "Link",
    open: linkOpen,
    onOpenChange: setLinkOpen,
    side: menuSide,
    returnFocus: linkReturnRef,
    className: "w-[280px]",
    children: linkForm,
  };

  const renderMoreItems = () =>
    TEXT_ACTIONS.filter((action) => overflowSet.has(action.id)).map((action) => {
      const id = action.id;
      if (id === "italic" || id === "underline" || id === "strike") {
        return (
          <DropdownMenuCheckboxItem
            key={id}
            checked={interiorTextControlStateOf(id, state).pressed}
            onSelect={() => apply(id, "")}
          >
            {labelOf(id)}
          </DropdownMenuCheckboxItem>
        );
      }
      if (id === "color") {
        return (
          <DropdownMenuItem key={id} onSelect={openColorFromMore}>
            Text colour
          </DropdownMenuItem>
        );
      }
      if (id === "link") {
        return (
          <DropdownMenuItem key={id} onSelect={openLinkFromMore}>
            {linkLabel}
          </DropdownMenuItem>
        );
      }
      if (id === "alignment") {
        return (
          <DropdownMenuSub key={id}>
            <DropdownMenuSubTrigger>Alignment</DropdownMenuSubTrigger>
            <DropdownMenuSubContent label="Alignment">
              <DropdownMenuRadioGroup value={align.id}>
                {ALIGN.map((entry) => (
                  <DropdownMenuRadioItem key={entry.id} value={entry.id} onSelect={() => apply(entry.id, "")}>
                    {labelOf(entry.id)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      }
      if (id === "lists") {
        return (
          <DropdownMenuSub key={id}>
            <DropdownMenuSubTrigger>Lists</DropdownMenuSubTrigger>
            <DropdownMenuSubContent label="Lists">
              <DropdownMenuRadioGroup value={list?.id ?? ""}>
                {LISTS.map((entry) => (
                  <DropdownMenuRadioItem key={entry.id} value={entry.id} onSelect={() => apply(entry.id, "")}>
                    {labelOf(entry.id)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      }
      return null;
    });

  type TextEntry =
    | { readonly kind: "action"; readonly action: TextActionDescriptor }
    | { readonly kind: "more"; readonly group: number };

  const shownActions = TEXT_ACTIONS.filter((action) => shownSet.has(action.id));
  const entries: readonly TextEntry[] =
    overflowIds.length === 0
      ? shownActions.map((action) => ({ kind: "action" as const, action }))
      : (() => {
          const list: TextEntry[] = shownActions.map((action) => ({ kind: "action" as const, action }));
          const doneIndex = list.findIndex((entry) => entry.kind === "action" && entry.action.id === "done");
          const more: TextEntry = { kind: "more", group: 4 };
          if (doneIndex >= 0) list.splice(doneIndex, 0, more);
          else list.push(more);
          return list;
        })();

  const rendered = entries.flatMap((entry, index) => {
    const previous = entries[index - 1];
    const group = entry.kind === "action" ? entry.action.group : entry.group;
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
          touch={narrow}
          trigger={
            <ToolbarButton
              ref={moreButtonRef}
              label="More"
              icon="more"
              size="sm"
              className={BUTTON_TOUCH}
              trailing={<Icon name="chev" className="size-3" />}
            />
          }
        >
          {renderMoreItems()}
        </DropdownMenu>
      );
      return separator === null ? [more] : [separator, more];
    }
    const action = entry.action;
    if (action.id === "style") {
      const style = INTERIOR_TEXT_TOOLBAR.find((entry) => entry.id === "style");
      const node = (
        <DropdownMenu
          key="style"
          label="Text style"
          side={menuSide}
          touch={narrow}
          trigger={
            <ToolbarButton
              data-text-action="style"
              label="Text style"
              showLabel={false}
              className={cn("w-auto px-2", BUTTON_TOUCH)}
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
      );
      return separator === null ? [node] : [separator, node];
    }
    if (action.id === "bold" || action.id === "italic" || action.id === "underline" || action.id === "strike") {
      const markId: InteriorTextControlId = action.id;
      const node = (
        <ToolbarButton
          key={markId}
          data-text-action={markId}
          label={labelOf(markId)}
          icon={markOf(markId)}
          pressed={interiorTextControlStateOf(markId, state).pressed}
          onPointerDown={keepTextFocus}
          onClick={() => apply(markId, "")}
          size="sm"
          className={BUTTON_TOUCH}
        />
      );
      return separator === null ? [node] : [separator, node];
    }
    if (action.id === "color") {
      const node = (
        <Popover
          key="color"
          {...colorPopoverProps}
          trigger={
            <ToolbarButton
              data-text-action="color"
              ref={colorButtonRef}
              label="Text colour"
              onClick={() => {
                colorReturnRef.current = colorButtonRef.current ?? shellRef.current;
              }}
              trailing={
                <span
                  aria-hidden="true"
                  className="size-4 rounded-full border border-line-strong"
                  style={{ background: colour }}
                />
              }
              size="sm"
              className={BUTTON_TOUCH}
            />
          }
        />
      );
      return separator === null ? [node] : [separator, node];
    }
    if (action.id === "link") {
      const node = (
        <Popover
          key="link"
          {...linkPopoverProps}
          trigger={
            <ToolbarButton
              data-text-action="link"
              ref={linkButtonRef}
              label={linkLabel}
              icon="link"
              pressed={linked}
              onClick={() => {
                linkReturnRef.current = linkButtonRef.current ?? shellRef.current;
              }}
              size="sm"
              className={BUTTON_TOUCH}
            />
          }
        />
      );
      return separator === null ? [node] : [separator, node];
    }
    if (action.id === "alignment") {
      const node = (
        <DropdownMenu
          key="alignment"
          label="Alignment"
          side={menuSide}
          touch={narrow}
          trigger={
            <ToolbarButton
              data-text-action="alignment"
              label="Alignment"
              icon={align.icon}
              trailing={<Icon name="chev" className="size-3" />}
              size="sm"
              className={BUTTON_TOUCH}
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
      );
      return separator === null ? [node] : [separator, node];
    }
    if (action.id === "lists") {
      const node = (
        <DropdownMenu
          key="lists"
          label="Lists"
          side={menuSide}
          touch={narrow}
          trigger={
            <ToolbarButton
              data-text-action="lists"
              label="Lists"
              icon={list?.icon ?? "list"}
              pressed={list !== undefined}
              trailing={<Icon name="chev" className="size-3" />}
              size="sm"
              className={BUTTON_TOUCH}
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
      );
      return separator === null ? [node] : [separator, node];
    }
    const done = (
      <ToolbarButton
        key="done"
        data-text-action="done"
        label="Done"
        icon="check"
        shortcut="Esc"
        showLabel={!narrow}
        onClick={onStop}
        size="sm"
        className={BUTTON_TOUCH}
      />
    );
    return separator === null ? [done] : [separator, done];
  });

  const overflowPopovers: ReactNode[] = [];
  if (!shownSet.has("color") && colorOpen) {
    overflowPopovers.push(<Popover key="color-anchor" {...colorPopoverProps} anchorRef={shellRef} />);
  }
  if (!shownSet.has("link") && linkOpen) {
    overflowPopovers.push(<Popover key="link-anchor" {...linkPopoverProps} anchorRef={shellRef} />);
  }

  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.textEditPopover}>
      <div {...wrapperProps}>
        <Toolbar ref={overflow.toolbarRef} label="Text editing" floating className="canvas-text-bar">
          {rendered}
          {(error ?? edit.notice) !== null ? (
            <p
              role="alert"
              className="absolute top-full left-0 mt-1.5 rounded-[7px] bg-bg-raised px-2 py-1 text-[12px] text-danger-text shadow-floating"
            >
              {error ?? edit.notice}
            </p>
          ) : null}
        </Toolbar>
        {overflowPopovers}
        {needsMeasure ? (
          <div
            aria-hidden="true"
            className="pointer-events-none invisible absolute top-0 left-0 flex items-center gap-0.5"
          >
            <span ref={overflow.moreProbeRef} className="inline-flex">
              <button type="button" tabIndex={-1} className={cn(toolbarButtonClass("sm"), BUTTON_TOUCH)}>
                <Icon name="more" className="size-[18px]" />
              </button>
            </span>
            <span ref={overflow.separatorProbeRef} className="inline-flex">
              <span className="mx-[3px] h-5 w-px shrink-0 bg-line-strong" />
            </span>
          </div>
        ) : null}
      </div>
    </FloatingDismissLevel.Provider>
  );
}
