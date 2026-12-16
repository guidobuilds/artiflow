import type { ReactNode } from "react";

import { ArtifactPanel } from "@/components/chrome/artifact-panel.tsx";

export function InspectorPanel({
  label,
  title,
  detail,
  onClose,
  onBlurOutside,
  children,
}: {
  label: string;
  title: string;
  detail?: string;
  onClose: () => void;
  onBlurOutside?: () => void;
  children: ReactNode;
}) {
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
      <div className="flex min-h-0 flex-col gap-4 py-4">{children}</div>
    </ArtifactPanel>
  );
}
