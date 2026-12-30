import { createContext, useContext, useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

export type PropertyRowContextValue = {
  readonly describedBy: string | undefined;
  readonly mixed: boolean;
};

const PropertyRowContext = createContext<PropertyRowContextValue>({ describedBy: undefined, mixed: false });

export const usePropertyRow = (): PropertyRowContextValue => useContext(PropertyRowContext);

export function PropertyGrid({ className, children }: { readonly className?: string; readonly children: ReactNode }) {
  return (
    <div className="inspector-property-grid-box">
      <div className={cn("inspector-property-grid", className)}>{children}</div>
    </div>
  );
}

export function ReadOnlyValue({ value, className }: { readonly value: ReactNode; readonly className?: string }) {
  return (
    <span className={cn("block min-w-0 py-1.5 text-[13px] font-mono break-words text-fg", className)}>{value}</span>
  );
}

export function PropertyRow({
  label,
  readOnly = false,
  mixed = false,
  origin = false,
  onReset,
  resetLabel = "Reset",
  resetDisabled = false,
  aside,
  className,
  children,
}: {
  readonly label: string;
  readonly readOnly?: boolean;
  readonly mixed?: boolean;
  readonly origin?: boolean;
  readonly onReset?: () => void;
  readonly resetLabel?: string;
  readonly resetDisabled?: boolean;
  readonly aside?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const descriptionId = useId();
  const description = [origin ? "From artboard" : null, mixed ? "Mixed" : null].filter(
    (entry): entry is string => entry !== null,
  );
  const describedBy = description.length > 0 ? descriptionId : undefined;
  return (
    <PropertyRowContext.Provider value={{ describedBy, mixed }}>
      <div className={cn("flex min-w-0 flex-col gap-1.5", className)} data-inspector-row="">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 text-[12px] leading-[1.4] text-fg-muted">{label}</span>
          <span className="flex shrink-0 items-center gap-1.5">
            {aside}
            {origin ? <span className="text-[11px] text-fg-subtle">From artboard</span> : null}
            {readOnly ? null : onReset === undefined ? null : (
              <Button variant="ghost" size="sm" disabled={resetDisabled} onClick={onReset}>
                {resetLabel}
              </Button>
            )}
          </span>
        </div>
        <div className="min-w-0">{children}</div>
        {describedBy === undefined ? null : (
          <span id={descriptionId} className="sr-only">
            {description.join(". ")}
          </span>
        )}
      </div>
    </PropertyRowContext.Provider>
  );
}
