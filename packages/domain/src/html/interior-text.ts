export const INTERIOR_TEXT_BLOCKS = ["h1", "h2", "h3", "p"] as const;

export type InteriorTextBlock = (typeof INTERIOR_TEXT_BLOCKS)[number];

export const INTERIOR_TEXT_MARKS = ["bold", "italic", "underline", "strike"] as const;

export type InteriorTextMark = (typeof INTERIOR_TEXT_MARKS)[number];

export const INTERIOR_TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;

export type InteriorTextAlign = (typeof INTERIOR_TEXT_ALIGNS)[number];

export const INTERIOR_TEXT_LISTS = ["ul", "ol"] as const;

export type InteriorTextList = (typeof INTERIOR_TEXT_LISTS)[number];

export const INTERIOR_TEXT_EDITABLE_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "ul",
  "ol",
  "div",
  "span",
  "a",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "small",
  "code",
  "blockquote",
  "figcaption",
  "label",
  "summary",
  "td",
  "th",
  "caption",
] as const;

export const INTERIOR_TEXT_BLOCK_LABELS: Readonly<Record<InteriorTextBlock, string>> = {
  h1: "Heading 1",
  h2: "Heading 2",
  h3: "Heading 3",
  p: "Paragraph",
};

export const INTERIOR_TEXT_DEFAULT_COLOR = "#111111";
export const INTERIOR_TEXT_MAX_TEXT = 4000;
export const INTERIOR_TEXT_MAX_HTML = 16384;
export const INTERIOR_TEXT_MAX_HREF = 512;
export const INTERIOR_TEXT_MAX_TAG = 32;
export const INTERIOR_TEXT_MAX_ID = 64;
export const INTERIOR_TEXT_MAX_TITLE = 80;

export const INTERIOR_TEXT_COMMANDS = {
  styleWithCss: "styleWithCSS",
  block: "formatBlock",
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strikeThrough",
  color: "foreColor",
  link: "createLink",
  unlink: "unlink",
  bullets: "insertUnorderedList",
  numbers: "insertOrderedList",
  left: "justifyLeft",
  center: "justifyCenter",
  right: "justifyRight",
  justify: "justifyFull",
  paragraph: "insertParagraph",
  lineBreak: "insertLineBreak",
} as const;

export const INTERIOR_TEXT_OUTCOMES = ["applied", "no-selection", "not-editing", "unsupported"] as const;

export type InteriorTextOutcome = (typeof INTERIOR_TEXT_OUTCOMES)[number];

export type InteriorTextRange = { readonly start: number; readonly end: number };

export type InteriorTextFormat =
  | { readonly kind: "block"; readonly block: InteriorTextBlock }
  | { readonly kind: "mark"; readonly mark: InteriorTextMark; readonly on: boolean }
  | { readonly kind: "color"; readonly color: string }
  | { readonly kind: "link"; readonly href: string }
  | { readonly kind: "list"; readonly list: InteriorTextList | null }
  | { readonly kind: "align"; readonly align: InteriorTextAlign };

export type InteriorTextState = {
  readonly editing: boolean;
  readonly id: string | null;
  readonly tag: string;
  readonly block: InteriorTextBlock | null;
  readonly marks: readonly InteriorTextMark[];
  readonly align: InteriorTextAlign;
  readonly list: InteriorTextList | null;
  readonly color: string;
  readonly href: string;
  readonly text: string;
  readonly html: string;
  readonly htmlOmitted: boolean;
  readonly range: InteriorTextRange;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isString = (value: unknown): value is string => typeof value === "string";

const oneOf = <T extends string>(values: readonly T[], raw: unknown): raw is T =>
  isString(raw) && (values as readonly string[]).includes(raw);

const HEX_LONG = /^#[0-9a-f]{6}$/i;
const HEX_SHORT = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HREF_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const hasSpaceOrControl = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
};

export const interiorTextColorOf = (value: unknown): string | null => {
  if (!isString(value)) return null;
  const trimmed = value.trim();
  if (HEX_LONG.test(trimmed)) return trimmed.toLowerCase();
  const short = HEX_SHORT.exec(trimmed);
  if (short === null) return null;
  const [, red = "", green = "", blue = ""] = short;
  return `#${red}${red}${green}${green}${blue}${blue}`.toLowerCase();
};

export const interiorTextHrefOf = (value: unknown): string | null => {
  if (!isString(value)) return null;
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (trimmed.length > INTERIOR_TEXT_MAX_HREF) return null;
  if (hasSpaceOrControl(trimmed)) return null;
  const scheme = HREF_SCHEME.exec(trimmed);
  if (scheme === null) return trimmed;
  const name = scheme[0].slice(0, -1).toLowerCase();
  return name === "http" || name === "https" || name === "mailto" || name === "tel" ? trimmed : null;
};

export const interiorTextBlockOf = (tag: unknown): InteriorTextBlock | null => {
  if (!isString(tag)) return null;
  const name = tag.toLowerCase();
  if (name === "h1") return "h1";
  if (name === "h2") return "h2";
  if (name === "h3") return "h3";
  if (name === "p") return "p";
  return null;
};

export const interiorTextTagIsEditable = (tag: unknown): boolean =>
  isString(tag) && (INTERIOR_TEXT_EDITABLE_TAGS as readonly string[]).includes(tag.toLowerCase());

export const interiorTextEnterOf = (tag: unknown): "line-break" | "paragraph" => {
  if (!isString(tag)) return "line-break";
  const name = tag.toLowerCase();
  return name === "li" || name === "ul" || name === "ol" ? "paragraph" : "line-break";
};

export const interiorTextRangeOf = (start: unknown, end: unknown, length: unknown): InteriorTextRange => {
  const limit = typeof length === "number" && Number.isFinite(length) && length > 0 ? Math.floor(length) : 0;
  const clamp = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.min(limit, Math.max(0, Math.floor(value)));
  };
  const from = clamp(start);
  const to = clamp(end);
  return { start: Math.min(from, to), end: Math.max(from, to) };
};

export const interiorTextFormatOf = (raw: unknown): InteriorTextFormat | null => {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  switch (raw.kind) {
    case "block":
      return keys.length === 2 && keys.includes("block") && oneOf(INTERIOR_TEXT_BLOCKS, raw.block)
        ? { kind: "block", block: raw.block }
        : null;
    case "mark": {
      if (keys.length !== 3 || !keys.includes("mark") || !keys.includes("on")) return null;
      if (!oneOf(INTERIOR_TEXT_MARKS, raw.mark) || typeof raw.on !== "boolean") return null;
      return { kind: "mark", mark: raw.mark, on: raw.on };
    }
    case "color": {
      if (keys.length !== 2 || !keys.includes("color")) return null;
      const color = interiorTextColorOf(raw.color);
      return color === null ? null : { kind: "color", color };
    }
    case "link": {
      if (keys.length !== 2 || !keys.includes("href")) return null;
      const href = interiorTextHrefOf(raw.href);
      return href === null ? null : { kind: "link", href };
    }
    case "list":
      if (keys.length !== 2 || !keys.includes("list")) return null;
      if (raw.list === null) return { kind: "list", list: null };
      return oneOf(INTERIOR_TEXT_LISTS, raw.list) ? { kind: "list", list: raw.list } : null;
    case "align":
      return keys.length === 2 && keys.includes("align") && oneOf(INTERIOR_TEXT_ALIGNS, raw.align)
        ? { kind: "align", align: raw.align }
        : null;
    default:
      return null;
  }
};

export const interiorTextFormatIsValid = (raw: unknown): boolean => interiorTextFormatOf(raw) !== null;

export type InteriorTextControlId =
  | "style"
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "color"
  | "link"
  | "bullets"
  | "numbers"
  | "align-left"
  | "align-center"
  | "align-right"
  | "align-justify";

export const INTERIOR_TEXT_CONTROL_IDS: readonly InteriorTextControlId[] = [
  "style",
  "bold",
  "italic",
  "underline",
  "strike",
  "color",
  "link",
  "bullets",
  "numbers",
  "align-left",
  "align-center",
  "align-right",
  "align-justify",
];

export type InteriorTextControlGroup = "style" | "marks" | "color" | "link" | "list" | "align";

export type InteriorTextControl = {
  readonly id: InteriorTextControlId;
  readonly group: InteriorTextControlGroup;
  readonly kind: "select" | "toggle" | "color" | "url";
  readonly label: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
};

export const INTERIOR_TEXT_TOOLBAR: readonly InteriorTextControl[] = [
  {
    id: "style",
    group: "style",
    kind: "select",
    label: "Style",
    options: INTERIOR_TEXT_BLOCKS.map((block) => ({ value: block, label: INTERIOR_TEXT_BLOCK_LABELS[block] })),
  },
  { id: "bold", group: "marks", kind: "toggle", label: "Bold" },
  { id: "italic", group: "marks", kind: "toggle", label: "Italic" },
  { id: "underline", group: "marks", kind: "toggle", label: "Underline" },
  { id: "strike", group: "marks", kind: "toggle", label: "Strikethrough" },
  { id: "color", group: "color", kind: "color", label: "Colour" },
  { id: "link", group: "link", kind: "url", label: "Link" },
  { id: "bullets", group: "list", kind: "toggle", label: "Bulleted list" },
  { id: "numbers", group: "list", kind: "toggle", label: "Numbered list" },
  { id: "align-left", group: "align", kind: "toggle", label: "Align left" },
  { id: "align-center", group: "align", kind: "toggle", label: "Align centre" },
  { id: "align-right", group: "align", kind: "toggle", label: "Align right" },
  { id: "align-justify", group: "align", kind: "toggle", label: "Justify" },
];

export type InteriorTextControlState = { readonly pressed: boolean; readonly value: string };

export const interiorTextControlStateOf = (
  id: InteriorTextControlId,
  state: InteriorTextState,
): InteriorTextControlState => {
  switch (id) {
    case "style":
      return { pressed: false, value: state.block ?? "" };
    case "bold":
      return { pressed: state.marks.includes("bold"), value: "" };
    case "italic":
      return { pressed: state.marks.includes("italic"), value: "" };
    case "underline":
      return { pressed: state.marks.includes("underline"), value: "" };
    case "strike":
      return { pressed: state.marks.includes("strike"), value: "" };
    case "color":
      return { pressed: false, value: state.color };
    case "link":
      return { pressed: state.href !== "", value: state.href };
    case "bullets":
      return { pressed: state.list === "ul", value: "" };
    case "numbers":
      return { pressed: state.list === "ol", value: "" };
    case "align-left":
      return { pressed: state.align === "left", value: "" };
    case "align-center":
      return { pressed: state.align === "center", value: "" };
    case "align-right":
      return { pressed: state.align === "right", value: "" };
    case "align-justify":
      return { pressed: state.align === "justify", value: "" };
    default:
      return { pressed: false, value: "" };
  }
};

export const interiorTextFormatOfControl = (
  id: InteriorTextControlId,
  value: string,
  state: InteriorTextState,
): InteriorTextFormat | null => {
  switch (id) {
    case "style": {
      const block = interiorTextBlockOf(value) ?? (oneOf(INTERIOR_TEXT_BLOCKS, value) ? value : null);
      return block === null ? null : { kind: "block", block };
    }
    case "bold":
      return { kind: "mark", mark: "bold", on: !state.marks.includes("bold") };
    case "italic":
      return { kind: "mark", mark: "italic", on: !state.marks.includes("italic") };
    case "underline":
      return { kind: "mark", mark: "underline", on: !state.marks.includes("underline") };
    case "strike":
      return { kind: "mark", mark: "strike", on: !state.marks.includes("strike") };
    case "color": {
      const color = interiorTextColorOf(value);
      return color === null ? null : { kind: "color", color };
    }
    case "link": {
      const href = interiorTextHrefOf(value);
      return href === null ? null : { kind: "link", href };
    }
    case "bullets":
      return { kind: "list", list: state.list === "ul" ? null : "ul" };
    case "numbers":
      return { kind: "list", list: state.list === "ol" ? null : "ol" };
    case "align-left":
      return { kind: "align", align: "left" };
    case "align-center":
      return { kind: "align", align: "center" };
    case "align-right":
      return { kind: "align", align: "right" };
    case "align-justify":
      return { kind: "align", align: "justify" };
    default:
      return null;
  }
};

export const interiorTextEmptyStateOf = (id: string | null, tag = "p"): InteriorTextState => ({
  editing: true,
  id,
  tag,
  block: interiorTextBlockOf(tag),
  marks: [],
  align: "left",
  list: null,
  color: INTERIOR_TEXT_DEFAULT_COLOR,
  href: "",
  text: "",
  html: "",
  htmlOmitted: false,
  range: { start: 0, end: 0 },
});
