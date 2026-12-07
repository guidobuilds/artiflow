import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

const NAME_MAX = 80;

export type PageSwitcherItem = { id: string; name: string; meta?: string };

export type PageSwitcherProps = {
  label: string;
  items: PageSwitcherItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCreate?: () => void;
  createLabel: string;
  onRename?: (id: string, name: string) => void;
  onMove?: (id: string, delta: -1 | 1) => void;
  onDelete?: (id: string) => void;
  removeBlocked?: (id: string) => string | null;
  readOnly?: boolean;
  pinned: boolean;
  onPinnedChange: (pinned: boolean) => void;
  onPopoverHeight?: (height: number) => void;
  children?: ReactNode;
  className?: string;
  pendingRenameId?: string | null;
};

const optionsIn = (list: HTMLElement | null): HTMLElement[] =>
  Array.from(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);

function PageRename({ name, onDone }: { name: string; onDone: (next: string | null) => void }) {
  const [value, setValue] = useState(name);
  const settled = useRef(false);
  const settle = (next: string | null) => {
    if (settled.current) return;
    settled.current = true;
    onDone(next);
  };
  useDismissLayer(true, () => settle(null), DISMISS_LEVEL.rename);
  return (
    <input
      aria-label="Name"
      className="page-switcher-rename"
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

export function PageSwitcher({
  label,
  items,
  activeId,
  onSelect,
  onCreate,
  createLabel,
  onRename,
  onMove,
  onDelete,
  removeBlocked,
  readOnly = false,
  pinned,
  onPinnedChange,
  onPopoverHeight,
  children,
  className,
  pendingRenameId = null,
}: PageSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const active = items.find((item) => item.id === activeId) ?? null;
  const popoverOpen = !pinned && open;

  const closeList = () => {
    setOpen(false);
    setRenaming(null);
  };

  useDismissLayer(popoverOpen, closeList, DISMISS_LEVEL.popover);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      setRenaming(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [popoverOpen]);

  useEffect(() => {
    if (!popoverOpen) return;
    const marked = listRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    (marked ?? optionsIn(listRef.current)[0])?.focus({ preventScroll: true });
  }, [popoverOpen]);

  useEffect(() => {
    if (pendingRenameId === null) return;
    setOpen(true);
    setRenaming(pendingRenameId);
  }, [pendingRenameId]);

  useLayoutEffect(() => {
    if (onPopoverHeight === undefined) return;
    const node = popoverRef.current;
    if (!popoverOpen || node === null) {
      onPopoverHeight(0);
      return;
    }
    const report = () => onPopoverHeight(Math.ceil(node.getBoundingClientRect().height));
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => {
      observer.disconnect();
      onPopoverHeight(0);
    };
  }, [popoverOpen, onPopoverHeight]);

  const move = (delta: 1 | -1) => {
    const options = optionsIn(listRef.current);
    const at = options.indexOf(document.activeElement as HTMLElement);
    const next = options[Math.max(0, Math.min((at === -1 ? 0 : at) + delta, options.length - 1))];
    next?.focus({ preventScroll: true });
  };

  const select = (id: string) => {
    onSelect(id);
    if (!pinned) closeList();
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
  const showCreate = !readOnly && onCreate !== undefined;

  const rows = (
    <div ref={listRef} role="listbox" aria-label={label} className="page-switcher-list" onKeyDown={onListKeyDown}>
      {items.map((item, index) => {
        const current = item.id === activeId;
        const blocked = removeBlocked?.(item.id) ?? null;
        return (
          <div
            key={item.id}
            role="option"
            aria-selected={current}
            aria-current={current ? "page" : undefined}
            data-page-id={item.id}
            tabIndex={-1}
            className="page-switcher-option"
            data-active={current ? "true" : undefined}
            onClick={() => select(item.id)}
            onDoubleClick={() => {
              if (readOnly || onRename === undefined) return;
              setRenaming(item.id);
            }}
          >
            {renaming === item.id ? (
              <PageRename
                name={item.name}
                onDone={(next) => {
                  setRenaming(null);
                  const trimmed = next?.trim() ?? "";
                  if (trimmed !== "" && trimmed !== item.name) onRename?.(item.id, trimmed);
                }}
              />
            ) : (
              <span className="page-switcher-name">{item.name}</span>
            )}
            {item.meta === undefined ? null : <span className="page-switcher-meta">{item.meta}</span>}
            {current ? <Icon name="check" className="page-switcher-check" /> : null}
            {!actions || renaming === item.id ? null : (
              <span className="page-switcher-more-wrap" onClick={(event) => event.stopPropagation()}>
                <DropdownMenu
                  label={`Actions for ${item.name}`}
                  align="start"
                  trigger={
                    <button type="button" className="page-switcher-more" aria-label={`Actions for ${item.name}`}>
                      <Icon name="more" />
                    </button>
                  }
                >
                  {onRename === undefined ? null : (
                    <DropdownMenuItem icon="pencil" onSelect={() => setRenaming(item.id)}>
                      Rename
                    </DropdownMenuItem>
                  )}
                  {onMove === undefined ? null : (
                    <>
                      <DropdownMenuItem icon="chev-up" disabled={index === 0} onSelect={() => onMove(item.id, -1)}>
                        Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon="chev"
                        disabled={index === items.length - 1}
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
                        disabled={blocked !== null}
                        onSelect={() => onDelete(item.id)}
                      >
                        Delete
                      </DropdownMenuItem>
                      {blocked === null ? null : <p className="page-switcher-note">{blocked}</p>}
                    </>
                  )}
                </DropdownMenu>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  const pinRow = (
    <div className="page-switcher-pin">
      <span>Show on page</span>
      <Switch checked={pinned} aria-label="Show on page" onCheckedChange={onPinnedChange} />
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={cn("page-switcher", pinned ? "page-switcher-pinned" : "page-switcher-unpinned", className)}
    >
      {pinned ? (
        <div className="page-switcher-panel">
          <div className="page-switcher-head">
            <Icon name="list" className="page-switcher-head-icon" />
            <h2 className="page-switcher-title">{active?.name ?? label}</h2>
            <span aria-hidden="true" className="page-switcher-count">
              {items.length}
            </span>
            {showCreate ? (
              <ToolbarButton label={createLabel} icon="plus" className="h-7 min-w-7" onClick={onCreate} />
            ) : null}
          </div>
          {items.length === 0 ? (
            <p className="page-switcher-empty">Nothing here yet.</p>
          ) : (
            <div className="page-switcher-body">{rows}</div>
          )}
          {pinRow}
          {children}
        </div>
      ) : (
        <>
          <button
            type="button"
            className="page-switcher-pill"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={`${label}: ${active?.name ?? "none"}`}
            onClick={() => setOpen((current) => !current)}
          >
            <Icon name="list" className="page-switcher-pill-icon" />
            <span className="page-switcher-pill-name">{active?.name ?? label}</span>
            <Icon name="chev" className="page-switcher-pill-chev" />
          </button>
          {open ? (
            <div className="page-switcher-popover" ref={popoverRef}>
              {items.length === 0 ? null : rows}
              {showCreate ? (
                <button type="button" className="page-switcher-create" onClick={onCreate}>
                  <Icon name="plus" className="page-switcher-create-icon" />
                  {createLabel}
                </button>
              ) : null}
              <div className="page-switcher-divider" />
              {pinRow}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
