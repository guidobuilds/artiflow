import { useEffect, useRef, type ReactNode } from "react";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import { ToolbarButton } from "@/components/ui/toolbar.tsx";
import { cn } from "@/lib/utils.ts";

export function FloatingPanel({
  title,
  onClose,
  className,
  children,
}: {
  title: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  useDismissLayer(true, onClose, DISMISS_LEVEL.panel);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      className={cn(
        "flex flex-col overflow-hidden outline-none rounded-[12px] border border-line-strong bg-bg-raised text-fg shadow-floating animate-pop-in",
        className,
      )}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line pr-1.5 pl-3.5">
        <h2 className="mr-auto text-[13.5px] font-semibold">{title}</h2>
        <ToolbarButton label="Close" icon="x" shortcut="Esc" onClick={onClose} size="sm" />
      </header>
      <div className="min-h-0 overflow-y-auto">{children}</div>
    </section>
  );
}
