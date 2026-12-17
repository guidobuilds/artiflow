import { editingTarget } from "../html-surface.ts";

export type PageKeyAction =
  "comment" | "reload" | "shortcuts" | "zoom-in" | "zoom-out" | "zoom-fit" | "play" | "full" | "ignore";

export type PageKeyEvent = {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly target: EventTarget | null;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
};

export type PageKeyOptions = {
  readonly playing: boolean;
  readonly canPlay: boolean;
};

export function pageKeyAction(event: PageKeyEvent, options: PageKeyOptions): PageKeyAction {
  if (event.defaultPrevented === true || event.isComposing === true) return "ignore";
  if (editingTarget(event.target)) return "ignore";
  const modifier = event.metaKey || event.ctrlKey;
  if (modifier && !event.altKey && event.key === "-") return "zoom-out";
  if (modifier && !event.altKey && (event.key === "+" || event.key === "=")) return "zoom-in";
  if (modifier || event.altKey) return "ignore";
  if (event.key === "?") return "shortcuts";
  if (event.shiftKey) return "ignore";
  if (event.key === "1") return "zoom-fit";
  const key = event.key.toLowerCase();
  if (key === "c") return "comment";
  if (key === "r") return "reload";
  if (key === "p" && !options.playing && options.canPlay) return "play";
  if (key === "f" && options.playing) return "full";
  return "ignore";
}
