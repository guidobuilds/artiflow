import type { ReactNode } from "react";
import type { ControlState } from "@artiflow/domain/artifact-controls";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";
import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";

const SECTION_TITLE = "mt-[18px] mb-2 text-[13px] font-semibold";

export type InspectorArrange = {
  readonly count: number;
  readonly control: ControlState;
  readonly onBringToFront: () => void;
  readonly onSendToBack: () => void;
  readonly onDelete: () => void;
};

export function InspectorPanel({
  label,
  title,
  detail,
  flush = false,
  onClose,
  onBlurOutside,
  arrange,
  children,
}: {
  label: string;
  title: string;
  detail?: string;
  flush?: boolean;
  onClose: () => void;
  onBlurOutside?: () => void;
  arrange?: InspectorArrange;
  children?: ReactNode;
}) {
  const reason = arrange?.control.kind === "blocked" ? arrange.control.reason : undefined;
  return (
    <ArtifactPanel
      id="canvas-inspector"
      title={title}
      label={label}
      detail={detail}
      onClose={onClose}
      onBlur={(event) => {
        if (onBlurOutside === undefined) return;
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onBlurOutside();
      }}
    >
      <div className={flush ? "flex min-h-0 flex-col" : "flex min-h-0 flex-col gap-4 py-4"}>
        {children}
        {arrange === undefined || arrange.control.kind === "absent" ? null : (
          <section className="flex flex-col" aria-label="Arrange">
            <h3 className={SECTION_TITLE}>Arrange</h3>
            <p aria-live="polite" className="mt-0 mb-2 text-[12px] text-fg-muted">
              {arrange.count} selected
            </p>
            <Toolbar label="Arrange">
              <ToolbarButton
                label="Bring selection to front"
                icon="front"
                size="sm"
                disabledReason={reason}
                onClick={arrange.onBringToFront}
              />
              <ToolbarButton
                label="Send selection to back"
                icon="back"
                size="sm"
                disabledReason={reason}
                onClick={arrange.onSendToBack}
              />
              <ToolbarButton
                label="Delete selection"
                icon="trash"
                tone="danger"
                shortcut="Del"
                size="sm"
                disabledReason={reason}
                onClick={arrange.onDelete}
              />
            </Toolbar>
          </section>
        )}
      </div>
    </ArtifactPanel>
  );
}
