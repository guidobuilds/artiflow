import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { ActionBar } from "@/components/chrome/action-bar.tsx";

import { pageBarItems } from "./page-bar-items.ts";

export type PageBarProps = {
  controls: ArtifactControls;
  commenting: boolean;
  full?: boolean;
  onReload: () => void;
  onFullToggle?: () => void;
  onComment: () => void;
};

export function PageBar({ controls, commenting, full, onReload, onFullToggle, onComment }: PageBarProps) {
  return (
    <ActionBar
      label="Page tools"
      items={pageBarItems({ controls, commenting, full, onReload, onFullToggle, onComment })}
      placement="float"
    />
  );
}
