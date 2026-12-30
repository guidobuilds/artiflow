import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";

import { Button } from "@/components/ui/button.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { Field, Input } from "@/components/ui/input.tsx";
import { Popover, type PopoverAnchorRef } from "@/components/ui/popover.tsx";
import { edgeActiveKey, moveActiveKey, PAGE_STEP, type NavEntry } from "@/components/ui/select-model.ts";
import { SELECT_GROUP_HEADING, selectRowClass, useNarrowSelect } from "@/components/ui/select-row.ts";
import { FloatingDismissLevel } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";
import {
  calendarDay,
  defaultMenuKey,
  LOADING_PEOPLE,
  PEOPLE_ERROR,
  peopleMenuModel,
  readDatePeriod,
  spaceClosesMenu,
  type PeopleMenuEntry,
  type Person,
} from "./people-menu-model.ts";
import { PersonLead } from "./person-lead.tsx";
import type { ArtifactPeople } from "./use-artifact-people.ts";

type MenuKey = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "preventDefault"
>;

export type PeopleMenuHandle = { handleKey: (event: MenuKey) => boolean };

export type PeopleMenuProps = {
  ref?: Ref<PeopleMenuHandle>;
  label: string;
  anchorRef: PopoverAnchorRef;
  query: string;
  onQueryChange?: (query: string) => void;
  people: ArtifactPeople;
  viewerId: string | null;
  isOwner: boolean;
  initialView?: "list" | "date";
  onPerson: (person: Person) => void;
  onDate?: (start: string, end: string | null) => void;
  onClose: (reason: "escape" | "outside" | "space") => void;
  onFocusText?: () => void;
  onActiveChange?: (active: { listId: string; optionId: string | null } | null) => void;
};

const PIN_AFTER_MS = 400;

const navOf = (entries: readonly PeopleMenuEntry[]): NavEntry[] =>
  entries.map((entry) => ({ key: entry.key, kind: "option", label: entry.label, value: entry.key, disabled: false }));

export function PeopleMenu({
  ref,
  label,
  anchorRef,
  query,
  onQueryChange,
  people,
  viewerId,
  isOwner,
  initialView = "list",
  onPerson,
  onDate,
  onClose,
  onFocusText,
  onActiveChange,
}: PeopleMenuProps) {
  const baseId = useId().replace(/:/g, "");
  const listId = `${baseId}-people`;
  const narrow = useNarrowSelect();
  const ownSearch = onQueryChange !== undefined;
  const [now] = useState(() => new Date());
  const [view, setView] = useState<"list" | "date">(initialView);
  const [navigated, setNavigated] = useState<{ query: string; key: string } | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const startRef = useRef<HTMLInputElement | null>(null);
  const outsideRef = useRef(false);
  const [start, setStart] = useState(() => calendarDay(now));
  const [end, setEnd] = useState("");
  const [dateError, setDateError] = useState<string | null>(null);

  const model = useMemo(
    () =>
      peopleMenuModel({
        people: people.people,
        status: people.status,
        query,
        viewerId,
        isOwner,
        dates: onDate === undefined ? null : { now },
      }),
    [isOwner, now, onDate, people.people, people.status, query, viewerId],
  );
  const entries = model.entries;
  const activeKey =
    navigated !== null && navigated.query === query && entries.some((entry) => entry.key === navigated.key)
      ? navigated.key
      : defaultMenuKey(entries);
  const optionId = (key: string): string => `${listId}-${entries.findIndex((entry) => entry.key === key)}`;
  const activeId = view === "list" && activeKey !== null ? optionId(activeKey) : null;

  useEffect(() => {
    if (!model.loading || activeKey === null) return;
    const timer = window.setTimeout(() => setNavigated({ query, key: activeKey }), PIN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [activeKey, model.loading, query]);

  const reportActive = useRef(onActiveChange);
  reportActive.current = onActiveChange;
  useEffect(() => {
    reportActive.current?.(view === "list" ? { listId, optionId: activeId } : null);
  }, [activeId, listId, view]);
  useEffect(() => () => reportActive.current?.(null), []);

  useEffect(() => {
    contentRef.current?.querySelector<HTMLElement>('[data-row-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const close = useRef(onClose);
  close.current = onClose;
  const closesOnSpace = !ownSearch && view === "list" && spaceClosesMenu(query, model);
  useEffect(() => {
    if (closesOnSpace) close.current("space");
  }, [closesOnSpace]);

  const showList = () => {
    setView("list");
    setDateError(null);
    if (ownSearch) window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    else onFocusText?.();
  };

  useEffect(() => {
    if (view === "date") startRef.current?.focus({ preventScroll: true });
  }, [view]);

  const choose = (entry: PeopleMenuEntry) => {
    if (entry.kind === "person") onPerson(entry.person);
    else if (entry.kind === "retry") people.reload();
    else if (entry.date === null) setView("date");
    else onDate?.(entry.date, null);
  };

  const moveTo = (key: string | null) => {
    if (key !== null) setNavigated({ query, key });
  };

  const handleKey = (event: MenuKey): boolean => {
    if (view !== "list" || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.shiftKey && (event.key === "Enter" || event.key === "Tab")) return false;
    const nav = navOf(entries);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (entries.length === 0) return false;
      event.preventDefault();
      moveTo(moveActiveKey(nav, activeKey, event.key === "ArrowDown" ? 1 : -1));
      return true;
    }
    if (ownSearch && ["PageDown", "PageUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "Home" || event.key === "End")
        moveTo(edgeActiveKey(nav, event.key === "Home" ? "first" : "last"));
      else moveTo(moveActiveKey(nav, activeKey, event.key === "PageDown" ? PAGE_STEP : -PAGE_STEP));
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      const active = entries.find((entry) => entry.key === activeKey);
      if (active === undefined) {
        if (ownSearch) event.preventDefault();
        return ownSearch;
      }
      event.preventDefault();
      choose(active);
      return true;
    }
    return false;
  };
  useImperativeHandle(ref, () => ({ handleKey }));

  const submitDate = (event: FormEvent) => {
    event.preventDefault();
    const period = readDatePeriod(start, end);
    if (!period.ok) {
      setDateError(period.error);
      return;
    }
    onDate?.(period.start, period.end);
  };

  const row = (entry: PeopleMenuEntry) => (
    <div
      key={entry.key}
      id={optionId(entry.key)}
      role="option"
      aria-selected={entry.key === activeKey}
      data-row-active={entry.key === activeKey ? "true" : undefined}
      className={cn(selectRowClass(narrow), "text-fg", entry.key === activeKey && "bg-surface-3")}
      onPointerMove={() => {
        if (entry.key !== activeKey) moveTo(entry.key);
      }}
      onClick={() => choose(entry)}
    >
      {entry.kind === "person" ? <PersonLead person={entry.person} /> : null}
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.kind !== "retry" && entry.meta !== undefined ? (
        <span className="shrink-0 font-mono text-[11.5px] text-fg-muted">{entry.meta}</span>
      ) : null}
    </div>
  );

  const showPeople = model.people.length > 0 || model.loading || model.retry !== null || model.note !== null;
  const note = "px-2 py-1.5 text-[13px] leading-[1.45] text-fg-muted";

  return (
    <FloatingDismissLevel.Provider value={DISMISS_LEVEL.commentMenu}>
      <Popover
        anchorRef={anchorRef}
        open
        onOpenChange={(next) => {
          if (next) return;
          const outside = outsideRef.current;
          outsideRef.current = false;
          if (!outside && view === "date") showList();
          else close.current(outside ? "outside" : "escape");
        }}
        label={label}
        role={view === "date" ? "dialog" : "presentation"}
        side="bottom"
        align="start"
        collisionPadding={12}
        hideWhenDetached
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (view === "date") startRef.current?.focus({ preventScroll: true });
          else if (ownSearch) searchRef.current?.focus({ preventScroll: true });
        }}
        onFocusOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (!event.defaultPrevented) outsideRef.current = true;
        }}
        className="z-[55] flex max-h-[min(360px,var(--radix-popover-content-available-height,360px))] w-[280px] max-w-[calc(100vw-24px)] flex-col overflow-hidden bg-bg-raised p-0 shadow-pop"
      >
        <div ref={contentRef} data-people-menu={view} className="flex min-h-0 flex-1 flex-col">
          {view === "date" ? (
            <form className="grid gap-3 overflow-y-auto p-3" noValidate onSubmit={submitDate}>
              <Field label="Date" htmlFor={`${baseId}-start`}>
                <Input
                  ref={startRef}
                  id={`${baseId}-start`}
                  type="date"
                  value={start}
                  className={narrow ? "h-11" : "h-9"}
                  onChange={(event) => {
                    setStart(event.target.value);
                    setDateError(null);
                  }}
                />
              </Field>
              <Field label="End date (optional)" htmlFor={`${baseId}-end`} error={dateError ?? undefined}>
                <Input
                  id={`${baseId}-end`}
                  type="date"
                  value={end}
                  min={start}
                  aria-invalid={dateError === null ? undefined : true}
                  className={narrow ? "h-11" : "h-9"}
                  onChange={(event) => {
                    setEnd(event.target.value);
                    setDateError(null);
                  }}
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" className={narrow ? "h-11" : undefined} onClick={showList}>
                  Back
                </Button>
                <Button type="submit" variant="primary" size="sm" className={narrow ? "h-11" : undefined}>
                  Insert
                </Button>
              </div>
            </form>
          ) : (
            <>
              {ownSearch ? (
                <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 max-[680px]:h-11">
                  <Icon name="search" className="size-3.5 shrink-0 text-fg-subtle" />
                  <input
                    ref={searchRef}
                    role="combobox"
                    aria-label={onDate === undefined ? "Find a person" : "Find a person or date"}
                    aria-autocomplete="list"
                    aria-expanded={true}
                    aria-controls={listId}
                    aria-activedescendant={activeId ?? undefined}
                    type="text"
                    value={query}
                    placeholder={onDate === undefined ? "Find a person" : "Find a person or date"}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => onQueryChange(event.target.value)}
                    onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                      handleKey(event.nativeEvent);
                    }}
                    className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-fg outline-none placeholder:text-fg-muted"
                  />
                </div>
              ) : null}
              <div
                id={listId}
                role="listbox"
                aria-label={label}
                className="flex min-h-0 flex-1 flex-col overflow-y-auto p-[5px]"
                onMouseDown={(event) => event.preventDefault()}
              >
                {showPeople ? (
                  <div
                    role="group"
                    aria-labelledby={`${listId}-heading`}
                    className="flex min-h-[72px] flex-[0_1_auto] flex-col"
                  >
                    <div id={`${listId}-heading`} role="presentation" className={cn("shrink-0", SELECT_GROUP_HEADING)}>
                      People
                    </div>
                    <div role="presentation" className="min-h-0 overflow-y-auto">
                      {model.people.map(row)}
                      {model.loading ? <div className={note}>{LOADING_PEOPLE}</div> : null}
                      {model.retry === null ? null : (
                        <>
                          <div className={note}>{PEOPLE_ERROR}</div>
                          {row(model.retry)}
                        </>
                      )}
                      {model.note === null ? null : <div className={note}>{model.note}</div>}
                    </div>
                  </div>
                ) : null}
                {model.dates.length === 0 ? null : (
                  <div role="group" aria-labelledby={`${listId}-dates`} className="shrink-0">
                    <div id={`${listId}-dates`} role="presentation" className={SELECT_GROUP_HEADING}>
                      Dates
                    </div>
                    {model.dates.map(row)}
                  </div>
                )}
                {model.emptyText === null ? null : <div className={note}>{model.emptyText}</div>}
              </div>
              <div role="status" aria-live="polite" className="sr-only">
                {model.announcement}
              </div>
            </>
          )}
        </div>
      </Popover>
    </FloatingDismissLevel.Provider>
  );
}
