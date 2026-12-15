import type { ReactNode } from "react";

import { ToolbarButton } from "@/components/ui/toolbar.tsx";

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
    <aside
      aria-label={label}
      className="canvas-inspector flex flex-col p-0"
      onBlur={(event) => {
        if (onBlurOutside === undefined) return;
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onBlurOutside();
      }}
    >
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-bg-raised pr-1.5 pl-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13px] font-semibold text-fg">{title}</h2>
          {detail === undefined ? null : <p className="truncate font-mono text-[11px] text-fg-subtle">{detail}</p>}
        </div>
        <ToolbarButton label="Close inspector" icon="x" shortcut="Esc" onClick={onClose} size="sm" />
      </header>
      <div className="flex min-h-0 flex-col gap-4 px-4 py-4">{children}</div>
    </aside>
  );
}
