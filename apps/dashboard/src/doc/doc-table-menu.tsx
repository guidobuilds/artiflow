import { useEffect, useRef, type CSSProperties } from "react";

import { TABLE_ACTION_ITEMS, type TableActionId } from "./doc-table-actions.ts";

export type DocTableMenuProps = {
  x: number;
  y: number;
  disabledReasons?: Partial<Record<TableActionId, string>>;
  onAction: (id: TableActionId) => void;
  onClose: () => void;
};

export function DocTableMenu({ x, y, disabledReasons, onAction, onClose }: DocTableMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    itemRefs.current[0]?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (menuRef.current?.contains(event.target) === true) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose]);
  const focusItem = (index: number): void => {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    if (items.length === 0) return;
    const next = ((index % items.length) + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };
  const renderedX = typeof window === "undefined" ? x : Math.max(8, Math.min(x, window.innerWidth - 232));
  const renderedY = typeof window === "undefined" ? y : Math.max(8, Math.min(y, window.innerHeight - 420));
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Table actions"
      className="doc-table-menu"
      style={{ top: renderedY, left: renderedX } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        const current = itemRefs.current.findIndex((item) => item === document.activeElement);
        if (event.key === "ArrowDown") {
          event.preventDefault();
          focusItem(current + 1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          focusItem(current - 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          focusItem(0);
        } else if (event.key === "End") {
          event.preventDefault();
          focusItem(TABLE_ACTION_ITEMS.length - 1);
        }
      }}
    >
      {TABLE_ACTION_ITEMS.map((item, index) => {
        const disabledReason = disabledReasons?.[item.id];
        return (
          <button
            key={item.id}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            aria-disabled={disabledReason === undefined ? undefined : true}
            className={`doc-table-menu-item ${disabledReason === undefined ? "" : "is-disabled"}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (disabledReason !== undefined) return;
              onAction(item.id);
              onClose();
            }}
          >
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
