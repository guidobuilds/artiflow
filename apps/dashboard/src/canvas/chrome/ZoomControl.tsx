import { useEffect, useEffectEvent, type ReactElement } from "react";
import type { ControlState } from "@artiflow/domain/artifact-controls";

import { ActionBar, type BarAction } from "@/components/chrome/action-bar.tsx";
import type { BarItem } from "@/components/chrome/action-bar-items.ts";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.tsx";
import { Kbd } from "@/components/ui/kbd.tsx";

import { navigationShortcutOf } from "../canvas-navigation.ts";
import { zoomBarItems, zoomMenuItems, type SurfaceArea, type ZoomMenuItem } from "../canvas-zoom.ts";
import { shortcutBlocked } from "../hooks/useCanvasNavigationShortcuts.ts";

function ZoomItem({ icon, item, onSelect }: { icon?: "max" | "artboard"; item: ZoomMenuItem; onSelect: () => void }) {
  return (
    <DropdownMenuItem icon={icon} disabled={item.disabled} onSelect={onSelect}>
      <span className="flex items-center justify-between gap-4">
        <span className="truncate">{item.label}</span>
        {item.shortcut === undefined ? null : <Kbd>{item.shortcut}</Kbd>}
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
  control,
  onlyPercentage = false,
  shortcutsEnabled = true,
}: {
  zoomLevel: number;
  fitted: boolean;
  viewport: { w: number; h: number };
  zoomAt: (x: number, y: number, factor: number) => void;
  setFitted: (fitted: boolean) => void;
  zoomTo: (scale: number) => void;
  fitBox: (box: SurfaceArea) => void;
  selectionBox: SurfaceArea | null;
  control: ControlState;
  onlyPercentage?: boolean;
  shortcutsEnabled?: boolean;
}) {
  const onZoomKey = useEffectEvent((event: KeyboardEvent) => {
    if (control.kind !== "enabled") return;
    if (shortcutBlocked(event.target)) return;
    const intent = navigationShortcutOf(event);
    if (intent === null || intent.kind !== "zoom") return;
    event.preventDefault();
    if (intent.target === "fit") setFitted(true);
    else if (intent.target === "actual") zoomTo(1);
    else if (intent.target === "selection") {
      if (selectionBox !== null) fitBox(selectionBox);
    } else if (intent.target === "in") zoomAt(viewport.w / 2, viewport.h / 2, 1.25);
    else zoomAt(viewport.w / 2, viewport.h / 2, 0.8);
  });
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKey = (event: KeyboardEvent) => onZoomKey(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcutsEnabled]);

  const menu = zoomMenuItems({ selectionBox });
  const presets = menu.filter((item) => item.kind === "preset");
  const fit = menu.find((item) => item.kind === "fit");
  const selection = menu.find((item) => item.kind === "selection");
  const withMenu = (button: ReactElement) => (
    <DropdownMenu trigger={button} label="Zoom level" side="top" align="center" size="sm">
      <DropdownMenuLabel>Zoom</DropdownMenuLabel>
      {presets.map((item) => (
        <ZoomItem key={item.label} item={item} onSelect={() => zoomTo(Number(item.label.replace("%", "")) / 100)} />
      ))}
      <DropdownMenuSeparator />
      {fit === undefined ? null : <ZoomItem icon="max" item={fit} onSelect={() => setFitted(true)} />}
      {selection === undefined ? null : (
        <ZoomItem
          icon="artboard"
          item={selection}
          onSelect={() => {
            if (selectionBox !== null) fitBox(selectionBox);
          }}
        />
      )}
    </DropdownMenu>
  );
  const items: BarItem<BarAction>[] = zoomBarItems({ zoomLevel, fitted, control, onlyPercentage }).map((item) => {
    const base = {
      label: item.value.label,
      icon: item.value.icon,
      shortcut: item.value.shortcut,
      text: item.value.text,
      pressed: item.value.pressed,
    };
    const action: BarAction =
      item.id === "zoom-level"
        ? { ...base, render: withMenu }
        : item.id === "zoom-out"
          ? { ...base, onClick: () => zoomAt(viewport.w / 2, viewport.h / 2, 0.8) }
          : item.id === "zoom-in"
            ? { ...base, onClick: () => zoomAt(viewport.w / 2, viewport.h / 2, 1.25) }
            : { ...base, onClick: () => setFitted(true) };
    return { type: "action", id: item.id, control: item.control, value: action };
  });
  return <ActionBar label="Canvas zoom" items={items} placement="dock-right" />;
}
