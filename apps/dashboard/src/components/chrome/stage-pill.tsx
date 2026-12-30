import type { ReactNode } from "react";

export function StagePill({ label = "Agent is working", action }: { label?: string; action?: ReactNode }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-2 rounded-[99px] border border-line-strong bg-bg-raised px-[14px] py-[7px] text-[13px] whitespace-nowrap"
    >
      <i aria-hidden="true" className="size-2 rounded-full bg-accent" />
      {label}
      {action}
    </div>
  );
}
