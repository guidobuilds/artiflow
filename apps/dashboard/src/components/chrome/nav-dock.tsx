import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

import { ActionBar } from "@/components/chrome/action-bar.tsx";
import { DISMISS_LEVEL, type DismissLevel } from "@/components/ui/dismiss-stack.ts";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

const NAME_MAX = 80;

export type NavRowItem = { id: string; name: string; icon?: IconName; meta?: string };

export type NavFocusTarget = "active-row" | "button";

export type NavFocusRequest = { readonly target: NavFocusTarget; readonly serial: number };

export const navRowsFocusActive = ({
  open,
  openedByButton,
  pendingRenameId,
  focusRequest,
  appliedFocusSerial,
}: {
  open: boolean;
  openedByButton: boolean;
  pendingRenameId: string | null;
  focusRequest: NavFocusRequest | null;
  appliedFocusSerial: number | null;
}): boolean => {
  if (!open) return false;
  if (pendingRenameId !== null) return false;
  const pending = focusRequest !== null && focusRequest.serial !== appliedFocusSerial ? focusRequest : null;
  if (pending !== null) return pending.target === "active-row";
  return openedByButton;
};

export type NavRowClasses = {
  list: string;
  option: string;
  name: string;
  meta?: string;
  icon?: string;
  check?: string;
  moreWrap: string;
  more: string;
  rename: string;
  note: string;
};

export type NavRowsProps = {
  label: string;
  items: readonly NavRowItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onAfterSelect?: () => void;
  onRename?: (id: string, name: string) => void;
  onMove?: (id: string, delta: -1 | 1) => void;
  onDelete?: (id: string, returnFocus: HTMLElement | null) => void;
  removeBlocked?: (id: string) => string | null;
  blockedReason?: string | null;
  selectBlockedReason?: string | null;
  readOnly?: boolean;
  classes: NavRowClasses;
  pendingRenameId?: string | null;
  onPendingRenameDone?: () => void;
  focusActive?: boolean;
  showCheck?: boolean;
  renameLevel?: DismissLevel;
};

const optionsIn = (list: HTMLElement | null): HTMLElement[] =>
  Array.from(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);

function NavRename({
  name,
  className,
  level,
  onDone,
}: {
  name: string;
  className: string;
  level: DismissLevel;
  onDone: (next: string | null) => void;
}) {
  const [value, setValue] = useState(name);
  const settled = useRef(false);
  const settle = (next: string | null) => {
    if (settled.current) return;
    settled.current = true;
    onDone(next);
  };
  useDismissLayer(true, () => settle(null), level);
  return (
    <input
      aria-label="Name"
      className={className}
      value={value}
      autoFocus
      maxLength={NAME_MAX}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => settle(value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        settle(value);
      }}
    />
  );
}

export function NavRows({
  label,
  items,
  activeId,
  onSelect,
  onAfterSelect,
  onRename,
  onMove,
  onDelete,
  removeBlocked,
  blockedReason = null,
  selectBlockedReason = null,
  readOnly = false,
  classes,
  pendingRenameId = null,
  onPendingRenameDone,
  focusActive = false,
  showCheck = true,
  renameLevel = DISMISS_LEVEL.rename,
}: NavRowsProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const moreButtons = useRef(new Map<string, HTMLButtonElement>());
  const [renaming, setRenaming] = useState<string | null>(() => pendingRenameId);
  const [seenRenameId, setSeenRenameId] = useState<string | null>(pendingRenameId);
  if (seenRenameId !== pendingRenameId) {
    setSeenRenameId(pendingRenameId);
    if (pendingRenameId !== null) setRenaming(pendingRenameId);
  }

  useEffect(() => {
    if (!focusActive || renaming !== null) return;
    const marked = listRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    (marked ?? optionsIn(listRef.current)[0])?.focus({ preventScroll: true });
  }, [focusActive, renaming]);

  const move = (delta: 1 | -1) => {
    const options = optionsIn(listRef.current);
    const at = options.indexOf(document.activeElement as HTMLElement);
    const next = options[Math.max(0, Math.min((at === -1 ? 0 : at) + delta, options.length - 1))];
    next?.focus({ preventScroll: true });
  };

  const selectBlocked = selectBlockedReason !== null && selectBlockedReason !== "";
  const select = (id: string) => {
    if (selectBlocked) return;
    onSelect(id);
    onAfterSelect?.();
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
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
      optionsIn(listRef.current)[0]?.focus({ preventScroll: true });
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      const options = optionsIn(listRef.current);
      options[options.length - 1]?.focus({ preventScroll: true });
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.getAttribute("role") !== "option") return;
    const id = target.dataset.pageId;
    if (id === undefined) return;
    event.preventDefault();
    select(id);
  };

  const actions = !readOnly && (onRename !== undefined || onMove !== undefined || onDelete !== undefined);

  return (
    <div ref={listRef} role="listbox" aria-label={label} className={classes.list} onKeyDown={onListKeyDown}>
      {items.map((item, index) => {
        const current = item.id === activeId;
        const blocked = removeBlocked?.(item.id) ?? null;
        const locked = blockedReason;
        const note = locked ?? blocked;
        return (
          <div
            key={item.id}
            role="option"
            aria-selected={current}
            aria-current={current ? "page" : undefined}
            aria-disabled={selectBlocked ? true : undefined}
            aria-describedby={selectBlocked ? "canvas-select-blocked-reason" : undefined}
            title={selectBlocked ? selectBlockedReason : undefined}
            data-page-id={item.id}
            tabIndex={selectBlocked ? 0 : -1}
            className={classes.option}
            data-active={current ? "true" : undefined}
            onClick={() => select(item.id)}
            onDoubleClick={() => {
              if (readOnly || locked !== null || selectBlocked || onRename === undefined) return;
              setRenaming(item.id);
            }}
          >
            {item.icon === undefined || classes.icon === undefined ? null : (
              <Icon name={item.icon} className={classes.icon} />
            )}
            {renaming === item.id ? (
              <NavRename
                name={item.name}
                className={classes.rename}
                level={renameLevel}
                onDone={(next) => {
                  setRenaming(null);
                  if (pendingRenameId !== null) onPendingRenameDone?.();
                  const trimmed = next?.trim() ?? "";
                  if (trimmed !== "" && trimmed !== item.name) onRename?.(item.id, trimmed);
                }}
              />
            ) : (
              <span className={classes.name}>{item.name}</span>
            )}
            {item.meta === undefined || classes.meta === undefined ? null : (
              <span className={classes.meta}>{item.meta}</span>
            )}
            {current && showCheck && classes.check !== undefined ? (
              <Icon name="check" className={classes.check} />
            ) : null}
            {!actions || renaming === item.id ? null : (
              <span className={classes.moreWrap} onClick={(event) => event.stopPropagation()}>
                <DropdownMenu
                  label={`Actions for ${item.name}`}
                  align="start"
                  trigger={
                    <button
                      type="button"
                      ref={(node) => {
                        if (node === null) moreButtons.current.delete(item.id);
                        else moreButtons.current.set(item.id, node);
                      }}
                      className={classes.more}
                      aria-label={`Actions for ${item.name}`}
                    >
                      <Icon name="more" />
                    </button>
                  }
                >
                  {onRename === undefined ? null : (
                    <DropdownMenuItem
                      icon="pencil"
                      disabledReason={locked ?? undefined}
                      onSelect={() => setRenaming(item.id)}
                    >
                      Rename
                    </DropdownMenuItem>
                  )}
                  {onMove === undefined ? null : (
                    <>
                      <DropdownMenuItem
                        icon="chev-up"
                        disabled={locked === null && index === 0}
                        disabledReason={locked ?? undefined}
                        onSelect={() => onMove(item.id, -1)}
                      >
                        Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon="chev"
                        disabled={locked === null && index === items.length - 1}
                        disabledReason={locked ?? undefined}
                        onSelect={() => onMove(item.id, 1)}
                      >
                        Move down
                      </DropdownMenuItem>
                    </>
                  )}
                  {onDelete === undefined ? null : (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        icon="trash"
                        danger
                        disabled={locked === null && blocked !== null}
                        disabledReason={locked ?? undefined}
                        onSelect={() => onDelete(item.id, moreButtons.current.get(item.id) ?? null)}
                      >
                        Delete
                      </DropdownMenuItem>
                    </>
                  )}
                  {note === null ? null : <p className={classes.note}>{note}</p>}
                </DropdownMenu>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export const DOCK_ROW_CLASSES: NavRowClasses = {
  list: "grid min-h-0 gap-px overflow-y-auto",
  option:
    "flex h-[38px] min-w-0 cursor-pointer items-center gap-[10px] rounded-[8px] px-[10px] text-[13.5px] text-fg-muted outline-none hover:bg-hover hover:text-fg aria-selected:bg-surface-3 aria-selected:font-semibold aria-selected:text-fg aria-selected:hover:bg-surface-3 aria-selected:hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent @max-[681px]:h-11",
  name: "min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap",
  icon: "size-[18px] shrink-0",
  moreWrap: "inline-flex shrink-0",
  more: "inline-grid size-[26px] place-items-center rounded-[6px] text-fg-subtle hover:bg-hover hover:text-fg aria-disabled:cursor-not-allowed aria-disabled:text-fg-disabled aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-disabled @max-[681px]:size-11",
  rename:
    "h-[26px] min-w-0 flex-1 rounded-[6px] border border-fg-muted bg-bg px-[6px] text-[13.5px] text-fg outline-none",
  note: "mt-0.5 max-w-[220px] px-[10px] pt-1 pb-1.5 text-[11.5px] leading-[1.35] text-fg-subtle",
};

const PANEL =
  "absolute bottom-[74px] left-4 z-[25] flex max-h-[calc(100dvh-134px)] w-[230px] flex-col rounded-[13px] border border-line-strong bg-bg-raised p-[6px] shadow-bar @max-[681px]:bottom-[82px] @max-[681px]:left-3 @max-[681px]:max-h-[calc(100dvh-142px)]";
const CREATE_ROW =
  "flex h-[38px] w-full shrink-0 cursor-pointer items-center gap-[10px] rounded-[8px] px-[10px] text-[13.5px] text-fg-muted hover:bg-hover hover:text-fg aria-disabled:cursor-not-allowed aria-disabled:text-fg-disabled aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-disabled @max-[681px]:h-11";
const CREATE_ICON = "size-[18px] shrink-0";

export type NavDockProps = {
  buttonLabel: string;
  buttonIcon: IconName;
  label: string;
  items: readonly NavRowItem[];
  activeId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
  onAfterSelect?: () => void;
  onRename?: (id: string, name: string) => void;
  onMove?: (id: string, delta: -1 | 1) => void;
  onDelete?: (id: string, returnFocus: HTMLElement | null) => void;
  removeBlocked?: (id: string) => string | null;
  blockedReason?: string | null;
  selectBlockedReason?: string | null;
  createLabel?: string;
  onCreate?: () => void;
  readOnly?: boolean;
  pendingRenameId?: string | null;
  onPendingRenameDone?: () => void;
  focusRequest?: NavFocusRequest | null;
  showList?: boolean;
  children?: ReactNode;
};

export function NavDock({
  buttonLabel,
  buttonIcon,
  label,
  items,
  activeId,
  open,
  onOpenChange,
  onSelect,
  onAfterSelect,
  onRename,
  onMove,
  onDelete,
  removeBlocked,
  blockedReason = null,
  selectBlockedReason = null,
  createLabel,
  onCreate,
  readOnly = false,
  pendingRenameId = null,
  onPendingRenameDone,
  focusRequest = null,
  showList = true,
  children,
}: NavDockProps) {
  const listId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(open);
  const [appliedFocusSerial, setAppliedFocusSerial] = useState<number | null>(null);
  const [openedByButton, setOpenedByButton] = useState(false);
  useDismissLayer(open, () => onOpenChange(false), DISMISS_LEVEL.tabList);
  useEffect(() => {
    if (wasOpen.current && !open) buttonRef.current?.focus({ preventScroll: true });
    wasOpen.current = open;
    if (!open) setOpenedByButton(false);
  }, [open]);
  const toggle = () => {
    setOpenedByButton(!open);
    onOpenChange(!open);
  };
  useEffect(() => {
    if (focusRequest === null) return;
    if (appliedFocusSerial === focusRequest.serial) return;
    setAppliedFocusSerial(focusRequest.serial);
    if (open && focusRequest.target === "active-row") {
      const list = document.getElementById(listId);
      const active = list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
      const first = list?.querySelector<HTMLElement>('[role="option"]');
      (active ?? first)?.focus({ preventScroll: true });
      return;
    }
    buttonRef.current?.focus({ preventScroll: true });
  }, [focusRequest, appliedFocusSerial, open, listId]);
  const showCreate = !readOnly && onCreate !== undefined && createLabel !== undefined;
  return (
    <>
      <ActionBar
        label={buttonLabel}
        placement="dock-left"
        items={[
          {
            type: "action",
            id: "dock",
            control: { kind: "enabled" },
            value: {
              label: buttonLabel,
              icon: buttonIcon,
              pressed: open,
              "aria-expanded": open,
              "aria-controls": listId,
              onClick: toggle,
              render: (button) =>
                cloneElement(button as ReactElement<{ ref?: RefObject<HTMLButtonElement | null> }>, {
                  ref: buttonRef,
                }),
            },
          },
        ]}
      />
      {open ? (
        <div id={listId} className={PANEL}>
          {showList ? (
            <NavRows
              label={label}
              items={items}
              activeId={activeId}
              onSelect={onSelect}
              onAfterSelect={onAfterSelect}
              onRename={onRename}
              onMove={onMove}
              onDelete={onDelete}
              removeBlocked={removeBlocked}
              blockedReason={blockedReason}
              selectBlockedReason={selectBlockedReason}
              readOnly={readOnly}
              classes={DOCK_ROW_CLASSES}
              pendingRenameId={pendingRenameId}
              onPendingRenameDone={onPendingRenameDone}
              focusActive={navRowsFocusActive({
                open,
                openedByButton,
                pendingRenameId,
                focusRequest,
                appliedFocusSerial,
              })}
              showCheck={false}
              renameLevel={DISMISS_LEVEL.dialog}
            />
          ) : null}
          {showCreate ? (
            <button
              type="button"
              className={cn(CREATE_ROW)}
              aria-disabled={blockedReason !== null ? true : undefined}
              title={blockedReason ?? undefined}
              onClick={() => {
                if (blockedReason === null) onCreate?.();
              }}
            >
              <Icon name="plus" className={CREATE_ICON} />
              {createLabel}
            </button>
          ) : null}
          {children}
        </div>
      ) : null}
    </>
  );
}
