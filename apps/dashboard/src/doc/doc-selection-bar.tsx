import type { RefObject } from "react";

import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu.tsx";
import { STYLE_ITEMS } from "./doc-controls.ts";
import type { BlockActionKind } from "./doc-actions.ts";

export type DocSelectionBarProps = {
  selectedCount: number;
  canEdit: boolean;
  allProtected: boolean;
  onMove: (direction: -1 | 1) => void;
  onDuplicate: () => void;
  onBold: () => void;
  onClearFormat: () => void;
  onConvert: (kind: BlockActionKind) => void;
  onToggleProtection: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onClear: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function DocSelectionBar({
  selectedCount,
  canEdit,
  allProtected,
  onMove,
  onDuplicate,
  onBold,
  onClearFormat,
  onConvert,
  onToggleProtection,
  onCopy,
  onDelete,
  onClear,
  returnFocus,
}: DocSelectionBarProps) {
  return (
    <div
      role="region"
      aria-label="Selected blocks"
      className="doc-selection-bar flex flex-wrap items-center gap-2 border-b border-line-strong bg-surface px-3 py-2"
    >
      <span className="text-[12px] font-medium text-fg-muted">
        {selectedCount} {selectedCount === 1 ? "block selected" : "blocks selected"}
      </span>
      <button type="button" className="doc-secondary-button" onClick={() => onMove(-1)}>
        Move up
      </button>
      <button type="button" className="doc-secondary-button" onClick={() => onMove(1)}>
        Move down
      </button>
      <button type="button" className="doc-secondary-button" onClick={onDuplicate}>
        Duplicate
      </button>
      <button type="button" className="doc-secondary-button" onClick={onBold}>
        Bold blocks
      </button>
      <button type="button" className="doc-secondary-button" onClick={onClearFormat}>
        Clear formatting
      </button>
      <DropdownMenu
        label="Convert blocks"
        className="doc-scroll-menu"
        returnFocus={returnFocus}
        trigger={
          <button type="button" className="doc-secondary-button">
            Convert blocks
          </button>
        }
      >
        {STYLE_ITEMS.map((item) => (
          <DropdownMenuItem key={item.id} icon={item.icon} onSelect={() => onConvert(item.id)}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenu>
      <button type="button" className="doc-secondary-button" disabled={!canEdit} onClick={onToggleProtection}>
        {allProtected ? "Unprotect" : "Protect from MCP edits"}
      </button>
      <button type="button" className="doc-secondary-button" onClick={onCopy}>
        Copy text
      </button>
      <button type="button" className="doc-secondary-button" onClick={onDelete} aria-label="Delete selected blocks">
        Delete blocks
      </button>
      <button type="button" className="doc-secondary-button" onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}
