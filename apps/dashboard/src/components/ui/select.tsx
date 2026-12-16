import { forwardRef, type ComponentProps } from "react";

import { cn } from "@/lib/utils.ts";

export const Select = forwardRef<HTMLSelectElement, ComponentProps<"select">>(function Select(
  { className, ...props },
  ref,
) {
  return (
    <select
      ref={ref}
      className={cn(
        "h-[34px] cursor-pointer rounded-[7px] border-0 bg-transparent px-[6px] text-[13px] text-fg outline-none transition-colors duration-120 hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
        className,
      )}
      {...props}
    />
  );
});
