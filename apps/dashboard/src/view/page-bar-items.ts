import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../components/chrome/action-bar-items.ts";

export type PageBarAction = {
  readonly label: string;
  readonly icon?: "refresh" | "chat";
  readonly shortcut?: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
};

export type PageBarItem = BarItem<PageBarAction>;

export type PageBarItemsInput = {
  readonly controls: ArtifactControls;
  readonly commenting: boolean;
  readonly onReload: () => void;
  readonly onComment: () => void;
};

export function pageBarItems({ controls, commenting, onReload, onComment }: PageBarItemsInput): readonly PageBarItem[] {
  const items: readonly PageBarItem[] = [
    {
      type: "action",
      id: "reload-page",
      control: controls.reloadPage,
      value: { label: "Reload page", icon: "refresh", shortcut: "R", onClick: onReload },
    },
    { type: "separator", id: "separator-page" },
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
