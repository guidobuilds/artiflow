import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.tsx";
import { FloatingPanel } from "@/components/ui/floating-panel.tsx";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";

import type { CanvasControls } from "../canvas-access.ts";

export type CanvasUtility = "system" | "shortcuts";

const GUIDE_KINDS = [
  { id: "", label: "No guides" },
  { id: "columns", label: "Columns" },
  { id: "rows", label: "Rows" },
  { id: "grid", label: "Grid" },
] as const;

export function UtilityDock({
  controls,
  open,
  onOpen,
  guidesKind,
  guidesVisible,
  readOnly,
  onChooseGuides,
  onToggleGuides,
  system,
}: {
  controls: CanvasControls;
  open: CanvasUtility | null;
  onOpen: (next: CanvasUtility | null) => void;
  guidesKind: string | null;
  guidesVisible: boolean;
  readOnly: boolean;
  onChooseGuides: (kind: string) => void;
  onToggleGuides: () => void;
  system: ReactNode;
}) {
  const toggle = (utility: CanvasUtility) => onOpen(open === utility ? null : utility);
  const close = () => {
    const opener = open;
    onOpen(null);
    requestAnimationFrame(() => {
      const button = document.querySelector(`[data-utility="${opener}"]`);
      if (button instanceof HTMLElement) button.focus({ preventScroll: true });
    });
  };
  return (
    <div className="canvas-dock">
      {open === "system" ? (
        <FloatingPanel title="Design system" onClose={close} className="canvas-dock-panel w-[440px]">
          {system}
        </FloatingPanel>
      ) : null}
      <Toolbar label="Canvas utilities" floating>
        {!controls.guidesEdit ? null : (
          <DropdownMenu
            label="Alignment guides"
            side="top"
            trigger={<ToolbarButton label="Alignment guides" icon="grid" size="sm" />}
          >
            <DropdownMenuLabel>Alignment guides</DropdownMenuLabel>
            {GUIDE_KINDS.map((kind) => (
              <DropdownMenuCheckboxItem
                key={kind.id}
                checked={(guidesKind ?? "") === kind.id}
                disabled={readOnly}
                onSelect={() => onChooseGuides(kind.id)}
              >
                {kind.label}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={guidesVisible} disabled={guidesKind === null} onSelect={onToggleGuides}>
              Show guides
            </DropdownMenuCheckboxItem>
          </DropdownMenu>
        )}
        {!controls.designSystemEdit ? null : (
          <ToolbarButton
            label="Design system"
            icon="book"
            data-utility="system"
            pressed={open === "system"}
            aria-expanded={open === "system"}
            onClick={() => toggle("system")}
            size="sm"
          />
        )}
      </Toolbar>
    </div>
  );
}
