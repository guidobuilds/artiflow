import type { ControlState } from "@artiflow/domain/artifact-controls";

import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";

export function ArrangeSection({
  count,
  control,
  onBringToFront,
  onSendToBack,
  onDelete,
}: {
  count: number;
  control: ControlState;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onDelete: () => void;
}) {
  if (control.kind === "absent") return null;
  const reason = control.kind === "blocked" ? control.reason : undefined;
  const size = "@max-[681px]:h-11 @max-[681px]:min-w-11";
  return (
    <section className="flex flex-col" aria-label="Arrange">
      <h3 className="mt-[18px] mb-2 text-[13px] font-semibold">Arrange</h3>
      <p className="mt-0 mb-2 text-[12px] text-fg-muted">{count} selected</p>
      <Toolbar label="Arrange">
        <ToolbarButton
          label="Bring selection to front"
          icon="front"
          size="sm"
          className={size}
          disabledReason={reason}
          onClick={onBringToFront}
        />
        <ToolbarButton
          label="Send selection to back"
          icon="back"
          size="sm"
          className={size}
          disabledReason={reason}
          onClick={onSendToBack}
        />
        <ToolbarButton
          label="Delete selection"
          icon="trash"
          tone="danger"
          shortcut="Del"
          size="sm"
          className={size}
          disabledReason={reason}
          onClick={onDelete}
        />
      </Toolbar>
    </section>
  );
}
