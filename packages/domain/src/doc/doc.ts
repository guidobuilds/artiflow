import { sha256HexOfUtf8 } from "../sha256.ts";

import {
  DOC_CALLOUT_KINDS,
  DOC_MENTION_USER_ID_PATTERN,
  isDocCalendarDate,
  isDocCalloutKind,
  type DocCalloutKind,
} from "./doc-rich.ts";

import {
  DOC_FORMULA_COLUMN_KEY,
  DOC_FORMULA_MAX_DEPTH,
  DOC_FORMULA_MAX_LENGTH,
  DOC_FORMULA_MAX_TOKENS,
  docFormulaReferences,
  formatDocFormula,
  parseDocFormula,
  type DocFormulaAst,
} from "./doc-formula.ts";

export const DOC_FORMAT_VERSION = 2;
export const DOC_KIND = "doc";
export const DOC_SCHEMA_VERSION = 1;
export const DOC_NODE_ID_PREFIX = "n_";
export const DOC_NODE_ID_PATTERN = /^n_[0-9a-f]{32}$/;
export const DOC_LEGACY_BLOCK_ID_PATTERN = /^b_[0-9a-f]{8}$/;
export const DOC_GUARD_ALGORITHM = "sha256";
export const DOC_GUARD_VERSION = 1;
export const DOC_GUARD_KIND = "doc-subtree-guard";
export const DOC_GUARD_SPEC = {
  kind: DOC_GUARD_KIND,
  algorithm: DOC_GUARD_ALGORITHM,
  version: DOC_GUARD_VERSION,
  schemaVersion: DOC_SCHEMA_VERSION,
  digest: "sha256-hex-full",
  covers: ["nodeId", "type", "attrs", "text", "content"],
} as const;

export const DOC_LIMITS = {
  maxNodes: 25_000,
  maxDepth: 32,
  maxDocumentBytes: 4_194_304,
  maxTextBytes: 1_048_576,
  maxTables: 64,
  maxTableRows: 500,
  maxTableColumns: 32,
  maxCodeBytes: 131_072,
  maxMermaidBytes: 131_072,
  maxMathBytes: 8_192,
  maxImages: 256,
  maxFormulaLength: DOC_FORMULA_MAX_LENGTH,
  maxFormulaTokens: DOC_FORMULA_MAX_TOKENS,
  maxFormulaDepth: DOC_FORMULA_MAX_DEPTH,
  maxLabelBytes: 512,
  maxStringBytes: 4_096,
  maxLinkBytes: 2_048,
  maxMarksPerText: 12,
  maxLocalSelectOptions: 32,
  maxOpsPerBatch: 50,
  maxImageWidth: 8_192,
  maxListStart: 1_000_000,
} as const;

export type DocLimits = { -readonly [Key in keyof typeof DOC_LIMITS]: number };

export const DOC_MARK_TYPES = [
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
export type DocMarkType = (typeof DOC_MARK_TYPES)[number];

export type DocSimpleMarkType = Exclude<DocMarkType, "link">;
export type DocMark = { type: DocSimpleMarkType } | { type: "link"; attrs: { href: string; title: string | null } };

export const DOC_COLUMN_TYPES = ["text", "number", "checkbox", "date", "select", "formula"] as const;
export type DocColumnType = (typeof DOC_COLUMN_TYPES)[number];
export const DOC_COLUMN_AGGREGATES = ["none", "sum", "count", "avg", "min", "max"] as const;
export type DocColumnAggregate = (typeof DOC_COLUMN_AGGREGATES)[number];

export type DocColumn = {
  key: string;
  label: string;
  type: DocColumnType;
  formula: string | null;
  alignment?: DocImageAlignment;
  width?: number;
  aggregate?: DocColumnAggregate;
};

export type DocImageAlignment = "left" | "center" | "right";
export type DocTextAlignment = DocImageAlignment;

export type DocTextNode = { type: "text"; text: string; marks?: DocMark[] };
export type DocMathInlineNode = { type: "mathInline"; attrs: { nodeId: string; source: string } };
export type DocInternalRefNode = {
  type: "internalRef";
  attrs: { nodeId: string; targetNodeId: string; label: string };
};
export type DocHardBreakNode = { type: "hardBreak" };
export type DocDateNode = {
  type: "date";
  attrs: { nodeId: string; start: string; end: string | null };
};
export type DocMentionNode = {
  type: "mention";
  attrs: { nodeId: string; label: string; userId: string | null };
};
export type DocLocalSelectNode = {
  type: "localSelect";
  attrs: { nodeId: string; options: string[]; values: string[]; multiple: boolean };
};
export type DocInlineNode =
  | DocTextNode
  | DocMathInlineNode
  | DocInternalRefNode
  | DocDateNode
  | DocMentionNode
  | DocLocalSelectNode
  | DocHardBreakNode;

export type DocParagraphNode = {
  type: "paragraph";
  attrs: { nodeId: string; alignment?: DocTextAlignment };
  content: DocInlineNode[];
};
export type DocHeadingNode = {
  type: "heading";
  attrs: { nodeId: string; level: number; titleLink?: boolean; alignment?: DocTextAlignment };
  content: DocInlineNode[];
};
export type DocBlockquoteNode = { type: "blockquote"; attrs: { nodeId: string }; content: DocBlockNode[] };
export type DocCalloutNode = {
  type: "callout";
  attrs: { nodeId: string; kind: DocCalloutKind; title: string | null };
  content: DocBlockNode[];
};
export type DocToggleNode = {
  type: "toggle";
  attrs: { nodeId: string; open: boolean; title: string };
  content: DocBlockNode[];
};
export type DocListItemNode = { type: "listItem"; attrs: { nodeId: string }; content: DocBlockNode[] };
export type DocTaskItemNode = {
  type: "taskItem";
  attrs: { nodeId: string; checked: boolean };
  content: DocBlockNode[];
};
export type DocTaskListNode = { type: "taskList"; attrs: { nodeId: string }; content: DocTaskItemNode[] };
export type DocHorizontalRuleNode = { type: "horizontalRule"; attrs: { nodeId: string } };
export type DocIndexConfig = { levels: number[]; scope: "tab" | "document" };
export type DocBulletListNode = {
  type: "bulletList";
  attrs: { nodeId: string; index?: DocIndexConfig };
  content: DocListItemNode[];
};
export type DocOrderedListNode = {
  type: "orderedList";
  attrs: { nodeId: string; start: number };
  content: DocListItemNode[];
};
export type DocCodeBlockNode = {
  type: "codeBlock";
  attrs: { nodeId: string; language: string | null };
  content: { type: "text"; text: string }[];
};
export type DocMermaidBlockNode = {
  type: "mermaidBlock";
  attrs: { nodeId: string; source: string };
};
export type DocMathBlockNode = { type: "mathBlock"; attrs: { nodeId: string; source: string } };
export type DocTableRowNode = {
  type: "tableRow";
  attrs: { nodeId: string };
  content: (DocTableCellNode | DocTableHeaderNode)[];
};
export type DocTableCellAttrs = { nodeId: string; rowSpan?: number; colSpan?: number };
export type DocTableCellNode = { type: "tableCell"; attrs: DocTableCellAttrs; content: DocBlockNode[] };
export type DocTableHeaderNode = { type: "tableHeader"; attrs: DocTableCellAttrs; content: DocBlockNode[] };
export type DocTableNode = {
  type: "table";
  attrs: { nodeId: string; columns: DocColumn[] };
  content: DocTableRowNode[];
};
export type DocImageNode = {
  type: "image";
  attrs: {
    nodeId: string;
    kind: "asset";
    sha256: string;
    alt: string;
    caption: string | null;
    width: number | null;
    alignment: DocImageAlignment | null;
    link?: string;
  };
};

export type DocBlockNode =
  | DocParagraphNode
  | DocHeadingNode
  | DocBlockquoteNode
  | DocCalloutNode
  | DocToggleNode
  | DocBulletListNode
  | DocOrderedListNode
  | DocCodeBlockNode
  | DocMermaidBlockNode
  | DocMathBlockNode
  | DocTableNode
  | DocImageNode
  | DocTaskListNode
  | DocHorizontalRuleNode;

export type DocDocument = {
  type: "doc";
  attrs: { schemaVersion: 1 };
  content: DocBlockNode[];
};

export type DocState = {
  formatVersion: 2;
  kind: "doc";
  doc: DocDocument;
};

export type DocErrorReason =
  | "unsupported_document_version"
  | "invalid_envelope"
  | "invalid_attribute"
  | "unknown_attribute"
  | "invalid_node_type"
  | "invalid_content"
  | "invalid_text"
  | "invalid_character"
  | "invalid_unicode"
  | "invalid_mark"
  | "invalid_node_id"
  | "duplicate_node_id"
  | "invalid_nesting"
  | "limit_exceeded"
  | "invalid_formula"
  | "unknown_column"
  | "formula_cycle"
  | "node_not_found"
  | "invalid_guard"
  | "unknown_guard_algorithm"
  | "guard_mismatch"
  | "roundtrip_mismatch";

export type DocValidationError = {
  code: "doc_invalid" | "unsupported_document_version";
  reason: DocErrorReason;
  pointer: string;
  nodeId?: string;
  tabId?: string;
  expected?: string;
  detail?: Record<string, unknown>;
};

export type DocValidation = { ok: true; value: DocState } | { ok: false; error: DocValidationError };

export type DocCanonical = {
  state: DocState;
  canonical: string;
  bytes: Uint8Array;
  digest: string;
};

export type DocCanonicalResult = { ok: true; value: DocCanonical } | { ok: false; error: DocValidationError };

export type DocRoundtripResult =
  | { ok: true; value: { state: DocState; canonical: string; digest: string } }
  | { ok: false; error: DocValidationError };

export type DocValidationOptions = {
  limits?: Partial<DocLimits>;
  tabId?: string;
};

export type DocSubtreeGuard = {
  kind: typeof DOC_GUARD_KIND;
  algorithm: typeof DOC_GUARD_ALGORITHM;
  algorithmVersion: typeof DOC_GUARD_VERSION;
  schemaVersion: typeof DOC_SCHEMA_VERSION;
  nodeId: string;
  digest: string;
};

export type DocGuardResult = { ok: true; value: DocSubtreeGuard } | { ok: false; error: DocValidationError };

type ValidationContext = {
  limits: DocLimits;
  tabId?: string;
  nodeIds: Map<string, string>;
  nodes: number;
  textBytes: number;
  tables: number;
  images: number;
  maxDepth: number;
};

class ValidationFailure extends Error {
  readonly error: DocValidationError;
  constructor(error: DocValidationError) {
    super(error.reason);
    this.error = error;
  }
}

const encoder = new TextEncoder();

const byteLength = (text: string): number => encoder.encode(text).length;

const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const resolveDocLimits = (overrides?: Partial<DocLimits>): DocLimits => {
  const resolved: DocLimits = { ...DOC_LIMITS };
  if (overrides === undefined) return resolved;
  for (const key of Object.keys(DOC_LIMITS) as (keyof DocLimits)[]) {
    const value = overrides[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`invalid doc limit: ${key}`);
    resolved[key] = value;
  }
  return resolved;
};

const validationError = (
  context: ValidationContext,
  reason: DocErrorReason,
  pointer: string,
  extra: {
    code?: "doc_invalid" | "unsupported_document_version";
    nodeId?: string;
    expected?: string;
    detail?: Record<string, unknown>;
  } = {},
): DocValidationError => ({
  code: extra.code ?? "doc_invalid",
  reason,
  pointer,
  ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
  ...(context.tabId === undefined ? {} : { tabId: context.tabId }),
  ...(extra.expected === undefined ? {} : { expected: extra.expected }),
  ...(extra.detail === undefined ? {} : { detail: extra.detail }),
});

const fail = (
  context: ValidationContext,
  reason: DocErrorReason,
  pointer: string,
  extra: {
    code?: "doc_invalid" | "unsupported_document_version";
    nodeId?: string;
    expected?: string;
    detail?: Record<string, unknown>;
  } = {},
): never => {
  throw new ValidationFailure(validationError(context, reason, pointer, extra));
};

const checkString = (
  context: ValidationContext,
  value: unknown,
  pointer: string,
  nodeId: string | undefined,
  missingReason: DocErrorReason,
): string => {
  if (typeof value !== "string") {
    fail(context, missingReason, pointer, { nodeId, expected: "string" });
  }
  const text = value as string;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      fail(context, "invalid_character", pointer, { nodeId, detail: { offset: index, codePoint: code } });
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        fail(context, "invalid_unicode", pointer, { nodeId, detail: { offset: index } });
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      fail(context, "invalid_unicode", pointer, { nodeId, detail: { offset: index } });
    }
  }
  return text;
};

const assertAllowedKeys = (
  context: ValidationContext,
  object: Record<string, unknown>,
  allowed: readonly string[],
  pointer: string,
  options: { nodeId?: string; reason?: DocErrorReason; expected?: string } = {},
): void => {
  const keys = Object.keys(object).sort();
  for (const key of keys) {
    if (allowed.includes(key)) continue;
    fail(context, options.reason ?? "unknown_attribute", pointerOf(pointer, key), {
      nodeId: options.nodeId,
      expected: options.expected ?? allowed.join("|"),
    });
  }
};

const checkNodeBudget = (context: ValidationContext, pointer: string, nodeId?: string, depth = 0): void => {
  context.nodes += 1;
  if (context.nodes > context.limits.maxNodes) {
    fail(context, "limit_exceeded", pointer, {
      nodeId,
      detail: { limit: "maxNodes", actual: context.nodes, max: context.limits.maxNodes },
    });
  }
  if (depth > context.limits.maxDepth) {
    fail(context, "limit_exceeded", pointer, {
      nodeId,
      detail: { limit: "maxDepth", actual: depth, max: context.limits.maxDepth },
    });
  }
  if (depth > context.maxDepth) context.maxDepth = depth;
};

const countText = (context: ValidationContext, bytes: number, pointer: string, nodeId?: string): void => {
  context.textBytes += bytes;
  if (context.textBytes > context.limits.maxTextBytes) {
    fail(context, "limit_exceeded", pointer, {
      nodeId,
      detail: { limit: "maxTextBytes", actual: context.textBytes, max: context.limits.maxTextBytes },
    });
  }
};

const assertLimit = (
  context: ValidationContext,
  limit: keyof DocLimits,
  actual: number,
  pointer: string,
  nodeId?: string,
): void => {
  const max = context.limits[limit];
  if (actual > max) {
    fail(context, "limit_exceeded", pointer, {
      nodeId,
      detail: { limit, actual, max },
    });
  }
};

const assertNodeIdFormat = (value: unknown): value is string =>
  typeof value === "string" && DOC_NODE_ID_PATTERN.test(value);

const parseNodeId = (
  context: ValidationContext,
  value: unknown,
  pointer: string,
  register: boolean,
): { nodeId: string; nodeIdPointer: string } => {
  const nodeIdPointer = pointer;
  if (!assertNodeIdFormat(value)) {
    fail(context, "invalid_node_id", pointer, {
      nodeId: typeof value === "string" ? value.slice(0, 128) : undefined,
      expected: "n_ followed by 32 lowercase hex characters",
    });
  }
  const nodeId = value as string;
  if (register) {
    const first = context.nodeIds.get(nodeId);
    if (first !== undefined) {
      fail(context, "duplicate_node_id", pointer, {
        nodeId,
        detail: { firstPointer: first },
      });
    }
    context.nodeIds.set(nodeId, pointer);
  }
  return { nodeId, nodeIdPointer };
};

const parseAttrs = (
  context: ValidationContext,
  node: Record<string, unknown>,
  nodePointer: string,
  allowed: readonly string[],
  registerId: boolean,
): { attrs: DocAttrsView; nodeId: string; attrsPointer: string } => {
  const attrsPointer = pointerOf(nodePointer, "attrs");
  const rawAttrs = node.attrs;
  if (!isPlainObject(rawAttrs)) {
    fail(context, "invalid_attribute", attrsPointer, { expected: "object containing nodeId" });
  }
  const attrs = rawAttrs as Record<string, unknown>;
  const { nodeId } = parseNodeId(context, attrs.nodeId, pointerOf(attrsPointer, "nodeId"), registerId);
  assertAllowedKeys(context, attrs, allowed, attrsPointer, { nodeId });
  return { attrs: attrs as DocAttrsView, nodeId, attrsPointer };
};

type DocAttrsView = Record<string, unknown>;

const parseMark = (context: ValidationContext, raw: unknown, pointer: string): DocMark => {
  if (!isPlainObject(raw)) fail(context, "invalid_mark", pointer, { expected: "mark object" });
  const mark = raw as Record<string, unknown>;
  const type = mark.type;
  if (typeof type !== "string" || !(DOC_MARK_TYPES as readonly string[]).includes(type)) {
    fail(context, "invalid_mark", pointerOf(pointer, "type"), { expected: DOC_MARK_TYPES.join("|") });
  }
  const markType = type as DocMarkType;
  if (markType === "link") {
    assertAllowedKeys(context, mark, ["type", "attrs"], pointer, { reason: "invalid_mark" });
    const attrsPointer = pointerOf(pointer, "attrs");
    if (!isPlainObject(mark.attrs)) fail(context, "invalid_mark", attrsPointer, { expected: "link attributes" });
    const attrs = mark.attrs as Record<string, unknown>;
    assertAllowedKeys(context, attrs, ["href", "title"], attrsPointer, { reason: "invalid_mark" });
    const href = checkString(context, attrs.href, pointerOf(attrsPointer, "href"), undefined, "invalid_mark");
    if (
      href.length === 0 ||
      href.length > context.limits.maxLinkBytes ||
      href !== href.trim() ||
      /\s/.test(href) ||
      href.includes("\\") ||
      href.startsWith("//")
    ) {
      fail(context, "invalid_mark", pointerOf(attrsPointer, "href"), {
        expected: "relative, http, https or mailto link without whitespace",
      });
    }
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
    if (scheme !== null) {
      const name = (scheme[1] as string).toLowerCase();
      if (name !== "http" && name !== "https" && name !== "mailto") {
        fail(context, "invalid_mark", pointerOf(attrsPointer, "href"), {
          expected: "relative, http, https or mailto link",
          detail: { scheme: name },
        });
      }
    }
    const rawTitle = attrs.title;
    let title: string | null = null;
    if (rawTitle !== undefined && rawTitle !== null) {
      title = checkString(context, rawTitle, pointerOf(attrsPointer, "title"), undefined, "invalid_mark");
      assertLimit(context, "maxStringBytes", byteLength(title), pointerOf(attrsPointer, "title"));
    }
    return { type: "link", attrs: { href, title } };
  }
  assertAllowedKeys(context, mark, ["type"], pointer, { reason: "invalid_mark" });
  return { type: markType as DocSimpleMarkType };
};

const markOrder = (mark: DocMark): number => DOC_MARK_TYPES.indexOf(mark.type);

const parseMarks = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  nodeId: string | undefined,
): DocMark[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail(context, "invalid_mark", pointer, { nodeId, expected: "array of marks" });
  const list = raw as unknown[];
  if (list.length === 0) return undefined;
  assertLimit(context, "maxMarksPerText", list.length, pointer, nodeId);
  const seen = new Set<DocMarkType>();
  const marks: DocMark[] = [];
  for (const [index, item] of list.entries()) {
    const mark = parseMark(context, item, pointerOf(pointer, index));
    if (seen.has(mark.type)) {
      fail(context, "invalid_mark", pointerOf(pointerOf(pointer, index), "type"), {
        nodeId,
        detail: { duplicate: mark.type },
      });
    }
    seen.add(mark.type);
    marks.push(mark);
  }
  marks.sort((left, right) => markOrder(left) - markOrder(right));
  return marks;
};

const parseTextNode = (context: ValidationContext, raw: unknown, pointer: string, depth: number): DocTextNode => {
  if (!isPlainObject(raw)) fail(context, "invalid_content", pointer, { expected: "text node" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "text", "marks"], pointer);
  if (node.type !== "text") fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: "text" });
  const text = checkString(context, node.text, pointerOf(pointer, "text"), undefined, "invalid_text");
  if (text.length === 0) fail(context, "invalid_text", pointerOf(pointer, "text"), { expected: "non-empty text" });
  countText(context, byteLength(text), pointerOf(pointer, "text"));
  const marks = parseMarks(context, node.marks, pointerOf(pointer, "marks"), undefined);
  return { type: "text", text, ...(marks === undefined ? {} : { marks }) };
};

const parseMathInline = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocMathInlineNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "source"], true);
  const source = checkString(context, attrs.source, pointerOf(attrsPointer, "source"), nodeId, "invalid_attribute");
  const bytes = byteLength(source);
  countText(context, bytes, pointerOf(attrsPointer, "source"), nodeId);
  assertLimit(context, "maxMathBytes", bytes, pointerOf(attrsPointer, "source"), nodeId);
  return { type: "mathInline", attrs: { nodeId, source } };
};

const parseInternalRef = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocInternalRefNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "targetNodeId", "label"], true);
  const target = attrs.targetNodeId;
  if (!assertNodeIdFormat(target)) {
    fail(context, "invalid_node_id", pointerOf(attrsPointer, "targetNodeId"), {
      nodeId,
      expected: "n_ followed by 32 lowercase hex characters",
    });
  }
  if (typeof attrs.label !== "string") {
    if (attrs.label !== undefined)
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "label"), { nodeId, expected: "string" });
  }
  const label =
    attrs.label === undefined
      ? ""
      : checkString(context, attrs.label, pointerOf(attrsPointer, "label"), nodeId, "invalid_attribute");
  assertLimit(context, "maxStringBytes", byteLength(label), pointerOf(attrsPointer, "label"), nodeId);
  return { type: "internalRef", attrs: { nodeId, targetNodeId: target as string, label } };
};

const parseInlineNode = (context: ValidationContext, raw: unknown, pointer: string, depth: number): DocInlineNode => {
  if (!isPlainObject(raw)) fail(context, "invalid_content", pointer, { expected: "inline node" });
  const node = raw as Record<string, unknown>;
  if (node.type === "text") return parseTextNode(context, node, pointer, depth);
  if (node.type === "mathInline") return parseMathInline(context, node, pointer, depth);
  if (node.type === "internalRef") return parseInternalRef(context, node, pointer, depth);
  if (node.type === "date") return parseDate(context, node, pointer, depth);
  if (node.type === "mention") return parseMention(context, node, pointer, depth);
  if (node.type === "localSelect") return parseLocalSelect(context, node, pointer, depth);
  if (node.type === "hardBreak") return parseHardBreak(context, node, pointer, depth);
  if (typeof node.type !== "string")
    fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: "inline node type" });
  const nodeType = node.type as string;
  if (BLOCK_NODE_TYPES.has(nodeType) || CONTEXT_NODE_TYPES.has(nodeType) || nodeType === "doc") {
    fail(context, "invalid_nesting", pointer, { expected: "inline node" });
  }
  return fail(context, "invalid_node_type", pointerOf(pointer, "type"), {
    expected: "text|mathInline|internalRef|date|mention|localSelect|hardBreak",
  });
};

const parseDate = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocDateNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "start", "end"], true);
  if (!isDocCalendarDate(attrs.start)) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "start"), {
      nodeId,
      expected: "YYYY-MM-DD calendar date",
    });
  }
  let end: string | null = null;
  if (attrs.end !== undefined && attrs.end !== null) {
    if (!isDocCalendarDate(attrs.end)) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "end"), {
        nodeId,
        expected: "YYYY-MM-DD calendar date or null",
      });
    }
    if ((attrs.end as string) < (attrs.start as string)) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "end"), {
        nodeId,
        expected: "date on or after start",
      });
    }
    end = attrs.end as string;
  }
  countText(context, byteLength(attrs.start as string) + (end === null ? 0 : byteLength(end)), pointer, nodeId);
  return { type: "date", attrs: { nodeId, start: attrs.start as string, end } };
};

const parseMention = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocMentionNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "label", "userId"], true);
  const label = checkString(context, attrs.label, pointerOf(attrsPointer, "label"), nodeId, "invalid_attribute");
  if (label.trim().length === 0) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "label"), { nodeId, expected: "non-empty label" });
  }
  assertLimit(context, "maxStringBytes", byteLength(label), pointerOf(attrsPointer, "label"), nodeId);
  let userId: string | null = null;
  if (attrs.userId !== undefined && attrs.userId !== null) {
    if (typeof attrs.userId !== "string" || !DOC_MENTION_USER_ID_PATTERN.test(attrs.userId)) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "userId"), {
        nodeId,
        expected: "opaque user reference or null",
      });
    }
    userId = attrs.userId as string;
  }
  assertLimit(context, "maxStringBytes", byteLength(label), pointer, nodeId);
  return { type: "mention", attrs: { nodeId, label, userId } };
};

const parseLocalSelect = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocLocalSelectNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(
    context,
    node,
    pointer,
    ["nodeId", "options", "values", "multiple"],
    true,
  );
  if (!Array.isArray(attrs.options) || attrs.options.length === 0) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "options"), {
      nodeId,
      expected: "non-empty array of local options",
    });
  }
  assertLimit(
    context,
    "maxLocalSelectOptions",
    (attrs.options as unknown[]).length,
    pointerOf(attrsPointer, "options"),
    nodeId,
  );
  const options: string[] = [];
  const seen = new Set<string>();
  for (const [index, rawOption] of (attrs.options as unknown[]).entries()) {
    const option = checkString(
      context,
      rawOption,
      pointerOf(pointerOf(attrsPointer, "options"), index),
      nodeId,
      "invalid_attribute",
    );
    if (option.trim().length === 0) {
      fail(context, "invalid_attribute", pointerOf(pointerOf(attrsPointer, "options"), index), {
        nodeId,
        expected: "non-empty option label",
      });
    }
    assertLimit(
      context,
      "maxLabelBytes",
      byteLength(option),
      pointerOf(pointerOf(attrsPointer, "options"), index),
      nodeId,
    );
    if (seen.has(option)) {
      fail(context, "invalid_attribute", pointerOf(pointerOf(attrsPointer, "options"), index), {
        nodeId,
        detail: { duplicate: option },
      });
    }
    seen.add(option);
    options.push(option);
  }
  let multiple = false;
  if (attrs.multiple !== undefined) {
    if (typeof attrs.multiple !== "boolean") {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "multiple"), { nodeId, expected: "boolean" });
    }
    multiple = attrs.multiple as boolean;
  }
  if (attrs.values !== undefined && !Array.isArray(attrs.values)) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "values"), {
      nodeId,
      expected: "array of selected local options",
    });
  }
  const rawValues = (attrs.values ?? []) as unknown[];
  if (!multiple && rawValues.length > 1) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "values"), {
      nodeId,
      expected: "at most one selected option for a single select",
    });
  }
  const values: string[] = [];
  const selected = new Set<string>();
  for (const [index, rawValue] of rawValues.entries()) {
    const value = checkString(
      context,
      rawValue,
      pointerOf(pointerOf(attrsPointer, "values"), index),
      nodeId,
      "invalid_attribute",
    );
    if (!seen.has(value)) {
      fail(context, "invalid_attribute", pointerOf(pointerOf(attrsPointer, "values"), index), {
        nodeId,
        detail: { unknownOption: value },
      });
    }
    if (selected.has(value)) {
      fail(context, "invalid_attribute", pointerOf(pointerOf(attrsPointer, "values"), index), {
        nodeId,
        detail: { duplicate: value },
      });
    }
    selected.add(value);
    values.push(value);
  }
  return { type: "localSelect", attrs: { nodeId, options, values, multiple } };
};

const parseHardBreak = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocHardBreakNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type"], pointer);
  return { type: "hardBreak" };
};

const parseInlineContent = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
): DocInlineNode[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(context, "invalid_content", pointer, { expected: "array of inline nodes" });
  return (raw as unknown[]).map((item, index) => parseInlineNode(context, item, pointerOf(pointer, index), depth));
};

const BLOCK_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "callout",
  "toggle",
  "bulletList",
  "orderedList",
  "codeBlock",
  "mermaidBlock",
  "mathBlock",
  "table",
  "image",
  "taskList",
  "horizontalRule",
]);
const CONTEXT_NODE_TYPES = new Set(["listItem", "taskItem", "tableRow", "tableCell", "tableHeader"]);

const parseTextAlignment = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  nodeId: string,
): DocTextAlignment | undefined => {
  if (raw === undefined || raw === null || raw === "left") return undefined;
  if (raw !== "center" && raw !== "right") {
    fail(context, "invalid_attribute", pointer, { nodeId, expected: "left|center|right|null" });
  }
  return raw as DocTextAlignment;
};

const parseParagraph = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocParagraphNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "alignment"], true);
  const alignment = parseTextAlignment(context, attrs.alignment, pointerOf(attrsPointer, "alignment"), nodeId);
  const content = parseInlineContent(context, node.content, pointerOf(pointer, "content"), depth + 1);
  return {
    type: "paragraph",
    attrs: { nodeId, ...(alignment === undefined ? {} : { alignment }) },
    content,
  };
};

const parseHeading = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocHeadingNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(
    context,
    node,
    pointer,
    ["nodeId", "level", "titleLink", "alignment"],
    true,
  );
  const level = attrs.level === undefined ? 1 : attrs.level;
  if (!Number.isSafeInteger(level) || (level as number) < 1 || (level as number) > 6) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "level"), { nodeId, expected: "integer 1..6" });
  }
  if (attrs.titleLink !== undefined && typeof attrs.titleLink !== "boolean") {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "titleLink"), { nodeId, expected: "boolean" });
  }
  const alignment = parseTextAlignment(context, attrs.alignment, pointerOf(attrsPointer, "alignment"), nodeId);
  const content = parseInlineContent(context, node.content, pointerOf(pointer, "content"), depth + 1);
  return {
    type: "heading",
    attrs: {
      nodeId,
      level: level as number,
      ...(attrs.titleLink === true ? { titleLink: true } : {}),
      ...(alignment === undefined ? {} : { alignment }),
    },
    content,
  };
};

const parseBlockquote = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocBlockquoteNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { nodeId } = parseAttrs(context, node, pointer, ["nodeId"], true);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "blockquote", attrs: { nodeId }, content };
};

const parseCallout = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocCalloutNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "kind", "title"], true);
  const rawKind: unknown = attrs.kind === undefined ? "note" : attrs.kind;
  if (!isDocCalloutKind(rawKind)) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "kind"), {
      nodeId,
      expected: DOC_CALLOUT_KINDS.join("|"),
    });
  }
  let title: string | null = null;
  if (attrs.title !== undefined && attrs.title !== null) {
    const parsed = checkString(context, attrs.title, pointerOf(attrsPointer, "title"), nodeId, "invalid_attribute");
    assertLimit(context, "maxStringBytes", byteLength(parsed), pointerOf(attrsPointer, "title"), nodeId);
    title = parsed;
  }
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "callout", attrs: { nodeId, kind: rawKind as DocCalloutKind, title }, content };
};

const parseToggle = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocToggleNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "open", "title"], true);
  const rawOpen = attrs.open === undefined ? true : attrs.open;
  if (typeof rawOpen !== "boolean") {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "open"), { nodeId, expected: "boolean" });
  }
  const rawTitle = attrs.title === undefined ? "Toggle" : attrs.title;
  const title = checkString(context, rawTitle, pointerOf(attrsPointer, "title"), nodeId, "invalid_attribute");
  assertLimit(context, "maxStringBytes", byteLength(title), pointerOf(attrsPointer, "title"), nodeId);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "toggle", attrs: { nodeId, open: rawOpen as boolean, title }, content };
};

const parseListItem = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocListItemNode => {
  if (!isPlainObject(raw)) fail(context, "invalid_content", pointer, { expected: "listItem node" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, depth);
  if (node.type !== "listItem") {
    if (
      typeof node.type !== "string" ||
      (!BLOCK_NODE_TYPES.has(node.type) && !CONTEXT_NODE_TYPES.has(node.type) && node.type !== "text")
    ) {
      fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: "listItem" });
    }
    fail(context, "invalid_content", pointerOf(pointer, "type"), { expected: "listItem" });
  }
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { nodeId } = parseAttrs(context, node, pointer, ["nodeId"], true);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "listItem", attrs: { nodeId }, content };
};

const parseList = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocBulletListNode | DocOrderedListNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  const ordered = node.type === "orderedList";
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const allowedAttrs = ordered ? ["nodeId", "start"] : ["nodeId", "index"];
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, allowedAttrs, true);
  let indexConfig: DocIndexConfig | undefined;
  if (!ordered && attrs.index !== undefined) {
    indexConfig = parseIndexConfig(context, attrs.index, pointerOf(attrsPointer, "index"), nodeId);
  }
  let start = 1;
  if (ordered) {
    const rawStart = attrs.start === undefined ? 1 : attrs.start;
    if (
      !Number.isSafeInteger(rawStart) ||
      (rawStart as number) < 1 ||
      (rawStart as number) > context.limits.maxListStart
    ) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "start"), {
        nodeId,
        expected: `integer 1..${context.limits.maxListStart}`,
      });
    }
    start = rawStart as number;
  }
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of listItem nodes" });
  }
  const items = (rawContent as unknown[]).map((child, index) =>
    parseListItem(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  if (ordered) return { type: "orderedList", attrs: { nodeId, start }, content: items };
  return {
    type: "bulletList",
    attrs: indexConfig === undefined ? { nodeId } : { nodeId, index: indexConfig },
    content: items,
  };
};

const parseIndexConfig = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  nodeId: string,
): DocIndexConfig => {
  if (!isPlainObject(raw)) fail(context, "invalid_attribute", pointer, { nodeId, expected: "index config object" });
  const record = raw as Record<string, unknown>;
  assertAllowedKeys(context, record, ["levels", "scope"], pointer, { nodeId });
  const rawScope = record.scope;
  const scope: "tab" | "document" | null = rawScope === "tab" || rawScope === "document" ? rawScope : null;
  if (scope === null) {
    fail(context, "invalid_attribute", pointerOf(pointer, "scope"), { nodeId, expected: "tab|document" });
  }
  const rawLevels: unknown = record.levels;
  if (!Array.isArray(rawLevels) || rawLevels.length === 0 || rawLevels.length > 6) {
    fail(context, "invalid_attribute", pointerOf(pointer, "levels"), { nodeId, expected: "non-empty levels array" });
  }
  const list = rawLevels as unknown[];
  const levels: number[] = [];
  let previous = 0;
  for (let position = 0; position < list.length; position += 1) {
    const level: unknown = list[position];
    if (
      !Number.isSafeInteger(level) ||
      (level as number) < 1 ||
      (level as number) > 6 ||
      (level as number) <= previous
    ) {
      fail(context, "invalid_attribute", pointerOf(pointerOf(pointer, "levels"), position), {
        nodeId,
        expected: "ascending heading levels 1..6",
      });
    }
    previous = level as number;
    levels.push(level as number);
  }
  return { levels, scope: scope as "tab" | "document" };
};

const parseTaskItem = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocTaskItemNode => {
  if (!isPlainObject(raw)) fail(context, "invalid_content", pointer, { expected: "taskItem node" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, depth);
  if (node.type !== "taskItem") {
    if (
      typeof node.type !== "string" ||
      (!BLOCK_NODE_TYPES.has(node.type) && !CONTEXT_NODE_TYPES.has(node.type) && node.type !== "text")
    ) {
      fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: "taskItem" });
    }
    fail(context, "invalid_content", pointerOf(pointer, "type"), { expected: "taskItem" });
  }
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "checked"], true);
  const rawChecked = attrs.checked === undefined ? false : attrs.checked;
  if (typeof rawChecked !== "boolean") {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "checked"), { nodeId, expected: "boolean" });
  }
  const checked = rawChecked as boolean;
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "taskItem", attrs: { nodeId, checked }, content };
};

const parseTaskList = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocTaskListNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { nodeId } = parseAttrs(context, node, pointer, ["nodeId"], true);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of taskItem nodes" });
  }
  const items = (rawContent as unknown[]).map((child, index) =>
    parseTaskItem(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  return { type: "taskList", attrs: { nodeId }, content: items };
};

const parseHorizontalRule = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocHorizontalRuleNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { nodeId } = parseAttrs(context, node, pointer, ["nodeId"], true);
  return { type: "horizontalRule", attrs: { nodeId } };
};

const parseCodeBlock = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocCodeBlockNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "language"], true);
  const rawLanguage = attrs.language;
  let language: string | null = null;
  if (rawLanguage !== undefined && rawLanguage !== null) {
    const parsed = checkString(context, rawLanguage, pointerOf(attrsPointer, "language"), nodeId, "invalid_attribute");
    if (!/^[A-Za-z0-9_+#.-]{1,32}$/.test(parsed)) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "language"), { nodeId, expected: "language token" });
    }
    language = parsed;
  }
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  let content: { type: "text"; text: string }[] = [];
  if (rawContent !== undefined) {
    if (!Array.isArray(rawContent))
      fail(context, "invalid_content", contentPointer, { nodeId, expected: "array with at most one text node" });
    const list = rawContent as unknown[];
    if (list.length > 1)
      fail(context, "invalid_content", contentPointer, { nodeId, expected: "at most one text node" });
    if (list.length === 1) {
      const child = list[0];
      const childPointer = pointerOf(contentPointer, 0);
      if (!isPlainObject(child)) fail(context, "invalid_content", childPointer, { nodeId, expected: "text node" });
      const childNode = child as Record<string, unknown>;
      assertAllowedKeys(context, childNode, ["type", "text"], childPointer, { nodeId });
      if (childNode.type !== "text")
        fail(context, "invalid_content", pointerOf(childPointer, "type"), { nodeId, expected: "text" });
      const text = checkString(context, childNode.text, pointerOf(childPointer, "text"), nodeId, "invalid_text");
      if (text.length === 0)
        fail(context, "invalid_text", pointerOf(childPointer, "text"), { nodeId, expected: "non-empty text" });
      const bytes = byteLength(text);
      countText(context, bytes, pointerOf(childPointer, "text"), nodeId);
      assertLimit(context, "maxCodeBytes", bytes, pointerOf(childPointer, "text"), nodeId);
      content = [{ type: "text", text }];
    }
  }
  return { type: "codeBlock", attrs: { nodeId, language }, content };
};

const parseSourceBlock = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  type: "mermaidBlock" | "mathBlock",
  limit: "maxMermaidBytes" | "maxMathBytes",
): DocMermaidBlockNode | DocMathBlockNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "source"], true);
  const source = checkString(context, attrs.source, pointerOf(attrsPointer, "source"), nodeId, "invalid_attribute");
  const bytes = byteLength(source);
  countText(context, bytes, pointerOf(attrsPointer, "source"), nodeId);
  assertLimit(context, limit, bytes, pointerOf(attrsPointer, "source"), nodeId);
  if (type === "mermaidBlock") return { type: "mermaidBlock", attrs: { nodeId, source } };
  return { type: "mathBlock", attrs: { nodeId, source } };
};

const parseImage = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
): DocImageNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(
    context,
    node,
    pointer,
    ["nodeId", "kind", "sha256", "alt", "caption", "width", "alignment", "link"],
    true,
  );
  const kind = attrs.kind === undefined ? "asset" : attrs.kind;
  if (kind !== "asset") {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "kind"), { nodeId, expected: "asset" });
  }
  const rawSha256 = attrs.sha256;
  if (typeof rawSha256 !== "string" || !/^[0-9a-f]{64}$/.test(rawSha256)) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "sha256"), {
      nodeId,
      expected: "64 lowercase hex characters",
    });
  }
  const sha256 = rawSha256 as string;
  const rawAlt = attrs.alt === undefined ? "" : attrs.alt;
  const alt = checkString(context, rawAlt, pointerOf(attrsPointer, "alt"), nodeId, "invalid_attribute");
  assertLimit(context, "maxStringBytes", byteLength(alt), pointerOf(attrsPointer, "alt"), nodeId);
  let caption: string | null = null;
  if (attrs.caption !== undefined && attrs.caption !== null) {
    caption = checkString(context, attrs.caption, pointerOf(attrsPointer, "caption"), nodeId, "invalid_attribute");
    assertLimit(context, "maxStringBytes", byteLength(caption), pointerOf(attrsPointer, "caption"), nodeId);
  }
  let width: number | null = null;
  if (attrs.width !== undefined && attrs.width !== null) {
    const rawWidth = attrs.width;
    if (
      !Number.isSafeInteger(rawWidth) ||
      (rawWidth as number) < 1 ||
      (rawWidth as number) > context.limits.maxImageWidth
    ) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "width"), {
        nodeId,
        expected: `integer 1..${context.limits.maxImageWidth}`,
      });
    }
    width = rawWidth as number;
  }
  const rawAlignment = attrs.alignment === undefined ? null : attrs.alignment;
  if (rawAlignment !== null && rawAlignment !== "left" && rawAlignment !== "center" && rawAlignment !== "right") {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "alignment"), {
      nodeId,
      expected: "left|center|right|null",
    });
  }
  const alignment = rawAlignment as DocImageAlignment | null;
  const rawLink = attrs.link;
  let link: string | null = null;
  if (rawLink !== undefined && rawLink !== null) {
    if (typeof rawLink !== "string") {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "link"), {
        nodeId,
        expected: "relative, http, https or mailto link without whitespace",
      });
    }
    const value = rawLink as string;
    if (
      value.length === 0 ||
      value.length > context.limits.maxLinkBytes ||
      value !== value.trim() ||
      /\s/.test(value) ||
      value.includes("\\") ||
      value.startsWith("//")
    ) {
      fail(context, "invalid_attribute", pointerOf(attrsPointer, "link"), {
        nodeId,
        expected: "relative, http, https or mailto link without whitespace",
      });
    }
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x1f || code === 0x7f) {
        fail(context, "invalid_attribute", pointerOf(attrsPointer, "link"), {
          nodeId,
          expected: "relative, http, https or mailto link without whitespace",
        });
      }
    }
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value);
    if (scheme !== null) {
      const name = (scheme[1] as string).toLowerCase();
      if (name !== "http" && name !== "https" && name !== "mailto") {
        fail(context, "invalid_attribute", pointerOf(attrsPointer, "link"), {
          nodeId,
          expected: "relative, http, https or mailto link",
          detail: { scheme: name },
        });
      }
    }
    link = value;
  }
  context.images += 1;
  assertLimit(context, "maxImages", context.images, pointer, nodeId);
  return {
    type: "image",
    attrs: {
      nodeId,
      kind: "asset",
      sha256,
      alt,
      caption,
      width,
      alignment,
      ...(link === null ? {} : { link }),
    },
  };
};

type ParsedFormulaColumn = {
  ast: DocFormulaAst;
  pointer: string;
};

const parseColumns = (
  context: ValidationContext,
  rawColumns: unknown,
  pointer: string,
  tableNodeId: string,
): { columns: DocColumn[]; formulas: Map<string, ParsedFormulaColumn> } => {
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    fail(context, "invalid_content", pointer, { nodeId: tableNodeId, expected: "non-empty array of columns" });
  }
  const list = rawColumns as unknown[];
  assertLimit(context, "maxTableColumns", list.length, pointer, tableNodeId);
  const columns: DocColumn[] = [];
  const keys = new Set<string>();
  const formulas = new Map<string, ParsedFormulaColumn>();
  for (const [index, rawColumn] of list.entries()) {
    const columnPointer = pointerOf(pointer, index);
    if (!isPlainObject(rawColumn))
      fail(context, "invalid_attribute", columnPointer, { nodeId: tableNodeId, expected: "column object" });
    const column = rawColumn as Record<string, unknown>;
    assertAllowedKeys(
      context,
      column,
      ["key", "label", "type", "formula", "alignment", "width", "aggregate"],
      columnPointer,
      {
        nodeId: tableNodeId,
        reason: "invalid_attribute",
      },
    );
    const rawKey = column.key;
    if (typeof rawKey !== "string" || !DOC_FORMULA_COLUMN_KEY.test(rawKey)) {
      fail(context, "invalid_attribute", pointerOf(columnPointer, "key"), {
        nodeId: tableNodeId,
        expected: "lowercase column key matching [a-z][a-z0-9_]{0,31}",
      });
    }
    const key = rawKey as string;
    if (keys.has(key)) {
      fail(context, "invalid_attribute", pointerOf(columnPointer, "key"), {
        nodeId: tableNodeId,
        detail: { duplicate: key },
      });
    }
    keys.add(key);
    let label = "";
    if (column.label !== undefined) {
      label = checkString(context, column.label, pointerOf(columnPointer, "label"), tableNodeId, "invalid_attribute");
      assertLimit(context, "maxLabelBytes", byteLength(label), pointerOf(columnPointer, "label"), tableNodeId);
    }
    const rawType = column.type === undefined ? "text" : column.type;
    if (typeof rawType !== "string" || !(DOC_COLUMN_TYPES as readonly string[]).includes(rawType)) {
      fail(context, "invalid_attribute", pointerOf(columnPointer, "type"), {
        nodeId: tableNodeId,
        expected: DOC_COLUMN_TYPES.join("|"),
      });
    }
    const type = rawType as DocColumnType;
    let formula: string | null = null;
    if (type === "formula") {
      const formulaPointer = pointerOf(columnPointer, "formula");
      if (typeof column.formula !== "string") {
        fail(context, "invalid_formula", formulaPointer, { nodeId: tableNodeId, expected: "formula expression" });
      }
      const source = checkString(context, column.formula as string, formulaPointer, tableNodeId, "invalid_formula");
      const parsed = parseDocFormula(source, {
        maxLength: context.limits.maxFormulaLength,
        maxTokens: context.limits.maxFormulaTokens,
        maxDepth: context.limits.maxFormulaDepth,
      });
      if (!parsed.ok) {
        fail(context, "invalid_formula", formulaPointer, {
          nodeId: tableNodeId,
          detail: {
            formulaReason: parsed.error.reason,
            offset: parsed.error.offset,
            ...(parsed.error.detail === undefined ? {} : { message: parsed.error.detail }),
          },
        });
      }
      const ast = (parsed as { ok: true; value: DocFormulaAst }).value;
      formula = formatDocFormula(ast);
      formulas.set(key, { ast, pointer: formulaPointer });
    } else if (column.formula !== undefined && column.formula !== null) {
      fail(context, "invalid_formula", pointerOf(columnPointer, "formula"), {
        nodeId: tableNodeId,
        expected: "null for non-formula columns",
      });
    }
    let alignment: DocImageAlignment | undefined;
    if (column.alignment !== undefined && column.alignment !== null) {
      if (column.alignment !== "left" && column.alignment !== "center" && column.alignment !== "right") {
        fail(context, "invalid_attribute", pointerOf(columnPointer, "alignment"), {
          nodeId: tableNodeId,
          expected: "left|center|right",
        });
      }
      alignment = column.alignment as DocImageAlignment;
    }
    let width: number | undefined;
    if (column.width !== undefined && column.width !== null) {
      const rawWidth = column.width;
      if (!Number.isSafeInteger(rawWidth) || (rawWidth as number) < 24 || (rawWidth as number) > 4_096) {
        fail(context, "invalid_attribute", pointerOf(columnPointer, "width"), {
          nodeId: tableNodeId,
          expected: "integer column width between 24 and 4096",
        });
      }
      width = rawWidth as number;
    }
    let aggregate: DocColumnAggregate | undefined;
    if (column.aggregate !== undefined && column.aggregate !== null) {
      if (
        typeof column.aggregate !== "string" ||
        !(DOC_COLUMN_AGGREGATES as readonly string[]).includes(column.aggregate)
      ) {
        fail(context, "invalid_attribute", pointerOf(columnPointer, "aggregate"), {
          nodeId: tableNodeId,
          expected: DOC_COLUMN_AGGREGATES.join("|"),
        });
      }
      if (column.aggregate !== "none") aggregate = column.aggregate as DocColumnAggregate;
    }
    columns.push({
      key,
      label,
      type,
      formula,
      ...(alignment === undefined ? {} : { alignment }),
      ...(width === undefined ? {} : { width }),
      ...(aggregate === undefined ? {} : { aggregate }),
    });
  }
  for (const [key, entry] of formulas) {
    for (const reference of docFormulaReferences(entry.ast)) {
      if (!keys.has(reference)) {
        fail(context, "unknown_column", entry.pointer, {
          nodeId: tableNodeId,
          detail: { column: reference, formulaColumn: key },
        });
      }
    }
  }
  const colors = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (key: string): void => {
    colors.set(key, 1);
    stack.push(key);
    const entry = formulas.get(key) as ParsedFormulaColumn;
    for (const reference of docFormulaReferences(entry.ast)) {
      if (!formulas.has(reference)) continue;
      const color = colors.get(reference);
      if (color === 1) {
        const start = stack.indexOf(reference);
        const cycle = [...stack.slice(start), reference];
        fail(context, "formula_cycle", entry.pointer, {
          nodeId: tableNodeId,
          detail: { cycle },
        });
      }
      if (color === undefined) visit(reference);
    }
    stack.pop();
    colors.set(key, 2);
  };
  for (const key of formulas.keys()) if (!colors.has(key)) visit(key);
  return { columns, formulas };
};

const readCellSpan = (
  context: ValidationContext,
  attrs: Record<string, unknown>,
  attrsPointer: string,
  nodeId: string,
  limit: number,
  name: "rowSpan" | "colSpan",
): number => {
  const raw = attrs[name];
  if (raw === undefined) return 1;
  if (!Number.isSafeInteger(raw) || (raw as number) < 1 || (raw as number) > limit) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, name), {
      nodeId,
      expected: `integer between 1 and ${limit}`,
    });
  }
  return raw as number;
};

const parseTable = (
  context: ValidationContext,
  node: Record<string, unknown>,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocTableNode => {
  checkNodeBudget(context, pointer, undefined, depth);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "columns"], true);
  if (tableNesting > 0) fail(context, "invalid_nesting", pointer, { nodeId, expected: "non-nested table" });
  context.tables += 1;
  assertLimit(context, "maxTables", context.tables, pointer, nodeId);
  const { columns } = parseColumns(context, attrs.columns, pointerOf(attrsPointer, "columns"), nodeId);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of tableRow nodes" });
  }
  const rows = rawContent as unknown[];
  assertLimit(context, "maxTableRows", rows.length, contentPointer, nodeId);
  const occupancy = new Map<string, string>();
  const content = rows.map((row, index) =>
    parseTableRow(context, row, pointerOf(contentPointer, index), depth + 1, tableNesting, {
      columnsCount: columns.length,
      rowCount: rows.length,
      rowIndex: index,
      tableNodeId: nodeId,
      occupancy,
    }),
  );
  return { type: "table", attrs: { nodeId, columns }, content };
};

const parseTableRow = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
  tableNesting: number,
  options: {
    columnsCount: number;
    rowCount: number;
    rowIndex: number;
    tableNodeId: string;
    occupancy: Map<string, string>;
  },
): DocTableRowNode => {
  if (!isPlainObject(raw))
    fail(context, "invalid_content", pointer, { nodeId: options.tableNodeId, expected: "tableRow node" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, depth);
  if (node.type !== "tableRow") {
    if (
      typeof node.type !== "string" ||
      (!BLOCK_NODE_TYPES.has(node.type) && !CONTEXT_NODE_TYPES.has(node.type) && node.type !== "text")
    ) {
      fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: "tableRow" });
    }
    fail(context, "invalid_content", pointerOf(pointer, "type"), { nodeId: options.tableNodeId, expected: "tableRow" });
  }
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { nodeId } = parseAttrs(context, node, pointer, ["nodeId"], true);
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent)) {
    fail(context, "invalid_content", contentPointer, {
      nodeId,
      detail: {
        expectedCells: options.columnsCount,
        actualCells: null,
      },
    });
  }
  const cells: (DocTableCellNode | DocTableHeaderNode)[] = [];
  let cursor = 0;
  for (const [index, rawCell] of (rawContent as unknown[]).entries()) {
    const cellPointer = pointerOf(contentPointer, index);
    while (cursor < options.columnsCount && options.occupancy.has(`${options.rowIndex}:${cursor}`)) cursor += 1;
    if (cursor >= options.columnsCount) {
      fail(context, "invalid_content", cellPointer, {
        nodeId: options.tableNodeId,
        detail: { expectedColumns: options.columnsCount, row: options.rowIndex, tooManyCells: true },
      });
    }
    const cell = parseTableCell(context, rawCell, cellPointer, depth + 1, tableNesting + 1, {
      rowIndex: options.rowIndex,
      colIndex: cursor,
      tableNodeId: options.tableNodeId,
    });
    const rowSpan = cell.attrs.rowSpan ?? 1;
    const colSpan = cell.attrs.colSpan ?? 1;
    if (cursor + colSpan > options.columnsCount) {
      fail(context, "invalid_content", cellPointer, {
        nodeId: cell.attrs.nodeId,
        detail: { expectedColumns: options.columnsCount, colSpan, startColumn: cursor },
      });
    }
    if (options.rowIndex + rowSpan > options.rowCount) {
      fail(context, "invalid_content", cellPointer, {
        nodeId: cell.attrs.nodeId,
        detail: { expectedRows: options.rowCount, rowSpan, startRow: options.rowIndex },
      });
    }
    for (let row = options.rowIndex; row < options.rowIndex + rowSpan; row += 1) {
      for (let column = cursor; column < cursor + colSpan; column += 1) {
        const key = `${row}:${column}`;
        if (options.occupancy.has(key)) {
          fail(context, "invalid_content", cellPointer, {
            nodeId: cell.attrs.nodeId,
            detail: { gridOverlap: true, row, column },
          });
        }
        options.occupancy.set(key, cell.attrs.nodeId);
      }
    }
    cells.push(cell);
    cursor += colSpan;
  }
  for (let column = 0; column < options.columnsCount; column += 1) {
    if (!options.occupancy.has(`${options.rowIndex}:${column}`)) {
      fail(context, "invalid_content", contentPointer, {
        nodeId: options.tableNodeId,
        detail: { gridGap: true, row: options.rowIndex, column },
      });
    }
  }
  return { type: "tableRow", attrs: { nodeId }, content: cells };
};

const parseTableCell = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
  tableNesting: number,
  options: { rowIndex: number; colIndex: number; tableNodeId: string },
): DocTableCellNode | DocTableHeaderNode => {
  if (!isPlainObject(raw))
    fail(context, "invalid_content", pointer, { nodeId: options.tableNodeId, expected: "table cell node" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, depth);
  const expectedType = options.rowIndex === 0 ? "tableHeader" : "tableCell";
  if (node.type !== expectedType) {
    if (
      typeof node.type !== "string" ||
      (!BLOCK_NODE_TYPES.has(node.type) && !CONTEXT_NODE_TYPES.has(node.type) && node.type !== "text")
    ) {
      fail(context, "invalid_node_type", pointerOf(pointer, "type"), {
        nodeId: options.tableNodeId,
        expected: expectedType,
      });
    }
    fail(context, "invalid_content", pointerOf(pointer, "type"), {
      nodeId: options.tableNodeId,
      expected: expectedType,
      detail: { row: options.rowIndex, column: options.colIndex },
    });
  }
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  const { attrs, nodeId, attrsPointer } = parseAttrs(context, node, pointer, ["nodeId", "rowSpan", "colSpan"], true);
  const rowSpan = readCellSpan(context, attrs, attrsPointer, nodeId, context.limits.maxTableRows, "rowSpan");
  const colSpan = readCellSpan(context, attrs, attrsPointer, nodeId, context.limits.maxTableColumns, "colSpan");
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (!Array.isArray(rawContent) || rawContent.length === 0) {
    fail(context, "invalid_content", contentPointer, { nodeId, expected: "non-empty array of block nodes" });
  }
  const content = (rawContent as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), depth + 1, tableNesting),
  );
  const cellAttrs: DocTableCellAttrs = {
    nodeId,
    ...(rowSpan > 1 ? { rowSpan } : {}),
    ...(colSpan > 1 ? { colSpan } : {}),
  };
  if (expectedType === "tableHeader") return { type: "tableHeader", attrs: cellAttrs, content };
  return { type: "tableCell", attrs: cellAttrs, content };
};

const parseBlockNode = (
  context: ValidationContext,
  raw: unknown,
  pointer: string,
  depth: number,
  tableNesting: number,
): DocBlockNode => {
  if (!isPlainObject(raw)) fail(context, "invalid_content", pointer, { expected: "block node" });
  const node = raw as Record<string, unknown>;
  const type = node.type;
  if (typeof type !== "string" || !BLOCK_NODE_TYPES.has(type)) {
    if (
      typeof type === "string" &&
      (CONTEXT_NODE_TYPES.has(type) ||
        type === "text" ||
        type === "mathInline" ||
        type === "internalRef" ||
        type === "date" ||
        type === "mention" ||
        type === "localSelect" ||
        type === "hardBreak" ||
        type === "doc")
    ) {
      fail(context, "invalid_nesting", pointer, { expected: "block node" });
    }
    fail(context, "invalid_node_type", pointerOf(pointer, "type"), { expected: [...BLOCK_NODE_TYPES].join("|") });
  }
  switch (type) {
    case "paragraph":
      return parseParagraph(context, node, pointer, depth);
    case "heading":
      return parseHeading(context, node, pointer, depth);
    case "blockquote":
      return parseBlockquote(context, node, pointer, depth, tableNesting);
    case "callout":
      return parseCallout(context, node, pointer, depth, tableNesting);
    case "toggle":
      return parseToggle(context, node, pointer, depth, tableNesting);
    case "bulletList":
    case "orderedList":
      return parseList(context, node, pointer, depth, tableNesting);
    case "codeBlock":
      return parseCodeBlock(context, node, pointer, depth);
    case "mermaidBlock":
      return parseSourceBlock(context, node, pointer, depth, "mermaidBlock", "maxMermaidBytes");
    case "mathBlock":
      return parseSourceBlock(context, node, pointer, depth, "mathBlock", "maxMathBytes");
    case "table":
      return parseTable(context, node, pointer, depth, tableNesting);
    case "image":
      return parseImage(context, node, pointer, depth);
    case "taskList":
      return parseTaskList(context, node, pointer, depth, tableNesting);
    case "horizontalRule":
      return parseHorizontalRule(context, node, pointer, depth);
    default:
      return fail(context, "invalid_node_type", pointerOf(pointer, "type"));
  }
};

const parseDocumentNode = (context: ValidationContext, raw: unknown, pointer: string): DocDocument => {
  if (!isPlainObject(raw)) fail(context, "invalid_envelope", pointer, { expected: "doc object" });
  const node = raw as Record<string, unknown>;
  checkNodeBudget(context, pointer, undefined, 0);
  assertAllowedKeys(context, node, ["type", "attrs", "content"], pointer);
  if (node.type !== "doc") fail(context, "invalid_envelope", pointerOf(pointer, "type"), { expected: "doc" });
  const attrsPointer = pointerOf(pointer, "attrs");
  let attrs: Record<string, unknown> = {};
  if (node.attrs !== undefined) {
    if (!isPlainObject(node.attrs)) fail(context, "invalid_attribute", attrsPointer, { expected: "doc attributes" });
    attrs = node.attrs as Record<string, unknown>;
    assertAllowedKeys(context, attrs, ["schemaVersion"], attrsPointer);
  }
  const rawVersion = attrs.schemaVersion === undefined ? DOC_SCHEMA_VERSION : attrs.schemaVersion;
  if (rawVersion !== DOC_SCHEMA_VERSION) {
    fail(context, "invalid_attribute", pointerOf(attrsPointer, "schemaVersion"), {
      expected: String(DOC_SCHEMA_VERSION),
      detail: { schemaVersion: rawVersion },
    });
  }
  const rawContent = node.content;
  const contentPointer = pointerOf(pointer, "content");
  if (rawContent !== undefined && !Array.isArray(rawContent)) {
    fail(context, "invalid_content", contentPointer, { expected: "array of block nodes" });
  }
  const content = ((rawContent ?? []) as unknown[]).map((child, index) =>
    parseBlockNode(context, child, pointerOf(contentPointer, index), 1, 0),
  );
  return { type: "doc", attrs: { schemaVersion: 1 }, content };
};

export function canonicalJsonValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON refuses non-finite numbers");
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonValue(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJsonValue(item)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new TypeError("canonical JSON refuses unsupported values");
}

const validateEnvelope = (context: ValidationContext, input: unknown): DocState => {
  if (!isPlainObject(input)) fail(context, "invalid_envelope", "", { expected: "doc state object" });
  const record = input as Record<string, unknown>;
  if (!("formatVersion" in record) || record.formatVersion === undefined) {
    fail(context, "invalid_envelope", "/formatVersion", { expected: String(DOC_FORMAT_VERSION) });
  }
  if (record.formatVersion !== DOC_FORMAT_VERSION) {
    fail(context, "unsupported_document_version", "/formatVersion", {
      code: "unsupported_document_version",
      detail: { formatVersion: record.formatVersion, supported: [DOC_FORMAT_VERSION] },
    });
  }
  assertAllowedKeys(context, record, ["formatVersion", "kind", "doc"], "");
  if (record.kind !== DOC_KIND) fail(context, "invalid_envelope", "/kind", { expected: DOC_KIND });
  if (!("doc" in record)) fail(context, "invalid_envelope", "/doc", { expected: "doc object" });
  const doc = parseDocumentNode(context, record.doc, "/doc");
  return { formatVersion: DOC_FORMAT_VERSION, kind: "doc", doc };
};

export function validateDocState(input: unknown, options: DocValidationOptions = {}): DocValidation {
  const context: ValidationContext = {
    limits: resolveDocLimits(options.limits),
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    nodeIds: new Map(),
    nodes: 0,
    textBytes: 0,
    tables: 0,
    images: 0,
    maxDepth: 0,
  };
  try {
    const state = validateEnvelope(context, input);
    const canonical = canonicalJsonValue(state);
    const bytes = byteLength(canonical);
    if (bytes > context.limits.maxDocumentBytes) {
      fail(context, "limit_exceeded", "", {
        detail: { limit: "maxDocumentBytes", actual: bytes, max: context.limits.maxDocumentBytes },
      });
    }
    return { ok: true, value: state };
  } catch (error) {
    if (error instanceof ValidationFailure) return { ok: false, error: error.error };
    throw error;
  }
}

export function canonicalDoc(state: DocState): string {
  return canonicalJsonValue(state);
}

export function canonicalDocBytes(state: DocState): Uint8Array {
  return encoder.encode(canonicalDoc(state));
}

const sha256Hex = (text: string): string => sha256HexOfUtf8(text);

export function docDigest(state: DocState): string {
  return sha256Hex(canonicalDoc(state));
}

export function canonicalizeDoc(input: unknown, options: DocValidationOptions = {}): DocCanonicalResult {
  const validation = validateDocState(input, options);
  if (!validation.ok) return validation;
  const canonical = canonicalDoc(validation.value);
  const bytes = encoder.encode(canonical);
  const digest = sha256Hex(canonical);
  return { ok: true, value: { state: validation.value, canonical, bytes, digest } };
}

export function roundtripDoc(input: unknown, options: DocValidationOptions = {}): DocRoundtripResult {
  const first = canonicalizeDoc(input, options);
  if (!first.ok) return first;
  let parsed: unknown;
  try {
    parsed = JSON.parse(first.value.canonical);
  } catch {
    return {
      ok: false,
      error: {
        code: "doc_invalid",
        reason: "roundtrip_mismatch",
        pointer: "",
        ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      },
    };
  }
  const second = canonicalizeDoc(parsed, options);
  if (!second.ok) return second;
  if (second.value.canonical !== first.value.canonical) {
    return {
      ok: false,
      error: {
        code: "doc_invalid",
        reason: "roundtrip_mismatch",
        pointer: "",
        ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      },
    };
  }
  return {
    ok: true,
    value: {
      state: first.value.state,
      canonical: first.value.canonical,
      digest: first.value.digest,
    },
  };
}

const defaultRandomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

export function generateDocNodeId(randomBytes: (length: number) => Uint8Array = defaultRandomBytes): string {
  const bytes = randomBytes(16);
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) throw new RangeError("doc node id requires 16 random bytes");
  let hex = "";
  for (let index = 0; index < 16; index += 1) hex += (bytes[index] as number).toString(16).padStart(2, "0");
  return `${DOC_NODE_ID_PREFIX}${hex}`;
}

export function generateUniqueDocNodeId(
  taken: ReadonlySet<string>,
  randomBytes: (length: number) => Uint8Array = defaultRandomBytes,
): string {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const candidate = generateDocNodeId(randomBytes);
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("doc node id space exhausted");
}

export function isDocNodeId(value: unknown): value is string {
  return typeof value === "string" && DOC_NODE_ID_PATTERN.test(value);
}

type AnyDocNode =
  | DocDocument
  | DocBlockNode
  | DocInlineNode
  | DocListItemNode
  | DocTaskItemNode
  | DocTableRowNode
  | DocTableCellNode
  | DocTableHeaderNode
  | { type: "text"; text: string };

const findNodeById = (node: AnyDocNode, nodeId: string): AnyDocNode | null => {
  const attrs = (node as { attrs?: { nodeId?: unknown } }).attrs;
  if (attrs !== undefined && attrs.nodeId === nodeId) return node;
  const content = (node as { content?: unknown }).content;
  if (Array.isArray(content)) {
    for (const child of content) {
      const found = findNodeById(child as AnyDocNode, nodeId);
      if (found !== null) return found;
    }
  }
  return null;
};

const guardError = (
  reason: DocErrorReason,
  pointer: string,
  extra: { nodeId?: string; expected?: string; detail?: Record<string, unknown> } = {},
): DocGuardResult => ({
  ok: false,
  error: {
    code: "doc_invalid",
    reason,
    pointer,
    ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
    ...(extra.expected === undefined ? {} : { expected: extra.expected }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  },
});

export function createDocSubtreeGuard(state: DocState, nodeId: string): DocGuardResult {
  if (!assertNodeIdFormat(nodeId)) {
    return guardError("invalid_node_id", "/nodeId", { nodeId, expected: "n_ followed by 32 lowercase hex characters" });
  }
  const found = findNodeById(state.doc, nodeId);
  if (found === null) return guardError("node_not_found", "/doc", { nodeId });
  const digest = sha256Hex(canonicalJsonValue(found));
  return {
    ok: true,
    value: {
      kind: DOC_GUARD_KIND,
      algorithm: DOC_GUARD_ALGORITHM,
      algorithmVersion: DOC_GUARD_VERSION,
      schemaVersion: DOC_SCHEMA_VERSION,
      nodeId,
      digest,
    },
  };
}

export function verifyDocSubtreeGuard(state: DocState, guard: unknown): DocGuardResult {
  if (!isPlainObject(guard)) return guardError("invalid_guard", "", { expected: "subtree guard object" });
  if (guard.kind !== DOC_GUARD_KIND) return guardError("invalid_guard", "/kind", { expected: DOC_GUARD_KIND });
  if (
    guard.algorithm !== DOC_GUARD_ALGORITHM ||
    guard.algorithmVersion !== DOC_GUARD_VERSION ||
    guard.schemaVersion !== DOC_SCHEMA_VERSION
  ) {
    return guardError("unknown_guard_algorithm", "", {
      detail: {
        algorithm: guard.algorithm,
        algorithmVersion: guard.algorithmVersion,
        schemaVersion: guard.schemaVersion,
      },
      expected: `${DOC_GUARD_ALGORITHM} v${DOC_GUARD_VERSION} schema ${DOC_SCHEMA_VERSION}`,
    });
  }
  if (!assertNodeIdFormat(guard.nodeId)) {
    return guardError("invalid_node_id", "/nodeId", {
      nodeId: typeof guard.nodeId === "string" ? guard.nodeId.slice(0, 128) : undefined,
      expected: "n_ followed by 32 lowercase hex characters",
    });
  }
  if (typeof guard.digest !== "string" || !/^[0-9a-f]{64}$/.test(guard.digest)) {
    return guardError("invalid_guard", "/digest", { nodeId: guard.nodeId, expected: "64 lowercase hex characters" });
  }
  const fresh = createDocSubtreeGuard(state, guard.nodeId);
  if (!fresh.ok) return fresh;
  if (fresh.value.digest !== guard.digest) {
    return guardError("guard_mismatch", "/digest", {
      nodeId: guard.nodeId,
      detail: { expected: fresh.value.digest, actual: guard.digest },
    });
  }
  return fresh;
}
