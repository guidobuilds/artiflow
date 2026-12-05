import { useEffect, useRef, useState, type CSSProperties } from "react";

import type { InteriorInsertKind, InteriorStructureOp } from "@artiflow/domain/interior-insert";

import { CommentActionButton } from "@/components/comments/comment-action-button.tsx";
import { DropdownMenu, DropdownMenuItem } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";

import { INTERIOR_INSERT_ACTIONS } from "../interior-selection.ts";
import type { CanvasControls } from "../canvas-access.ts";

export function ElementBar({
  controls,
  tag,
  left,
  top,
  anchor,
  inverse,
  busy,
  readOnly,
  canSelectParent,
  canEditText,
  canComment,
  onSelectParent,
  onEditText,
  onInsert,
  onStructure,
  onComment,
}: {
  controls: CanvasControls;
  tag: string;
  left: number;
  top: number;
  anchor: "above" | "below";
  inverse: number;
  busy: boolean;
  readOnly: boolean;
  canSelectParent: boolean;
  canEditText: boolean;
  canComment?: boolean;
  onSelectParent: () => void;
  onEditText: () => void;
  onInsert: (kind: InteriorInsertKind) => void;
  onStructure: (op: InteriorStructureOp) => void;
  onComment?: () => void;
}) {
  const blocked = readOnly ? "This design is read only" : busy ? "Working…" : undefined;
  const label = `Element actions for ${tag}`;
  const identity = `${tag}|${left}|${top}`;
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(identity);
  const panelRef = useRef<HTMLDivElement | null>(null);
  if (shown !== identity) {
    setShown(identity);
    setOpen(false);
  }
  useEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true });
  }, [open]);
  if (!controls.elementBar) return null;
  return (
    <Toolbar
      label={label}
      floating
      className="canvas-element-bar"
      data-anchor={anchor}
      aria-busy={busy}
      style={{ left, top, "--canvas-interior-inverse": String(inverse) } as CSSProperties}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Popover
        label={label}
        open={open}
        onOpenChange={setOpen}
        side={anchor === "above" ? "top" : "bottom"}
        className="p-[3px]"
        trigger={<ToolbarButton label={label} icon="more" pressed={open} />}
      >
        <div ref={panelRef} tabIndex={-1} className="outline-none" onPointerDown={(event) => event.stopPropagation()}>
          <Toolbar label={label}>
            {canSelectParent ? <ToolbarButton label="Select parent" icon="parent" onClick={onSelectParent} /> : null}
            {canEditText ? (
              <ToolbarButton
                label="Edit text"
                icon="pencil"
                shortcut="Enter"
                disabledReason={blocked}
                onClick={onEditText}
              />
            ) : null}
            <DropdownMenu
              label="Insert"
              trigger={
                <ToolbarButton
                  label="Insert"
                  icon="plus"
                  disabledReason={blocked}
                  trailing={<Icon name="chev" className="size-3" />}
                />
              }
            >
              {INTERIOR_INSERT_ACTIONS.map((action) => (
                <DropdownMenuItem
                  key={action.id}
                  icon={action.icon}
                  disabled={blocked !== undefined}
                  onSelect={() => onInsert(action.id)}
                >
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
            <ToolbarSeparator />
            <ToolbarButton
              label="Duplicate"
              icon="copy"
              shortcut="⌘D"
              disabledReason={blocked}
              onClick={() => onStructure("duplicate")}
            />
            <ToolbarButton
              label="Delete"
              icon="trash"
              tone="danger"
              shortcut="Del"
              disabledReason={blocked}
              onClick={() => onStructure("remove")}
            />
            {canComment === true && onComment !== undefined ? (
              <>
                <ToolbarSeparator />
                <CommentActionButton showLabel onComment={onComment} />
              </>
            ) : null}
          </Toolbar>
        </div>
      </Popover>
    </Toolbar>
  );
}
