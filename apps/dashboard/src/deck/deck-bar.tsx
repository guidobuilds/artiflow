import type { MouseEvent, ReactNode } from "react";
import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import { ActionBar, type BarAction } from "@/components/chrome/action-bar.tsx";
import type { BarItem } from "@/components/chrome/action-bar-items.ts";
import { NavDock } from "@/components/chrome/nav-dock.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

import {
  DECK_COMPOSING_REASON,
  deckBarItems,
  deckCommentControl,
  deckSlideControls,
  deckSlidesItems,
  deckZoomItems,
  type DeckSlideRef,
} from "./deck-bar-items.ts";
import { DECK_ZOOM_DEFAULT, nextDeckZoom } from "./deck-fit.ts";
import { toggleSceneCommenting, useScenePins } from "../canvas/scene-comments.tsx";

const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();

const ZOOM_BUTTON = "min-w-11";
const ZOOM_VALUE = "w-[47.2px] min-w-[47.2px] px-0 text-[13px] tabular-nums";

export type DeckBarProps = {
  controls: ArtifactControls;
  index: number;
  total: number;
  onStep: (delta: -1 | 1) => void;
};

export function DeckBar({ controls, index, total, onStep }: DeckBarProps) {
  const pins = useScenePins();
  const composing = pins?.draft !== null && pins?.draft !== undefined;
  const pending = pins === null || pins.status === "loading";
  const comment = deckCommentControl(controls.comment, pins?.permission.create === true, pending);
  const slideControls = deckSlideControls(controls, composing);
  const hasSlide = index >= 0 && total > 0;
  const items = deckBarItems({
    controls: slideControls,
    index,
    total,
    hasSlide,
    picking: pins?.selecting === true,
    comment,
  });
  const onClickOf = (id: string): (() => void) => {
    if (id === "previous") return () => onStep(-1);
    if (id === "next") return () => onStep(1);
    if (id === "comment")
      return () => {
        if (pins !== null && comment.kind === "enabled") toggleSceneCommenting(pins);
      };
    return () => {};
  };
  const mapped: BarItem<BarAction>[] = items.map((item) => {
    if (item.type !== "action") return item;
    const action: BarAction = {
      label: item.value.label,
      icon: item.value.icon,
      shortcut: item.value.shortcut,
      pressed: item.value.pressed,
      onClick: onClickOf(item.id),
      ...(item.id === "comment" ? { "data-scene-comment-toggle": "" } : {}),
    };
    return { type: "action", id: item.id, control: item.control, value: action };
  });
  return <ActionBar label="Tools" items={mapped} placement="float" />;
}

export type DeckZoomBarProps = {
  zoom: number;
  control: ControlState;
  onlyPercentage: boolean;
  onChange: (zoom: number) => void;
  onFit: () => void;
};

export function DeckZoomBar({ zoom, control, onlyPercentage, onChange, onFit }: DeckZoomBarProps) {
  const items = deckZoomItems({ zoom, control, onlyPercentage }).map((item) => {
    const action: BarAction = {
      ...item.value,
      className: item.id === "zoom-reset" ? ZOOM_VALUE : ZOOM_BUTTON,
      onMouseDown: keepSelection,
      onClick: () => {
        if (item.id === "zoom-out") onChange(nextDeckZoom(zoom, -1));
        else if (item.id === "zoom-in") onChange(nextDeckZoom(zoom, 1));
        else if (item.id === "zoom-fit") onFit();
        else onChange(DECK_ZOOM_DEFAULT);
      },
    };
    return { type: "action" as const, id: item.id, control: item.control, value: action };
  });
  return <ActionBar label="Slide zoom" items={items} placement="dock-right" />;
}

export type DeckSlidesDockProps = {
  navigator: ControlState;
  frames: readonly DeckSlideRef[];
  activeId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
  onAfterSelect?: () => void;
  composing: boolean;
};

export function DeckSlidesDock({
  navigator,
  frames,
  activeId,
  open,
  onOpenChange,
  onSelect,
  onAfterSelect,
  composing,
}: DeckSlidesDockProps) {
  if (navigator.kind === "absent") return null;
  return (
    <div
      className="contents"
      onFocusCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.getAttribute("role") === "option")
          target.scrollIntoView?.({ block: "nearest" });
      }}
    >
      <NavDock
        buttonLabel="Slides"
        buttonIcon="slides"
        label="Slides"
        items={deckSlidesItems(frames)}
        activeId={activeId}
        open={open}
        onOpenChange={onOpenChange}
        onSelect={onSelect}
        onAfterSelect={onAfterSelect}
        blockedReason={composing ? DECK_COMPOSING_REASON : null}
        readOnly
      />
    </div>
  );
}

function PresentButton({
  label,
  shortcut,
  reason,
  pressed,
  toggle = false,
  className,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  reason?: string;
  pressed?: boolean;
  toggle?: boolean;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const blocked = reason !== undefined;
  const tooltip = blocked ? `${label}\n${reason}` : shortcut === undefined ? label : `${label}\u2003${shortcut}`;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn("canvas-present-button", className)}
          aria-label={label}
          aria-pressed={pressed}
          aria-disabled={blocked ? true : undefined}
          data-scene-comment-toggle={toggle ? "" : undefined}
          onClick={(event) => {
            if (blocked) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            onClick?.();
          }}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

export type DeckPresentBarProps = {
  controls: ArtifactControls;
  index: number;
  total: number;
  onStep: (delta: -1 | 1) => void;
  onExit: () => void;
};

export function DeckPresentBar({ controls, index, total, onStep, onExit }: DeckPresentBarProps) {
  const pins = useScenePins();
  const composing = pins?.draft !== null && pins?.draft !== undefined;
  const pending = pins === null || pins.status === "loading";
  const comment = deckCommentControl(controls.comment, pins?.permission.create === true, pending);
  const slideControls = deckSlideControls(controls, composing);
  const picking = pins?.selecting === true;
  const previousReason = slideControls.previous.kind === "blocked" ? slideControls.previous.reason : undefined;
  const nextReason = slideControls.next.kind === "blocked" ? slideControls.next.reason : undefined;
  const commentReason = comment.kind === "blocked" ? comment.reason : undefined;
  return (
    <div className="canvas-present-actions deck-present-actions">
      <PresentButton label="Previous slide" shortcut="←" reason={previousReason} onClick={() => onStep(-1)}>
        Previous
      </PresentButton>
      <p className="deck-counter">{`${index + 1} / ${total}`}</p>
      <PresentButton label="Next slide" shortcut="→" reason={nextReason} onClick={() => onStep(1)}>
        Next
      </PresentButton>
      {comment.kind === "absent" ? null : (
        <PresentButton
          label="Add comment"
          shortcut="C"
          reason={commentReason}
          pressed={picking}
          toggle
          onClick={() => {
            if (pins !== null && comment.kind === "enabled") toggleSceneCommenting(pins);
          }}
        >
          Add comment
        </PresentButton>
      )}
      <PresentButton label="Exit presentation" className="canvas-present-exit" onClick={onExit}>
        Exit presentation
      </PresentButton>
    </div>
  );
}
