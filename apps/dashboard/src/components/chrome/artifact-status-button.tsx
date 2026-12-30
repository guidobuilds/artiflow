import { useRef, type ReactNode } from "react";

import type { ArtifactStatus, ArtifactStatusAction } from "@/lib/artifact-status.ts";
import { ArtifactPopover, ArtifactWindowActions, ArtifactWindowButton } from "@/components/chrome/artifact-popover.tsx";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";

export function ArtifactStatusButton({
  status,
  disabledReason,
  open,
  onOpenChange,
  onAction,
  portalContainer,
  openedByUser,
  shouldReturnFocus,
  statusContent,
}: {
  status: ArtifactStatus;
  disabledReason?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: ArtifactStatusAction) => void;
  portalContainer?: HTMLElement | null;
  openedByUser: boolean;
  shouldReturnFocus?: () => boolean;
  statusContent?: ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const controlledId = "artifact-status-window";
  return (
    <>
      <ToolbarButton
        label={status.title}
        icon={status.icon}
        tone={status.hot ? "hot" : "default"}
        tooltip={status.title}
        tooltipAlign="start"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? controlledId : undefined}
        ref={buttonRef}
        disabledReason={disabledReason}
        onClick={() => onOpenChange(!open)}
      />
      <ArtifactPopover
        open={open}
        onOpenChange={onOpenChange}
        title={status.title}
        width={340}
        portalContainer={portalContainer}
        outsideIgnoreRef={buttonRef}
        onFocusOutside={(event) => {
          if (!openedByUser && event.target instanceof Element && event.target.matches(".canvas-stage"))
            event.preventDefault();
        }}
        contentId={controlledId}
        returnFocus={openedByUser ? buttonRef : undefined}
        shouldReturnFocus={shouldReturnFocus}
        autoFocus={openedByUser}
      >
        <p className="m-0">{status.text}</p>
        {status.detail === undefined ? null : <p className="mt-2 mb-0">{status.detail}</p>}
        {statusContent}
        {status.actions.length === 0 ? null : (
          <ArtifactWindowActions>
            {status.actions.map((action, index) => (
              <ArtifactWindowButton
                key={action.id}
                primary={index === 0}
                onClick={() => {
                  onOpenChange(false);
                  onAction(action.id);
                }}
              >
                {action.label}
              </ArtifactWindowButton>
            ))}
          </ArtifactWindowActions>
        )}
      </ArtifactPopover>
    </>
  );
}
