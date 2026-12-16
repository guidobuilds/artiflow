import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../chrome/action-bar-items.ts";
import { pageZoomLabel, zoomStepBlockedReason } from "../../document-page.ts";
import { editorCommand, type EditorCommandId, type EditorIcon } from "../../editor-markdown.ts";

export type DocumentBarIcon = EditorIcon | "suggest" | "chat";
type PageZoomBarIcon = "minus" | "plus" | "min";

export type DocumentBarAction = {
  readonly label: string;
  readonly icon?: DocumentBarIcon;
  readonly shortcut?: string;
  readonly text?: string;
  readonly chevron?: boolean;
  readonly pressed?: boolean;
};

export type DocumentBarItem = BarItem<DocumentBarAction>;

export type DocumentBarInput = {
  readonly controls: ArtifactControls;
  readonly blockLabel: string;
  readonly active: Readonly<Record<string, boolean | string | undefined>>;
  readonly suggestionsOpen: boolean;
  readonly suggestionCount: number;
  readonly hasSelection: boolean;
  readonly editRefused: boolean;
};

export const SELECT_TEXT_REASON = "Select some text first";
export const ONE_MOMENT_REASON = "One moment";

const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const momentOf = (control: ControlState, refused: boolean): ControlState =>
  refused && control.kind === "enabled" ? blocked(ONE_MOMENT_REASON) : control;

const commentControlOf = (control: ControlState, hasSelection: boolean, refused: boolean): ControlState => {
  if (control.kind !== "enabled") return control;
  if (refused) return blocked(ONE_MOMENT_REASON);
  return hasSelection ? control : blocked(SELECT_TEXT_REASON);
};

const commandAction = (id: EditorCommandId, pressed?: boolean): DocumentBarAction => {
  const command = editorCommand(id);
  return {
    label: command.label,
    icon: command.icon,
    shortcut: command.shortcut,
    pressed,
  };
};

const action = (id: string, control: ControlState, value: DocumentBarAction): DocumentBarItem => ({
  type: "action",
  id,
  control,
  value,
});

const separator = (id: string): DocumentBarItem => ({ type: "separator", id });

export function documentBarItems(input: DocumentBarInput): readonly DocumentBarItem[] {
  const { controls, active, editRefused } = input;
  const edit = momentOf(controls.edit, editRefused);
  const items: readonly DocumentBarItem[] = [
    action("undo", momentOf(controls.undo, editRefused), commandAction("undo")),
    action("redo", momentOf(controls.redo, editRefused), commandAction("redo")),
    separator("separator-history"),
    action("text-style", edit, {
      label: "Text style",
      text: input.blockLabel,
      chevron: true,
    }),
    separator("separator-style"),
    action("bold", edit, commandAction("toggleBold", active.toggleBold === true)),
    action("italic", edit, commandAction("toggleItalic", active.toggleItalic === true)),
    action("strike", edit, commandAction("toggleStrike", active.toggleStrike === true)),
    action("code", edit, commandAction("toggleCode", active.toggleCode === true)),
    separator("separator-format"),
    action("bullet-list", edit, commandAction("toggleBulletList", active.toggleBulletList === true)),
    action("numbered-list", edit, commandAction("toggleOrderedList", active.toggleOrderedList === true)),
    action("task-list", edit, commandAction("toggleTaskList", active.toggleTaskList === true)),
    separator("separator-lists"),
    action("link", edit, commandAction("setLink", active.setLink === true)),
    action("image", edit, commandAction("setImage")),
    action("table", edit, commandAction("insertTable", active.insertTable === true)),
    separator("separator-insert"),
    action("suggestions", controls.suggestions, {
      label: "Suggestions",
      icon: "suggest",
      text: input.suggestionCount > 0 ? String(input.suggestionCount) : undefined,
      pressed: input.suggestionsOpen,
    }),
    action("comment", commentControlOf(controls.comment, input.hasSelection, editRefused), {
      label: "Add comment",
      icon: "chat",
      shortcut: "C",
    }),
  ];
  return visibleBarItems(items);
}

export type PageZoomBarAction = {
  readonly label: string;
  readonly icon?: PageZoomBarIcon;
  readonly shortcut?: string;
  readonly text?: string;
};

export type PageZoomBarItem = BarItem<PageZoomBarAction>;

export type PageZoomBarInput = {
  readonly zoom: number;
  readonly control: ControlState;
  readonly onlyPercentage: boolean;
};

const zoomStepControl = (zoom: number, control: ControlState, direction: -1 | 1): ControlState => {
  if (control.kind !== "enabled") return control;
  const reason = zoomStepBlockedReason(zoom, direction);
  return reason === null ? control : blocked(reason);
};

export function pageZoomBarItems(input: PageZoomBarInput): readonly PageZoomBarItem[] {
  const reset: PageZoomBarItem = {
    type: "action",
    id: "zoom-reset",
    control: input.control,
    value: { label: "Back to 100%", text: pageZoomLabel(input.zoom) },
  };
  if (input.onlyPercentage) return visibleBarItems([reset]);
  const items: readonly PageZoomBarItem[] = [
    {
      type: "action",
      id: "zoom-out",
      control: zoomStepControl(input.zoom, input.control, -1),
      value: { label: "Zoom out", icon: "minus", shortcut: "⌘−" },
    },
    reset,
    {
      type: "action",
      id: "zoom-in",
      control: zoomStepControl(input.zoom, input.control, 1),
      value: { label: "Zoom in", icon: "plus", shortcut: "⌘+" },
    },
    {
      type: "action",
      id: "zoom-fit",
      control: input.control,
      value: { label: "Fit to screen", icon: "min", shortcut: "1" },
    },
  ];
  return visibleBarItems(items);
}
