import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../components/chrome/action-bar-items.ts";

import { deckZoomBlockedReason, deckZoomLabel } from "./deck-fit.ts";

export const DECK_COMPOSING_REASON = "Send or cancel your comment first";
export const DECK_COMMENT_PENDING_REASON = "One moment";
export const DECK_EMPTY_TITLE = "Nothing here yet";
const DECK_EMPTY_EDIT_TEXT = "Or ask your agent to make it.";
const DECK_EMPTY_VIEW_TEXT = "It shows up here as soon as someone adds it.";

export const deckEmptyText = (canEdit: boolean): string => (canEdit ? DECK_EMPTY_EDIT_TEXT : DECK_EMPTY_VIEW_TEXT);

const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

export const deckCommentControl = (control: ControlState, permission: boolean, pending: boolean): ControlState => {
  if (control.kind !== "enabled") return control;
  if (permission) return control;
  return pending ? blocked(DECK_COMMENT_PENDING_REASON) : { kind: "absent" };
};

export type DeckSlideControls = {
  readonly previous: ControlState;
  readonly next: ControlState;
};

export const deckSlideControls = (
  controls: Pick<ArtifactControls, "previous" | "next">,
  composing: boolean,
): DeckSlideControls => {
  const narrow = (control: ControlState): ControlState =>
    composing && control.kind === "enabled" ? blocked(DECK_COMPOSING_REASON) : control;
  return { previous: narrow(controls.previous), next: narrow(controls.next) };
};

export type DeckBarIcon = "prev" | "right" | "max" | "min" | "chat";

export type DeckBarAction = {
  readonly label: string;
  readonly icon: DeckBarIcon;
  readonly shortcut?: string;
  readonly pressed?: boolean;
};

export type DeckBarItem = BarItem<DeckBarAction>;

export type DeckBarInput = {
  readonly controls: Pick<ArtifactControls, "previous" | "next" | "fullScreen">;
  readonly index: number;
  readonly total: number;
  readonly hasSlide: boolean;
  readonly picking: boolean;
  readonly comment: ControlState;
  readonly full?: boolean;
};

export function deckBarItems({
  controls,
  index,
  total,
  hasSlide,
  picking,
  comment,
  full = false,
}: DeckBarInput): readonly DeckBarItem[] {
  const items: readonly DeckBarItem[] = [
    {
      type: "action",
      id: "previous",
      control: controls.previous,
      value: { label: "Previous slide", icon: "prev", shortcut: "←" },
    },
    ...(hasSlide ? [{ type: "text" as const, id: "position", text: `${index + 1} / ${total}` }] : []),
    {
      type: "action",
      id: "next",
      control: controls.next,
      value: { label: "Next slide", icon: "right", shortcut: "→" },
    },
    { type: "separator", id: "separator" },
    {
      type: "action",
      id: "full-screen",
      control: controls.fullScreen,
      value: { label: full ? "Leave full screen" : "Full screen", icon: full ? "min" : "max", shortcut: "F" },
    },
    { type: "separator", id: "separator-full" },
    {
      type: "action",
      id: "comment",
      control: comment,
      value: { label: "Add comment", icon: "chat", shortcut: "C", pressed: picking },
    },
  ];
  return visibleBarItems(items);
}

export type DeckZoomIcon = "minus" | "plus" | "min";

export type DeckZoomAction = {
  readonly label: string;
  readonly icon?: DeckZoomIcon;
  readonly shortcut?: string;
  readonly text?: string;
};

export type DeckZoomItem = {
  readonly type: "action";
  readonly id: string;
  readonly control: ControlState;
  readonly value: DeckZoomAction;
};

export function deckZoomItems({
  zoom,
  control,
  onlyPercentage,
}: {
  readonly zoom: number;
  readonly control: ControlState;
  readonly onlyPercentage: boolean;
}): readonly DeckZoomItem[] {
  if (control.kind === "absent") return [];
  const reset: DeckZoomItem = {
    type: "action",
    id: "zoom-reset",
    control,
    value: { label: "Back to 100%", text: deckZoomLabel(zoom) },
  };
  if (onlyPercentage) return [reset];
  const step = (direction: -1 | 1): ControlState => {
    if (control.kind !== "enabled") return control;
    const reason = deckZoomBlockedReason(zoom, direction);
    return reason === null ? control : blocked(reason);
  };
  return [
    {
      type: "action",
      id: "zoom-out",
      control: step(-1),
      value: { label: "Zoom out", icon: "minus", shortcut: "⌘−" },
    },
    reset,
    {
      type: "action",
      id: "zoom-in",
      control: step(1),
      value: { label: "Zoom in", icon: "plus", shortcut: "⌘+" },
    },
    {
      type: "action",
      id: "zoom-fit",
      control,
      value: { label: "Fit to screen", icon: "min", shortcut: "1" },
    },
  ];
}

export type DeckSlideRef = { readonly id: string; readonly name: string };

export type DeckSlideItem = { readonly id: string; readonly name: string; readonly icon: "rect" };

export const deckSlidesItems = (frames: readonly DeckSlideRef[]): readonly DeckSlideItem[] =>
  frames.map((frame, index) => ({
    id: frame.id,
    name: `${index + 1}  ${frame.name}`,
    icon: "rect",
  }));
