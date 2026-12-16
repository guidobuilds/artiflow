import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { ActionBar } from "@/components/chrome/action-bar.tsx";

import { pageBarItems } from "./page-bar-items.ts";

export type PageBarProps = {
  controls: ArtifactControls;
  commenting: boolean;
  onReload: () => void;
  onComment: () => void;
};

export function PageBar({ controls, commenting, onReload, onComment }: PageBarProps) {
  return (
    <ActionBar
      label="Page tools"
      items={pageBarItems({ controls, commenting, onReload, onComment })}
      placement="float"
    />
  );
}
