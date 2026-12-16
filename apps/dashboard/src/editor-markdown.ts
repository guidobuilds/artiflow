import type { ChainedCommands, Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

export { markdown, markdownExtensions } from "@artiflow/domain/markdown-doc";

export type EditorIcon =
  | "undo"
  | "redo"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "list"
  | "numbers"
  | "check"
  | "link"
  | "image"
  | "grid"
  | "divider"
  | "doc"
  | "quote";

export type EditorCommandId =
  | "undo"
  | "redo"
  | "toggleBold"
  | "toggleItalic"
  | "toggleStrike"
  | "toggleCode"
  | "toggleBulletList"
  | "toggleOrderedList"
  | "toggleTaskList"
  | "setLink"
  | "setImage"
  | "insertTable"
  | "setHorizontalRule";

export type EditorCommand = {
  id: EditorCommandId;
  label: string;
  icon: EditorIcon;
  shortcut?: string;
  run: (chain: ChainedCommands, url: string) => ChainedCommands;
  active?: (editor: Editor) => boolean;
};

export const editorCommands: readonly EditorCommand[] = [
  { id: "undo", label: "Undo", icon: "undo", shortcut: "⌘Z", run: (c) => c.undo() },
  { id: "redo", label: "Redo", icon: "redo", shortcut: "⇧⌘Z", run: (c) => c.redo() },
  {
    id: "toggleBold",
    label: "Bold",
    icon: "bold",
    shortcut: "⌘B",
    run: (c) => c.toggleBold(),
    active: (e) => e.isActive("bold"),
  },
  {
    id: "toggleItalic",
    label: "Italic",
    icon: "italic",
    shortcut: "⌘I",
    run: (c) => c.toggleItalic(),
    active: (e) => e.isActive("italic"),
  },
  {
    id: "toggleStrike",
    label: "Strikethrough",
    icon: "strike",
    run: (c) => c.toggleStrike(),
    active: (e) => e.isActive("strike"),
  },
  {
    id: "toggleCode",
    label: "Code",
    icon: "code",
    run: (c) => c.toggleCode(),
    active: (e) => e.isActive("code"),
  },
  {
    id: "toggleBulletList",
    label: "Bullet list",
    icon: "list",
    run: (c) => c.toggleBulletList(),
    active: (e) => e.isActive("bulletList"),
  },
  {
    id: "toggleOrderedList",
    label: "Numbered list",
    icon: "numbers",
    run: (c) => c.toggleOrderedList(),
    active: (e) => e.isActive("orderedList"),
  },
  {
    id: "toggleTaskList",
    label: "Task list",
    icon: "check",
    run: (c) => c.toggleTaskList(),
    active: (e) => e.isActive("taskList"),
  },
  {
    id: "setLink",
    label: "Link",
    icon: "link",
    shortcut: "⌘K",
    run: (c, href) => c.setLink({ href }),
    active: (e) => e.isActive("link"),
  },
  { id: "setImage", label: "Image", icon: "image", run: (c, src) => c.setImage({ src }) },
  {
    id: "insertTable",
    label: "Table",
    icon: "grid",
    run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    active: (e) => e.isActive("table"),
  },
  {
    id: "setHorizontalRule",
    label: "Divider",
    icon: "divider",
    run: (c) => c.setHorizontalRule(),
  },
];

export function editorCommand(id: EditorCommandId): EditorCommand {
  const command = editorCommands.find((entry) => entry.id === id);
  if (command === undefined) throw new Error(`Unknown editor command: ${id}`);
  return command;
}

type BlockType = {
  label: string;
  command: string;
  schema: string;
  attrs?: { level: number };
  icon: EditorIcon;
  run: (chain: ChainedCommands) => ChainedCommands;
};

export const blockTypes: BlockType[] = [
  { label: "Text", command: "setParagraph", schema: "paragraph", icon: "doc", run: (c) => c.setParagraph() },
  ...([1, 2, 3] as const).map((level): BlockType => ({
    label: `Heading ${level}`,
    command: "setHeading",
    schema: "heading",
    attrs: { level },
    icon: "doc",
    run: (c) => c.setHeading({ level }),
  })),
  {
    label: "Quote",
    command: "toggleBlockquote",
    schema: "blockquote",
    icon: "quote",
    run: (c) => c.toggleBlockquote(),
  },
  {
    label: "Code block",
    command: "toggleCodeBlock",
    schema: "codeBlock",
    icon: "code",
    run: (c) => c.toggleCodeBlock(),
  },
];

export function currentBlockType(editor: Editor): string {
  return (
    [...blockTypes.slice(1), blockTypes[0]!].find((entry) => editor.isActive(entry.schema, entry.attrs))?.label ??
    "Text"
  );
}

const STRUCTURAL_NODES = new Set([
  "doc",
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
]);

export function documentIsEmpty(doc: ProseMirrorNode): boolean {
  if (doc.textContent.trim() !== "") return false;
  let empty = true;
  doc.descendants((node) => {
    if (!empty) return false;
    if (node.isText) return true;
    if (STRUCTURAL_NODES.has(node.type.name)) return true;
    empty = false;
    return false;
  });
  return empty;
}
