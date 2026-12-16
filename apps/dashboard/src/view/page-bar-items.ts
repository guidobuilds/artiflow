import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../components/chrome/action-bar-items.ts";

export type PageBarAction = {
  readonly label: string;
  readonly icon?: "refresh" | "chat" | "max" | "min";
  readonly shortcut?: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
};

export type PageBarItem = BarItem<PageBarAction>;

export type PageBarItemsInput = {
  readonly controls: ArtifactControls;
  readonly commenting: boolean;
  readonly full?: boolean;
  readonly onReload: () => void;
  readonly onFullToggle?: () => void;
  readonly onComment: () => void;
};

export function pageBarItems({
  controls,
  commenting,
  full = false,
  onReload,
  onFullToggle,
  onComment,
}: PageBarItemsInput): readonly PageBarItem[] {
  const fullScreen = controls.fullScreen.kind !== "absent";
  const items: readonly PageBarItem[] = [
    {
      type: "action",
      id: "reload-page",
      control: controls.reloadPage,
      value: { label: "Reload page", icon: "refresh", shortcut: "R", onClick: onReload },
    },
    { type: "separator", id: "separator-page" },
    ...(fullScreen
      ? ([
          {
            type: "action",
            id: "full-screen",
            control: controls.fullScreen,
            value: {
              label: full ? "Leave full screen" : "Full screen",
              icon: full ? "min" : "max",
              shortcut: "F",
              onClick: () => onFullToggle?.(),
            },
          },
          { type: "separator", id: "separator-full" },
        ] as readonly PageBarItem[])
      : []),
    {
      type: "action",
      id: "comment",
      control: controls.comment,
      value: {
        label: "Add comment",
        icon: "chat",
        shortcut: "C",
        pressed: commenting,
        onClick: onComment,
      },
    },
  ];
  return visibleBarItems(items);
}
