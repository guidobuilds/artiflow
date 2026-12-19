export type DeckKeyAction =
  "previous" | "next" | "comment" | "play" | "full" | "zoom-in" | "zoom-out" | "zoom-fit" | "ignore";

export type DeckKeyEvent = {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly target: EventTarget | null;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
};

export type DeckKeyOptions = {
  readonly previous: boolean;
  readonly next: boolean;
  readonly comment: boolean;
  readonly play: boolean;
  readonly full?: boolean;
  readonly zoom: boolean;
  readonly zoomIn?: boolean;
  readonly zoomOut?: boolean;
};

const TYPING_OR_OVERLAY =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="menu"], [role="dialog"], [role="alertdialog"]';
const ARROW_OWNER = '[role="toolbar"], [role="listbox"]';

const closestOf = (target: EventTarget | null, selector: string): boolean => {
  if (target === null || (typeof target !== "object" && typeof target !== "function")) return false;
  const closest = (target as { closest?: unknown }).closest;
  if (typeof closest !== "function") return false;
  return (closest as (value: string) => Element | null).call(target, selector) !== null;
};

export function deckKeyAction(event: DeckKeyEvent, options: DeckKeyOptions): DeckKeyAction {
  if (event.defaultPrevented === true || event.isComposing === true) return "ignore";
  if (closestOf(event.target, TYPING_OR_OVERLAY)) return "ignore";
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier) {
    if (event.altKey) return "ignore";
    if (event.key === "-") return options.zoom && options.zoomOut !== false ? "zoom-out" : "ignore";
    if (event.key === "+" || event.key === "=") return options.zoom && options.zoomIn !== false ? "zoom-in" : "ignore";
    return "ignore";
  }
  if (event.altKey || event.shiftKey) return "ignore";
  if (event.key === "?") return "ignore";
  const key = event.key.toLowerCase();
  if (key === "1") return options.zoom ? "zoom-fit" : "ignore";
  if (key === "c") return options.comment ? "comment" : "ignore";
  if (key === "p") return options.play ? "play" : "ignore";
  if (key === "f") return options.full === true ? "full" : "ignore";
  if (key === "arrowleft") {
    if (!options.previous || closestOf(event.target, ARROW_OWNER)) return "ignore";
    return "previous";
  }
  if (key === "arrowright") {
    if (!options.next || closestOf(event.target, ARROW_OWNER)) return "ignore";
    return "next";
  }
  return "ignore";
}
