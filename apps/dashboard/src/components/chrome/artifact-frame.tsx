import type { ReactNode } from "react";

import { cn } from "@/lib/utils.ts";

export type ArtifactFrameProps = {
  labelledBy: string;
  bar: ReactNode;
  tools?: ReactNode;
  dockLeft?: ReactNode;
  dockRight?: ReactNode;
  panel?: ReactNode;
  corner?: ReactNode;
  floating?: ReactNode;
  notice?: ReactNode;
  mode?: "normal" | "play" | "full";
  idle?: boolean;
  fewTools?: boolean;
  children: ReactNode;
};

export const ARTIFACT_BAR_HEADER = cn(
  "flex h-[52px] items-center gap-0.5 border-b border-line bg-bg px-2",
  "@max-[681px]:gap-0 @max-[681px]:px-1",
  "@max-[681px]:[&_button]:h-11 @max-[681px]:[&_button]:min-w-10 @max-[681px]:[&_button]:px-1.5",
  "@max-[681px]:[&_a]:h-11 @max-[681px]:[&_a]:min-w-10 @max-[681px]:[&_a]:px-1.5",
);

export const ARTIFACT_BAR_LEFT = "flex min-w-0 flex-1 items-center gap-0.5 @max-[681px]:gap-0";

export const ARTIFACT_BAR_RIGHT = "flex shrink-0 items-center gap-0.5 @max-[681px]:gap-0";

const BAR_SLOT = cn(
  "absolute inset-x-0 top-0 z-20",
  "group-data-[mode=full]/frame:transition-opacity group-data-[mode=full]/frame:duration-200 group-data-[mode=full]/frame:motion-reduce:transition-none",
  "group-data-[idle=true]/frame:pointer-events-none group-data-[idle=true]/frame:opacity-0 group-data-[idle=true]/frame:focus-within:pointer-events-auto group-data-[idle=true]/frame:focus-within:opacity-100",
);

const TOOLS = cn(
  "group-data-[mode=full]/frame:transition-opacity group-data-[mode=full]/frame:duration-200 group-data-[mode=full]/frame:motion-reduce:transition-none",
  "group-data-[idle=true]/frame:pointer-events-none group-data-[idle=true]/frame:opacity-0 group-data-[idle=true]/frame:focus-within:pointer-events-auto group-data-[idle=true]/frame:focus-within:opacity-100",
);

const STAGE = cn(
  "@container absolute top-[52px] right-0 bottom-0 left-0 overflow-hidden",
  "group-data-[mode=full]/frame:top-0",
  "@min-[681px]:group-data-[panel=true]/frame:right-[320px]",
  "@max-[681px]:group-data-[panel=true]/frame:bottom-[55%]",
);

const NOTICE = cn(
  "absolute top-[66px] left-1/2 z-[13] -translate-x-1/2",
  "@min-[681px]:group-data-[panel=true]/frame:left-[calc(50%-160px)]",
  "@max-[681px]:group-data-[corner=true]/frame:right-[80px] @max-[681px]:group-data-[corner=true]/frame:left-3 @max-[681px]:group-data-[corner=true]/frame:flex @max-[681px]:group-data-[corner=true]/frame:translate-x-0 @max-[681px]:group-data-[corner=true]/frame:justify-center @max-[681px]:group-data-[corner=true]/frame:[&>*]:whitespace-normal",
);

export function ArtifactFrame({
  labelledBy,
  bar,
  tools,
  dockLeft,
  dockRight,
  panel,
  corner,
  floating,
  notice,
  mode = "normal",
  idle = false,
  fewTools = false,
  children,
}: ArtifactFrameProps) {
  const hasPanel = panel !== undefined && panel !== null;
  const showDocks = mode === "normal";
  const hasCorner = showDocks && corner !== undefined && corner !== null;
  return (
    <section
      aria-labelledby={labelledBy}
      data-artifact-frame=""
      data-mode={mode}
      data-panel={hasPanel ? "true" : "false"}
      data-corner={hasCorner ? "true" : "false"}
      data-idle={idle ? "true" : "false"}
      data-few={fewTools ? "true" : "false"}
      className="group/frame @container relative h-dvh w-full overflow-hidden bg-bg text-fg"
    >
      {bar === undefined || bar === null ? null : <div className={BAR_SLOT}>{bar}</div>}
      <div className={STAGE}>{children}</div>
      {showDocks && dockLeft !== undefined && dockLeft !== null ? dockLeft : null}
      {tools !== undefined && tools !== null ? <div className={TOOLS}>{tools}</div> : null}
      {showDocks && dockRight !== undefined && dockRight !== null ? dockRight : null}
      {notice !== undefined && notice !== null ? <div className={NOTICE}>{notice}</div> : null}
      {hasCorner ? corner : null}
      {showDocks && floating !== undefined && floating !== null ? floating : null}
      {hasPanel ? panel : null}
    </section>
  );
}
