import type { ControlState } from "@artiflow/domain/artifact-controls";

import { pageZoomLabel, zoomStepBlockedReason } from "../../lib/document-page.ts";

import { visibleBarItems, type BarItem } from "./action-bar-items.ts";

type PageZoomBarIcon = "minus" | "plus" | "min";

export type PageZoomBarAction = {
  readonly label: string;
  readonly icon?: PageZoomBarIcon;
  readonly shortcut?: string;
  readonly text?: string;
};

export type PageZoomBarItem = BarItem<PageZoomBarAction>;

export type PageZoomBarInput = {
  readonly zoom: number;
  readonly control: ControlState;
  readonly onlyPercentage: boolean;
};

const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const zoomStepControl = (zoom: number, control: ControlState, direction: -1 | 1): ControlState => {
  if (control.kind !== "enabled") return control;
  const reason = zoomStepBlockedReason(zoom, direction);
  return reason === null ? control : blocked(reason);
};

export function pageZoomBarItems(input: PageZoomBarInput): readonly PageZoomBarItem[] {
  const reset: PageZoomBarItem = {
    type: "action",
    id: "zoom-reset",
    control: input.control,
    value: { label: "Back to 100%", text: pageZoomLabel(input.zoom) },
  };
  if (input.onlyPercentage) return visibleBarItems([reset]);
  const items: readonly PageZoomBarItem[] = [
    {
      type: "action",
      id: "zoom-out",
      control: zoomStepControl(input.zoom, input.control, -1),
      value: { label: "Zoom out", icon: "minus", shortcut: "⌘−" },
    },
    reset,
    {
      type: "action",
      id: "zoom-in",
      control: zoomStepControl(input.zoom, input.control, 1),
      value: { label: "Zoom in", icon: "plus", shortcut: "⌘+" },
    },
    {
      type: "action",
      id: "zoom-fit",
      control: input.control,
      value: { label: "Fit to screen", icon: "min", shortcut: "1" },
    },
  ];
  return visibleBarItems(items);
}
