import { useEffect, useEffectEvent, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.tsx";
import { IconAction, type IconName } from "@/components/ui/icon.tsx";
import { Kbd } from "@/components/ui/kbd.tsx";

import { navigationShortcutOf } from "../canvas-navigation.ts";
import { ZOOM_PRESETS, type SurfaceArea } from "../canvas-zoom.ts";
import { editableTarget } from "../hooks/useCanvasNavigationShortcuts.ts";

function ZoomItem({
  icon,
  label,
  shortcut,
  disabled,
  onSelect,
}: {
  icon?: IconName;
  label: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem icon={icon} disabled={disabled} onSelect={onSelect}>
      <span className="flex items-center justify-between gap-4">
        <span className="truncate">{label}</span>
        {shortcut === undefined ? null : <Kbd>{shortcut}</Kbd>}
      </span>
    </DropdownMenuItem>
  );
}

export function ZoomControl({
  zoomLevel,
  fitted,
  viewport,
  zoomAt,
  setFitted,
  zoomTo,
  fitBox,
  selectionBox,
}: {
  zoomLevel: number;
  fitted: boolean;
  viewport: { w: number; h: number };
  zoomAt: (x: number, y: number, factor: number) => void;
  setFitted: (fitted: boolean) => void;
  zoomTo: (scale: number) => void;
  fitBox: (box: SurfaceArea) => void;
  selectionBox: SurfaceArea | null;
}) {
  const onZoomKey = useEffectEvent((event: KeyboardEvent) => {
    if (editableTarget(event.target)) return;
    const intent = navigationShortcutOf(event);
    if (intent === null || intent.kind !== "zoom") return;
    event.preventDefault();
    if (intent.target === "fit") setFitted(true);
    else if (intent.target === "actual") zoomTo(1);
    else if (selectionBox !== null) fitBox(selectionBox);
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onZoomKey(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div role="group" aria-label="Canvas zoom" className="canvas-zoom">
      <IconAction icon="min" label="Zoom out" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 0.8)} />
      <DropdownMenu
        label="Zoom level"
        side="top"
        align="end"
        trigger={
          <button type="button" className="canvas-zoom-level" aria-label={`Zoom level, ${zoomLevel}%`}>
            {zoomLevel}%
          </button>
        }
      >
        <DropdownMenuLabel>Zoom</DropdownMenuLabel>
        {ZOOM_PRESETS.map((preset) => (
          <ZoomItem
            key={preset}
            label={`${Math.round(preset * 100)}%`}
            shortcut={preset === 1 ? "Ctrl/⌘ 0" : undefined}
            onSelect={() => zoomTo(preset)}
          />
        ))}
        <DropdownMenuSeparator />
        <ZoomItem icon="max" label="Zoom to fit" shortcut="⇧ 1" onSelect={() => setFitted(true)} />
        <ZoomItem
          icon="artboard"
          label="Zoom to selection"
          shortcut="⇧ 2"
          disabled={selectionBox === null}
          onSelect={() => {
            if (selectionBox !== null) fitBox(selectionBox);
          }}
        />
      </DropdownMenu>
      <IconAction icon="plus" label="Zoom in" onClick={() => zoomAt(viewport.w / 2, viewport.h / 2, 1.25)} />
      <IconAction icon="max" label="Fit surface" aria-pressed={fitted} onClick={() => setFitted(true)} />
    </div>
  );
}
