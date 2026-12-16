import { Extension, type Editor } from "@tiptap/core";

import { CommentActionButton } from "@/components/comments/comment-action-button.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";

export const SELECTION_COMMENT_SHORTCUT = "Mod-Alt-m";

export type SelectionMenuState = Record<string, boolean | string | undefined>;

export type SelectionMenuProps = {
  editor: Editor;
  active: SelectionMenuState | null;
  canComment: boolean;
  canFormat?: boolean;
  onComment: () => void;
};

export function SelectionMenu({ editor, active, canComment, canFormat = true, onComment }: SelectionMenuProps) {
  return (
    <Toolbar label="Selection actions" className="selection-bubble" onMouseDown={(event) => event.preventDefault()}>
      {canFormat ? (
        <>
          <ToolbarButton
            label="Bold"
            icon="bold"
            pressed={active?.toggleBold === true}
            onClick={() => editor.chain().focus().toggleBold().run()}
            size="sm"
          />
          <ToolbarButton
            label="Italic"
            icon="italic"
            pressed={active?.toggleItalic === true}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            size="sm"
          />
          <ToolbarButton
            label="Strikethrough"
            icon="strike"
            pressed={active?.toggleStrike === true}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            size="sm"
          />
          <ToolbarButton
            label="Inline code"
            icon="code"
            pressed={active?.toggleCode === true}
            onClick={() => editor.chain().focus().toggleCode().run()}
            size="sm"
          />
        </>
      ) : null}
      {canFormat && canComment ? <ToolbarSeparator /> : null}
      {canComment ? <CommentActionButton showLabel onComment={onComment} /> : null}
    </Toolbar>
  );
}

export const selectionCommentShortcut = (run: () => boolean) =>
  Extension.create({
    name: "selectionCommentShortcut",
    addKeyboardShortcuts: () => ({ [SELECTION_COMMENT_SHORTCUT]: () => run() }),
  });
