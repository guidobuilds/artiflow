import type { ControlState } from "@artiflow/domain/artifact-controls";

import { InspectorPanel } from "./InspectorPanel.tsx";

export function SelectionInspector({
  title,
  count,
  control,
  onBringToFront,
  onSendToBack,
  onDelete,
  onClose,
}: {
  title: string;
  count: number;
  control: ControlState;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <InspectorPanel
      label="Selection inspector"
      title={title}
      onClose={onClose}
      arrange={{ count, control, onBringToFront, onSendToBack, onDelete }}
    />
  );
}
