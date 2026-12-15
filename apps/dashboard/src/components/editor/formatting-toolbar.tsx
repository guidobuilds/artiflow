import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/core";

import { Icon, IconAction } from "@/components/ui/icon.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { blockTypes, currentBlockType, toolbarGroups } from "@/editor-markdown.ts";
import { PageZoomControl } from "@/components/editor/page-zoom-control.tsx";
import { SuggestionToggle } from "@/components/editor/document-suggestions.tsx";

export function DocumentFormattingToolbar({
  editor,
  readOnly,
  pageZoom,
  onPageZoomChange,
  artifactId,
  tabId,
  suggestionsOpen = false,
  onSuggestionsOpenChange,
}: {
  editor: Editor | null;
  readOnly: boolean;
  pageZoom: number;
  onPageZoomChange: (zoom: number) => void;
  artifactId?: string;
  tabId?: string;
  suggestionsOpen?: boolean;
  onSuggestionsOpenChange?: (open: boolean) => void;
}) {
  const active = useEditorState({
    editor,
    selector: ({ editor }): ({ blockType: string } & Record<string, boolean | string>) | null =>
      editor
        ? {
            ...Object.fromEntries(
              toolbarGroups
                .flatMap((group) => group.entries)
                .map((entry) => [entry.command, entry.active?.(editor) ?? false]),
            ),
            blockType: currentBlockType(editor),
          }
        : null,
  });
  const blocked = readOnly || !editor || editor.isDestroyed;
  return (
    <div role="toolbar" aria-label="Document formatting" className="editor-formatting">
      {toolbarGroups.map((group) => (
        <div role="group" aria-label={group.label} className="editor-formatting-group" key={group.label}>
          {group.entries.map((entry) =>
            entry.command === "blockType" ? (
              <Tooltip key={entry.command} disableHoverableContent>
                <Menu
                  label="Block type"
                  trigger={
                    <TooltipTrigger asChild>
                      <button type="button" className="editor-block-type" aria-label="Block type" disabled={blocked}>
                        <span>{active?.blockType ?? "Paragraph"}</span>
                        <Icon name="chev" />
                      </button>
                    </TooltipTrigger>
                  }
                >
                  {blockTypes.map((block) => (
                    <MenuItem
                      key={block.label}
                      icon={block.icon}
                      checked={active?.blockType === block.label}
                      disabled={blocked}
                      onClick={() => {
                        if (editor && !readOnly) block.run(editor.chain().focus(), "").run();
                      }}
                    >
                      {block.label}
                    </MenuItem>
                  ))}
                </Menu>
                <TooltipContent>Block type</TooltipContent>
              </Tooltip>
            ) : (
              <IconAction
                key={entry.command}
                icon={entry.icon}
                label={entry.label}
                disabled={blocked}
                aria-pressed={entry.active ? !!active?.[entry.command] : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!editor || readOnly) return;
                  let url = "";
                  if (entry.command === "setLink" || entry.command === "setImage") {
                    const value = window.prompt(
                      entry.command === "setLink" ? "Link URL (empty to remove)" : "Image URL",
                      entry.command === "setLink" ? (editor.getAttributes("link").href ?? "https://") : "https://",
                    );
                    if (value === null) return;

                    url = value;
                    if (entry.command === "setImage" && !url.trim()) return;
                  }
                  if (entry.command === "setLink" && url === "") editor.chain().focus().unsetLink().run();
                  else entry.run(editor.chain().focus(), url).run();
                }}
              />
            ),
          )}
        </div>
      ))}
      {active?.insertTable ? (
        <div role="group" aria-label="Table actions" className="editor-formatting-group">
          <IconAction
            icon="plus"
            label="Add row"
            disabled={blocked}
            onClick={() => editor?.chain().focus().addRowAfter().run()}
          />
          <IconAction
            icon="plus"
            label="Add column"
            disabled={blocked}
            onClick={() => editor?.chain().focus().addColumnAfter().run()}
          />
          <IconAction
            icon="trash"
            label="Delete row"
            disabled={blocked}
            onClick={() => editor?.chain().focus().deleteRow().run()}
          />
          <IconAction
            icon="trash"
            label="Delete column"
            disabled={blocked}
            onClick={() => editor?.chain().focus().deleteColumn().run()}
          />
          <IconAction
            icon="trash"
            label="Delete table"
            disabled={blocked}
            onClick={() => editor?.chain().focus().deleteTable().run()}
          />
        </div>
      ) : null}
      <PageZoomControl zoom={pageZoom} onChange={onPageZoomChange} />
      {artifactId === undefined || tabId === undefined || onSuggestionsOpenChange === undefined ? null : (
        <SuggestionToggle
          artifactId={artifactId}
          tabId={tabId}
          open={suggestionsOpen}
          onOpenChange={onSuggestionsOpenChange}
        />
      )}
    </div>
  );
}
