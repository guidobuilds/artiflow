import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../chrome/action-bar-items.ts";
import { editorCommand, type EditorCommandId, type EditorIcon } from "../../editor-markdown.ts";

export type DocumentBarIcon = EditorIcon | "suggest" | "chat";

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
