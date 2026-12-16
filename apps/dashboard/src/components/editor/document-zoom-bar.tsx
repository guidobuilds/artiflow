import type { MouseEvent } from "react";
import type { ControlState } from "@artiflow/domain/artifact-controls";

import { ActionBar, type BarAction } from "@/components/chrome/action-bar.tsx";
import type { BarItem } from "@/components/chrome/action-bar-items.ts";
import { PAGE_ZOOM_DEFAULT, nextPageZoom } from "@/document-page.ts";

import { pageZoomBarItems } from "./document-bar-items.ts";

const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();

const ZOOM_BUTTON = "min-w-11";
const ZOOM_VALUE = "w-[47.2px] min-w-[47.2px] px-0 text-[13px] tabular-nums";

export type DocumentZoomBarProps = {
  zoom: number;
  control: ControlState;
  onlyPercentage: boolean;
  onChange: (zoom: number) => void;
  onFit: () => void;
};

export function DocumentZoomBar({ zoom, control, onlyPercentage, onChange, onFit }: DocumentZoomBarProps) {
  const onClickFor = (id: string): (() => void) => {
    if (id === "zoom-out") return () => onChange(nextPageZoom(zoom, -1));
    if (id === "zoom-in") return () => onChange(nextPageZoom(zoom, 1));
    if (id === "zoom-fit") return onFit;
    return () => onChange(PAGE_ZOOM_DEFAULT);
  };
  const items: BarItem<BarAction>[] = pageZoomBarItems({ zoom, control, onlyPercentage }).map((item) =>
    item.type === "action"
      ? {
          type: "action",
          id: item.id,
          control: item.control,
          value: {
            ...item.value,
            className: item.id === "zoom-reset" ? ZOOM_VALUE : ZOOM_BUTTON,
            onMouseDown: keepSelection,
            onClick: onClickFor(item.id),
          },
        }
      : item,
  );
  return <ActionBar label="Page zoom" items={items} placement="dock-right" />;
}
