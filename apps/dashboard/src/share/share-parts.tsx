import type { ComponentProps, ReactNode } from "react";

import { Button } from "../components/ui/button.tsx";
import { Icon, type IconName } from "../components/ui/icon.tsx";
import { cn } from "../lib/utils.ts";
import type { SummaryRow } from "./share-model.ts";
import type { ShareState } from "./share-state.ts";

export type ShareViewProps = {
  share: ShareState;
  touch: boolean;
  portalContainer?: HTMLElement | null;
};

export function ShareButton({
  touch,
  focusKey,
  className,
  ...props
}: ComponentProps<typeof Button> & { touch: boolean; focusKey?: string }) {
  return <Button data-share-focus={focusKey} className={cn(touch ? "h-11" : "h-9 px-3", className)} {...props} />;
}

export function ShareNotice({
  icon,
  title,
  children,
  tone = "info",
  busy = false,
}: {
  icon?: IconName;
  title: ReactNode;
  children?: ReactNode;
  tone?: "info" | "danger";
  busy?: boolean;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      aria-busy={busy ? true : undefined}
      data-share-notice=""
      className={cn("flex min-w-0 gap-2.5 rounded-[9px] bg-surface-2 p-3", tone === "danger" && "text-danger-text")}
    >
      {icon === undefined ? null : <Icon name={icon} className="mt-px size-[18px] flex-none" />}
      <div className="grid min-w-0 flex-1 gap-1 text-[13px]">
        <p className={cn("m-0 text-[14px] font-semibold", tone === "danger" ? "text-danger-text" : "text-fg")}>
          {title}
        </p>
        {children}
      </div>
    </div>
  );
}

export function ShareError({ children }: { children: ReactNode }) {
  return children === null ? null : (
    <p role="alert" className="m-0 text-[13px] text-danger-text">
      {children}
    </p>
  );
}

export function SectionTitle({ focusKey, children }: { focusKey: string; children: ReactNode }) {
  return (
    <h3
      tabIndex={-1}
      data-share-focus={focusKey}
      className="m-0 min-w-0 flex-1 text-[13px] font-semibold text-fg outline-none"
    >
      {children}
    </h3>
  );
}

export function FieldRow({
  label,
  hint,
  hintId,
  touch,
  children,
}: {
  label: string;
  hint?: ReactNode;
  hintId?: string;
  touch: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3 py-0.5", touch ? "min-h-12" : "min-h-10")}>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-[14px] text-fg">{label}</span>
        {hint === undefined ? null : (
          <span id={hintId} className="text-[12.5px] text-fg-muted">
            {hint}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

export function SummaryRows({ rows, touch }: { rows: readonly SummaryRow[]; touch: boolean }) {
  return (
    <dl className="m-0">
      {rows.map((row) => (
        <div key={row.label} className={cn("flex min-w-0 items-center gap-3", touch ? "min-h-11" : "min-h-9")}>
          <dt className="flex-none text-[14px] text-fg">{row.label}</dt>
          <dd className="m-0 min-w-0 flex-1 text-right text-[13px] [overflow-wrap:anywhere] text-fg-muted">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ShareDivider() {
  return <div className="h-px bg-line" />;
}
