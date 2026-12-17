import type { CSSProperties } from "react";

import type { ControlState } from "@artiflow/domain/artifact-controls";

import { Toolbar, ToolbarButton } from "@/components/ui/toolbar.tsx";

import { CANVAS_NOT_READY_REASON } from "../canvas-access.ts";

const blockedReason = (control: ControlState, ready: boolean): string | undefined => {
  if (!ready) return CANVAS_NOT_READY_REASON;
  return control.kind === "blocked" ? control.reason : undefined;
};

export function ArtboardHeader({
  name,
  width,
  scale,
  selected,
  locked,
  live,
  ready,
  interact,
  play,
  selectBlockedReason,
  onSelect,
  onInteract,
  onPresent,
}: {
  name: string;
  width: number;
  scale: number;
  selected: boolean;
  locked: boolean;
  live: boolean;
  ready: boolean;
  interact: ControlState;
  play: ControlState;
  selectBlockedReason?: string;
  onSelect: () => void;
  onInteract: () => void;
  onPresent: () => void;
}) {
  const unit = scale > 0 && Number.isFinite(scale) ? scale : 1;
  return (
    <div
      className="canvas-artboard-header"
      data-selected={selected ? "true" : "false"}
      data-live={live ? "true" : "false"}
      style={{ width: width * unit, "--canvas-interior-inverse": String(1 / unit) } as CSSProperties}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Toolbar label={`Artboard actions for ${name}`} className="canvas-artboard-actions">
        <ToolbarButton
          label={`Select ${name}`}
          icon={locked ? "lock" : undefined}
          iconClassName="size-4"
          trailing={<span className="canvas-artboard-name-text">{name}</span>}
          className="canvas-artboard-name"
          size="sm"
          disabledReason={selectBlockedReason}
          onClick={onSelect}
        />
        <ToolbarButton
          label={live ? "Stop interacting" : "Interact here"}
          icon={live ? "x" : "interact"}
          shortcut={live ? "Esc" : undefined}
          pressed={live}
          iconClassName="size-4"
          className="canvas-artboard-action"
          size="sm"
          disabledReason={live ? undefined : blockedReason(interact, ready)}
          onClick={onInteract}
        />
        <ToolbarButton
          label="Play from here"
          icon="play"
          iconClassName="size-4"
          className="canvas-artboard-action"
          size="sm"
          disabledReason={blockedReason(play, ready)}
          onClick={onPresent}
        />
      </Toolbar>
    </div>
  );
}
