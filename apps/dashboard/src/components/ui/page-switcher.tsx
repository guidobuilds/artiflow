import { useEffect, useRef, useState, type ReactNode } from "react";

import { NavRows, type NavRowClasses } from "@/components/chrome/nav-dock.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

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
  children?: ReactNode;
  className?: string;
};

const PAGE_ROW_CLASSES: NavRowClasses = {
  list: "page-switcher-list",
  option: "page-switcher-option",
  name: "page-switcher-name",
  meta: "page-switcher-meta",
  check: "page-switcher-check",
  moreWrap: "page-switcher-more-wrap",
  more: "page-switcher-more",
  rename: "page-switcher-rename",
  note: "page-switcher-note",
};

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
  children,
  className,
}: PageSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const active = items.find((item) => item.id === activeId) ?? null;
  const popoverOpen = !pinned && open;

  const closeList = () => setOpen(false);

  useDismissLayer(popoverOpen, closeList, DISMISS_LEVEL.popover);

  useEffect(() => {
    if (!popoverOpen) return;
    let settled = false;
    const timer = window.setTimeout(() => {
      settled = true;
    }, 150);
    const outside = (event: Event) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      if (event.type === "scroll" && !settled) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
    };
  }, [popoverOpen]);

  const showCreate = !readOnly && onCreate !== undefined;

  const rows = (
    <NavRows
      label={label}
      items={items}
      activeId={activeId}
      onSelect={onSelect}
      onAfterSelect={pinned ? undefined : closeList}
      onRename={onRename}
      onMove={onMove}
      onDelete={onDelete}
      removeBlocked={removeBlocked}
      readOnly={readOnly}
      classes={PAGE_ROW_CLASSES}
      focusActive={popoverOpen}
    />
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
              <ToolbarButton label={createLabel} icon="plus" className="h-7 min-w-7" onClick={onCreate} size="sm" />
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
            <div className="page-switcher-popover">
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
