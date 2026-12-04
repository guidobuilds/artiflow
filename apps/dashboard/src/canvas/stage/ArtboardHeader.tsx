import type { CSSProperties } from "react";

import type { ScenePage } from "@artiflow/domain/scene";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton, toolbarButtonClass } from "@/components/ui/toolbar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

import type { CanvasControls } from "../canvas-access.ts";

function HeaderLink({ label, hint, href }: { label: string; hint: string; href: string }) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <a className={cn(toolbarButtonClass("md"), "h-7 min-w-7 px-2")} href={href}>
          {label}
        </a>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

export function ArtboardHeader({
  controls,
  name,
  width,
  scale,
  shown,
  selected,
  locked,
  live,
  ready,
  readOnly,
  pageId,
  pages,
  focusHref,
  onInteract,
  onPresent,
  onToggleLock,
  onMoveToPage,
  onExport,
}: {
  controls: CanvasControls;
  name: string;
  width: number;
  scale: number;
  shown: boolean;
  selected: boolean;
  locked: boolean;
  live: boolean;
  ready: boolean;
  readOnly: boolean;
  pageId: string;
  pages: readonly Pick<ScenePage, "id" | "name">[];
  focusHref: string;
  onInteract: () => void;
  onPresent: () => void;
  onToggleLock: () => void;
  onMoveToPage: (pageId: string) => void;
  onExport: () => void;
}) {
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const others = pages.filter((entry) => entry.id !== pageId);
  return (
    <div
      className="canvas-artboard-header"
      data-shown={shown ? "true" : "false"}
      data-selected={selected ? "true" : "false"}
      style={{ width: width * unit, "--canvas-interior-inverse": String(1 / unit) } as CSSProperties}
    >
      <span className="canvas-artboard-name" title={name}>
        {locked ? <Icon name="lock" className="size-3 shrink-0" aria-label="Locked" /> : null}
        <span className="truncate">{name}</span>
      </span>
      <Toolbar
        label={`Artboard actions for ${name}`}
        className="canvas-artboard-actions"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <ToolbarButton
          label={live ? "Back to editing" : "Interact"}
          showLabel
          shortcut={live ? "Esc" : undefined}
          pressed={live}
          className="h-7 min-w-7 px-2"
          disabledReason={ready ? undefined : "The artboard is still rendering"}
          onClick={onInteract}
        />
        <HeaderLink label="Focus" hint="Open this artboard alone" href={focusHref} />
        <ToolbarButton label="Play" showLabel className="h-7 min-w-7 px-2" onClick={onPresent} />
        <DropdownMenu
          label={`More for ${name}`}
          align="end"
          trigger={<ToolbarButton label="More artboard actions" icon="more" className="h-7 min-w-7" />}
        >
          {!controls.artboardLock ? null : (
            <DropdownMenuCheckboxItem checked={locked} disabled={readOnly} onSelect={onToggleLock}>
              Lock position
            </DropdownMenuCheckboxItem>
          )}
          {others.length === 0 || !controls.artboardMoveToPage ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Move to page</DropdownMenuLabel>
              {others.map((entry) => (
                <DropdownMenuItem key={entry.id} disabled={readOnly} onSelect={() => onMoveToPage(entry.id)}>
                  {entry.name}
                </DropdownMenuItem>
              ))}
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem icon="down" onSelect={onExport}>
            Export PNG…
          </DropdownMenuItem>
        </DropdownMenu>
      </Toolbar>
    </div>
  );
}
