import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ArtifactControls } from "@artiflow/domain/artifact-controls";
import type { ScenePage } from "@artiflow/domain/scene";

import { NavDock } from "@/components/chrome/nav-dock.tsx";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { cn } from "@/lib/utils.ts";

import { canvasLockedReason, canvasPageActionsOf, type CanvasControls } from "../canvas-access.ts";

const GUIDE_KINDS = [
  { id: "", label: "No guides" },
  { id: "columns", label: "Columns" },
  { id: "rows", label: "Rows" },
  { id: "grid", label: "Grid" },
] as const;

const LIST_ROW =
  "flex h-[38px] w-full shrink-0 cursor-pointer items-center gap-[10px] rounded-[8px] px-[10px] text-[13.5px] text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-disabled:cursor-not-allowed aria-disabled:text-fg-disabled aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-disabled @max-[681px]:h-11";
const LIST_ICON = "size-[18px] shrink-0";
const NOTE = "mt-0.5 max-w-[220px] px-[10px] pt-1 pb-1.5 text-[11.5px] leading-[1.35] text-fg-subtle";
const ROWS = "mt-1 flex flex-col border-t border-line pt-1";

export function PagesPanel({
  controls,
  topControls,
  pages,
  currentId,
  open,
  onOpenChange,
  itemCount,
  removeBlocked,
  onShow,
  onCreate,
  onRename,
  onMove,
  onRemove,
  selectBlockedReason = null,
  layers,
  guidesKind,
  guidesVisible,
  onChooseGuides,
  onToggleGuides,
  system,
}: {
  controls: CanvasControls;
  topControls: ArtifactControls;
  pages: readonly Pick<ScenePage, "id" | "name">[];
  currentId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemCount: (id: string) => number;
  removeBlocked: (id: string) => string | null;
  onShow: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onMove: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
  selectBlockedReason?: string | null;
  layers: ReactNode | null;
  guidesKind: string | null;
  guidesVisible: boolean;
  onChooseGuides: (kind: string) => void;
  onToggleGuides: () => void;
  system: ReactNode;
}) {
  const [layersOpen, setLayersOpen] = useState(true);
  const [view, setView] = useState<"list" | "system">("list");
  const systemButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement | null>(null);
  const pageActions = canvasPageActionsOf(topControls, controls.editLocked);
  const locked = canvasLockedReason(topControls.edit, controls.editLocked);
  const selectBlocked = selectBlockedReason !== null && selectBlockedReason !== "";
  useDismissLayer(open && view === "system", () => setView("list"), DISMISS_LEVEL.panel);
  useEffect(() => {
    if (!open) setView("list");
  }, [open]);
  useEffect(() => {
    if (!open) return;
    if (view === "system") backButton.current?.focus({ preventScroll: true });
    else if (systemButton.current !== null && document.activeElement === document.body)
      systemButton.current.focus({ preventScroll: true });
  }, [open, view]);
  const back = () => {
    setView("list");
    requestAnimationFrame(() => systemButton.current?.focus({ preventScroll: true }));
  };
  const items =
    view === "system"
      ? []
      : pages.map((entry) => ({
          id: entry.id,
          name: entry.name,
          icon: "artboard" as const,
          meta: String(itemCount(entry.id)),
        }));
  const children =
    view === "system" ? (
      <div className="flex min-h-0 flex-col">
        <button ref={backButton} type="button" className={cn(LIST_ROW)} aria-label="Back to the list" onClick={back}>
          <Icon name="left" className={LIST_ICON} />
          <span>Back to the list</span>
        </button>
        <div className="canvas-layers-body min-h-0 overflow-y-auto">{system}</div>
      </div>
    ) : (
      <>
        {selectBlocked ? (
          <p id="canvas-select-blocked-reason" role="status" className={NOTE}>
            {selectBlockedReason}
          </p>
        ) : null}
        {layers === null ? null : (
          <section className="canvas-layers-section" aria-label="Layers">
            <button
              type="button"
              className="canvas-layers-toggle"
              aria-expanded={layersOpen}
              aria-controls="canvas-layers-body"
              onClick={() => setLayersOpen((value) => !value)}
            >
              <Icon name="chev" className={cn("size-3.5 transition-transform", !layersOpen && "-rotate-90")} />
              <span>Layers</span>
            </button>
            {layersOpen ? (
              <div id="canvas-layers-body" className="canvas-layers-body">
                {layers}
              </div>
            ) : null}
          </section>
        )}
        {controls.guidesEdit || controls.designSystemEdit ? (
          <div className={ROWS}>
            {controls.guidesEdit ? (
              <DropdownMenu
                label="Alignment guides"
                side="top"
                align="start"
                size="sm"
                trigger={
                  <button type="button" className={cn(LIST_ROW)} aria-label="Alignment guides">
                    <Icon name="grid" className={LIST_ICON} />
                    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-left">
                      Alignment guides
                    </span>
                    <Icon name="chev" className="size-3.5 shrink-0" />
                  </button>
                }
              >
                <DropdownMenuLabel>Alignment guides</DropdownMenuLabel>
                {GUIDE_KINDS.map((kind) => (
                  <DropdownMenuCheckboxItem
                    key={kind.id}
                    checked={(guidesKind ?? "") === kind.id}
                    disabled={locked !== null}
                    onSelect={() => onChooseGuides(kind.id)}
                  >
                    {kind.label}
                  </DropdownMenuCheckboxItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem
                  checked={guidesVisible}
                  disabled={guidesKind === null}
                  onSelect={onToggleGuides}
                >
                  Show guides
                </DropdownMenuCheckboxItem>
                {locked === null ? null : <p className={NOTE}>{locked}</p>}
              </DropdownMenu>
            ) : null}
            {controls.designSystemEdit ? (
              <button
                ref={systemButton}
                type="button"
                className={cn(LIST_ROW)}
                aria-label="Design system"
                onClick={() => setView("system")}
              >
                <Icon name="book" className={LIST_ICON} />
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-left">
                  Design system
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  return (
    <NavDock
      buttonLabel="Pages and layers"
      label="Pages and layers"
      buttonIcon="layers"
      items={items}
      activeId={currentId}
      open={open}
      onOpenChange={onOpenChange}
      onSelect={onShow}
      selectBlockedReason={selectBlocked ? selectBlockedReason : null}
      onCreate={pageActions.visible && view !== "system" ? onCreate : undefined}
      createLabel="Add page"
      onRename={pageActions.visible && view !== "system" ? onRename : undefined}
      onMove={pageActions.visible && view !== "system" ? onMove : undefined}
      onDelete={pageActions.visible && view !== "system" ? onRemove : undefined}
      removeBlocked={removeBlocked}
      blockedReason={pageActions.blocked}
      readOnly={!pageActions.visible}
      showList={view !== "system"}
    >
      {children}
    </NavDock>
  );
}
