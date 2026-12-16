import { useMemo, useRef, type MouseEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import type { Editor } from "@tiptap/core";

import type { ArtifactControls } from "@artiflow/domain/artifact-controls";

import { ActionBar, type BarAction } from "@/components/chrome/action-bar.tsx";
import type { BarItem } from "@/components/chrome/action-bar-items.ts";
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { blockTypes, editorCommand, type EditorCommandId } from "@/editor-markdown.ts";

import { documentBarItems, type DocumentBarAction, type DocumentBarInput } from "./document-bar-items.ts";
import { applyImage, applyLink } from "./editor-actions.ts";

const COMMAND_OF: Readonly<Record<string, EditorCommandId>> = {
  undo: "undo",
  redo: "redo",
  bold: "toggleBold",
  italic: "toggleItalic",
  strike: "toggleStrike",
  code: "toggleCode",
  "bullet-list": "toggleBulletList",
  "numbered-list": "toggleOrderedList",
  "task-list": "toggleTaskList",
  link: "setLink",
  image: "setImage",
  table: "insertTable",
};

const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();

export type DocumentBarProps = Omit<DocumentBarInput, "controls"> & {
  editor: Editor | null;
  controls: ArtifactControls;
  onToggleSuggestions: () => void;
  onComment: () => void;
};

export function DocumentBar({
  editor,
  controls,
  blockLabel,
  active,
  suggestionsOpen,
  suggestionCount,
  hasSelection,
  editRefused,
  onToggleSuggestions,
  onComment,
}: DocumentBarProps) {
  const usable = editor !== null && !editor.isDestroyed;
  const menuChosen = useRef(false);
  const menuOpener = useRef<HTMLElement | null>(null);
  const editorDom = useRef<HTMLElement | null>(null);
  editorDom.current = usable ? editor.view.dom : null;
  const returnFocus = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current(): HTMLElement | null {
        if (menuChosen.current) return editorDom.current;
        const opener = menuOpener.current;
        return opener !== null && opener.isConnected ? opener : editorDom.current;
      },
    }),
    [],
  );
  const onMenuOpenChange = (open: boolean) => {
    if (open) {
      menuChosen.current = false;
      menuOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return;
    }
    if (usable && (menuChosen.current || menuOpener.current === editorDom.current)) editor.commands.focus();
  };
  const choose = (run: () => void) => () => {
    menuChosen.current = true;
    run();
  };
  const runCommand = (id: EditorCommandId, url = "") => {
    if (!usable) return;
    editorCommand(id).run(editor.chain().focus(), url).run();
  };
  const withMenu = (button: ReactElement, label: string, children: ReactNode) => (
    <DropdownMenu
      trigger={button}
      label={label}
      side="top"
      align="center"
      size="sm"
      returnFocus={returnFocus}
      onOpenChange={onMenuOpenChange}
    >
      {children}
    </DropdownMenu>
  );
  const actionFor = (id: string, value: DocumentBarAction): BarAction => {
    const base: BarAction = { ...value, onMouseDown: keepSelection };
    if (id === "text-style") {
      return {
        ...base,
        render: (button) =>
          withMenu(
            button,
            "Text style",
            <>
              {blockTypes.map((block) => {
                const checked = blockLabel === block.label;
                return (
                  <DropdownMenuItem
                    key={block.label}
                    icon={block.icon}
                    disabled={!usable}
                    onSelect={choose(() => {
                      if (usable) block.run(editor.chain().focus()).run();
                    })}
                  >
                    <span className="flex items-center justify-between gap-2">
                      {block.label}
                      {checked ? <Icon name="check" className="size-3.5 text-accent-text" /> : null}
                    </span>
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                icon="divider"
                disabled={!usable}
                onSelect={choose(() => runCommand("setHorizontalRule"))}
              >
                Divider
              </DropdownMenuItem>
            </>,
          ),
      };
    }
    if (id === "table" && active.insertTable === true) {
      return {
        ...base,
        render: (button) =>
          withMenu(
            button,
            "Table actions",
            <>
              <DropdownMenuItem
                icon="plus"
                disabled={!usable}
                onSelect={choose(() => editor?.chain().focus().addRowAfter().run())}
              >
                Add row
              </DropdownMenuItem>
              <DropdownMenuItem
                icon="plus"
                disabled={!usable}
                onSelect={choose(() => editor?.chain().focus().addColumnAfter().run())}
              >
                Add column
              </DropdownMenuItem>
              <DropdownMenuItem
                icon="trash"
                disabled={!usable}
                onSelect={choose(() => editor?.chain().focus().deleteRow().run())}
              >
                Delete row
              </DropdownMenuItem>
              <DropdownMenuItem
                icon="trash"
                disabled={!usable}
                onSelect={choose(() => editor?.chain().focus().deleteColumn().run())}
              >
                Delete column
              </DropdownMenuItem>
              <DropdownMenuItem
                icon="trash"
                disabled={!usable}
                onSelect={choose(() => editor?.chain().focus().deleteTable().run())}
              >
                Delete table
              </DropdownMenuItem>
            </>,
          ),
      };
    }
    if (id === "link") {
      return { ...base, onClick: () => (usable ? applyLink(editor) : undefined) };
    }
    if (id === "image") {
      return { ...base, onClick: () => (usable ? applyImage(editor) : undefined) };
    }
    if (id === "suggestions") {
      return {
        ...base,
        "aria-expanded": suggestionsOpen,
        "aria-controls": "document-suggestions",
        onClick: onToggleSuggestions,
      };
    }
    if (id === "comment") {
      return { ...base, onClick: onComment };
    }
    const command = COMMAND_OF[id];
    if (command !== undefined) {
      return { ...base, onClick: () => runCommand(command) };
    }
    return base;
  };
  const items: BarItem<BarAction>[] = documentBarItems({
    controls,
    blockLabel,
    active,
    suggestionsOpen,
    suggestionCount,
    hasSelection,
    editRefused,
  }).map((item) =>
    item.type === "action"
      ? { type: "action", id: item.id, control: item.control, value: actionFor(item.id, item.value) }
      : item,
  );
  return <ActionBar label="Tools" items={items} placement="float" />;
}
