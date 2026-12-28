import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { floatingSurfaceClass } from "@/components/ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { filterSlashItems, INSERT_GROUPS, type InsertItemId } from "./doc-controls.ts";

export type DocInsertMenuProps = {
  disabledReason?: string;
  onInsert: (kind: InsertItemId) => void;
  onInsertImage?: () => void;
};

export function DocInsertMenu({ disabledReason, onInsert, onInsertImage }: DocInsertMenuProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const closeOnEscape = useCallback(() => {
    setOpen(false);
    window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);
  useDismissLayer(open, closeOnEscape, DISMISS_LEVEL.popover);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (menuRef.current?.contains(event.target) === true) return;
      if (triggerRef.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);
  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const trigger = triggerRef.current;
    if (trigger === null) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(470, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left - 180, window.innerWidth - width - 8));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 380);
    setPosition({ top: Math.max(8, top), left });
    window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
  }, [open]);
  const groups = useMemo(
    () =>
      INSERT_GROUPS.map((group) => ({
        ...group,
        items: query.trim() === "" ? group.items : filterSlashItems(query, group.items),
      })).filter((group) => group.items.length > 0),
    [query],
  );
  const pick = (kind: InsertItemId): void => {
    if (disabledReason !== undefined) return;
    setOpen(false);
    if (kind === "image") onInsertImage?.();
    else onInsert(kind);
  };
  if (disabledReason !== undefined) {
    return (
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="doc-insert-trigger"
            aria-label="Insert"
            aria-disabled="true"
            aria-haspopup="menu"
          >
            <Icon name="plus" className="size-4" />
            <span>Insert</span>
            <Icon name="chev" className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{[disabledReason, "Insert"].join("\n")}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <div className="doc-insert-root">
      <button
        ref={triggerRef}
        type="button"
        className="doc-insert-trigger"
        aria-label="Insert"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="plus" className="size-4" />
        <span>Insert</span>
        <Icon name="chev" className="size-3.5 text-fg-subtle" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Insert block"
          className={`${floatingSurfaceClass} doc-insert-menu fixed z-30 w-[min(470px,calc(100vw-16px))] p-1.5`}
          style={{ top: position.top, left: position.left } as CSSProperties}
        >
          <input
            ref={searchRef}
            aria-label="Find a block"
            className="doc-insert-search"
            placeholder="Find a block"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const first = groups[0]?.items[0];
              if (first !== undefined) pick(first.id);
            }}
          />
          <div className="doc-insert-groups">
            {groups.length === 0 ? (
              <p role="status" className="m-0 px-1 py-2 text-[12.5px] text-fg-subtle">
                No blocks match
              </p>
            ) : (
              groups.map((group) => (
                <section key={group.id} aria-label={group.label} className="grid content-start gap-0.5">
                  <h3 className="doc-insert-group-label">{group.label}</h3>
                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      title={item.hint}
                      className="doc-insert-item"
                      onClick={() => pick(item.id)}
                    >
                      <Icon name={item.icon} className="size-4 shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                    </button>
                  ))}
                </section>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
