import type { RefObject } from "react";

import type { ArtifactShortcut } from "@/lib/artifact-shortcuts.ts";
import { ArtifactPopover } from "@/components/chrome/artifact-popover.tsx";

export function ArtifactShortcutsWindow({
  open,
  onClose,
  shortcuts,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
}: {
  open: boolean;
  onClose: () => void;
  shortcuts: readonly ArtifactShortcut[];
  portalContainer?: HTMLElement | null;
  returnFocus?: RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
}) {
  return (
    <ArtifactPopover
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Shortcuts"
      width={320}
      portalContainer={portalContainer}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
      bodyClassName="max-h-[calc(100dvh-138px)] overflow-y-auto"
    >
      <div>
        {shortcuts.map((shortcut, index) => (
          <div
            key={`${shortcut.label}-${shortcut.keys}-${index}`}
            className="flex h-8 items-center justify-between gap-3"
          >
            <span className="min-w-0 truncate text-[14px] text-fg">{shortcut.label}</span>
            <span className="shrink-0 text-[13px] text-fg-muted">{shortcut.keys}</span>
          </div>
        ))}
      </div>
    </ArtifactPopover>
  );
}
