import type { BlockActionKind, BlockInsertKind } from "./doc-actions.ts";

export type InsertItemId =
  BlockInsertKind | "callout" | "toggle" | "date" | "mention" | "localSelect" | "image" | "reference";
export type RichInsertId = "callout" | "toggle" | "date" | "mention" | "localSelect";

export const isRichInsertId = (id: InsertItemId): id is RichInsertId =>
  id === "callout" || id === "toggle" || id === "date" || id === "mention" || id === "localSelect";

export const isInlineInsertId = (id: InsertItemId): id is "date" | "mention" | "localSelect" =>
  id === "date" || id === "mention" || id === "localSelect";

export type ControlIcon =
  | "doc"
  | "text"
  | "quote"
  | "list"
  | "numbers"
  | "check"
  | "code"
  | "grid"
  | "divider"
  | "alert"
  | "chev"
  | "calendar"
  | "at"
  | "image"
  | "link";
export type InsertItem = { id: InsertItemId; label: string; icon: ControlIcon; hint?: string };
export type StyleItem = { id: BlockActionKind; label: string; icon: ControlIcon };

export const INSERT_ITEMS: ReadonlyArray<InsertItem> = [
  { id: "paragraph", label: "Text", icon: "doc", hint: "Continuous paragraph" },
  { id: "heading1", label: "Heading 1", icon: "text" },
  { id: "heading2", label: "Heading 2", icon: "text" },
  { id: "heading3", label: "Heading 3", icon: "text" },
  { id: "heading4", label: "Heading 4", icon: "text" },
  { id: "heading5", label: "Heading 5", icon: "text" },
  { id: "heading6", label: "Heading 6", icon: "text" },
  { id: "quote", label: "Quote", icon: "quote" },
  { id: "bulletList", label: "Bullet list", icon: "list" },
  { id: "orderedList", label: "Numbered list", icon: "numbers" },
  { id: "taskList", label: "Task list", icon: "check" },
  { id: "callout", label: "Callout", icon: "alert", hint: "Info, warning, error, success or note" },
  { id: "toggle", label: "Toggle", icon: "chev", hint: "Collapsible section" },
  { id: "date", label: "Date", icon: "calendar", hint: "Inline date or period" },
  { id: "mention", label: "Mention", icon: "at", hint: "Inline person mention; never grants access" },
  { id: "localSelect", label: "Local select", icon: "check", hint: "Local options, single or multiple" },
  { id: "code", label: "Code block", icon: "code" },
  { id: "mermaid", label: "Mermaid diagram", icon: "code", hint: "Static diagram block" },
  { id: "math", label: "Math block", icon: "text", hint: "LaTeX display formula" },
  { id: "table", label: "Table", icon: "grid", hint: "2 × 2 starter table" },
  { id: "index", label: "Table of contents", icon: "list", hint: "Every heading in the document" },
  { id: "reference", label: "Reference to section", icon: "link", hint: "Jump to a heading" },
  { id: "image", label: "Image", icon: "image", hint: "Upload an image asset" },
  { id: "divider", label: "Divider", icon: "divider" },
];

export const BLOCK_INSERT_ITEMS: ReadonlyArray<InsertItem> = INSERT_ITEMS.filter(
  (item) => item.id !== "date" && item.id !== "mention" && item.id !== "localSelect" && item.id !== "reference",
);

export type InsertGroup = { id: string; label: string; items: ReadonlyArray<InsertItem> };

const GROUPED_IDS: ReadonlyArray<{ id: string; label: string; ids: ReadonlyArray<InsertItemId> }> = [
  {
    id: "basic",
    label: "Basic",
    ids: [
      "paragraph",
      "heading1",
      "heading2",
      "heading3",
      "heading4",
      "heading5",
      "heading6",
      "quote",
      "bulletList",
      "orderedList",
      "taskList",
    ],
  },
  { id: "document", label: "Document", ids: ["index", "reference", "callout", "toggle", "divider"] },
  {
    id: "media",
    label: "Media and data",
    ids: ["image", "table", "code", "mermaid", "math"],
  },
  { id: "inline", label: "Inline", ids: ["date", "mention", "localSelect"] },
];

export const INSERT_GROUPS: ReadonlyArray<InsertGroup> = GROUPED_IDS.map((group) => ({
  id: group.id,
  label: group.label,
  items: group.ids
    .map((id) => INSERT_ITEMS.find((item) => item.id === id))
    .filter((item): item is InsertItem => item !== undefined),
}));

export const STYLE_ITEMS: ReadonlyArray<StyleItem> = [
  { id: "paragraph", label: "Text", icon: "doc" },
  { id: "heading1", label: "Heading 1", icon: "text" },
  { id: "heading2", label: "Heading 2", icon: "text" },
  { id: "heading3", label: "Heading 3", icon: "text" },
  { id: "heading4", label: "Heading 4", icon: "text" },
  { id: "heading5", label: "Heading 5", icon: "text" },
  { id: "heading6", label: "Heading 6", icon: "text" },
  { id: "quote", label: "Quote", icon: "quote" },
  { id: "code", label: "Code block", icon: "code" },
];

const BLOCK_LABEL: Record<string, string> = {
  paragraph: "Text",
  heading: "Heading",
  blockquote: "Quote",
  bulletList: "Bullet list",
  orderedList: "Numbered list",
  taskList: "Task list",
  codeBlock: "Code block",
  mermaidBlock: "Mermaid diagram",
  mathBlock: "Math block",
  table: "Table",
  image: "Image",
  horizontalRule: "Divider",
  index: "Index",
  callout: "Callout",
  toggle: "Toggle",
  date: "Date",
  mention: "Mention",
  localSelect: "Local select",
  listItem: "List item",
  taskItem: "Task item",
};

export const blockLabelOf = (
  node: { attrs?: Record<string, unknown>; type?: string | { name: string } } | undefined,
): string => {
  const name = typeof node?.type === "string" ? node.type : node?.type?.name;
  if (name === undefined) return "Text";
  const base = BLOCK_LABEL[name] ?? name;
  if (name === "heading" && typeof node?.attrs?.level === "number") return `${base} ${node.attrs.level}`;
  return base;
};

export function filterSlashItems(query: string, items: ReadonlyArray<InsertItem> = INSERT_ITEMS): InsertItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...items];
  return items.filter((item) => item.label.toLowerCase().includes(needle));
}

export function moveSlashIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return (((current + delta) % length) + length) % length;
}

const DOMAIN_LIKE =
  /^(?:www\.)?[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+(?::\d+)?(?:[/?#][^\s]*)?$/;

const looksLikeDomain = (href: string): boolean => {
  if (!DOMAIN_LIKE.test(href)) return false;
  const host = href.split(/[/?#]/, 1)[0] ?? "";
  const withoutPort = host.replace(/:\d+$/, "");
  const labels = withoutPort.split(".");
  const last = labels[labels.length - 1] ?? "";
  return labels.length >= 2 && /^[A-Za-z]{2,}$/.test(last);
};

export const normalizeLinkHref = (raw: string): string | null => {
  const href = raw.trim();
  if (href === "" || href.length > 2048 || /\s/.test(href) || href.includes("\\") || href.startsWith("//")) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme !== null) {
    const name = (scheme[1] as string).toLowerCase();
    if (name !== "http" && name !== "https" && name !== "mailto") return null;
    return href;
  }
  if (
    href.startsWith("/") ||
    href.startsWith("#") ||
    href.startsWith("?") ||
    href.startsWith("./") ||
    href.startsWith("../")
  ) {
    return href;
  }
  if (looksLikeDomain(href)) return `https://${href}`;
  return href;
};

export const editorAriaAttributes = (readOnly: boolean): Record<string, string | undefined> =>
  readOnly
    ? { role: "document", "aria-readonly": "true" }
    : { role: "textbox", "aria-multiline": "true", "aria-readonly": undefined };
