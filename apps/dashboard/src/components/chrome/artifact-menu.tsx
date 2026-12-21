import type { ReactNode } from "react";

import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { EXPORT_OFFERINGS, type ExportFormat } from "@/viewer-tabs.ts";

export const blockedReasonOf = (control: ControlState): string | undefined =>
  control.kind === "blocked" ? control.reason : undefined;

const EXPORT_ICONS: Record<ExportFormat, "markdown" | "doc" | "html" | "text" | "ext"> = {
  markdown: "markdown",
  docx: "doc",
  html: "html",
  text: "text",
  pdf: "ext",
};

export function ArtifactMenu({
  controls,
  kind,
  canDelete,
  extraMenu,
  onRename,
  onCopyLink,
  onExport,
  onReload,
  onShortcuts,
  onDelete,
}: {
  controls: ArtifactControls;
  kind: string;
  canDelete: boolean;
  extraMenu?: ReactNode;
  onRename: () => void;
  onCopyLink: () => void;
  onExport: (format: ExportFormat) => void;
  onReload: () => void;
  onShortcuts: () => void;
  onDelete: () => void;
}) {
  const rename = controls.rename;
  const copyLink = controls.copyLink;
  const reload = controls.reload;
  const shortcuts = controls.shortcuts;
  const remove = controls.delete;
  const exportControl = controls.export;
  const exportBlocked = blockedReasonOf(exportControl);
  const exportAbsent = exportControl.kind === "absent";
  const renameBlocked = blockedReasonOf(rename);
  const copyBlocked = blockedReasonOf(copyLink);
  const reloadBlocked = blockedReasonOf(reload);
  const shortcutsBlocked = blockedReasonOf(shortcuts);
  const deleteBlocked = blockedReasonOf(remove);
  const showDelete = canDelete && remove.kind !== "absent";
  return (
    <>
      {rename.kind === "absent" ? null : (
        <DropdownMenuItem icon="pencil" disabledReason={renameBlocked} onSelect={onRename}>
          Rename
        </DropdownMenuItem>
      )}
      {copyLink.kind === "absent" ? null : (
        <DropdownMenuItem icon="link" disabledReason={copyBlocked} onSelect={onCopyLink}>
          Copy link to this artifact
        </DropdownMenuItem>
      )}
      {exportAbsent ? null : kind === "markdown" && exportBlocked === undefined ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger icon="down">Export</DropdownMenuSubTrigger>
          <DropdownMenuSubContent label="Export">
            {EXPORT_OFFERINGS.map((offering) => (
              <DropdownMenuItem
                key={offering.format}
                icon={EXPORT_ICONS[offering.format]}
                onSelect={() => onExport(offering.format)}
              >
                {offering.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : (
        <DropdownMenuItem icon="down" disabledReason={exportBlocked ?? "Not available for this type yet"}>
          Export
        </DropdownMenuItem>
      )}
      {reload.kind === "absent" ? null : (
        <DropdownMenuItem icon="refresh" disabledReason={reloadBlocked} onSelect={onReload}>
          Reload
        </DropdownMenuItem>
      )}
      {shortcuts.kind === "absent" ? null : (
        <DropdownMenuItem icon="keyboard" shortcut="?" disabledReason={shortcutsBlocked} onSelect={onShortcuts}>
          Shortcuts
        </DropdownMenuItem>
      )}
      {extraMenu}
      {showDelete ? (
        <DropdownMenuItem icon="trash" danger disabledReason={deleteBlocked} onSelect={onDelete}>
          Delete
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
