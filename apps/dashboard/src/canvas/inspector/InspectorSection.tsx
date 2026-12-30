import { createContext, useCallback, useContext, useId, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

export type InspectorSectionNotice = {
  readonly id: string;
  readonly text: string;
  readonly actionLabel: string;
  readonly onAction: () => void;
};

type InspectorSectionContextValue = {
  readonly report: (id: string, notice: Omit<InspectorSectionNotice, "id"> | null) => void;
};

const InspectorSectionContext = createContext<InspectorSectionContextValue | null>(null);

export const useInspectorSection = (): InspectorSectionContextValue | null => useContext(InspectorSectionContext);

export function InspectorSection({
  id,
  title,
  readOnly = false,
  defaultsLabel,
  className,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly readOnly?: boolean;
  readonly defaultsLabel?: string | null;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  const [notices, setNotices] = useState<readonly InspectorSectionNotice[]>([]);
  const report = useCallback((noticeId: string, notice: Omit<InspectorSectionNotice, "id"> | null) => {
    setNotices((current) => {
      const rest = current.filter((entry) => entry.id !== noticeId);
      if (notice === null) return rest.length === current.length ? current : rest;
      const existing = current.find((entry) => entry.id === noticeId);
      if (existing !== undefined && existing.text === notice.text && existing.actionLabel === notice.actionLabel)
        return current;
      return [...rest, { id: noticeId, ...notice }];
    });
  }, []);
  const value = useMemo(() => ({ report }), [report]);
  return (
    <section
      role="group"
      aria-labelledby={headingId}
      data-inspector-section={id}
      className={cn("flex flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0", className)}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 id={headingId} className="m-0 min-w-0 text-[13px] font-semibold text-fg">
          {title}
        </h3>
        <span className="flex shrink-0 items-center gap-2">
          {defaultsLabel === undefined || defaultsLabel === null ? null : (
            <span className="text-[11px] text-fg-subtle">{defaultsLabel}</span>
          )}
          {readOnly ? <span className="text-[11px] text-fg-subtle">Read only</span> : null}
        </span>
      </div>
      <InspectorSectionContext.Provider value={value}>{children}</InspectorSectionContext.Provider>
      {notices.map((notice) => (
        <div
          key={notice.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-surface px-2.5 py-2"
        >
          <p role="status" className="m-0 min-w-0 text-[12px] text-fg-muted">
            {notice.text}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={notice.onAction}
          >
            {notice.actionLabel}
          </Button>
        </div>
      ))}
    </section>
  );
}
