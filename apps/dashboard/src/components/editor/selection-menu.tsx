import { Extension, type Editor } from "@tiptap/core";

import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";

import { applyLink } from "./editor-actions.ts";

export const SELECTION_COMMENT_SHORTCUT = "Mod-Alt-m";

export type SelectionMenuState = Record<string, boolean | string | undefined>;

export type SelectionMenuProps = {
  editor: Editor;
  active: SelectionMenuState | null;
  canComment: boolean;
  canFormat?: boolean;
  onComment: () => void;
};

const BUBBLE_BUTTON = "@max-[681px]:h-11 @max-[681px]:min-w-11";

export function SelectionMenu({ editor, active, canComment, canFormat = true, onComment }: SelectionMenuProps) {
  if (!canFormat && !canComment) return null;
  return (
    <Toolbar
      label="Selection actions"
      className="gap-px rounded-[11px] border border-line-strong bg-bg-raised p-1 shadow-bar"
      onMouseDown={(event) => event.preventDefault()}
    >
      {canFormat ? (
        <>
          <ToolbarButton
            label="Bold"
            icon="bold"
            shortcut="⌘B"
            pressed={active?.toggleBold === true}
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={BUBBLE_BUTTON}
          />
          <ToolbarButton
            label="Italic"
            icon="italic"
            shortcut="⌘I"
            pressed={active?.toggleItalic === true}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={BUBBLE_BUTTON}
          />
          <ToolbarButton
            label="Strikethrough"
            icon="strike"
            pressed={active?.toggleStrike === true}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={BUBBLE_BUTTON}
          />
          <ToolbarButton
            label="Code"
            icon="code"
            pressed={active?.toggleCode === true}
            onClick={() => editor.chain().focus().toggleCode().run()}
            className={BUBBLE_BUTTON}
          />
          <ToolbarButton
            label="Link"
            icon="link"
            shortcut="⌘K"
            pressed={active?.setLink === true}
            onClick={() => applyLink(editor)}
            className={BUBBLE_BUTTON}
          />
        </>
      ) : null}
      {canFormat && canComment ? <ToolbarSeparator className="mx-[5px] h-5 w-px shrink-0 bg-line-strong" /> : null}
      {canComment ? (
        <ToolbarButton label="Comment on this" icon="chat" shortcut="C" onClick={onComment} className={BUBBLE_BUTTON} />
      ) : null}
    </Toolbar>
  );
}

export const selectionCommentShortcut = (run: () => boolean) =>
  Extension.create({
    name: "selectionCommentShortcut",
    addKeyboardShortcuts: () => ({ [SELECTION_COMMENT_SHORTCUT]: () => run() }),
  });
