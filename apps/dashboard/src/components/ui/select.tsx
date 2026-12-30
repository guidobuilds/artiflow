import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { useKeyboardInset } from "@/components/chrome/use-keyboard-inset.ts";
import { Button } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import {
  ACTION_KEY,
  ALL_KEY,
  EMPTY_TYPEAHEAD,
  PAGE_STEP,
  allSelectValuesChosen,
  edgeActiveKey,
  filterSelectOptions,
  groupSelectOptions,
  initialActiveKey,
  moveActiveKey,
  multiTriggerSummary,
  navEntriesOf,
  optionLocked,
  resolveActiveKey,
  selectAllValues,
  toggleSelectValue,
  typeaheadAcceptsKey,
  typeaheadSpaceChooses,
  typeaheadStep,
  type SelectOptionData,
  type TypeaheadState,
} from "@/components/ui/select-model.ts";
import { SELECT_GROUP_HEADING, selectRowClass, useNarrowSelect } from "@/components/ui/select-row.ts";
import { cn } from "@/lib/utils.ts";

export type SelectOption<V extends string = string> = SelectOptionData<V> & {
  lead?: ReactNode;
  muted?: boolean;
  description?: string;
};

export type SelectAction = {
  label: string;
  icon?: IconName;
  danger?: boolean;
  onSelect: () => void;
};

export type SelectStatus = {
  tone: "loading" | "note" | "error";
  text: string;
  action?: { label: string; onSelect: () => void };
};

type SelectCommonProps<V extends string> = {
  label: string;
  options: readonly SelectOption<V>[];
  search?: string;
  action?: SelectAction;
  icon?: IconName;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  busy?: boolean;
  id?: string;
  describedBy?: string;
  className?: string;
  align?: "start" | "center" | "end";
  portalContainer?: HTMLElement | null;
  sheetModal?: boolean;
  focusSearchOnOpen?: boolean;
  status?: SelectStatus;
  triggerLabel?: string;
  closeWhenHidden?: boolean;
  onOpen?: () => void;
  focusAfterChoose?: () => void;
  ref?: Ref<HTMLButtonElement>;
};

export type SelectProps<V extends string> = SelectCommonProps<V> & {
  value: V;
  onChange: (value: V) => void;
};

export type MultiSelectProps<V extends string> = SelectCommonProps<V> & {
  values: readonly V[];
  onChange: (values: V[]) => void;
  allLabel?: string;
  emptyLabel?: string;
  minSelected?: number;
};

type ControlProps<V extends string> = SelectCommonProps<V> & {
  multiple: boolean;
  value?: V;
  values?: readonly V[];
  onChangeValue?: (value: V) => void;
  onChangeValues?: (values: V[]) => void;
  allLabel?: string;
  emptyLabel?: string;
  minSelected?: number;
};

type KeyContext = "trigger" | "search" | "list";

const triggerLabelOf = <V extends string>({
  multiple,
  options,
  value,
  values,
  placeholder,
  allLabel,
  emptyLabel,
}: {
  multiple: boolean;
  options: readonly SelectOption<V>[];
  value?: V;
  values?: readonly V[];
  placeholder?: string;
  allLabel?: string;
  emptyLabel?: string;
}): { text: string; muted: boolean; lead?: ReactNode } => {
  if (multiple) {
    const fallback = emptyLabel ?? placeholder ?? "Select…";
    const summary = multiTriggerSummary(options, values ?? [], {
      ...(allLabel === undefined ? {} : { allLabel }),
      emptyLabel: fallback,
    });
    return { text: summary.text === "" ? fallback : summary.text, muted: summary.muted };
  }
  const current = options.find((option) => option.value === value);
  if (current === undefined) return { text: placeholder ?? "Select…", muted: true };
  return {
    text: current.label,
    muted: current.muted === true,
    ...(current.lead === undefined ? {} : { lead: current.lead }),
  };
};

function SelectControl<V extends string>({
  multiple,
  label,
  options,
  value,
  values,
  onChangeValue,
  onChangeValues,
  allLabel,
  emptyLabel,
  minSelected = 0,
  search,
  action,
  icon,
  placeholder,
  disabled = false,
  invalid = false,
  busy = false,
  id,
  describedBy,
  className,
  align = "start",
  portalContainer,
  sheetModal = true,
  focusSearchOnOpen = false,
  status,
  triggerLabel,
  closeWhenHidden = false,
  onOpen,
  focusAfterChoose,
  ref,
}: ControlProps<V>) {
  const baseId = useId().replace(/:/g, "");
  const listId = `${baseId}-listbox`;
  const narrow = useNarrowSelect();
  const [open, setOpen] = useState(false);
  const keyboardInset = useKeyboardInset(focusSearchOnOpen && narrow && open);
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const externalTriggerRef = useRef(ref);
  externalTriggerRef.current = ref;
  const listRef = useRef<HTMLDivElement | null>(null);
  const listBoxRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const returnFocusRef = useRef(true);
  const choseRef = useRef(false);
  const typeahead = useRef<TypeaheadState>(EMPTY_TYPEAHEAD);

  const selectedValues = useMemo<V[]>(
    () => (multiple ? [...(values ?? [])] : value === undefined ? [] : [value]),
    [multiple, values, value],
  );
  const selectedSet = useMemo(() => new Set<string>(selectedValues), [selectedValues]);

  const visibleOptions = useMemo(() => filterSelectOptions(options, query), [options, query]);
  const groups = useMemo(() => groupSelectOptions(visibleOptions), [visibleOptions]);
  const selectablePresent = options.some((option) => option.disabled !== true);
  const allChosen = allSelectValuesChosen(options, selectedValues);
  const selectAllShown = multiple && selectablePresent && !allChosen;
  const locked = (option: SelectOptionData<V>): boolean =>
    multiple && optionLocked(option, selectedValues, minSelected);

  const entries = useMemo(
    () =>
      navEntriesOf(visibleOptions, {
        action: action !== undefined,
        actionLabel: action?.label,
        selectAll: selectAllShown,
      }),
    [action, selectAllShown, visibleOptions],
  );

  const resolvedActive = resolveActiveKey(entries, activeKey, selectedValues);
  const rowIds = useMemo(() => {
    const ids = new Map<string, string>();
    entries.forEach((entry, index) => {
      ids.set(entry.key, `${baseId}-row-${index}`);
    });
    return ids;
  }, [baseId, entries]);

  const activeDescendantId = resolvedActive !== null ? rowIds.get(resolvedActive) : undefined;
  const triggerDisplay = triggerLabelOf({
    multiple,
    options,
    ...(value === undefined ? {} : { value }),
    ...(values === undefined ? {} : { values }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(allLabel === undefined ? {} : { allLabel }),
    ...(emptyLabel === undefined ? {} : { emptyLabel }),
  });

  const resetListState = () => {
    setQuery("");
    typeahead.current = EMPTY_TYPEAHEAD;
  };

  const performClose = () => {
    setOpen(false);
    resetListState();
  };

  const closeList = (returnFocus: boolean) => {
    returnFocusRef.current = returnFocus;
    performClose();
  };

  const openList = (mode: "selected" | "typeahead", key?: string) => {
    if (disabled || busy) return;
    returnFocusRef.current = true;
    choseRef.current = false;
    onOpen?.();
    setQuery("");
    if (mode === "typeahead" && key !== undefined) {
      const now = Date.now();
      const next = typeaheadStep(entries, EMPTY_TYPEAHEAD, key, now, null);
      typeahead.current = next.state;
      setActiveKey(next.activeKey ?? initialActiveKey(entries, selectedValues));
    } else {
      typeahead.current = EMPTY_TYPEAHEAD;
      setActiveKey(initialActiveKey(entries, selectedValues));
    }
    setOpen(true);
  };

  const scrollActiveIntoView = () => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-row-active="true"]');
    active?.scrollIntoView({ block: "nearest" });
  };

  useEffect(() => {
    if (!open || (!disabled && !busy)) return;
    setOpen(false);
    setQuery("");
    typeahead.current = EMPTY_TYPEAHEAD;
  }, [open, disabled, busy]);

  useEffect(() => {
    if (!open) return;
    if (resolvedActive !== activeKey) setActiveKey(resolvedActive);
  }, [activeKey, open, resolvedActive]);

  useEffect(() => {
    if (!open) return;
    scrollActiveIntoView();
  }, [activeDescendantId, activeKey, narrow, open, query, resolvedActive]);

  useEffect(() => {
    const trigger = triggerRef.current;
    if (!closeWhenHidden || !open || narrow || trigger === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[entries.length - 1]?.isIntersecting !== false) return;
      returnFocusRef.current = false;
      setOpen(false);
      setQuery("");
      typeahead.current = EMPTY_TYPEAHEAD;
    });
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [closeWhenHidden, narrow, open]);

  const focusChosen = (): boolean => {
    if (!choseRef.current || focusAfterChoose === undefined) return false;
    choseRef.current = false;
    focusAfterChoose();
    return true;
  };

  const chooseOption = (option: SelectOption<V>) => {
    if (busy || option.disabled === true || locked(option)) return;
    if (!multiple) {
      if (option.value === value) {
        closeList(true);
        return;
      }
      choseRef.current = true;
      onChangeValue?.(option.value);
      closeList(true);
      return;
    }
    const next = toggleSelectValue(options, selectedValues, option.value, minSelected);
    if (next === null) return;
    onChangeValues?.(next);
  };

  const chooseAll = () => {
    if (busy) return;
    const next = selectAllValues(options);
    if (next.length === 0) return;
    onChangeValues?.(next);
  };

  const chooseAction = () => {
    if (busy || action === undefined) return;
    closeList(true);
    action.onSelect();
  };

  const chooseActive = () => {
    if (busy || resolvedActive === null) return;
    const entry = entries.find((candidate) => candidate.key === resolvedActive);
    if (entry === undefined || entry.disabled) return;
    if (entry.kind === "action") {
      chooseAction();
      return;
    }
    if (entry.kind === "all") {
      chooseAll();
      return;
    }
    const option = visibleOptions.find((candidate) => candidate.value === entry.value);
    if (option !== undefined) chooseOption(option);
  };

  const move = (delta: number) => {
    const next = moveActiveKey(entries, resolvedActive, delta);
    if (next !== null) setActiveKey(next);
  };

  const edge = (which: "first" | "last") => {
    const next = edgeActiveKey(entries, which);
    if (next !== null) setActiveKey(next);
  };

  const typeaheadTo = (key: string) => {
    const next = typeaheadStep(entries, typeahead.current, key, Date.now(), resolvedActive);
    typeahead.current = next.state;
    if (next.activeKey !== null) setActiveKey(next.activeKey);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>, context: KeyContext) => {
    if (event.nativeEvent.isComposing) return;
    if (!open) {
      if (context !== "trigger" || disabled || busy) return;
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        openList("selected");
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && typeaheadAcceptsKey(event.key, false)) {
        event.preventDefault();
        openList("typeahead", event.key);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeList(true);
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && status?.action !== undefined) return;
    if (event.key === "Tab") {
      const advanceFromTrigger = narrow ? !sheetModal : context !== "list";
      if (!advanceFromTrigger) return;
      returnFocusRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
      performClose();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      edge("first");
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      edge("last");
      return;
    }
    if (event.key === "PageDown") {
      event.preventDefault();
      move(PAGE_STEP);
      return;
    }
    if (event.key === "PageUp") {
      event.preventDefault();
      move(-PAGE_STEP);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      chooseActive();
      return;
    }
    if (event.key === " " && context !== "search") {
      if (search === undefined && !typeaheadSpaceChooses(typeahead.current, Date.now())) {
        event.preventDefault();
        typeaheadTo(" ");
        return;
      }
      event.preventDefault();
      if (search === undefined) chooseActive();
      return;
    }
    if (context === "search" || search !== undefined) return;
    if (typeaheadAcceptsKey(event.key, true)) {
      event.preventDefault();
      typeaheadTo(event.key);
    }
  };

  const setTriggerRef = useCallback((node: HTMLButtonElement | null) => {
    if (node === null) return;
    triggerRef.current = node;
    const external = externalTriggerRef.current;
    if (typeof external === "function") external(node);
    else if (external !== null && external !== undefined) {
      (external as { current: HTMLButtonElement | null }).current = node;
    }
    return () => {
      if (triggerRef.current !== node) return;
      triggerRef.current = null;
      const latest = externalTriggerRef.current;
      if (typeof latest === "function") latest(null);
      else if (latest !== null && latest !== undefined) {
        const target = latest as { current: HTMLButtonElement | null };
        if (target.current === node) target.current = null;
      }
    };
  }, []);

  const handlePopoverOpenChange = (next: boolean) => {
    if (next) return;
    performClose();
  };

  const handleSheetOpenChange = (next: boolean) => {
    if (next) return;
    performClose();
  };

  const mutedText = triggerDisplay.muted && !disabled;

  const trigger = (
    <button
      ref={setTriggerRef}
      type="button"
      id={id}
      role="combobox"
      aria-label={triggerLabel ?? label}
      aria-describedby={describedBy}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={
        open && !narrow && search === undefined && activeDescendantId !== undefined ? activeDescendantId : undefined
      }
      aria-busy={busy ? true : undefined}
      aria-invalid={invalid ? true : undefined}
      disabled={disabled ? true : undefined}
      onClick={() => {
        if (disabled || busy) return;
        if (open) closeList(true);
        else openList("selected");
      }}
      onKeyDown={(event) => handleKeyDown(event, "trigger")}
      onKeyUp={(event) => {
        if (event.key === " ") event.preventDefault();
      }}
      className={cn(
        "inline-flex h-8 w-full min-w-0 items-center gap-2 rounded-[8px] border border-line-strong bg-bg px-2.5 text-left text-[13px] font-normal text-fg outline-none transition-colors duration-120 @max-[681px]:h-11",
        disabled
          ? "cursor-not-allowed border-line bg-surface text-fg-subtle"
          : busy
            ? "cursor-not-allowed"
            : "cursor-pointer enabled:hover:bg-surface",
        "focus-visible:border-accent focus-visible:ring-[3px] focus-visible:ring-accent-wash",
        open && "border-accent ring-[3px] ring-accent-wash",
        invalid && "border-danger",
        className,
      )}
    >
      {icon === undefined ? null : <Icon name={icon} className="size-3.5 shrink-0" />}
      {!multiple && triggerDisplay.lead !== undefined ? (
        <span className="grid size-4 shrink-0 place-items-center">{triggerDisplay.lead}</span>
      ) : null}
      <span className={cn("min-w-0 flex-1 truncate", mutedText && "text-fg-muted")}>{triggerDisplay.text}</span>
      {busy ? (
        <span
          aria-hidden="true"
          className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-fg-muted"
        />
      ) : (
        <Icon name="chev" className="size-3.5 shrink-0 text-fg-subtle" />
      )}
    </button>
  );

  const renderSeparator = (key: string) => (
    <div key={key} role="separator" className="mx-[2px] my-[5px] h-px bg-line" />
  );

  const rowBase = selectRowClass(narrow);

  const renderOption = (option: SelectOption<V>) => {
    const selected = multiple ? selectedSet.has(option.value) : option.value === value;
    const optionDisabled = option.disabled === true || locked(option);
    const active = resolvedActive === option.value;
    const rowId = rowIds.get(option.value);
    const descriptionId = option.description === undefined ? undefined : `${rowId}-description`;
    return (
      <div
        key={option.value}
        id={rowId}
        role="option"
        aria-label={option.description === undefined ? undefined : option.label}
        aria-describedby={descriptionId}
        aria-selected={selected}
        aria-disabled={optionDisabled ? true : undefined}
        data-row-active={active ? "true" : undefined}
        className={cn(
          rowBase,
          option.description !== undefined && "h-auto min-h-11 py-1.5",
          active && "bg-surface-3",
          optionDisabled ? "cursor-not-allowed text-fg-subtle" : "cursor-pointer text-fg",
          selected && !multiple && "font-medium",
        )}
        onPointerMove={() => {
          if (option.disabled !== true && resolvedActive !== option.value) setActiveKey(option.value);
        }}
        onClick={() => {
          if (optionDisabled) return;
          chooseOption(option);
        }}
      >
        {multiple ? (
          <span
            aria-hidden="true"
            className={cn(
              "grid size-4 shrink-0 place-items-center rounded-[4px] border",
              selected ? "border-accent bg-accent text-accent-fg" : "border-fg-subtle bg-transparent",
            )}
          >
            {selected ? <Icon name="check" className="size-3" /> : null}
          </span>
        ) : null}
        {option.lead === undefined ? null : (
          <span className="grid size-4 shrink-0 place-items-center">{option.lead}</span>
        )}
        {option.description === undefined ? (
          <span className="min-w-0 flex-1 truncate">{option.label}</span>
        ) : (
          <span className="grid min-w-0 flex-1 gap-0.5 leading-[1.3]">
            <span className="truncate">{option.label}</span>
            <span id={descriptionId} className="text-[12px] font-normal text-fg-muted">
              {option.description}
            </span>
          </span>
        )}
        {option.meta === undefined ? null : (
          <span className="shrink-0 font-mono text-[11.5px] text-fg-muted">{option.meta}</span>
        )}
        {multiple ? null : (
          <span className="grid size-3.5 shrink-0 place-items-center text-fg">
            {selected ? <Icon name="check" className="size-3.5" /> : null}
          </span>
        )}
      </div>
    );
  };

  const searchField =
    search === undefined ? null : (
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <Icon name="search" className="size-3.5 shrink-0 text-fg-subtle" />
        <input
          ref={searchRef}
          id={`${baseId}-search`}
          role="combobox"
          aria-label={search}
          aria-autocomplete="list"
          aria-expanded={true}
          aria-controls={listId}
          aria-activedescendant={activeDescendantId}
          type="text"
          value={query}
          placeholder={search}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => handleKeyDown(event, "search")}
          className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-fg outline-none placeholder:text-fg-muted"
        />
      </div>
    );

  const actionIcon = action === undefined ? undefined : (action.icon ?? (action.danger ? "trash" : undefined));

  const rows = (
    <div ref={listRef} className="min-h-0 shrink overflow-y-auto p-[5px]">
      <div
        ref={listBoxRef}
        id={listId}
        role="listbox"
        aria-label={label}
        aria-multiselectable={multiple ? true : undefined}
        aria-activedescendant={narrow ? activeDescendantId : undefined}
        tabIndex={narrow ? -1 : undefined}
        className={narrow ? "outline-none" : undefined}
        onKeyDown={(event) => handleKeyDown(event, "list")}
        onMouseDown={(event) => event.preventDefault()}
      >
        {groups.map((group, groupIndex) => {
          const rendered = group.options.map((option) => (
            <Fragment key={option.value}>
              {renderOption(option)}
              {option.separated === true ? renderSeparator(`separated-${option.value}`) : null}
            </Fragment>
          ));
          if (group.label === null) return <Fragment key={group.key}>{rendered}</Fragment>;
          const headingId = `${baseId}-group-${groupIndex}`;
          return (
            <div key={group.key} role="group" aria-labelledby={headingId}>
              <div id={headingId} role="presentation" className={SELECT_GROUP_HEADING}>
                {group.label}
              </div>
              {rendered}
            </div>
          );
        })}
        {selectAllShown ? (
          <Fragment>
            {renderSeparator("before-all")}
            <div
              id={rowIds.get(ALL_KEY)}
              role="option"
              aria-selected={false}
              data-row-active={resolvedActive === ALL_KEY ? "true" : undefined}
              className={cn(rowBase, resolvedActive === ALL_KEY && "bg-surface-3", "cursor-pointer text-fg")}
              onPointerMove={() => {
                if (resolvedActive !== ALL_KEY) setActiveKey(ALL_KEY);
              }}
              onClick={() => {
                chooseAll();
              }}
            >
              <span className="min-w-0 flex-1 truncate">Select all</span>
            </div>
          </Fragment>
        ) : null}
        {action === undefined ? null : (
          <Fragment>
            {renderSeparator("before-action")}
            <div
              id={rowIds.get(ACTION_KEY)}
              role="option"
              aria-selected={false}
              data-row-active={resolvedActive === ACTION_KEY ? "true" : undefined}
              className={cn(
                rowBase,
                resolvedActive === ACTION_KEY && "bg-surface-3",
                action.danger ? "cursor-pointer text-danger-text" : "cursor-pointer text-fg",
              )}
              onPointerMove={() => {
                if (resolvedActive !== ACTION_KEY) setActiveKey(ACTION_KEY);
              }}
              onClick={() => {
                chooseAction();
              }}
            >
              {actionIcon === undefined ? null : <Icon name={actionIcon} className="size-4 shrink-0" />}
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
            </div>
          </Fragment>
        )}
      </div>
      {visibleOptions.length === 0 && query !== "" && (status === undefined || status.tone === "note") ? (
        <div role="status" className="px-2 py-3 text-[13px] text-fg-muted">
          No matches for “{query}”
        </div>
      ) : null}
    </div>
  );

  const statusArea =
    status === undefined ? null : (
      <div
        role={status.tone === "error" ? "alert" : "status"}
        data-select-status={status.tone}
        className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3 py-2.5 text-[13px] leading-[1.45] text-fg-muted"
      >
        <span className="min-w-0">{status.text}</span>
        {status.action === undefined ? null : (
          <Button
            size="sm"
            className={narrow ? "h-11" : undefined}
            onClick={() => {
              status.action?.onSelect();
              if (search !== undefined) searchRef.current?.focus({ preventScroll: true });
            }}
          >
            {status.action.label}
          </Button>
        )}
      </div>
    );

  const sheet =
    narrow && open ? (
      <Dialog open={true} modal={sheetModal} onOpenChange={handleSheetOpenChange}>
        <DialogContent
          aria-describedby={undefined}
          staticOverlay={!sheetModal}
          onStaticOverlayPointerDown={
            sheetModal
              ? undefined
              : () => {
                  returnFocusRef.current = false;
                  performClose();
                }
          }
          className={cn(
            "top-auto bottom-0 z-[55] max-h-[70dvh] w-full max-w-none gap-0 rounded-none rounded-t-[14px] rounded-b-none border-0 border-t border-line-strong bg-bg-raised p-0 pb-[env(safe-area-inset-bottom)] shadow-pop",
          )}
          {...(focusSearchOnOpen && keyboardInset > 0
            ? {
                style: {
                  bottom: keyboardInset,
                  maxHeight: `min(70dvh, calc(100dvh - ${keyboardInset}px - 12px))`,
                },
              }
            : {})}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (focusSearchOnOpen && searchRef.current !== null) searchRef.current.focus({ preventScroll: true });
            else listBoxRef.current?.focus({ preventScroll: true });
            scrollActiveIntoView();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const shouldReturn = returnFocusRef.current;
            returnFocusRef.current = true;
            if (!shouldReturn || focusChosen()) return;
            const focusTrigger = () => {
              const target = triggerRef.current;
              if (target !== null && target.isConnected) target.focus({ preventScroll: true });
            };
            focusTrigger();
            queueMicrotask(() => {
              const target = triggerRef.current;
              if (target !== null && target.isConnected && document.activeElement !== target) {
                target.focus({ preventScroll: true });
              }
            });
          }}
          onEscapeKeyDown={() => {
            returnFocusRef.current = true;
          }}
          onPointerDownOutside={() => {
            returnFocusRef.current = focusSearchOnOpen;
          }}
        >
          <header className="flex shrink-0 items-center gap-2 px-4 pt-2 pb-1">
            <DialogTitle className="m-0 min-w-0 flex-1 truncate p-0 text-[15px] leading-[1.3] font-semibold">
              {label}
            </DialogTitle>
            <button
              type="button"
              aria-label="Close"
              className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-[8px] border-0 bg-transparent text-fg-muted hover:bg-hover hover:text-fg"
              onClick={() => closeList(true)}
            >
              <Icon name="x" />
            </button>
          </header>
          {searchField}
          {rows}
          {statusArea}
        </DialogContent>
      </Dialog>
    ) : null;

  const popover = (
    <Popover
      anchor={trigger}
      open={open && !narrow}
      onOpenChange={handlePopoverOpenChange}
      label={label}
      role="presentation"
      align={align}
      sideOffset={6}
      portalContainer={portalContainer}
      outsideIgnoreRef={triggerRef}
      returnFocus={triggerRef}
      shouldReturnFocus={() => returnFocusRef.current}
      onInteractOutside={() => {
        returnFocusRef.current = false;
      }}
      onCloseAutoFocus={(event) => {
        if (returnFocusRef.current && focusChosen()) event.preventDefault();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (search !== undefined) searchRef.current?.focus({ preventScroll: true });
        else triggerRef.current?.focus({ preventScroll: true });
        scrollActiveIntoView();
      }}
      className={cn(
        "flex max-h-[min(320px,var(--radix-popover-content-available-height,320px))] w-max min-w-[max(176px,var(--radix-popover-trigger-width,176px))] max-w-[max(320px,var(--radix-popover-trigger-width,320px))] flex-col overflow-hidden border-line-strong bg-bg-raised p-0 shadow-pop",
        "z-[55]",
      )}
    >
      {searchField}
      {rows}
      {statusArea}
    </Popover>
  );

  return (
    <>
      {popover}
      {sheet}
    </>
  );
}

export function Select<V extends string>({ value, onChange, ...props }: SelectProps<V>) {
  return <SelectControl {...props} multiple={false} value={value} onChangeValue={onChange} />;
}

export function MultiSelect<V extends string>({
  values,
  onChange,
  allLabel,
  emptyLabel,
  minSelected,
  ...props
}: MultiSelectProps<V>) {
  return (
    <SelectControl
      {...props}
      multiple={true}
      values={values}
      onChangeValues={onChange}
      allLabel={allLabel}
      emptyLabel={emptyLabel}
      minSelected={minSelected}
    />
  );
}
