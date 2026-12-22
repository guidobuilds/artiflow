import { useEffect, useRef, type CSSProperties } from "react";

import { Icon } from "@/components/ui/icon.tsx";
import type { InsertItem, InsertItemId } from "./doc-controls.ts";

export type DocSlashMenuProps = {
  items: readonly InsertItem[];
  activeIndex: number;
  top: number;
  left: number;
  onSelect: (id: InsertItemId) => void;
  onHover: (index: number) => void;
};

export function DocSlashMenu({ items, activeIndex, top, left, onSelect, onHover }: DocSlashMenuProps) {
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, items]);
  return (
    <div
      data-doc-slash-menu=""
      role="menu"
      aria-label="Insert block"
      className="doc-slash-menu"
      style={{ top, left } as CSSProperties}
    >
      <p className="doc-slash-title">Insert</p>
      {items.length === 0 ? (
        <p className="doc-slash-empty" role="status">
          No blocks match
        </p>
      ) : (
        items.map((item, index) => (
          <button
            key={item.id}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            aria-selected={index === activeIndex}
            className={`doc-slash-item ${index === activeIndex ? "is-active" : ""}`}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(item.id)}
          >
            <Icon name={item.icon} className="size-4" />
            <span>{item.label}</span>
          </button>
        ))
      )}
    </div>
  );
}
