import type { ReactNode } from "react";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import type { ArtifactStatus, ArtifactStatusAction } from "@/lib/artifact-status.ts";
import { ArtifactTopBar } from "@/components/chrome/artifact-top-bar.tsx";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu.tsx";
import { useScenePins } from "../scene-comments.tsx";

export function TopBar({
  artifactId,
  documentTitle,
  revisionNumber,
  canDelete,
  controls,
  status,
  statusActions,
  oldVersion,
  revisionsOpen,
  onToggleRevisions,
  onReturnRevisions,
  onPlay,
  playing,
  onExit,
  onReload,
  onRenamed,
  viewerHref,
  onOverlayChange,
  dismissRequest,
  statusContent,
  embed = false,
}: {
  artifactId: string;
  documentTitle: string;
  revisionNumber: number | null;
  canDelete: boolean;
  controls: ArtifactControls;
  status: ArtifactStatus;
  statusActions: Partial<Record<ArtifactStatusAction, () => void>>;
  oldVersion: boolean;
  revisionsOpen: boolean;
  onToggleRevisions: () => void;
  onReturnRevisions: () => void;
  onPlay: () => void;
  playing?: boolean;
  onExit?: () => void;
  onReload: () => void;
  onRenamed: (title: string) => void;
  viewerHref: string;
  onOverlayChange?: (open: boolean) => void;
  dismissRequest?: number;
  statusContent?: ReactNode;
  embed?: boolean;
}) {
  const pins = useScenePins();
  return (
    <ArtifactTopBar
      artifactId={artifactId}
      kind="canvas"
      title={documentTitle}
      titleId="editor-title"
      controls={controls}
      canDelete={canDelete}
      status={status}
      statusActions={statusActions}
      version={{
        number: revisionNumber,
        old: oldVersion,
        open: revisionsOpen,
        onToggle: onToggleRevisions,
        onReturn: onReturnRevisions,
      }}
      comments={
        pins === null
          ? undefined
          : {
              open: pins.commentsOpen,
              count: pins.commentCount,
              controls: "document-comments",
              onToggle: pins.toggleComments,
            }
      }
      onPlay={onPlay}
      playing={playing}
      onExit={onExit}
      onReload={onReload}
      onRenamed={onRenamed}
      onOverlayChange={onOverlayChange}
      dismissRequest={dismissRequest}
      statusContent={statusContent}
      extraMenu={
        <DropdownMenuItem icon="ext" onSelect={() => window.location.assign(viewerHref)}>
          Open in viewer
        </DropdownMenuItem>
      }
      embed={embed}
    />
  );
}
