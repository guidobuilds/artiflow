import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_NODE_ID_PATTERN,
  DOC_SCHEMA_VERSION,
  canonicalJsonValue,
  generateUniqueDocNodeId,
  validateDocState,
  type DocInlineNode,
  type DocMark,
  type DocState,
  type DocValidationError,
} from "./doc.ts";
import { cloneJson } from "./doc-operations-tree.ts";
import { applyDocOperations, type DocTabOperation } from "./doc-operations.ts";

type LooseNode = Record<string, unknown> & { type: string; attrs?: Record<string, unknown>; content?: unknown[] };
type ConversionFailure = Extract<EditorToDocResult, { ok: false }>;
const isConversionFailure = (value: unknown): value is ConversionFailure =>
  isRecord(value) && value.ok === false && isRecord(value.error);

export type DocEditorJson = {
  type: "doc";
  attrs: { schemaVersion: 1 };
  content: EditorJsonNode[];
};

export type EditorJsonNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: EditorJsonNode[];
  text?: string;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
};

const BLOCK_TYPES_WITH_CONTENT = new Set([
  "blockquote",
  "callout",
  "toggle",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);

const TEXT_BLOCK_TYPES = new Set(["paragraph", "heading"]);
const INLINE_NODE_TYPES = new Set(["text", "mathInline", "internalRef", "date", "mention", "localSelect", "hardBreak"]);
const CONTAINER_SLOT_TYPES = new Set(["doc", "blockquote", "listItem", "taskItem", "tableCell", "tableHeader"]);
const LIST_SLOT_TYPES = new Set(["bulletList", "orderedList"]);
const TASK_LIST_SLOT_TYPES = new Set(["taskList"]);
const TABLE_SLOT_TYPES = new Set(["table"]);
const TABLE_ROW_SLOT_TYPES = new Set(["tableRow"]);

const ATTRIBUTE_KEYS: Readonly<Record<string, readonly string[]>> = {
  paragraph: ["nodeId", "alignment"],
  heading: ["nodeId", "level", "titleLink", "alignment"],
  blockquote: ["nodeId"],
  callout: ["nodeId", "kind", "title"],
  toggle: ["nodeId", "open", "title"],
  bulletList: ["nodeId", "index"],
  orderedList: ["nodeId", "start"],
  listItem: ["nodeId"],
  taskList: ["nodeId"],
  taskItem: ["nodeId", "checked"],
  codeBlock: ["nodeId", "language"],
  mermaidBlock: ["nodeId", "source"],
  mathBlock: ["nodeId", "source"],
  horizontalRule: ["nodeId"],
  table: ["nodeId", "columns"],
  tableRow: ["nodeId"],
  tableCell: ["nodeId", "rowSpan", "colSpan"],
  tableHeader: ["nodeId", "rowSpan", "colSpan"],
  image: ["nodeId", "kind", "sha256", "alt", "caption", "width", "alignment", "link"],
  mathInline: ["nodeId", "source"],
  internalRef: ["nodeId", "targetNodeId", "label"],
  date: ["nodeId", "start", "end"],
  mention: ["nodeId", "label", "userId"],
  localSelect: ["nodeId", "options", "values", "multiple"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nodeIdOf = (node: unknown): string | undefined => {
  if (!isRecord(node) || !isRecord(node.attrs)) return undefined;
  return typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : undefined;
};

const sortedMarks = (marks: readonly DocMark[] | undefined): DocMark[] | undefined => {
  if (marks === undefined || marks.length === 0) return undefined;
  const unique = new Map<string, DocMark>();
  for (const mark of marks) {
    if (mark.type === "link")
      unique.set("link", { type: "link", attrs: { href: mark.attrs.href, title: mark.attrs.title } });
    else unique.set(mark.type, { type: mark.type });
  }
  const order = [
    "bold",
    "italic",
    "underline",
    "strike",
    "highlight",
    "subscript",
    "superscript",
    "code",
    "link",
  ] as const;
  return order.map((type) => unique.get(type)).filter((mark): mark is DocMark => mark !== undefined);
};

const marksSignature = (marks: readonly DocMark[] | undefined): string => canonicalJsonValue(sortedMarks(marks) ?? []);

const mergeTextRuns = (content: readonly unknown[]): unknown[] => {
  const out: unknown[] = [];
  for (const entry of content) {
    if (!isRecord(entry)) {
      out.push(entry);
      continue;
    }
    if (entry.type === "text") {
      const marks = Array.isArray(entry.marks) ? (entry.marks as DocMark[]) : undefined;
      const previous = out[out.length - 1];
      if (
        isRecord(previous) &&
        previous.type === "text" &&
        typeof previous.text === "string" &&
        typeof entry.text === "string" &&
        marksSignature(Array.isArray(previous.marks) ? (previous.marks as DocMark[]) : undefined) ===
          marksSignature(marks)
      ) {
        previous.text = `${previous.text}${entry.text}`;
        continue;
      }
      const next: Record<string, unknown> = { type: "text", text: entry.text };
      const sorted = sortedMarks(marks);
      if (sorted !== undefined && sorted.length > 0) next.marks = sorted;
      out.push(next);
      continue;
    }
    out.push(entry);
  }
  return out;
};

const normalizeNodeForCompare = (node: LooseNode): Record<string, unknown> => {
  const record = node;
  const copy: Record<string, unknown> = { ...record };
  if (Array.isArray(record.content)) {
    const children = record.content.map((child) =>
      isRecord(child) && typeof child.type === "string" ? normalizeNodeForCompare(child as LooseNode) : child,
    );
    copy.content = record.type === "paragraph" || record.type === "heading" ? mergeTextRuns(children) : children;
  }
  if (record.type === "text") {
    const marks = Array.isArray(record.marks) ? sortedMarks(record.marks as DocMark[]) : undefined;
    if (marks === undefined || marks.length === 0) delete copy.marks;
    else copy.marks = marks;
  }
  return copy;
};

export function normalizeDocForCompare(state: DocState): Record<string, unknown> {
  const doc: LooseNode = {
    type: state.doc.type,
    attrs: { schemaVersion: state.doc.attrs.schemaVersion },
    content: state.doc.content,
  };
  return { formatVersion: state.formatVersion, kind: state.kind, doc: normalizeNodeForCompare(doc) };
}

export function docStatesSemanticallyEqual(left: DocState, right: DocState): boolean {
  return canonicalJsonValue(normalizeDocForCompare(left)) === canonicalJsonValue(normalizeDocForCompare(right));
}

const mintFallback = (taken: ReadonlySet<string>): string => {
  const randomBytes = (length: number): Uint8Array => {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  };
  return generateUniqueDocNodeId(taken, randomBytes);
};

export function createInitialDocState(
  input: {
    title?: string;
    mintNodeId?: () => string;
    includeEmptyParagraph?: boolean;
  } = {},
): DocState {
  const title = (input.title ?? "Untitled document").trim() || "Untitled document";
  const taken = new Set<string>();
  const mint = (): string => {
    const next = input.mintNodeId?.() ?? mintFallback(taken);
    taken.add(next);
    return next;
  };
  const headingId = mint();
  const content: unknown[] = [
    {
      type: "heading",
      attrs: { nodeId: headingId, level: 1, titleLink: true },
      content: [{ type: "text", text: title }],
    },
  ];
  if (input.includeEmptyParagraph === true) {
    content.push({ type: "paragraph", attrs: { nodeId: mint() }, content: [] });
  }
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) throw new Error(`initial doc state invalid: ${validated.error.reason}`);
  return validated.value;
}

const mapMarksToEditor = (marks: readonly DocMark[] | undefined): EditorJsonNode["marks"] => {
  const sorted = sortedMarks(marks);
  if (sorted === undefined || sorted.length === 0) return undefined;
  return sorted.map((mark) =>
    mark.type === "link"
      ? { type: "link", attrs: { href: mark.attrs.href, title: mark.attrs.title } }
      : { type: mark.type },
  );
};

const blockToEditorJson = (node: unknown): EditorJsonNode => {
  const record = node as LooseNode;
  const attrs = isRecord(record.attrs) ? { ...record.attrs } : {};
  const type = record.type;
  if (type === "text") {
    const text = typeof record.text === "string" ? record.text : "";
    const marks = Array.isArray(record.marks) ? mapMarksToEditor(record.marks as DocMark[]) : undefined;
    return { type: "text", text, ...(marks === undefined ? {} : { marks }) };
  }
  if (TEXT_BLOCK_TYPES.has(type)) {
    const content = Array.isArray(record.content) ? record.content.map((child) => blockToEditorJson(child)) : [];
    return { type, attrs, content };
  }
  if (type === "codeBlock") {
    const first = Array.isArray(record.content) ? record.content[0] : undefined;
    const text = isRecord(first) && typeof first.text === "string" ? first.text : "";
    return { type, attrs, content: text === "" ? [] : [{ type: "text", text }] };
  }
  if (type === "mermaidBlock" || type === "mathBlock" || type === "image" || type === "horizontalRule") {
    return { type, attrs };
  }
  if (
    type === "mathInline" ||
    type === "internalRef" ||
    type === "date" ||
    type === "mention" ||
    type === "localSelect"
  ) {
    return { type, attrs };
  }
  if (type === "hardBreak") return { type };
  if (BLOCK_TYPES_WITH_CONTENT.has(type)) {
    const content = Array.isArray(record.content) ? record.content.map((child) => blockToEditorJson(child)) : [];
    return { type, attrs, content };
  }
  throw new Error(`unsupported doc node type: ${type}`);
};

export function docStateToEditorJson(state: DocState, options: { mintNodeId?: () => string } = {}): DocEditorJson {
  const content = state.doc.content.map((node) => blockToEditorJson(node));
  if (content.length === 0) {
    const taken = new Set<string>();
    const id = options.mintNodeId?.() ?? mintFallback(taken);
    content.push({ type: "paragraph", attrs: { nodeId: id }, content: [] });
  }
  return { type: "doc", attrs: { schemaVersion: 1 }, content };
}

export type EditorToDocResult = { ok: true; value: DocState } | { ok: false; error: DocValidationError };

const markFromEditor = (raw: unknown): DocMark | null => {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  if (raw.type === "link") {
    const attrs = isRecord(raw.attrs) ? raw.attrs : {};
    const href = typeof attrs.href === "string" ? attrs.href : "";
    const title = typeof attrs.title === "string" ? attrs.title : null;
    return { type: "link", attrs: { href, title } };
  }
  if (
    raw.type === "bold" ||
    raw.type === "italic" ||
    raw.type === "underline" ||
    raw.type === "strike" ||
    raw.type === "highlight" ||
    raw.type === "subscript" ||
    raw.type === "superscript" ||
    raw.type === "code"
  ) {
    return { type: raw.type };
  }
  return null;
};

export function editorJsonToDocState(
  input: unknown,
  options: { mintNodeId?: () => string; tabId?: string } = {},
): EditorToDocResult {
  const taken = new Set<string>();
  const collectExisting = (node: unknown): void => {
    if (!isRecord(node)) return;
    const id = nodeIdOf(node);
    if (id !== undefined && DOC_NODE_ID_PATTERN.test(id)) taken.add(id);
    if (Array.isArray(node.content)) for (const child of node.content) collectExisting(child);
  };
  collectExisting(input);
  const used = new Set<string>();
  const mint = (): string => {
    const next = options.mintNodeId?.() ?? mintFallback(new Set([...taken, ...used]));
    used.add(next);
    return next;
  };
  const secureNodeId = (raw: unknown): string => {
    if (typeof raw === "string" && DOC_NODE_ID_PATTERN.test(raw) && !used.has(raw)) {
      used.add(raw);
      return raw;
    }
    const next = mint();
    used.add(next);
    return next;
  };
  const invalid = (reason: DocValidationError["reason"], pointer: string): ConversionFailure => ({
    ok: false,
    error: {
      code: "doc_invalid",
      reason,
      pointer,
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    },
  });

  const convertInline = (node: unknown, pointer: string): DocInlineNode | null | ConversionFailure => {
    if (!isRecord(node) || typeof node.type !== "string") return invalid("invalid_node_type", pointer);
    if (node.type === "text") {
      const text = typeof node.text === "string" ? node.text : "";
      if (text.length === 0) return null;
      const rawMarks = Array.isArray(node.marks) ? node.marks : [];
      const marks = rawMarks.map(markFromEditor).filter((mark): mark is DocMark => mark !== null);
      const sorted = sortedMarks(marks);
      return { type: "text", text, ...(sorted === undefined ? {} : { marks: sorted }) };
    }
    if (node.type === "hardBreak") return { type: "hardBreak" };
    if (node.type === "mathInline") {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      return {
        type: "mathInline",
        attrs: {
          nodeId: secureNodeId(attrs.nodeId),
          source: typeof attrs.source === "string" ? attrs.source : "",
        },
      };
    }
    if (node.type === "internalRef") {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      return {
        type: "internalRef",
        attrs: {
          nodeId: secureNodeId(attrs.nodeId),
          targetNodeId: typeof attrs.targetNodeId === "string" ? attrs.targetNodeId : "",
          label: typeof attrs.label === "string" ? attrs.label : "",
        },
      };
    }
    if (node.type === "date") {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      return {
        type: "date",
        attrs: {
          nodeId: secureNodeId(attrs.nodeId),
          start: typeof attrs.start === "string" ? attrs.start : "",
          end: typeof attrs.end === "string" ? attrs.end : null,
        },
      };
    }
    if (node.type === "mention") {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      return {
        type: "mention",
        attrs: {
          nodeId: secureNodeId(attrs.nodeId),
          label: typeof attrs.label === "string" ? attrs.label : "",
          userId: typeof attrs.userId === "string" ? attrs.userId : null,
        },
      };
    }
    if (node.type === "localSelect") {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      return {
        type: "localSelect",
        attrs: {
          nodeId: secureNodeId(attrs.nodeId),
          options: Array.isArray(attrs.options) ? cloneJson(attrs.options) : [],
          values: Array.isArray(attrs.values) ? cloneJson(attrs.values) : [],
          multiple: typeof attrs.multiple === "boolean" ? attrs.multiple : false,
        },
      };
    }
    return invalid("invalid_node_type", pointer);
  };

  const convertNode = (node: unknown, pointer: string): LooseNode | ConversionFailure => {
    if (!isRecord(node) || typeof node.type !== "string") return invalid("invalid_node_type", pointer);
    const type = node.type;
    const rawAttrs = isRecord(node.attrs) ? node.attrs : {};
    const convertBlocks = (childPointer: string): unknown[] | ConversionFailure => {
      const rawContent = Array.isArray(node.content) ? node.content : [];
      const out: unknown[] = [];
      for (let index = 0; index < rawContent.length; index += 1) {
        const converted = convertNode(rawContent[index], `${childPointer}/${index}`);
        if (isConversionFailure(converted)) return converted;
        out.push(converted);
      }
      return out;
    };
    const convertInlineContent = (childPointer: string): unknown[] | ConversionFailure => {
      const rawContent = Array.isArray(node.content) ? node.content : [];
      const out: unknown[] = [];
      for (let index = 0; index < rawContent.length; index += 1) {
        const converted = convertInline(rawContent[index], `${childPointer}/${index}`);
        if (converted === null) continue;
        if (isConversionFailure(converted)) return converted;
        out.push(converted);
      }
      return mergeTextRuns(out);
    };
    const allowed = ATTRIBUTE_KEYS[type];
    if (allowed !== undefined) {
      const attrs: Record<string, unknown> = { nodeId: secureNodeId(rawAttrs.nodeId) };
      for (const key of allowed) {
        if (key === "nodeId") continue;
        if (rawAttrs[key] !== undefined) attrs[key] = cloneJson(rawAttrs[key]);
      }
      if (type === "paragraph" || type === "heading") {
        if (type === "heading") {
          const level = rawAttrs.level;
          if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6)
            return invalid("invalid_attribute", `${pointer}/attrs/level`);
          attrs.level = level;
          if (rawAttrs.titleLink === true) attrs.titleLink = true;
          else delete attrs.titleLink;
        }
        const content = convertInlineContent(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        return { type, attrs, content };
      }
      if (type === "codeBlock") {
        const text = Array.isArray(node.content)
          ? node.content.map((child) => (isRecord(child) && typeof child.text === "string" ? child.text : "")).join("")
          : "";
        const language = typeof attrs.language === "string" && attrs.language !== "" ? attrs.language : null;
        return {
          type,
          attrs: { nodeId: attrs.nodeId, language },
          content: text === "" ? [] : [{ type: "text", text }],
        };
      }
      if (type === "mermaidBlock" || type === "mathBlock") {
        return { type, attrs: { nodeId: attrs.nodeId, source: typeof attrs.source === "string" ? attrs.source : "" } };
      }
      if (type === "horizontalRule") return { type, attrs: { nodeId: attrs.nodeId } };
      if (type === "image") {
        const imageAttrs: Record<string, unknown> = {
          nodeId: attrs.nodeId,
          kind: typeof attrs.kind === "string" ? attrs.kind : "asset",
          sha256: typeof attrs.sha256 === "string" ? attrs.sha256 : "",
          alt: typeof attrs.alt === "string" ? attrs.alt : "",
          caption: typeof attrs.caption === "string" ? attrs.caption : null,
          width: typeof attrs.width === "number" ? attrs.width : null,
          alignment: typeof attrs.alignment === "string" ? attrs.alignment : null,
          ...(typeof attrs.link === "string" && attrs.link !== "" ? { link: attrs.link } : {}),
        };
        return { type, attrs: imageAttrs };
      }
      if (type === "table") {
        const columns = Array.isArray(rawAttrs.columns) ? cloneJson(rawAttrs.columns) : [];
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        return { type, attrs: { nodeId: attrs.nodeId, columns }, content };
      }
      if (type === "tableCell" || type === "tableHeader") {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        const cellAttrs: Record<string, unknown> = { nodeId: attrs.nodeId };
        if (typeof rawAttrs.rowSpan === "number" && rawAttrs.rowSpan > 1) cellAttrs.rowSpan = rawAttrs.rowSpan;
        if (typeof rawAttrs.colSpan === "number" && rawAttrs.colSpan > 1) cellAttrs.colSpan = rawAttrs.colSpan;
        return { type, attrs: cellAttrs, content };
      }
      if (type === "orderedList" || type === "taskItem") {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        if (type === "orderedList") {
          const start = typeof rawAttrs.start === "number" ? rawAttrs.start : 1;
          return { type, attrs: { nodeId: attrs.nodeId, start }, content };
        }
        const checked = typeof rawAttrs.checked === "boolean" ? rawAttrs.checked : false;
        return { type, attrs: { nodeId: attrs.nodeId, checked }, content };
      }
      if (type === "callout") {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        const kind = typeof rawAttrs.kind === "string" ? rawAttrs.kind : "note";
        const title = typeof rawAttrs.title === "string" && rawAttrs.title !== "" ? rawAttrs.title : null;
        return { type, attrs: { nodeId: attrs.nodeId, kind, title }, content };
      }
      if (type === "toggle") {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        const open = typeof rawAttrs.open === "boolean" ? rawAttrs.open : true;
        const title = typeof rawAttrs.title === "string" && rawAttrs.title !== "" ? rawAttrs.title : "Toggle";
        return { type, attrs: { nodeId: attrs.nodeId, open, title }, content };
      }
      if (type === "bulletList") {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        const index = rawAttrs.index;
        return {
          type,
          attrs: {
            nodeId: attrs.nodeId,
            ...(index === undefined || index === null ? {} : { index: cloneJson(index) }),
          },
          content,
        };
      }
      if (BLOCK_TYPES_WITH_CONTENT.has(type)) {
        const content = convertBlocks(`${pointer}/content`);
        if (isConversionFailure(content)) return content;
        return { type, attrs: { nodeId: attrs.nodeId }, content };
      }
      return { type, attrs };
    }
    if (type === "mathInline") {
      return {
        type,
        attrs: {
          nodeId: secureNodeId(rawAttrs.nodeId),
          source: typeof rawAttrs.source === "string" ? rawAttrs.source : "",
        },
      };
    }
    if (type === "internalRef") {
      return {
        type,
        attrs: {
          nodeId: secureNodeId(rawAttrs.nodeId),
          targetNodeId: typeof rawAttrs.targetNodeId === "string" ? rawAttrs.targetNodeId : "",
          label: typeof rawAttrs.label === "string" ? rawAttrs.label : "",
        },
      };
    }
    return invalid("invalid_node_type", pointer);
  };

  if (!isRecord(input) || input.type !== "doc") return invalid("invalid_envelope", "/doc");
  const rawContent = Array.isArray(input.content) ? input.content : [];
  const content: unknown[] = [];
  for (let index = 0; index < rawContent.length; index += 1) {
    const converted = convertNode(rawContent[index], `/doc/content/${index}`);
    if (isConversionFailure(converted)) return converted;
    content.push(converted);
  }
  const validated = validateDocState(
    {
      formatVersion: DOC_FORMAT_VERSION,
      kind: DOC_KIND,
      doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
    },
    options.tabId === undefined ? {} : { tabId: options.tabId },
  );
  if (!validated.ok) return { ok: false, error: validated.error };
  return { ok: true, value: validated.value };
}

type Located = {
  node: LooseNode;
  parent: LooseNode | null;
  index: number;
  path: number[];
};

const findLocated = (root: LooseNode, nodeId: string): Located | null => {
  const visit = (node: LooseNode, parent: LooseNode | null, index: number, path: number[]): Located | null => {
    if (nodeIdOf(node) === nodeId) return { node, parent, index, path };
    if (!Array.isArray(node.content)) return null;
    for (let childIndex = 0; childIndex < node.content.length; childIndex += 1) {
      const child = node.content[childIndex];
      if (!isRecord(child) || typeof child.type !== "string") continue;
      const found = visit(child as LooseNode, node, childIndex, [...path, childIndex]);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(root, null, -1, []);
};

const collectNodeIds = (node: unknown): string[] => {
  const found: string[] = [];
  if (!isRecord(node)) return found;
  const id = nodeIdOf(node);
  if (id !== undefined) found.push(id);
  if (Array.isArray(node.content)) {
    for (const child of node.content) found.push(...collectNodeIds(child));
  }
  return found;
};

const nodeContent = (node: LooseNode): unknown[] => (Array.isArray(node.content) ? node.content : []);

const attrsWithoutNodeId = (attrs: unknown): Record<string, unknown> => {
  if (!isRecord(attrs)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "nodeId") continue;
    out[key] = cloneJson(value);
  }
  return out;
};

const cellSpanSignature = (cell: unknown): string => {
  if (!isRecord(cell)) return "1x1";
  const attrs = isRecord(cell.attrs) ? cell.attrs : {};
  const rowSpan = typeof attrs.rowSpan === "number" ? attrs.rowSpan : 1;
  const colSpan = typeof attrs.colSpan === "number" ? attrs.colSpan : 1;
  return `${rowSpan}x${colSpan}`;
};

const tableSpansChanged = (current: LooseNode, target: LooseNode): boolean => {
  const targetRows = new Map<string, LooseNode>();
  for (const row of nodeContent(target)) {
    if (!isRecord(row)) continue;
    const id = nodeIdOf(row);
    if (id !== undefined) targetRows.set(id, row as LooseNode);
  }
  for (const row of nodeContent(current)) {
    if (!isRecord(row)) continue;
    const id = nodeIdOf(row);
    if (id === undefined) continue;
    const targetRow = targetRows.get(id);
    if (targetRow === undefined) continue;
    const currentCells = nodeContent(row as LooseNode);
    const targetCells = nodeContent(targetRow);
    if (currentCells.length !== targetCells.length) return true;
    for (let index = 0; index < currentCells.length; index += 1) {
      if (cellSpanSignature(currentCells[index]) !== cellSpanSignature(targetCells[index])) return true;
    }
  }
  return false;
};

type DiffError = { ok: false; reason: string; detail?: string };

class DiffFailure extends Error {
  readonly failure: DiffError;
  constructor(failure: DiffError) {
    super(failure.reason);
    this.failure = failure;
  }
}

export type DocDiffResult = { ok: true; operations: DocTabOperation[]; state: DocState } | DiffError;

const STRUCTURED_SPLIT_MERGE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "listItem",
  "bulletList",
  "orderedList",
]);

const isTextBlockType = (type: unknown): boolean => type === "paragraph" || type === "heading";

const normalizedChildrenOf = (node: LooseNode): unknown[] =>
  nodeContent(node).map((child) =>
    isRecord(child) && typeof child.type === "string" ? normalizeNodeForCompare(child as LooseNode) : child,
  );

const sameNormalizedContent = (
  left: LooseNode,
  leftContent: unknown[],
  right: LooseNode,
  rightContent: unknown[],
): boolean => {
  const leftNormalized = normalizeNodeForCompare({
    type: left.type,
    attrs: {},
    content: leftContent,
  });
  const rightNormalized = normalizeNodeForCompare({
    type: right.type,
    attrs: {},
    content: rightContent,
  });
  return canonicalJsonValue(leftNormalized.content) === canonicalJsonValue(rightNormalized.content);
};

const splitAtInlineUnit = (
  content: readonly unknown[],
  unitCount: number,
): { childIndex: number; offset?: number } | null => {
  let remaining = unitCount;
  for (let index = 0; index < content.length; index += 1) {
    const child = content[index];
    if (!isRecord(child)) return null;
    const isText = child.type === "text" && typeof child.text === "string";
    if (remaining === 0) return isText ? { childIndex: index, offset: 0 } : { childIndex: index };
    if (isText) {
      const graphemes = splitGraphemes(child.text as string);
      if (remaining < graphemes.length) {
        return { childIndex: index, offset: graphemes.slice(0, remaining).join("").length };
      }
      if (remaining === graphemes.length) return { childIndex: index, offset: (child.text as string).length };
      remaining -= graphemes.length;
      continue;
    }
    remaining -= 1;
    if (remaining === 0) return { childIndex: Math.min(index + 1, content.length) };
  }
  return remaining === 0 ? { childIndex: content.length } : null;
};

const splitPositionFor = (
  currentNode: LooseNode,
  leftTarget: LooseNode,
  rightTarget: LooseNode,
): { childIndex: number; offset?: number } | null => {
  const currentId = nodeIdOf(currentNode);
  if (currentId === undefined || nodeIdOf(leftTarget) !== currentId || nodeIdOf(rightTarget) === undefined) return null;
  if (currentNode.type !== leftTarget.type || leftTarget.type !== rightTarget.type) return null;
  if (typeof currentNode.type !== "string" || !STRUCTURED_SPLIT_MERGE_TYPES.has(currentNode.type)) return null;
  if (isTextBlockType(currentNode.type)) {
    const currentUnits = inlineUnits(nodeContent(currentNode));
    const leftUnits = inlineUnits(nodeContent(leftTarget));
    const rightUnits = inlineUnits(nodeContent(rightTarget));
    if (currentUnits.length !== leftUnits.length + rightUnits.length) return null;
    const expected = [...leftUnits, ...rightUnits];
    if (currentUnits.some((unit, index) => unit.key !== expected[index]?.key)) return null;
    return splitAtInlineUnit(nodeContent(currentNode), leftUnits.length);
  }
  const currentContent = normalizedChildrenOf(currentNode);
  const combined = [...normalizedChildrenOf(leftTarget), ...normalizedChildrenOf(rightTarget)];
  if (canonicalJsonValue(currentContent) !== canonicalJsonValue(combined)) return null;
  return { childIndex: nodeContent(leftTarget).length };
};

const mergeTargetMatches = (left: LooseNode, right: LooseNode, survivor: LooseNode): boolean => {
  if (left.type !== right.type || left.type !== survivor.type) return false;
  if (typeof left.type !== "string" || !STRUCTURED_SPLIT_MERGE_TYPES.has(left.type)) return false;
  const combinedContent = [...nodeContent(left), ...nodeContent(right)];
  if (isTextBlockType(left.type)) {
    return sameNormalizedContent(survivor, nodeContent(survivor), survivor, combinedContent);
  }
  return (
    canonicalJsonValue(normalizedChildrenOf(survivor)) ===
    canonicalJsonValue(
      combinedContent.map((child) =>
        isRecord(child) && typeof child.type === "string" ? normalizeNodeForCompare(child as LooseNode) : child,
      ),
    )
  );
};

const mergeOperationForPair = (
  left: LooseNode,
  right: LooseNode,
  targetChildren: readonly unknown[],
  targetIds: ReadonlySet<string>,
): { target: { nodeId: string }; direction: "next" | "previous" } | null => {
  const leftId = nodeIdOf(left);
  const rightId = nodeIdOf(right);
  if (leftId === undefined || rightId === undefined || leftId === rightId) return null;
  const leftSurvives = targetIds.has(leftId);
  const rightSurvives = targetIds.has(rightId);
  if (leftSurvives === rightSurvives) return null;
  const survivorId = leftSurvives ? leftId : rightId;
  const survivorTarget = targetChildren.find((child) => isRecord(child) && nodeIdOf(child) === survivorId);
  if (survivorTarget === undefined || !isRecord(survivorTarget)) return null;
  if (!mergeTargetMatches(left, right, survivorTarget as LooseNode)) return null;
  return leftSurvives
    ? { target: { nodeId: leftId }, direction: "next" }
    : { target: { nodeId: rightId }, direction: "previous" };
};

export function diffDocStates(
  previous: DocState,
  next: DocState,
  options: {
    tabId?: string;
    maxOperations?: number;
    work?: { inlineUnits: number; sequenceUnits?: number; alignmentCells?: number };
  } = {},
): DocDiffResult {
  const targetCheck = validateDocState(next);
  if (!targetCheck.ok) return { ok: false, reason: targetCheck.error.reason, detail: targetCheck.error.pointer };
  const target = targetCheck.value;
  const targetIds = new Set(collectNodeIds(target.doc));
  const work0 = cloneJson(previous);
  let work: DocState = work0;
  const operations: DocTabOperation[] = [];
  const movedInlineObjects = new Set<string>();
  const maxOperations = options.maxOperations ?? 20_000;
  const minted = new Set<string>();
  const mintPlaceholder = (): string => {
    for (;;) {
      const candidate = mintFallback(new Set([...targetIds, ...collectNodeIds(work.doc), ...minted]));
      if (!minted.has(candidate)) {
        minted.add(candidate);
        return candidate;
      }
    }
  };
  const apply = (op: DocTabOperation): void => {
    if (operations.length >= maxOperations) throw new DiffFailure({ ok: false, reason: "too_many_operations" });
    const result = applyDocOperations(work, [op], options.tabId === undefined ? {} : { tabId: options.tabId });
    if (!result.ok) {
      throw new DiffFailure({
        ok: false,
        reason: `operation_failed:${op.op}:${result.error.reason}`,
        detail: `${result.error.pointer}${result.error.nodeId === undefined ? "" : ` node=${result.error.nodeId}`}`,
      });
    }
    work = result.value.state;
    operations.push(op);
  };
  const locate = (nodeId: string): Located | null => findLocated(work.doc as LooseNode, nodeId);
  const trackInlineUnits = (content: readonly unknown[]): InlineUnit[] => {
    const units = inlineUnits(content);
    if (options.work !== undefined) options.work.inlineUnits += units.length;
    return units;
  };

  const placeholderContentFor = (parentType: string): LooseNode[] => {
    const paragraph = (): LooseNode => ({ type: "paragraph", attrs: { nodeId: mintPlaceholder() }, content: [] });
    if (LIST_SLOT_TYPES.has(parentType))
      return [{ type: "listItem", attrs: { nodeId: mintPlaceholder() }, content: [paragraph()] }];
    if (TASK_LIST_SLOT_TYPES.has(parentType))
      return [
        {
          type: "taskItem",
          attrs: { nodeId: mintPlaceholder(), checked: false },
          content: [paragraph()],
        },
      ];
    if (TABLE_SLOT_TYPES.has(parentType))
      return [
        {
          type: "tableRow",
          attrs: { nodeId: mintPlaceholder() },
          content: [{ type: "tableHeader", attrs: { nodeId: mintPlaceholder() }, content: [paragraph()] }],
        },
      ];
    if (TABLE_ROW_SLOT_TYPES.has(parentType))
      return [
        {
          type: "tableCell",
          attrs: { nodeId: mintPlaceholder() },
          content: [paragraph()],
        },
      ];
    if (CONTAINER_SLOT_TYPES.has(parentType)) return [paragraph()];
    return [paragraph()];
  };

  const placeholderForSlot = (parentType: string): LooseNode => {
    const [first] = placeholderContentFor(parentType);
    return first as LooseNode;
  };

  const stripExistingDescendants = (node: unknown, parentType: string): LooseNode | null => {
    if (!isRecord(node) || typeof node.type !== "string")
      throw new DiffFailure({ ok: false, reason: "invalid_target_child" });
    const record = node as LooseNode;
    const id = nodeIdOf(record);
    if (id !== undefined && locate(id) !== null) {
      if (TEXT_BLOCK_TYPES.has(parentType)) return null;
      return placeholderForSlot(parentType);
    }
    const copy: LooseNode = { ...cloneJson(record), type: record.type };
    if (Array.isArray(record.content)) {
      const children: unknown[] = [];
      for (const child of record.content) {
        if (!isRecord(child) || typeof child.type !== "string") {
          children.push(child);
          continue;
        }
        const stripped = stripExistingDescendants(child, record.type);
        if (stripped !== null) children.push(stripped);
      }
      copy.content = children;
    }
    return copy;
  };

  const deleteObsoleteContainerSafely = (nodeId: string): void => {
    const located = locate(nodeId);
    if (located === null) return;
    if (located.parent !== null) {
      const parent = located.parent;
      const parentId = nodeIdOf(parent);
      const parentIsDoc = parent === (work.doc as LooseNode);
      const parentNeeded = parentIsDoc || parentId === undefined || targetIds.has(parentId);
      if (parentNeeded && !parentIsDoc && nodeContent(parent).length === 1) {
        const placeholder = placeholderForSlot(parent.type);
        apply({
          op: "insert_nodes",
          parent: { nodeId: parentId as string },
          index: 0,
          nodes: [placeholder] as never,
        });
      }
    }
    apply({ op: "delete_node", node: { nodeId } });
  };

  const inlineObjectKey = (child: LooseNode): string => {
    const childId = nodeIdOf(child);
    if (childId !== undefined) return `id:${childId}:${child.type}`;
    return `anon:${canonicalJsonValue(child)}`;
  };

  const rawInlineContentEqual = (leftContent: readonly unknown[], rightContent: readonly unknown[]): boolean => {
    if (leftContent.length !== rightContent.length) return false;
    for (let index = 0; index < leftContent.length; index += 1) {
      const left = leftContent[index];
      const right = rightContent[index];
      if (!isRecord(left) || !isRecord(right)) {
        if (canonicalJsonValue(left) !== canonicalJsonValue(right)) return false;
        continue;
      }
      if (left.type !== right.type) return false;
      if (left.type === "text") {
        if (left.text !== right.text) return false;
        const leftMarks = Array.isArray(left.marks) ? (left.marks as DocMark[]) : undefined;
        const rightMarks = Array.isArray(right.marks) ? (right.marks as DocMark[]) : undefined;
        if (marksSignature(leftMarks) !== marksSignature(rightMarks)) return false;
        continue;
      }
      if (canonicalJsonValue(left) !== canonicalJsonValue(right)) return false;
    }
    return true;
  };

  type InlineRun = { readonly text: string; readonly marks: string } | { readonly object: string };

  const coalescedInlineRuns = (content: readonly unknown[]): InlineRun[] => {
    const runs: InlineRun[] = [];
    let pendingText: string | null = null;
    let pendingMarks = "";
    const flush = (): void => {
      if (pendingText === null) return;
      runs.push({ text: pendingText, marks: pendingMarks });
      pendingText = null;
    };
    for (const child of content) {
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        const marks = marksSignature(Array.isArray(child.marks) ? (child.marks as DocMark[]) : undefined);
        if (pendingText !== null && pendingMarks === marks) {
          pendingText += child.text;
        } else {
          flush();
          pendingText = child.text;
          pendingMarks = marks;
        }
        continue;
      }
      flush();
      runs.push({ object: canonicalJsonValue(child) });
    }
    flush();
    return runs;
  };

  const sameInlineContent = (leftContent: readonly unknown[], rightContent: readonly unknown[]): boolean => {
    if (rawInlineContentEqual(leftContent, rightContent)) return true;
    const leftRuns = coalescedInlineRuns(leftContent);
    const rightRuns = coalescedInlineRuns(rightContent);
    if (leftRuns.length !== rightRuns.length) return false;
    for (let index = 0; index < leftRuns.length; index += 1) {
      const left = leftRuns[index] as InlineRun;
      const right = rightRuns[index] as InlineRun;
      if ("object" in left || "object" in right) {
        if (!("object" in left) || !("object" in right) || left.object !== right.object) return false;
      } else if (left.marks !== right.marks || left.text !== right.text) {
        return false;
      }
    }
    return true;
  };
  const convertTargetTextBlock = (targetNode: LooseNode): void => {
    const targetId = nodeIdOf(targetNode);
    if (targetId === undefined) return;
    if (targetNode.type !== "paragraph" && targetNode.type !== "heading") return;
    const current = locate(targetId);
    if (current === null || current.node.type === targetNode.type) return;
    if (current.parent === null) return;
    const replacement = cloneJson(targetNode) as LooseNode;
    const currentContent = nodeContent(current.node);
    const preserveCurrentContent = currentContent.every(
      (child) => isRecord(child) && typeof child.type === "string" && INLINE_NODE_TYPES.has(child.type),
    );
    if (preserveCurrentContent) {
      replacement.content = cloneJson(currentContent);
    } else if (Array.isArray(replacement.content)) {
      const kept = replacement.content.filter((child) => {
        if (!isRecord(child) || child.type === "text") return true;
        const childId = nodeIdOf(child as LooseNode);
        if (childId === undefined) return true;
        const locatedChild = locate(childId);
        return locatedChild === null || locatedChild.parent === current.node;
      });
      const keptIds = new Set(
        kept
          .map((child) => (isRecord(child) ? nodeIdOf(child as LooseNode) : undefined))
          .filter((childId): childId is string => childId !== undefined),
      );
      const outgoing = currentContent.filter((child) => {
        if (!isRecord(child) || typeof child.type !== "string" || child.type === "text") return false;
        const childId = nodeIdOf(child as LooseNode);
        return childId !== undefined && targetIds.has(childId) && !keptIds.has(childId);
      });
      replacement.content = [...kept, ...outgoing.map((child) => cloneJson(child))];
    }
    apply({ op: "replace_node", node: { nodeId: targetId }, replacement: replacement as never });
  };

  const ALIGNMENT_OBJECT_SENTINEL = "\uFFFC";

  const inlineTextContent = (content: readonly unknown[]): string => {
    let text = "";
    for (const child of content) {
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        text += child.text;
      } else if (isRecord(child) && typeof child.type === "string" && nodeIdOf(child as LooseNode) === undefined) {
        text += ALIGNMENT_OBJECT_SENTINEL;
      }
    }
    return text;
  };

  type InlineGrapheme = { readonly value: string; readonly start: number; readonly end: number };
  type InlineTextMatch = { targetIndex: number; targetEnd: number; currentIndex: number; currentEnd: number };
  type InlineTextAlignment = {
    matches: InlineTextMatch[];
    score: number;
    sideScore: (targetBoundary: number, currentOffset: number) => number;
  };

  const splitGraphemesWithOffsets = (text: string): InlineGrapheme[] => {
    const units: InlineGrapheme[] = [];
    let offset = 0;
    for (const value of splitGraphemes(text)) {
      const start = offset;
      const end = start + value.length;
      units.push({ value, start, end });
      offset = end;
    }
    return units;
  };

  const graphemeIndexAtOffset = (units: readonly InlineGrapheme[], offset: number): number => {
    let index = 0;
    while (index < units.length && (units[index] as InlineGrapheme).end <= offset) index += 1;
    return index;
  };

  const MIN_SPLIT_RUN = 4;
  const MAX_SPLIT_EDITS = 8;
  const minimumRunForGap = (gapUnits: number): number =>
    gapUnits <= MIN_SPLIT_RUN ? Math.max(1, gapUnits - 1) : MIN_SPLIT_RUN;
  const isWhitespaceGrapheme = (value: string): boolean => value.trim().length === 0;
  const preferSkipTargetOnTie = (targetWhitespace: boolean, currentWhitespace: boolean): boolean =>
    !(currentWhitespace && !targetWhitespace);
  const isWhitespaceUnit = (unit: InlineUnit): boolean => unit.whitespace;
  const hasSharedUnitRun = (
    targetUnits: readonly InlineUnit[],
    workUnits: readonly InlineUnit[],
    runLength: number,
  ): boolean => {
    if (runLength <= 0) return true;
    if (targetUnits.length < runLength || workUnits.length < runLength) return false;
    const hashKey = (key: string): number => {
      let hash = 0x811c9dc5;
      for (let index = 0; index < key.length; index += 1) {
        hash ^= key.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
      }
      return hash >>> 0;
    };
    const targetHashes = targetUnits.map((unit) => hashKey(unit.key));
    const workHashes = workUnits.map((unit) => hashKey(unit.key));
    const base = 0x9e3779b1;
    let power = 1;
    for (let index = 1; index < runLength; index += 1) power = Math.imul(power, base) >>> 0;
    const hashWindow = (hashes: readonly number[], start: number): number => {
      let value = 0;
      for (let offset = 0; offset < runLength; offset += 1) {
        value = (Math.imul(value, base) + (hashes[start + offset] as number)) >>> 0;
      }
      return value;
    };
    const targetWindows = new Set<number>();
    let targetHash = hashWindow(targetHashes, 0);
    targetWindows.add(targetHash);
    for (let start = 1; start <= targetHashes.length - runLength; start += 1) {
      const outgoing = targetHashes[start - 1] as number;
      targetHash =
        (Math.imul((targetHash - Math.imul(outgoing, power)) >>> 0, base) +
          (targetHashes[start + runLength - 1] as number)) >>>
        0;
      targetWindows.add(targetHash);
    }
    let workHash = hashWindow(workHashes, 0);
    if (targetWindows.has(workHash)) return true;
    for (let start = 1; start <= workHashes.length - runLength; start += 1) {
      const outgoing = workHashes[start - 1] as number;
      workHash =
        (Math.imul((workHash - Math.imul(outgoing, power)) >>> 0, base) +
          (workHashes[start + runLength - 1] as number)) >>>
        0;
      if (targetWindows.has(workHash)) return true;
    }
    return false;
  };

  const boundedSparsePairs = (
    targetCount: number,
    currentCount: number,
    equal: (targetRow: number, currentRow: number) => boolean,
    charge: (amount: number) => void,
  ): { targetRow: number; currentRow: number }[] | null => {
    const maxEdits = Math.min(targetCount + currentCount, 64);
    const workLimit = 250_000;
    const offset = maxEdits + 1;
    const size = maxEdits * 2 + 3;
    const furthest = new Int32Array(size);
    const trace: Int32Array[] = [];
    let work = 0;
    for (let edits = 0; edits <= maxEdits; edits += 1) {
      trace.push(furthest.slice());
      for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
        work += 1;
        if (work > workLimit) {
          charge(work);
          return null;
        }
        let targetRow: number;
        if (
          diagonal === -edits ||
          (diagonal !== edits &&
            (furthest[diagonal - 1 + offset] as number) < (furthest[diagonal + 1 + offset] as number))
        ) {
          targetRow = furthest[diagonal + 1 + offset] as number;
        } else {
          targetRow = (furthest[diagonal - 1 + offset] as number) + 1;
        }
        let currentRow = targetRow - diagonal;
        while (targetRow < targetCount && currentRow < currentCount && equal(targetRow, currentRow)) {
          targetRow += 1;
          currentRow += 1;
          work += 1;
          if (work > workLimit) {
            charge(work);
            return null;
          }
        }
        furthest[diagonal + offset] = targetRow;
        if (targetRow >= targetCount && currentRow >= currentCount) {
          const pairs: { targetRow: number; currentRow: number }[] = [];
          let backTarget = targetCount;
          let backCurrent = currentCount;
          for (let back = edits; back >= 0; back -= 1) {
            const previous = trace[back] as Int32Array;
            const backDiagonal = backTarget - backCurrent;
            let previousDiagonal: number;
            if (
              backDiagonal === -back ||
              (backDiagonal !== back &&
                (previous[backDiagonal - 1 + offset] as number) < (previous[backDiagonal + 1 + offset] as number))
            ) {
              previousDiagonal = backDiagonal + 1;
            } else {
              previousDiagonal = backDiagonal - 1;
            }
            const previousTarget = previous[previousDiagonal + offset] as number;
            const previousCurrent = previousTarget - previousDiagonal;
            while (backTarget > previousTarget && backCurrent > previousCurrent) {
              pairs.push({ targetRow: backTarget - 1, currentRow: backCurrent - 1 });
              backTarget -= 1;
              backCurrent -= 1;
            }
            backTarget = previousTarget;
            backCurrent = previousCurrent;
          }
          pairs.reverse();
          charge(work);
          return pairs;
        }
      }
    }
    charge(work);
    return null;
  };

  const alignInlineText = (target: string, current: string): InlineTextAlignment => {
    const matches: InlineTextMatch[] = [];
    const targetUnits = splitGraphemesWithOffsets(target);
    const currentUnits = splitGraphemesWithOffsets(current);
    const rows = targetUnits.length;
    const cols = currentUnits.length;
    if (rows === 0 || cols === 0) {
      return { matches, score: 0, sideScore: () => 0 };
    }
    const charge = (cells: number): void => {
      if (options.work !== undefined) options.work.alignmentCells = (options.work.alignmentCells ?? 0) + cells;
    };
    const equal = (row: number, col: number): boolean =>
      (targetUnits[row] as InlineGrapheme).value === (currentUnits[col] as InlineGrapheme).value;
    if (rows * cols <= 4_000_000) {
      charge(rows * cols);
      const suffix = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
      for (let row = rows - 1; row >= 0; row -= 1) {
        for (let col = cols - 1; col >= 0; col -= 1) {
          suffix[row]![col] = equal(row, col)
            ? 1 + (suffix[row + 1]![col + 1] as number)
            : Math.max(suffix[row + 1]![col] as number, suffix[row]![col + 1] as number);
        }
      }
      let row = 0;
      let col = 0;
      while (row < rows && col < cols) {
        if (equal(row, col)) {
          const targetUnit = targetUnits[row] as InlineGrapheme;
          const currentUnit = currentUnits[col] as InlineGrapheme;
          matches.push({
            targetIndex: targetUnit.start,
            targetEnd: targetUnit.end,
            currentIndex: currentUnit.start,
            currentEnd: currentUnit.end,
          });
          row += 1;
          col += 1;
        } else {
          const skipTargetScore = suffix[row + 1]?.[col] as number;
          const skipCurrentScore = suffix[row]?.[col + 1] as number;
          if (skipTargetScore > skipCurrentScore) row += 1;
          else if (skipCurrentScore > skipTargetScore) col += 1;
          else if (
            preferSkipTargetOnTie(
              isWhitespaceGrapheme((targetUnits[row] as InlineGrapheme).value),
              isWhitespaceGrapheme((currentUnits[col] as InlineGrapheme).value),
            )
          )
            row += 1;
          else col += 1;
        }
      }
      const score = suffix[0]?.[0] as number;
      let prefix: Uint32Array[] | null = null;
      const ensurePrefix = (): Uint32Array[] => {
        if (prefix !== null) return prefix;
        charge(rows * cols);
        const table = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
        for (let prefixRow = 1; prefixRow <= rows; prefixRow += 1) {
          for (let prefixCol = 1; prefixCol <= cols; prefixCol += 1) {
            table[prefixRow]![prefixCol] = equal(prefixRow - 1, prefixCol - 1)
              ? 1 + (table[prefixRow - 1]![prefixCol - 1] as number)
              : Math.max(table[prefixRow - 1]![prefixCol] as number, table[prefixRow]![prefixCol - 1] as number);
          }
        }
        prefix = table;
        return table;
      };
      const sideCache = new Map<string, number>();
      return {
        matches,
        score,
        sideScore: (targetBoundary: number, currentOffset: number): number => {
          const targetIndex = graphemeIndexAtOffset(targetUnits, targetBoundary);
          const currentIndex = graphemeIndexAtOffset(currentUnits, currentOffset);
          const key = `${targetIndex}:${currentIndex}`;
          const cached = sideCache.get(key);
          if (cached !== undefined) return cached;
          const prefixTable = ensurePrefix();
          const value =
            ((prefixTable[targetIndex]?.[currentIndex] as number) ?? 0) +
            ((suffix[targetIndex]?.[currentIndex] as number) ?? 0);
          sideCache.set(key, value);
          return value;
        },
      };
    }
    let scanned = 0;
    let prefixCount = 0;
    const maxPrefix = Math.min(rows, cols);
    while (prefixCount < maxPrefix) {
      scanned += 1;
      if (!equal(prefixCount, prefixCount)) break;
      prefixCount += 1;
    }
    let suffixCount = 0;
    const maxSuffix = maxPrefix - prefixCount;
    while (suffixCount < maxSuffix) {
      scanned += 1;
      if (!equal(rows - 1 - suffixCount, cols - 1 - suffixCount)) break;
      suffixCount += 1;
    }
    charge(scanned);
    const pushUnit = (targetRow: number, currentCol: number): void => {
      const targetUnit = targetUnits[targetRow] as InlineGrapheme;
      const currentUnit = currentUnits[currentCol] as InlineGrapheme;
      matches.push({
        targetIndex: targetUnit.start,
        targetEnd: targetUnit.end,
        currentIndex: currentUnit.start,
        currentEnd: currentUnit.end,
      });
    };
    const middleRows = rows - prefixCount - suffixCount;
    const middleCols = cols - prefixCount - suffixCount;
    const middleCap = 1_000_000;
    const alignmentContext = 8;
    if (middleRows > 0 && middleCols > 0 && middleRows * middleCols <= middleCap) {
      const startTarget = Math.max(0, prefixCount - alignmentContext);
      const startCurrent = Math.max(0, prefixCount - alignmentContext);
      const endTarget = Math.min(rows, rows - suffixCount + alignmentContext);
      const endCurrent = Math.min(cols, cols - suffixCount + alignmentContext);
      const windowRows = endTarget - startTarget;
      const windowCols = endCurrent - startCurrent;
      charge(windowRows * windowCols);
      const suffix = Array.from({ length: windowRows + 1 }, () => new Uint32Array(windowCols + 1));
      for (let row = windowRows - 1; row >= 0; row -= 1) {
        for (let col = windowCols - 1; col >= 0; col -= 1) {
          suffix[row]![col] = equal(startTarget + row, startCurrent + col)
            ? 1 + (suffix[row + 1]![col + 1] as number)
            : Math.max(suffix[row + 1]![col] as number, suffix[row]![col + 1] as number);
        }
      }
      for (let index = 0; index < startTarget; index += 1) pushUnit(index, index);
      let row = 0;
      let col = 0;
      while (row < windowRows && col < windowCols) {
        if (equal(startTarget + row, startCurrent + col)) {
          pushUnit(startTarget + row, startCurrent + col);
          row += 1;
          col += 1;
        } else {
          const skipTargetScore = suffix[row + 1]?.[col] as number;
          const skipCurrentScore = suffix[row]?.[col + 1] as number;
          if (skipTargetScore > skipCurrentScore) row += 1;
          else if (skipCurrentScore > skipTargetScore) col += 1;
          else if (
            preferSkipTargetOnTie(
              isWhitespaceGrapheme((targetUnits[startTarget + row] as InlineGrapheme).value),
              isWhitespaceGrapheme((currentUnits[startCurrent + col] as InlineGrapheme).value),
            )
          )
            row += 1;
          else col += 1;
        }
      }
      const shift = cols - rows;
      for (let targetRow = endTarget; targetRow < rows; targetRow += 1) {
        const currentRow = targetRow + shift;
        if (currentRow >= 0 && currentRow < cols) pushUnit(targetRow, currentRow);
      }
    } else if (middleRows > 0 && middleCols > 0) {
      const sparse = boundedSparsePairs(rows, cols, equal, charge);
      if (sparse !== null) {
        for (const pair of sparse) pushUnit(pair.targetRow, pair.currentRow);
      } else {
        for (let index = 0; index < prefixCount; index += 1) pushUnit(index, index);
        for (let index = 0; index < suffixCount; index += 1) {
          pushUnit(rows - suffixCount + index, cols - suffixCount + index);
        }
      }
    } else {
      for (let index = 0; index < prefixCount; index += 1) pushUnit(index, index);
      for (let index = 0; index < suffixCount; index += 1) {
        pushUnit(rows - suffixCount + index, cols - suffixCount + index);
      }
    }
    const score = matches.length;
    const commonPrefix = (targetStart: number, currentStart: number, limit: number): number => {
      let count = 0;
      while (count < limit) {
        scanned += 1;
        if (!equal(targetStart + count, currentStart + count)) break;
        count += 1;
      }
      return count;
    };
    const commonSuffix = (targetEnd: number, currentEnd: number, limit: number): number => {
      let count = 0;
      while (count < limit) {
        scanned += 1;
        if (!equal(targetEnd - 1 - count, currentEnd - 1 - count)) break;
        count += 1;
      }
      return count;
    };
    const sideCache = new Map<string, number>();
    return {
      matches,
      score,
      sideScore: (targetBoundary: number, currentOffset: number): number => {
        const targetIndex = graphemeIndexAtOffset(targetUnits, targetBoundary);
        const currentIndex = graphemeIndexAtOffset(currentUnits, currentOffset);
        const key = `${targetIndex}:${currentIndex}`;
        const cached = sideCache.get(key);
        if (cached !== undefined) return cached;
        scanned = 0;
        const leftMax = Math.min(targetIndex, currentIndex);
        const leftPrefix = commonPrefix(0, 0, leftMax);
        const leftSuffix = commonSuffix(targetIndex, currentIndex, leftMax - leftPrefix);
        const rightMax = Math.min(rows - targetIndex, cols - currentIndex);
        const rightPrefix = commonPrefix(targetIndex, currentIndex, rightMax);
        const rightSuffix = commonSuffix(rows, cols, rightMax - rightPrefix);
        const value = leftPrefix + leftSuffix + rightPrefix + rightSuffix;
        charge(scanned);
        sideCache.set(key, value);
        return value;
      },
    };
  };
  const boundaryToCurrentOffset = (
    boundary: number,
    currentLength: number,
    matches: readonly InlineTextMatch[],
  ): number => {
    if (boundary <= 0) return 0;
    let previous: InlineTextMatch | null = null;
    for (const match of matches) {
      if (match.targetIndex >= boundary) {
        if (previous !== null && previous.targetEnd === boundary) {
          return match.targetIndex === boundary ? match.currentIndex : previous.currentEnd;
        }
        return match.currentIndex;
      }
      previous = match;
    }
    if (previous !== null && previous.targetEnd === boundary) return previous.currentEnd;
    return currentLength;
  };

  const boundaryToCurrentInterval = (
    boundary: number,
    currentLength: number,
    matches: readonly InlineTextMatch[],
  ): { start: number; end: number } => {
    let previous: InlineTextMatch | null = null;
    let next: InlineTextMatch | null = null;
    for (const match of matches) {
      if (match.targetIndex < boundary) {
        previous = match;
      } else {
        next = match;
        break;
      }
    }
    const start = previous === null ? 0 : previous.currentEnd;
    const end = next === null ? currentLength : next.currentIndex;
    return start <= end ? { start, end } : { start: end, end: start };
  };
  type TextInsertionPoint = { childIndex: number; splitProjectionOffset?: number };

  const textOffsetInsertion = (content: readonly unknown[], textOffset: number): TextInsertionPoint => {
    if (textOffset <= 0) return { childIndex: 0 };
    let remaining = textOffset;
    let projectionOffset = 0;
    for (let index = 0; index < content.length; index += 1) {
      const child = content[index];
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        const length = child.text.length;
        if (remaining <= length) {
          if (remaining === 0) return { childIndex: index };
          if (remaining === length) return { childIndex: index + 1 };
          return { childIndex: index + 1, splitProjectionOffset: projectionOffset + remaining };
        }
        remaining -= length;
        projectionOffset += length;
        continue;
      }
      if (isRecord(child) && typeof child.type === "string" && nodeIdOf(child as LooseNode) === undefined) {
        if (remaining <= 1) {
          if (remaining === 1) return { childIndex: index + 1 };
          return { childIndex: index };
        }
        remaining -= 1;
      }
      projectionOffset += 1;
    }
    return { childIndex: content.length };
  };

  const inlineAlignmentOffsetBefore = (content: readonly unknown[], index: number): number => {
    let offset = 0;
    for (let childIndex = 0; childIndex < index; childIndex += 1) {
      const child = content[childIndex];
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        offset += child.text.length;
      } else if (isRecord(child) && typeof child.type === "string" && nodeIdOf(child as LooseNode) === undefined) {
        offset += 1;
      }
    }
    return offset;
  };

  const inlineSequenceKeys = (content: readonly unknown[]): { keys: string[]; objectUnitIndexes: number[] } => {
    const keys: string[] = [];
    const objectUnitIndexes: number[] = [];
    for (const child of content) {
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        for (const grapheme of splitGraphemes(child.text)) keys.push(`t:${grapheme}`);
        continue;
      }
      if (isRecord(child) && typeof child.type === "string") {
        const childId = nodeIdOf(child as LooseNode);
        if (childId !== undefined) {
          objectUnitIndexes.push(keys.length);
          keys.push(`id:${childId}`);
        } else {
          keys.push(`anon:${canonicalJsonValue(child)}`);
        }
        continue;
      }
      keys.push(`raw:${canonicalJsonValue(child)}`);
    }
    if (options.work !== undefined) {
      options.work.sequenceUnits = (options.work.sequenceUnits ?? 0) + keys.length;
    }
    return { keys, objectUnitIndexes };
  };

  const reconcileTargetInlineObjects = (targetNode: LooseNode): void => {
    const targetId = nodeIdOf(targetNode);
    if (targetId === undefined) return;
    const targetInline = nodeContent(targetNode);
    const hasTargetObjects = targetInline.some(
      (child) =>
        isRecord(child) &&
        typeof child.type === "string" &&
        child.type !== "text" &&
        nodeIdOf(child as LooseNode) !== undefined,
    );
    if (!hasTargetObjects) return;
    const initialParagraph = locate(targetId);
    if (initialParagraph === null || initialParagraph.node.type !== targetNode.type) return;
    if (sameInlineContent(nodeContent(initialParagraph.node), targetInline)) return;
    const targetObjectIds: string[] = [];
    const targetBoundaries: number[] = [];
    let targetText = "";
    for (const child of targetInline) {
      if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
        targetText += child.text;
        continue;
      }
      if (!isRecord(child) || child.type === "text") continue;
      const childId = nodeIdOf(child as LooseNode);
      if (childId === undefined) {
        targetText += ALIGNMENT_OBJECT_SENTINEL;
        continue;
      }
      targetObjectIds.push(childId);
      targetBoundaries.push(targetText.length);
    }
    if (targetObjectIds.length === 0) return;
    const workSequence = inlineSequenceKeys(nodeContent(initialParagraph.node));
    const targetSequence = inlineSequenceKeys(targetInline);
    const maxSequencePrefix = Math.min(workSequence.keys.length, targetSequence.keys.length);
    let sequencePrefix = 0;
    while (
      sequencePrefix < maxSequencePrefix &&
      workSequence.keys[sequencePrefix] === targetSequence.keys[sequencePrefix]
    )
      sequencePrefix += 1;
    let sequenceSuffix = 0;
    const maxSequenceSuffix = maxSequencePrefix - sequencePrefix;
    while (
      sequenceSuffix < maxSequenceSuffix &&
      workSequence.keys[workSequence.keys.length - 1 - sequenceSuffix] ===
        targetSequence.keys[targetSequence.keys.length - 1 - sequenceSuffix]
    )
      sequenceSuffix += 1;
    const targetSuffixStart = targetSequence.keys.length - sequenceSuffix;
    const stationaryOrdinals = new Set<number>();
    for (let ordinal = 0; ordinal < targetObjectIds.length; ordinal += 1) {
      const unitIndex = targetSequence.objectUnitIndexes[ordinal];
      if (unitIndex !== undefined && (unitIndex < sequencePrefix || unitIndex >= targetSuffixStart)) {
        stationaryOrdinals.add(ordinal);
      }
    }
    if (stationaryOrdinals.size === targetObjectIds.length) return;
    const initialText = inlineTextContent(nodeContent(initialParagraph.node));
    const alignment = alignInlineText(targetText, initialText);
    const matches = alignment.matches;
    for (let ordinal = 0; ordinal < targetObjectIds.length; ordinal += 1) {
      if (stationaryOrdinals.has(ordinal)) continue;
      const childId = targetObjectIds[ordinal] as string;
      const locatedChild = locate(childId);
      if (locatedChild === null) continue;
      let currentParagraph = locate(targetId);
      if (currentParagraph === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
      const contentNow = nodeContent(currentParagraph.node);
      const targetBoundary = targetBoundaries[ordinal] as number;
      let ordered = true;
      for (let previous = ordinal - 1; previous >= 0; previous -= 1) {
        const previousLocated = locate(targetObjectIds[previous] as string);
        if (previousLocated !== null && previousLocated.parent === currentParagraph.node) {
          ordered = previousLocated.index < locatedChild.index;
          break;
        }
      }
      if (locatedChild.parent === currentParagraph.node && ordered) {
        const interval = boundaryToCurrentInterval(targetBoundary, initialText.length, matches);
        const currentOffset = inlineAlignmentOffsetBefore(contentNow, locatedChild.index);
        if (currentOffset >= interval.start && currentOffset <= interval.end) continue;
        if (alignment.sideScore(targetBoundary, currentOffset) >= alignment.score) continue;
      }
      const desiredOffset = boundaryToCurrentOffset(targetBoundary, initialText.length, matches);
      let placement = textOffsetInsertion(contentNow, desiredOffset);
      if (placement.splitProjectionOffset !== undefined) {
        apply({
          op: "replace_range",
          target: { nodeId: targetId },
          start: placement.splitProjectionOffset,
          end: placement.splitProjectionOffset,
          content: [],
        });
        currentParagraph = locate(targetId);
        if (currentParagraph === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
        placement = textOffsetInsertion(nodeContent(currentParagraph.node), desiredOffset);
      }
      let desiredIndex = placement.childIndex;
      for (let previous = ordinal - 1; previous >= 0; previous -= 1) {
        const previousLocated = locate(targetObjectIds[previous] as string);
        if (previousLocated === null || previousLocated.parent !== currentParagraph.node) continue;
        if (desiredIndex <= previousLocated.index) desiredIndex = previousLocated.index + 1;
        break;
      }
      const childNow = locate(childId);
      if (childNow === null) continue;
      if (childNow.parent !== currentParagraph.node) {
        apply({
          op: "move_node",
          node: { nodeId: childId },
          destination: { parent: { nodeId: targetId }, index: desiredIndex },
        });
        movedInlineObjects.add(childId);
      } else if (childNow.index !== desiredIndex) {
        apply({
          op: "move_node",
          node: { nodeId: childId },
          destination: { parent: { nodeId: targetId }, index: desiredIndex },
        });
        movedInlineObjects.add(childId);
      }
    }
  };
  const syncInline = (targetNode: LooseNode): void => {
    const targetId = nodeIdOf(targetNode) as string;
    let current = locate(targetId);
    if (current === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
    const targetInline = nodeContent(targetNode);
    if (sameInlineContent(nodeContent(current.node), targetInline)) return;
    for (const targetChild of targetInline) {
      if (!isRecord(targetChild) || targetChild.type === "text") continue;
      const child = targetChild as LooseNode;
      const childId = nodeIdOf(child);
      if (childId === undefined) continue;
      const locatedChild = locate(childId);
      if (locatedChild === null) continue;
      if (locatedChild.node.type !== child.type) {
        apply({ op: "replace_node", node: { nodeId: childId }, replacement: cloneJson(child) as never });
        continue;
      }
      if (
        canonicalJsonValue(attrsWithoutNodeId(locatedChild.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(child.attrs))
      ) {
        apply({ op: "set_attrs", node: { nodeId: childId }, attrs: attrsWithoutNodeId(child.attrs) });
      }
    }
    reconcileTargetInlineObjects(targetNode);
    current = locate(targetId);
    if (current === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
    const workInline = nodeContent(current.node);
    const workObjects = workInline
      .map((child) =>
        isRecord(child) && typeof child.type === "string" && child.type !== "text"
          ? { child: child as LooseNode, id: nodeIdOf(child) }
          : null,
      )
      .filter((entry): entry is { child: LooseNode; id: string | undefined } => entry !== null);
    const targetObjects = targetInline
      .map((child) =>
        isRecord(child) && typeof child.type === "string" && child.type !== "text" ? (child as LooseNode) : null,
      )
      .filter((entry): entry is LooseNode => entry !== null);
    const matches =
      workObjects.length === 0 && targetObjects.length === 0
        ? []
        : matchInlineObjectSequences(
            workInline,
            targetInline,
            workObjects.map((entry) => inlineObjectKey(entry.child)),
            targetObjects.map(inlineObjectKey),
            options.work === undefined
              ? undefined
              : (count) => {
                  (options.work as { inlineUnits: number }).inlineUnits += count;
                },
          );
    const matchedWork = new Set(matches.map((pair) => pair.left));
    const matchedTarget = new Set(matches.map((pair) => pair.right));

    for (let index = 0; index < workObjects.length; index += 1) {
      const entry = workObjects[index] as { child: LooseNode; id: string | undefined };
      if (matchedWork.has(index) || entry.id === undefined || targetIds.has(entry.id)) continue;
      apply({ op: "delete_node", node: { nodeId: entry.id } });
    }
    const remainingObjects = workObjects
      .map((entry, index) => ({ id: entry.id, matched: matchedWork.has(index) }))
      .filter((entry) => !(entry.id !== undefined && !entry.matched));
    for (;;) {
      const unmatched = remainingObjects.findIndex((entry) => !entry.matched);
      if (unmatched < 0) break;
      const paragraph = locate(targetId);
      if (paragraph === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
      const objectChildIndexes: number[] = [];
      for (let childIndex = 0; childIndex < nodeContent(paragraph.node).length; childIndex += 1) {
        const child = nodeContent(paragraph.node)[childIndex];
        if (isRecord(child) && typeof child.type === "string" && child.type !== "text") {
          objectChildIndexes.push(childIndex);
        }
      }
      const childIndex = objectChildIndexes[unmatched];
      if (childIndex === undefined) throw new DiffFailure({ ok: false, reason: "diff_incomplete" });
      apply({ op: "delete_node", node: { path: [...paragraph.path, childIndex] } });
      remainingObjects.splice(unmatched, 1);
    }
    if (remainingObjects.length !== matches.length || remainingObjects.some((entry) => !entry.matched)) {
      throw new DiffFailure({ ok: false, reason: "diff_incomplete" });
    }

    const targetRegions: unknown[][] = [[]];
    let targetObjectOrdinal = 0;
    for (const child of targetInline) {
      if (!isRecord(child)) continue;
      if (child.type === "text") {
        (targetRegions[targetRegions.length - 1] as unknown[]).push(child);
        continue;
      }
      if (matchedTarget.has(targetObjectOrdinal)) {
        targetRegions.push([]);
      } else {
        (targetRegions[targetRegions.length - 1] as unknown[]).push(child);
      }
      targetObjectOrdinal += 1;
    }
    if (targetRegions.length !== matches.length + 1) {
      throw new DiffFailure({ ok: false, reason: "diff_incomplete" });
    }
    const boundaryMoved = (boundaryIndex: number): boolean => {
      const match = matches[boundaryIndex];
      const object = match === undefined ? undefined : targetObjects[match.right];
      const objectId = object === undefined ? undefined : nodeIdOf(object);
      return objectId !== undefined && movedInlineObjects.has(objectId);
    };

    for (let regionIndex = matches.length; regionIndex >= 0; regionIndex -= 1) {
      const located = locate(targetId);
      if (located === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
      const contentNow = nodeContent(located.node);
      const objectOffsets: { start: number; end: number }[] = [];
      let totalOffset = 0;
      for (const child of contentNow) {
        const isText = isRecord(child) && child.type === "text" && typeof child.text === "string";
        const length = isText ? (child.text as string).length : 1;
        if (!isText) objectOffsets.push({ start: totalOffset, end: totalOffset + length });
        totalOffset += length;
      }
      const startOffset = regionIndex === 0 ? 0 : (objectOffsets[regionIndex - 1]?.end ?? totalOffset);
      const endOffset =
        regionIndex === matches.length ? totalOffset : (objectOffsets[regionIndex]?.start ?? totalOffset);
      const workRegionContent: unknown[] = [];
      let cursor = 0;
      for (const child of contentNow) {
        const isText = isRecord(child) && child.type === "text" && typeof child.text === "string";
        const length = isText ? (child.text as string).length : 1;
        const childStart = cursor;
        const childEnd = cursor + length;
        if (isText && childStart >= startOffset && childEnd <= endOffset && length > 0) {
          workRegionContent.push(child);
        }
        cursor = childEnd;
      }
      const targetRegionContent = targetRegions[regionIndex] as unknown[];
      const workUnits = trackInlineUnits(workRegionContent);
      const targetUnits = trackInlineUnits(targetRegionContent);
      const maxPrefix = Math.min(workUnits.length, targetUnits.length);
      let prefix = 0;
      while (prefix < maxPrefix && workUnits[prefix]?.key === targetUnits[prefix]?.key) prefix += 1;
      let suffix = 0;
      const maxSuffix = Math.min(workUnits.length, targetUnits.length) - prefix;
      while (
        suffix < maxSuffix &&
        workUnits[workUnits.length - 1 - suffix]?.key === targetUnits[targetUnits.length - 1 - suffix]?.key
      )
        suffix += 1;
      const workStart = workUnits[prefix]?.start ?? projectionLength(workRegionContent);
      const workEnd = workUnits[workUnits.length - suffix]?.start ?? projectionLength(workRegionContent);
      const targetStart = targetUnits[prefix]?.start ?? projectionLength(targetRegionContent);
      const targetEnd = targetUnits[targetUnits.length - suffix]?.start ?? projectionLength(targetRegionContent);
      if (workStart === workEnd && targetStart === targetEnd) continue;
      const middleWorkUnits = workUnits.slice(prefix, workUnits.length - suffix);
      const middleTargetUnits = targetUnits.slice(prefix, targetUnits.length - suffix);
      const relaxStart = regionIndex > 0 && prefix === 0 && boundaryMoved(regionIndex - 1);
      const relaxEnd = regionIndex < matches.length && suffix === 0 && boundaryMoved(regionIndex);
      const adjacentToMovedObject = relaxStart || relaxEnd;
      let appliedMiddle = false;
      if (middleWorkUnits.length > 0 && middleTargetUnits.length > 0) {
        const middleRows = middleTargetUnits.length;
        const middleCols = middleWorkUnits.length;
        const minMiddle = Math.min(middleRows, middleCols);
        const minimumRunGate = adjacentToMovedObject ? minimumRunForGap(minMiddle) : MIN_SPLIT_RUN;
        const requiredSharedRun = Math.min(32, Math.max(minimumRunGate, Math.ceil(minMiddle / 64)));
        if (hasSharedUnitRun(middleTargetUnits, middleWorkUnits, requiredSharedRun)) {
          const chargeRegionAlignment = (amount: number): void => {
            if (options.work !== undefined) {
              options.work.alignmentCells = (options.work.alignmentCells ?? 0) + amount;
            }
          };
          let middlePairs: { targetRow: number; currentRow: number }[] | null = null;
          if (middleRows * middleCols <= 1_000_000) {
            chargeRegionAlignment(middleRows * middleCols);
            const middleSuffix = Array.from({ length: middleRows + 1 }, () => new Uint32Array(middleCols + 1));
            for (let row = middleRows - 1; row >= 0; row -= 1) {
              for (let col = middleCols - 1; col >= 0; col -= 1) {
                middleSuffix[row]![col] =
                  middleTargetUnits[row]?.key === middleWorkUnits[col]?.key
                    ? 1 + (middleSuffix[row + 1]![col + 1] as number)
                    : Math.max(middleSuffix[row + 1]![col] as number, middleSuffix[row]![col + 1] as number);
              }
            }
            const pairs: { targetRow: number; currentRow: number }[] = [];
            let row = 0;
            let col = 0;
            while (row < middleRows && col < middleCols) {
              if (middleTargetUnits[row]?.key === middleWorkUnits[col]?.key) {
                pairs.push({ targetRow: row, currentRow: col });
                row += 1;
                col += 1;
              } else {
                const skipTargetScore = middleSuffix[row + 1]?.[col] as number;
                const skipCurrentScore = middleSuffix[row]?.[col + 1] as number;
                if (skipTargetScore > skipCurrentScore) row += 1;
                else if (skipCurrentScore > skipTargetScore) col += 1;
                else {
                  const targetUnit = middleTargetUnits[row] as InlineUnit;
                  const workUnit = middleWorkUnits[col] as InlineUnit;
                  if (preferSkipTargetOnTie(isWhitespaceUnit(targetUnit), isWhitespaceUnit(workUnit))) row += 1;
                  else col += 1;
                }
              }
            }
            middlePairs = pairs;
          } else {
            middlePairs = boundedSparsePairs(
              middleRows,
              middleCols,
              (targetRow, currentRow) => middleTargetUnits[targetRow]?.key === middleWorkUnits[currentRow]?.key,
              chargeRegionAlignment,
            );
          }
          if (middlePairs !== null && middlePairs.length > 0) {
            const pairRuns: { start: number; end: number }[] = [];
            for (let runStart = 0; runStart < middlePairs.length;) {
              let runEnd = runStart + 1;
              while (runEnd < middlePairs.length) {
                const previous = middlePairs[runEnd - 1] as { targetRow: number; currentRow: number };
                const current = middlePairs[runEnd] as { targetRow: number; currentRow: number };
                if (current.targetRow !== previous.targetRow + 1 || current.currentRow !== previous.currentRow + 1)
                  break;
                runEnd += 1;
              }
              pairRuns.push({ start: runStart, end: runEnd });
              runStart = runEnd;
            }
            const strongRuns = pairRuns.filter(({ start, end }) => end - start >= MIN_SPLIT_RUN);
            const first = strongRuns[0];
            const last = strongRuns.at(-1);
            const left = first && middlePairs[first.start];
            const right = last && middlePairs[last.end - 1];
            const startMinimum = left ? minimumRunForGap(Math.min(left.targetRow, left.currentRow)) : minimumRunGate;
            const endMinimum = right
              ? minimumRunForGap(Math.min(middleRows - right.targetRow - 1, middleCols - right.currentRow - 1))
              : minimumRunGate;
            const meaningfulPairs: { targetRow: number; currentRow: number }[] = [];
            for (const { start, end } of pairRuns) {
              const length = end - start;
              if (
                length >= MIN_SPLIT_RUN ||
                (relaxStart && (!first || end <= first.start) && length >= startMinimum) ||
                (relaxEnd && (!last || start >= last.end) && length >= endMinimum)
              ) {
                for (let index = start; index < end; index += 1) {
                  meaningfulPairs.push(middlePairs[index] as { targetRow: number; currentRow: number });
                }
              }
            }
            const sparseEnough =
              meaningfulPairs.length > 0 && meaningfulPairs.length * 2 >= Math.max(middleRows, middleCols);
            if (sparseEnough) {
              const workMiddleStart = workUnits[prefix]?.start ?? projectionLength(workRegionContent);
              const workMiddleEnd = workUnits[workUnits.length - suffix]?.start ?? projectionLength(workRegionContent);
              const targetMiddleStart = targetUnits[prefix]?.start ?? projectionLength(targetRegionContent);
              const targetMiddleEnd =
                targetUnits[targetUnits.length - suffix]?.start ?? projectionLength(targetRegionContent);
              const edits: { workStart: number; workEnd: number; targetStart: number; targetEnd: number }[] = [];
              let currentWork = workMiddleStart;
              let currentTarget = targetMiddleStart;
              for (const pair of meaningfulPairs) {
                const targetUnit = middleTargetUnits[pair.targetRow] as InlineUnit;
                const workUnit = middleWorkUnits[pair.currentRow] as InlineUnit;
                edits.push({
                  workStart: currentWork,
                  workEnd: workUnit.start,
                  targetStart: currentTarget,
                  targetEnd: targetUnit.start,
                });
                currentWork = workUnit.end;
                currentTarget = targetUnit.end;
              }
              edits.push({
                workStart: currentWork,
                workEnd: workMiddleEnd,
                targetStart: currentTarget,
                targetEnd: targetMiddleEnd,
              });
              const effectiveEdits = edits.filter(
                (edit) => !(edit.workStart === edit.workEnd && edit.targetStart === edit.targetEnd),
              );
              if (effectiveEdits.length > 0 && effectiveEdits.length <= MAX_SPLIT_EDITS) {
                for (let editIndex = effectiveEdits.length - 1; editIndex >= 0; editIndex -= 1) {
                  const edit = effectiveEdits[editIndex] as {
                    workStart: number;
                    workEnd: number;
                    targetStart: number;
                    targetEnd: number;
                  };
                  const content = sliceInlineProjection(targetRegionContent, edit.targetStart, edit.targetEnd);
                  if (edit.workStart === edit.workEnd && content.length === 0) continue;
                  const replacement = normalizeInlineReplacement(content);
                  apply({
                    op: "replace_range",
                    target: { nodeId: targetId },
                    start: startOffset + edit.workStart,
                    end: startOffset + edit.workEnd,
                    content: replacement,
                  });
                }
                appliedMiddle = true;
              }
            }
          }
        }
      }
      if (appliedMiddle) continue;
      const content = sliceInlineProjection(targetRegionContent, targetStart, targetEnd);
      if (workStart === workEnd && content.length === 0) continue;
      const replacement = normalizeInlineReplacement(content);
      apply({
        op: "replace_range",
        target: { nodeId: targetId },
        start: startOffset + workStart,
        end: startOffset + workEnd,
        content: replacement,
      });
    }
  };

  const syncNode = (targetNode: LooseNode): void => {
    const targetId = nodeIdOf(targetNode);
    if (targetId === undefined) throw new DiffFailure({ ok: false, reason: "target_node_id_missing" });
    const current = locate(targetId);
    if (current === null) throw new DiffFailure({ ok: false, reason: "node_missing", detail: targetId });
    if (current.node.type !== targetNode.type) {
      if (current.parent === null)
        throw new DiffFailure({ ok: false, reason: "cannot_replace_root", detail: targetId });
      if (targetNode.type === "paragraph" || targetNode.type === "heading") {
        convertTargetTextBlock(targetNode);
        reconcileTargetInlineObjects(targetNode);
        syncInline(targetNode);
        return;
      }
      apply({
        op: "replace_node",
        node: { nodeId: targetId },
        replacement: cloneJson(targetNode) as never,
      });
      return;
    }
    const type = targetNode.type;
    if (type === "paragraph" || type === "heading") {
      if (
        canonicalJsonValue(attrsWithoutNodeId(current.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(targetNode.attrs))
      ) {
        apply({
          op: "set_attrs",
          node: { nodeId: targetId },
          attrs: attrsWithoutNodeId(targetNode.attrs),
        });
      }
      syncInline(targetNode);
      return;
    }
    if (type === "codeBlock") {
      const currentText = codeText(current.node);
      const targetText = codeText(targetNode);
      const currentLanguage = current.node.attrs?.language ?? null;
      const targetLanguage = targetNode.attrs?.language ?? null;
      if (currentText !== targetText || currentLanguage !== targetLanguage) {
        apply({ op: "replace_node", node: { nodeId: targetId }, replacement: cloneJson(targetNode) as never });
      }
      return;
    }
    if (type === "table") {
      if (
        canonicalJsonValue(attrsWithoutNodeId(current.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(targetNode.attrs))
      ) {
        apply({ op: "replace_node", node: { nodeId: targetId }, replacement: cloneJson(targetNode) as never });
        return;
      }
      if (tableSpansChanged(current.node, targetNode)) {
        apply({ op: "replace_node", node: { nodeId: targetId }, replacement: cloneJson(targetNode) as never });
        return;
      }
      syncContainer({ nodeId: targetId }, nodeContent(targetNode));
      return;
    }
    if (
      type === "blockquote" ||
      type === "callout" ||
      type === "toggle" ||
      type === "bulletList" ||
      type === "orderedList" ||
      type === "listItem" ||
      type === "taskList" ||
      type === "taskItem" ||
      type === "tableRow" ||
      type === "tableCell" ||
      type === "tableHeader"
    ) {
      if (
        canonicalJsonValue(attrsWithoutNodeId(current.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(targetNode.attrs))
      ) {
        apply({ op: "set_attrs", node: { nodeId: targetId }, attrs: attrsWithoutNodeId(targetNode.attrs) });
      }
      syncContainer({ nodeId: targetId }, nodeContent(targetNode));
      return;
    }
    if (type === "mermaidBlock" || type === "mathBlock" || type === "image") {
      if (
        canonicalJsonValue(attrsWithoutNodeId(current.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(targetNode.attrs))
      ) {
        apply({ op: "set_attrs", node: { nodeId: targetId }, attrs: attrsWithoutNodeId(targetNode.attrs) });
      }
      return;
    }
    if (type === "mathInline" || type === "internalRef") {
      if (
        canonicalJsonValue(attrsWithoutNodeId(current.node.attrs)) !==
        canonicalJsonValue(attrsWithoutNodeId(targetNode.attrs))
      ) {
        apply({ op: "set_attrs", node: { nodeId: targetId }, attrs: attrsWithoutNodeId(targetNode.attrs) });
      }
      return;
    }
    if (
      type === "horizontalRule" ||
      type === "date" ||
      type === "mention" ||
      type === "localSelect" ||
      type === "hardBreak" ||
      type === "text"
    ) {
      return;
    }
    throw new DiffFailure({ ok: false, reason: "unsupported_node_type", detail: type });
  };

  const syncContainer = (parentRef: "doc" | { nodeId: string }, targetChildren: unknown[]): void => {
    const parentIdOf = parentRef === "doc" ? "doc" : parentRef.nodeId;
    const currentContainer = (): LooseNode => {
      if (parentRef === "doc") return work.doc as LooseNode;
      const found = locate(parentRef.nodeId);
      if (found === null) throw new DiffFailure({ ok: false, reason: "container_missing", detail: parentRef.nodeId });
      return found.node;
    };
    const targetDirectIds = targetChildren.map((child) => {
      const id = nodeIdOf(child);
      if (id === undefined) throw new DiffFailure({ ok: false, reason: "target_child_id_missing" });
      return id;
    });
    const targetDirectSet = new Set(targetDirectIds);
    let guard = 0;
    for (;;) {
      if (guard++ > 20_000) throw new DiffFailure({ ok: false, reason: "alignment_did_not_converge" });
      const children = nodeContent(currentContainer());
      let fixed = false;
      for (let pairIndex = 0; pairIndex + 1 < children.length; pairIndex += 1) {
        const left = children[pairIndex];
        const right = children[pairIndex + 1];
        if (!isRecord(left) || !isRecord(right)) continue;
        const mergePlan = mergeOperationForPair(left as LooseNode, right as LooseNode, targetChildren, targetDirectSet);
        if (mergePlan === null) continue;
        apply({
          op: "merge_nodes",
          target: mergePlan.target,
          direction: mergePlan.direction,
        });
        fixed = true;
        break;
      }
      if (fixed) continue;
      for (let index = 0; index < targetChildren.length; index += 1) {
        const child = targetChildren[index] as LooseNode;
        const targetId = targetDirectIds[index] as string;
        const currentChild = children[index];
        if (isRecord(currentChild) && nodeIdOf(currentChild) === targetId) continue;
        const located = locate(targetId);
        if (located !== null) {
          const locatedParent = located.parent;
          const locatedParentId =
            locatedParent === null ? null : locatedParent === (work.doc as LooseNode) ? "doc" : nodeIdOf(locatedParent);
          const sourceParentIsObsolete =
            locatedParentId !== null &&
            locatedParentId !== undefined &&
            locatedParentId !== "doc" &&
            locatedParentId !== parentIdOf &&
            !targetIds.has(locatedParentId);
          if (sourceParentIsObsolete) {
            let obsoleteId = locatedParentId as string;
            for (;;) {
              const obsolete = locate(obsoleteId);
              const parent = obsolete?.parent ?? null;
              if (parent === null || parent === (work.doc as LooseNode)) break;
              const parentId = nodeIdOf(parent);
              if (parentId === undefined || parentId === parentIdOf || targetIds.has(parentId)) break;
              obsoleteId = parentId;
            }
            deleteObsoleteContainerSafely(obsoleteId);
          } else {
            let destinationIndex = index;
            if (locatedParentId === parentIdOf && located.index < index) destinationIndex = index + 1;
            apply({
              op: "move_node",
              node: { nodeId: targetId },
              destination: { parent: parentRef, index: destinationIndex },
            });
          }
          fixed = true;
          break;
        }
        if (index > 0) {
          const leftTarget = targetChildren[index - 1];
          const leftTargetId = targetDirectIds[index - 1];
          const currentLeft = children[index - 1];
          if (
            leftTargetId !== undefined &&
            leftTarget !== undefined &&
            isRecord(leftTarget) &&
            isRecord(currentLeft) &&
            nodeIdOf(currentLeft) === leftTargetId
          ) {
            const splitPosition = splitPositionFor(currentLeft as LooseNode, leftTarget as LooseNode, child);
            if (splitPosition !== null) {
              apply({
                op: "split_node",
                target: { nodeId: leftTargetId },
                at: splitPosition,
                newNodeId: targetId,
              });
              fixed = true;
              break;
            }
          }
        }
        const existingDescendants = collectNodeIds(child).filter((id) => locate(id) !== null);
        const stripped = existingDescendants.length > 0 ? stripExistingDescendants(child, "doc") : cloneJson(child);
        if (stripped === null) throw new DiffFailure({ ok: false, reason: "invalid_target_child" });
        apply({
          op: "insert_nodes",
          parent: parentRef,
          index,
          nodes: [stripped] as never,
        });
        fixed = true;
        break;
      }
      if (!fixed) break;
    }
    const reconcileInlineTargetsUnder = (node: unknown): void => {
      if (!isRecord(node) || typeof node.type !== "string") return;
      const block = node as LooseNode;
      if (block.type === "paragraph" || block.type === "heading") {
        const blockId = nodeIdOf(block);
        if (blockId !== undefined) {
          const located = locate(blockId);
          if (located !== null) {
            if (located.node.type !== block.type) convertTargetTextBlock(block);
            const converted = locate(blockId);
            if (converted !== null && converted.node.type === block.type) reconcileTargetInlineObjects(block);
          }
        }
      }
      if (Array.isArray(block.content)) {
        for (const nested of block.content) reconcileInlineTargetsUnder(nested);
      }
    };
    for (const child of targetChildren) reconcileInlineTargetsUnder(child);
    for (const child of targetChildren) {
      if (!isRecord(child)) throw new DiffFailure({ ok: false, reason: "invalid_target_child" });
      syncNode(child as LooseNode);
    }
    const leftovers = nodeContent(currentContainer())
      .map((child, index) => ({ child, index, id: nodeIdOf(child) }))
      .filter((entry) => entry.id === undefined || !targetDirectSet.has(entry.id));
    for (const leftover of leftovers.reverse()) {
      if (leftover.id === undefined) throw new DiffFailure({ ok: false, reason: "work_child_id_missing" });
      if (targetIds.has(leftover.id)) {
        throw new DiffFailure({
          ok: false,
          reason: "needed_node_not_moved",
          detail: leftover.id,
        });
      }
      apply({ op: "delete_node", node: { nodeId: leftover.id } });
    }
  };

  try {
    syncContainer("doc", nodeContent(target.doc as LooseNode));
    if (!docStatesSemanticallyEqual(work, target)) {
      return { ok: false, reason: "diff_incomplete" };
    }
    return { ok: true, operations, state: work };
  } catch (caught) {
    if (caught instanceof DiffFailure) return caught.failure;
    throw caught;
  }
}

const codeText = (node: LooseNode): string => {
  const content = nodeContent(node);
  const first = content[0];
  return isRecord(first) && typeof first.text === "string" ? first.text : "";
};

const projectionLength = (content: readonly unknown[]): number => {
  let total = 0;
  for (const child of content) {
    if (!isRecord(child)) continue;
    total += child.type === "text" && typeof child.text === "string" ? child.text.length : 1;
  }
  return total;
};

type InlineUnit = { key: string; start: number; end: number; whitespace: boolean };

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const splitGraphemes = (text: string): string[] => {
  if (graphemeSegmenter !== null) {
    return [...graphemeSegmenter.segment(text)].map((entry) => entry.segment);
  }
  return [...text];
};

const inlineUnits = (content: readonly unknown[]): InlineUnit[] => {
  const units: InlineUnit[] = [];
  let offset = 0;
  for (const child of content) {
    if (!isRecord(child)) continue;
    if (child.type === "text" && typeof child.text === "string") {
      const marks = sortedMarks(Array.isArray(child.marks) ? (child.marks as DocMark[]) : undefined);
      const marksKey = canonicalJsonValue(marks ?? []);
      for (const grapheme of splitGraphemes(child.text)) {
        units.push({
          key: `t:${marksKey}:${grapheme}`,
          start: offset,
          end: offset + grapheme.length,
          whitespace: grapheme.trim().length === 0,
        });
        offset += grapheme.length;
      }
      continue;
    }
    units.push({
      key: `o:${canonicalJsonValue(child)}`,
      start: offset,
      end: offset + 1,
      whitespace: false,
    });
    offset += 1;
  }
  return units;
};

type ObjectSequenceMatch = { left: number; right: number };

const matchInlineObjectSequences = (
  workInline: readonly unknown[],
  targetInline: readonly unknown[],
  workKeys: readonly string[],
  targetKeys: readonly string[],
  onUnits?: (count: number) => void,
): ObjectSequenceMatch[] => {
  const workUnits = inlineUnits(workInline);
  onUnits?.(workUnits.length);
  const targetUnits = inlineUnits(targetInline);
  onUnits?.(targetUnits.length);
  const maxPrefix = Math.min(workUnits.length, targetUnits.length);
  let prefix = 0;
  while (prefix < maxPrefix && workUnits[prefix]?.key === targetUnits[prefix]?.key) prefix += 1;
  let suffix = 0;
  const maxSuffix = maxPrefix - prefix;
  while (
    suffix < maxSuffix &&
    workUnits[workUnits.length - 1 - suffix]?.key === targetUnits[targetUnits.length - 1 - suffix]?.key
  )
    suffix += 1;
  const objectIndex = (units: readonly InlineUnit[]) => {
    const atUnit: (number | undefined)[] = [];
    const unitIndexes: number[] = [];
    for (let index = 0; index < units.length; index += 1) {
      if (!(units[index]?.key.startsWith("o:") ?? false)) continue;
      atUnit[index] = unitIndexes.length;
      unitIndexes.push(index);
    }
    return { atUnit, unitIndexes };
  };
  const workObjects = objectIndex(workUnits);
  const targetObjects = objectIndex(targetUnits);
  const matches: ObjectSequenceMatch[] = [];
  for (let unitIndex = 0; unitIndex < prefix; unitIndex += 1) {
    const left = workObjects.atUnit[unitIndex];
    const right = targetObjects.atUnit[unitIndex];
    if (left !== undefined && right !== undefined) matches.push({ left, right });
  }
  for (let offset = 0; offset < suffix; offset += 1) {
    const left = workObjects.atUnit[workUnits.length - suffix + offset];
    const right = targetObjects.atUnit[targetUnits.length - suffix + offset];
    if (left !== undefined && right !== undefined) matches.push({ left, right });
  }
  const workMiddleOrdinals: number[] = [];
  for (let ordinal = 0; ordinal < workObjects.unitIndexes.length; ordinal += 1) {
    const unitIndex = workObjects.unitIndexes[ordinal] as number;
    if (unitIndex >= prefix && unitIndex < workUnits.length - suffix) workMiddleOrdinals.push(ordinal);
  }
  const targetMiddleOrdinals: number[] = [];
  for (let ordinal = 0; ordinal < targetObjects.unitIndexes.length; ordinal += 1) {
    const unitIndex = targetObjects.unitIndexes[ordinal] as number;
    if (unitIndex >= prefix && unitIndex < targetUnits.length - suffix) targetMiddleOrdinals.push(ordinal);
  }
  const middleMatches = matchMiddleInlineObjects(
    workMiddleOrdinals,
    targetMiddleOrdinals,
    workKeys,
    targetKeys,
    inlineObjectContexts(workInline),
    inlineObjectContexts(targetInline),
  );
  for (const pair of middleMatches) matches.push(pair);
  return matches.sort((left, right) => left.left - right.left || left.right - right.right);
};

const inlineObjectContexts = (content: readonly unknown[]): { left: string; right: string }[] => {
  const segments: string[] = [];
  let current = "";
  for (const child of content) {
    if (isRecord(child) && child.type === "text" && typeof child.text === "string") {
      current += child.text;
      continue;
    }
    if (isRecord(child)) {
      segments.push(current);
      current = "";
    }
  }
  segments.push(current);
  const contexts: { left: string; right: string }[] = [];
  for (let index = 0; index + 1 < segments.length; index += 1) {
    contexts.push({ left: segments[index] as string, right: segments[index + 1] as string });
  }
  return contexts;
};

const commonPrefixLength = (left: string, right: string, limit: number): number => {
  const max = Math.min(left.length, right.length, limit);
  let matched = 0;
  while (matched < max && left.charCodeAt(matched) === right.charCodeAt(matched)) matched += 1;
  return matched;
};

const commonSuffixLength = (left: string, right: string, limit: number): number => {
  const max = Math.min(left.length, right.length, limit);
  let matched = 0;
  while (matched < max && left.charCodeAt(left.length - 1 - matched) === right.charCodeAt(right.length - 1 - matched))
    matched += 1;
  return matched;
};

const matchMiddleInlineObjects = (
  workOrdinals: readonly number[],
  targetOrdinals: readonly number[],
  workKeys: readonly string[],
  targetKeys: readonly string[],
  workContexts: readonly { left: string; right: string }[],
  targetContexts: readonly { left: string; right: string }[],
): ObjectSequenceMatch[] => {
  const pairScore = (row: number, col: number): number => {
    const workOrdinal = workOrdinals[row] as number;
    const targetOrdinal = targetOrdinals[col] as number;
    const key = workKeys[workOrdinal] as string;
    if (key !== targetKeys[targetOrdinal]) return -1;
    if (key.startsWith("id:")) return 10_000;
    const workContext = workContexts[workOrdinal];
    const targetContext = targetContexts[targetOrdinal];
    if (workContext === undefined || targetContext === undefined) return 1;
    const left = commonSuffixLength(workContext.left, targetContext.left, 64);
    const right = commonPrefixLength(workContext.right, targetContext.right, 64);
    return 1 + (left + right) * 10;
  };
  const rows = workOrdinals.length;
  const cols = targetOrdinals.length;
  const matches: ObjectSequenceMatch[] = [];
  if (rows === 0 || cols === 0) return matches;
  if (rows * cols <= 1_000_000) {
    const table = Array.from({ length: rows + 1 }, () => new Float64Array(cols + 1));
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let col = cols - 1; col >= 0; col -= 1) {
        let best = Math.max(table[row + 1]?.[col] as number, table[row]?.[col + 1] as number);
        const score = pairScore(row, col);
        if (score >= 0) {
          best = Math.max(best, score + ((table[row + 1]?.[col + 1] as number) ?? 0));
        }
        (table[row] as Float64Array)[col] = best;
      }
    }
    let row = 0;
    let col = 0;
    while (row < rows && col < cols) {
      const score = pairScore(row, col);
      if (score >= 0 && (table[row]?.[col] as number) === score + ((table[row + 1]?.[col + 1] as number) ?? 0)) {
        matches.push({ left: workOrdinals[row] as number, right: targetOrdinals[col] as number });
        row += 1;
        col += 1;
      } else if ((table[row + 1]?.[col] as number) >= (table[row]?.[col + 1] as number)) {
        row += 1;
      } else {
        col += 1;
      }
    }
    return matches;
  }
  let col = 0;
  for (let row = 0; row < rows && col < cols; row += 1) {
    for (let candidate = col; candidate < cols; candidate += 1) {
      if (pairScore(row, candidate) < 0) continue;
      matches.push({ left: workOrdinals[row] as number, right: targetOrdinals[candidate] as number });
      col = candidate + 1;
      break;
    }
  }
  return matches;
};
const sliceInlineProjection = (content: readonly unknown[], start: number, end: number): Record<string, unknown>[] => {
  if (start >= end) return [];
  const out: Record<string, unknown>[] = [];
  let offset = 0;
  for (const child of content) {
    if (!isRecord(child)) continue;
    if (child.type === "text" && typeof child.text === "string") {
      const length = child.text.length;
      const childStart = offset;
      const childEnd = offset + length;
      const from = Math.max(start, childStart);
      const to = Math.min(end, childEnd);
      if (from < to) {
        const piece = child.text.slice(from - childStart, to - childStart);
        if (piece.length > 0) {
          const copy: Record<string, unknown> = { type: "text", text: piece };
          if (Array.isArray(child.marks)) copy.marks = sortedMarks(child.marks as DocMark[]);
          out.push(copy);
        }
      }
      offset = childEnd;
      continue;
    }
    if (offset >= start && offset < end) out.push(cloneJson(child) as Record<string, unknown>);
    offset += 1;
  }
  return out;
};

const normalizeInlineReplacement = (content: readonly unknown[]): DocInlineNode[] => {
  const merged = mergeTextRuns(content);
  return merged as DocInlineNode[];
};

export type KeepBothOptions = {
  base?: DocState | null;
  mintNodeId?: () => string;
};

const remapSubtreeIds = (node: unknown, mint: () => string, map: Map<string, string>): LooseNode => {
  if (!isRecord(node) || typeof node.type !== "string") throw new Error("invalid doc block in copy");
  const copy: LooseNode = { ...cloneJson(node), type: node.type };
  const attrs = isRecord(copy.attrs) ? { ...copy.attrs } : undefined;
  const id = isRecord(attrs) && typeof attrs.nodeId === "string" ? attrs.nodeId : undefined;
  if (attrs !== undefined && id !== undefined) {
    const next = mint();
    map.set(id, next);
    attrs.nodeId = next;
    copy.attrs = attrs;
  }
  if (Array.isArray(copy.content)) {
    copy.content = copy.content.map((child) => remapSubtreeIds(child, mint, map));
  }
  return copy;
};

const rewriteRemappedRefs = (node: unknown, map: ReadonlyMap<string, string>): void => {
  if (!isRecord(node)) return;
  const attrs = isRecord(node.attrs) ? node.attrs : null;
  if (node.type === "internalRef" && attrs !== null && typeof attrs.targetNodeId === "string") {
    const next = map.get(attrs.targetNodeId);
    if (next !== undefined) attrs.targetNodeId = next;
  }
  if (Array.isArray(node.content)) for (const child of node.content) rewriteRemappedRefs(child, map);
};

export function buildKeepBothDocState(local: DocState, remote: DocState, options: KeepBothOptions = {}): DocState {
  const takeIds = new Set<string>([...collectNodeIds(local.doc), ...collectNodeIds(remote.doc)]);
  const mint = (): string => {
    const next = options.mintNodeId?.() ?? mintFallback(takeIds);
    takeIds.add(next);
    return next;
  };
  const baseById = new Map<string, Record<string, unknown>>();
  if (options.base !== undefined && options.base !== null) {
    for (const block of options.base.doc.content) {
      const id = nodeIdOf(block);
      if (id !== undefined) baseById.set(id, normalizeNodeForCompare(block as LooseNode));
    }
  }
  const remoteById = new Map<string, Record<string, unknown>>();
  for (const block of remote.doc.content) {
    const id = nodeIdOf(block);
    if (id !== undefined) remoteById.set(id, normalizeNodeForCompare(block as LooseNode));
  }
  const appended: LooseNode[] = [];
  for (const block of local.doc.content) {
    const id = nodeIdOf(block);
    if (id === undefined) continue;
    const normalized = normalizeNodeForCompare(block as LooseNode);
    if (options.base !== undefined && options.base !== null) {
      const baseBlock = baseById.get(id);
      if (baseBlock !== undefined && canonicalJsonValue(baseBlock) === canonicalJsonValue(normalized)) continue;
    } else {
      const remoteBlock = remoteById.get(id);
      if (remoteBlock !== undefined && canonicalJsonValue(remoteBlock) === canonicalJsonValue(normalized)) continue;
    }
    const idMap = new Map<string, string>();
    const copy = remapSubtreeIds(block, mint, idMap);
    rewriteRemappedRefs(copy, idMap);
    appended.push(copy);
  }
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: {
      type: "doc",
      attrs: { schemaVersion: DOC_SCHEMA_VERSION },
      content: [...cloneJson(remote.doc.content), ...appended],
    },
  });
  if (!validated.ok) {
    throw new Error(`keep-both state invalid: ${validated.error.reason} at ${validated.error.pointer}`);
  }
  return validated.value;
}

export function docNodeIdIsValid(value: unknown): value is string {
  return typeof value === "string" && DOC_NODE_ID_PATTERN.test(value);
}
