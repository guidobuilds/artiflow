import type { ControlState } from "@artiflow/domain/artifact-controls";

import { fitScale, zoomBy } from "./scene-api.ts";

export type ZoomViewport = { w: number; h: number };
export type ZoomPoint = { x: number; y: number };
export type ZoomView = { scale: number; view: ZoomPoint };
export type SurfaceArea = { x: number; y: number; w: number; h: number };

export const ZOOM_PRESETS = [0.25, 0.5, 1, 2] as const;

export type SurfaceAnchor = { readonly x: number; readonly y: number; readonly ids: readonly string[] };

export const originShiftedPan = (
  pan: ZoomPoint,
  from: SurfaceAnchor,
  to: SurfaceAnchor,
  scale: number,
): ZoomPoint | null => {
  if (from.x === to.x && from.y === to.y) return null;
  if (!to.ids.some((id) => from.ids.includes(id))) return null;
  return { x: pan.x + (to.x - from.x) * scale, y: pan.y + (to.y - from.y) * scale };
};

export function presetView(target: number, viewport: ZoomViewport, current: ZoomView): ZoomView {
  const scale = zoomBy(target, 1);
  const unit = current.scale === 0 ? 1 : current.scale;
  const centerX = viewport.w / 2;
  const centerY = viewport.h / 2;
  const originX = (centerX - current.view.x) / unit;
  const originY = (centerY - current.view.y) / unit;
  return { scale, view: { x: centerX - originX * scale, y: centerY - originY * scale } };
}

export function frameBoxView(box: SurfaceArea, viewport: ZoomViewport): ZoomView {
  const scale = fitScale({ w: box.w, h: box.h }, viewport);
  return {
    scale,
    view: {
      x: Math.round(viewport.w / 2 - (box.x + box.w / 2) * scale),
      y: Math.round(viewport.h / 2 - (box.y + box.h / 2) * scale),
    },
  };
}

export function unionArea(areas: readonly SurfaceArea[]): SurfaceArea | null {
  const kept = areas.filter((area) => area.w > 0 && area.h > 0);
  if (kept.length === 0) return null;
  const left = Math.min(...kept.map((area) => area.x));
  const top = Math.min(...kept.map((area) => area.y));
  const right = Math.max(...kept.map((area) => area.x + area.w));
  const bottom = Math.max(...kept.map((area) => area.y + area.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export type ZoomBarIcon = "minus" | "plus" | "min";

export type ZoomBarAction = {
  readonly label: string;
  readonly icon?: ZoomBarIcon;
  readonly shortcut?: string;
  readonly text?: string;
  readonly pressed?: boolean;
};

export type ZoomBarItem = {
  readonly type: "action";
  readonly id: string;
  readonly control: ControlState;
  readonly value: ZoomBarAction;
};

export function zoomBarItems({
  zoomLevel,
  fitted,
  control,
  onlyPercentage,
}: {
  readonly zoomLevel: number;
  readonly fitted: boolean;
  readonly control: ControlState;
  readonly onlyPercentage: boolean;
}): readonly ZoomBarItem[] {
  if (control.kind === "absent") return [];
  const level: ZoomBarItem = {
    type: "action",
    id: "zoom-level",
    control,
    value: { label: `Zoom level, ${zoomLevel}%`, text: `${zoomLevel}%` },
  };
  if (onlyPercentage) return [level];
  return [
    {
      type: "action",
      id: "zoom-out",
      control,
      value: { label: "Zoom out", icon: "minus", shortcut: "⌘−" },
    },
    level,
    {
      type: "action",
      id: "zoom-in",
      control,
      value: { label: "Zoom in", icon: "plus", shortcut: "⌘+" },
    },
    {
      type: "action",
      id: "zoom-fit",
      control,
      value: { label: "Fit to screen", icon: "min", shortcut: "1", pressed: fitted },
    },
  ];
}

export type ZoomMenuKind = "preset" | "fit" | "selection";

export type ZoomMenuItem = {
  readonly kind: ZoomMenuKind;
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled: boolean;
};

export function zoomMenuItems({
  selectionBox,
}: {
  readonly selectionBox: SurfaceArea | null;
}): readonly ZoomMenuItem[] {
  return [
    ...ZOOM_PRESETS.map((preset) => ({
      kind: "preset" as const,
      label: `${Math.round(preset * 100)}%`,
      shortcut: preset === 1 ? "⌘ 0" : undefined,
      disabled: false,
    })),
    { kind: "fit" as const, label: "Fit to screen", shortcut: "1", disabled: false },
    {
      kind: "selection" as const,
      label: "Zoom to selection",
      shortcut: "⇧ 2",
      disabled: selectionBox === null,
    },
  ];
}
