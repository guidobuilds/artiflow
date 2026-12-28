import MarkdownIt from "markdown-it";

import {
  DOC_FORMAT_VERSION,
  DOC_NODE_ID_PATTERN,
  generateDocNodeId,
  validateDocState,
  type DocBlockNode,
  type DocColumn,
  type DocImageAlignment,
  type DocImageNode,
  type DocInlineNode,
  type DocLimits,
  type DocListItemNode,
  type DocMark,
  type DocState,
  type DocTableCellNode,
  type DocTableHeaderNode,
  type DocTableNode,
  type DocTableRowNode,
  type DocTaskItemNode,
  type DocValidationError,
} from "./doc.ts";
import { docDateLabel, docRichMarkerLine, parseDocRichMarker } from "./doc-rich.ts";
import { buildDocTableGrid } from "./doc-table-grid.ts";

export const DOC_IMAGE_LOCATOR_PREFIX = "artiflow-asset://";

export type DocConversionErrorReason =
  | "unresolved_image"
  | "inline_image_not_representable"
  | "unsupported_markdown_construct"
  | "invalid_unicode"
  | "invalid_character"
  | "node_id_collision"
  | "invalid_node_id"
  | "validation_failed";

export type DocConversionError = {
  code: "doc_invalid" | "unsupported_document_version";
  reason: DocConversionErrorReason;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  line?: number;
  detail?: Record<string, unknown>;
  validation?: DocValidationError;
};

export type DocConversionFailure = { ok: false; error: DocConversionError };
export type DocConversionResult<T> = { ok: true; value: T } | DocConversionFailure;

export type DocConversionLoss = {
  nodeId: string;
  kind: string;
  reason: string;
  detail?: Record<string, unknown>;
};

export type DocConversionAmbiguity = {
  kind: string;
  detail: Record<string, unknown>;
};

export type DocResolvedImage = {
  sha256: string;
  alignment?: DocImageAlignment | null;
  width?: number | null;
};

export type DocMarkdownProjection = {
  markdown: string;
  losses: DocConversionLoss[];
};

export type DocMarkdownConversionOptions = {
  artifactId?: string;
  tabId?: string;
  limits?: Partial<DocLimits>;
  mintNodeId?: () => string;
  assets?: Readonly<Record<string, DocResolvedImage>>;
  resolveImage?: (image: { src: string; alt: string; title: string | null }) => DocResolvedImage | null | undefined;
};

export type MarkdownToDocValue = {
  state: DocState;
  losses: DocConversionLoss[];
};

const failure = (
  reason: DocConversionErrorReason,
  pointer: string,
  extra: {
    code?: "doc_invalid" | "unsupported_document_version";
    tabId?: string;
    nodeId?: string;
    line?: number;
    detail?: Record<string, unknown>;
    validation?: DocValidationError;
  } = {},
): DocConversionFailure => ({
  ok: false,
  error: {
    code: extra.code ?? "doc_invalid",
    reason,
    pointer,
    ...(extra.tabId === undefined ? {} : { tabId: extra.tabId }),
    ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
    ...(extra.line === undefined ? {} : { line: extra.line }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    ...(extra.validation === undefined ? {} : { validation: extra.validation }),
  },
});

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pointerOf = (base: string, key: string | number): string => {
  const part = String(key).replaceAll("~", "~0").replaceAll("/", "~1");
  return base === "" ? `/${part}` : `${base}/${part}`;
};

const checkSourceText = (text: string): DocConversionFailure | null => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      return failure("invalid_character", "/document/text", { detail: { offset: index, codePoint: code } });
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return failure("invalid_unicode", "/document/text", { detail: { offset: index } });
      }
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return failure("invalid_unicode", "/document/text", { detail: { offset: index } });
    }
  }
  return null;
};

type MdToken = {
  type: string;
  tag: string;
  nesting: number;
  map: [number, number] | null;
  attrs: [string, string][] | null;
  content: string;
  info: string;
  children: MdToken[] | null;
};

const markdownParser = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });
markdownParser.normalizeLink = (url: string): string => url;
markdownParser.normalizeLinkText = (text: string): string => text;

const attrOf = (token: MdToken, name: string): string | null => {
  if (token.attrs === null) return null;
  for (const pair of token.attrs) {
    if (pair[0] === name) return pair[1];
  }
  return null;
};

const mapRange = (token: MdToken): { startLine: number; endLine: number } | null => {
  if (token.map === null) return null;
  return { startLine: token.map[0] + 1, endLine: token.map[1] };
};

const isSafeHref = (href: string): boolean => {
  if (href.length === 0 || href !== href.trim() || /\s/.test(href) || href.includes("\\") || href.startsWith("//")) {
    return false;
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme === null) return true;
  const name = (scheme[1] as string).toLowerCase();
  return name === "http" || name === "https" || name === "mailto";
};

type NodeSourceMeta = { type: string; startLine: number; endLine: number };

type ConversionContext = {
  artifactId: string;
  tabId: string;
  taken: Set<string>;
  mint: () => string;
  assets: Readonly<Record<string, DocResolvedImage>> | undefined;
  resolveImage: DocMarkdownConversionOptions["resolveImage"];
  losses: DocConversionLoss[];
  meta: Map<string, NodeSourceMeta>;
  taskStrips: Map<number, " " | "x" | "X">;
  suppressAnchorMeta: number;
};

class ConversionFailure extends Error {
  readonly result: DocConversionFailure;
  constructor(result: DocConversionFailure) {
    super(result.error.reason);
    this.result = result;
  }
}

function throwFailure(
  reason: DocConversionErrorReason,
  pointer: string,
  extra: Parameters<typeof failure>[2] = {},
): never {
  throw new ConversionFailure(failure(reason, pointer, extra));
}

const allocateNodeId = (ctx: ConversionContext, pointer: string, line?: number): string => {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    let candidate: string | undefined;
    try {
      candidate = ctx.mint();
    } catch {
      throwFailure("node_id_collision", pointer, { tabId: ctx.tabId, ...(line === undefined ? {} : { line }) });
    }
    if (candidate === undefined) continue;
    if (!DOC_NODE_ID_PATTERN.test(candidate)) {
      throwFailure("invalid_node_id", pointer, {
        tabId: ctx.tabId,
        nodeId: candidate.slice(0, 128),
        ...(line === undefined ? {} : { line }),
      });
    }
    if (!ctx.taken.has(candidate)) {
      ctx.taken.add(candidate);
      return candidate;
    }
  }
  return throwFailure("node_id_collision", pointer, { tabId: ctx.tabId, detail: { exhausted: true } });
};

const recordMeta = (ctx: ConversionContext, nodeId: string, type: string, token: MdToken): void => {
  if (ctx.suppressAnchorMeta > 0 && type !== "listItem" && type !== "taskItem") return;
  const range = mapRange(token);
  if (range === null) return;
  ctx.meta.set(nodeId, { type, startLine: range.startLine, endLine: range.endLine });
};

const markKey = (marks: readonly DocMark[]): string =>
  marks
    .map((mark) => (mark.type === "link" ? `link:${mark.attrs.href}:${mark.attrs.title ?? ""}` : mark.type))
    .join("|");

const markRank: Record<string, number> = {
  bold: 0,
  italic: 1,
  underline: 2,
  strike: 3,
  highlight: 4,
  subscript: 5,
  superscript: 6,
  code: 7,
  link: 8,
};

const normalizeMarks = (marks: readonly DocMark[]): DocMark[] => {
  const seen = new Set<string>();
  const unique: DocMark[] = [];
  for (const mark of marks) {
    if (seen.has(mark.type)) continue;
    seen.add(mark.type);
    unique.push(mark);
  }
  unique.sort((left, right) => (markRank[left.type] ?? 99) - (markRank[right.type] ?? 99));
  return unique;
};

const mergeText = (nodes: DocInlineNode[], text: string, marks: DocMark[]): void => {
  if (text.length === 0) return;
  const normalized = normalizeMarks(marks);
  const last = nodes[nodes.length - 1];
  if (last !== undefined && last.type === "text" && markKey(last.marks ?? []) === markKey(normalized)) {
    last.text += text;
    return;
  }
  nodes.push({ type: "text", text, ...(normalized.length === 0 ? {} : { marks: normalized }) });
};

type InlineImageRequest = {
  src: string;
  alt: string;
  title: string | null;
  line: number;
  altFormats: string[];
};

type InlineConversion = {
  nodes: DocInlineNode[];
  images: InlineImageRequest[];
};

const collectUnsupportedLinks = (ctx: ConversionContext, text: string, nodeId: string, line: number): void => {
  const pattern = /\[[^\]]*\]\(([A-Za-z][A-Za-z0-9+.-]*):[^)]*\)/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const scheme = (match[1] as string).toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") {
      ctx.losses.push({
        nodeId,
        kind: "link_scheme",
        reason: "unsupported_link_scheme",
        detail: { scheme, line, snippet: match[0] },
      });
    }
    match = pattern.exec(text);
  }
};

const decodedImageAlt = (token: MdToken): string => {
  const children = token.children ?? [];
  if (children.length === 0) return token.content;
  let out = "";
  for (const child of children) {
    if (child.type === "text" || child.type === "code_inline") out += child.content;
    else if (child.type === "softbreak" || child.type === "hardbreak") out += "\n";
    else if (child.type === "image") out += decodedImageAlt(child);
    else if (child.children !== null) out += decodedImageAlt(child);
    else out += child.content;
  }
  return out;
};

const altFormatsOf = (token: MdToken): string[] => {
  const formats: string[] = [];
  const add = (format: string): void => {
    if (!formats.includes(format)) formats.push(format);
  };
  const visit = (node: MdToken): void => {
    if (node.type === "strong_open" || node.type === "strong_close") add("bold");
    else if (node.type === "em_open" || node.type === "em_close") add("italic");
    else if (node.type === "s_open" || node.type === "s_close") add("strike");
    else if (node.type === "code_inline") add("code");
    if (node.children !== null) for (const child of node.children) visit(child);
  };
  for (const child of token.children ?? []) visit(child);
  return formats;
};

const convertInlineTokens = (
  ctx: ConversionContext,
  token: MdToken,
  nodeId: string,
  stripCheckbox: boolean,
): InlineConversion => {
  const children = token.children ?? [];
  const nodes: DocInlineNode[] = [];
  const images: InlineImageRequest[] = [];
  const markStack: DocMark[][] = [[]];
  let stripped: boolean = stripCheckbox ? false : true;
  const line = token.map === null ? 1 : token.map[0] + 1;
  for (const child of children) {
    const active = markStack[markStack.length - 1] as DocMark[];
    if (child.type === "text") {
      let content = child.content;
      if (!stripped && stripCheckbox) {
        const match = /^\[([ xX])\](?:[ \t]+|$)/.exec(content);
        if (match !== null) {
          stripped = true;
          content = content.slice(match[0].length);
        }
      }
      if (content.length > 0) {
        collectUnsupportedLinks(ctx, content, nodeId, line);
        mergeText(nodes, content, active);
      }
      continue;
    }
    if (child.type === "softbreak") {
      mergeText(nodes, "\n", active);
      continue;
    }
    if (child.type === "hardbreak") {
      nodes.push({ type: "hardBreak" });
      continue;
    }
    if (child.type === "code_inline") {
      const marks = active.some((mark) => mark.type === "code") ? active : [...active, { type: "code" as const }];
      mergeText(nodes, child.content, marks);
      continue;
    }
    if (child.type === "strong_open") {
      markStack.push(normalizeMarks([...active, { type: "bold" }]));
      continue;
    }
    if (child.type === "em_open") {
      markStack.push(normalizeMarks([...active, { type: "italic" }]));
      continue;
    }
    if (child.type === "s_open") {
      markStack.push(normalizeMarks([...active, { type: "strike" }]));
      continue;
    }
    if (child.type === "link_open") {
      const href = attrOf(child, "href");
      const title = attrOf(child, "title");
      if (href === null || !isSafeHref(href)) {
        throwFailure("unsupported_markdown_construct", pointerOf("/document/text", line), {
          tabId: ctx.tabId,
          line,
          detail: { construct: "link", reason: "unsafe_href" },
        });
      }
      const safeHref = href as string;
      markStack.push(normalizeMarks([...active, { type: "link", attrs: { href: safeHref, title } }]));
      continue;
    }
    if (
      child.type === "strong_close" ||
      child.type === "em_close" ||
      child.type === "s_close" ||
      child.type === "link_close"
    ) {
      if (markStack.length > 1) markStack.pop();
      continue;
    }
    if (child.type === "image") {
      const src = attrOf(child, "src");
      if (src === null || src.trim().length === 0) {
        throwFailure("unresolved_image", pointerOf("/document/text", line), {
          tabId: ctx.tabId,
          line,
          detail: { reason: "missing_src" },
        });
      }
      images.push({
        src: src as string,
        alt: decodedImageAlt(child),
        title: attrOf(child, "title"),
        line,
        altFormats: altFormatsOf(child),
      });
      continue;
    }
    if (child.type === "html_inline") {
      throwFailure("unsupported_markdown_construct", pointerOf("/document/text", line), {
        tabId: ctx.tabId,
        line,
        detail: { construct: "html_inline" },
      });
    }
    throwFailure("unsupported_markdown_construct", pointerOf("/document/text", line), {
      tabId: ctx.tabId,
      line,
      detail: { construct: child.type },
    });
  }
  return { nodes, images };
};

const resolveImage = (ctx: ConversionContext, request: InlineImageRequest, nodeId: string): DocImageNode["attrs"] => {
  let resolved: DocResolvedImage | null | undefined;
  if (ctx.resolveImage !== undefined) {
    resolved = ctx.resolveImage({ src: request.src, alt: request.alt, title: request.title });
    if (resolved === null || resolved === undefined) {
      throwFailure("unresolved_image", pointerOf("/document/text", request.line), {
        tabId: ctx.tabId,
        line: request.line,
        detail: { src: request.src },
      });
    }
  } else if (ctx.assets !== undefined && request.src in ctx.assets) {
    resolved = ctx.assets[request.src];
  } else if (request.src.startsWith(DOC_IMAGE_LOCATOR_PREFIX)) {
    const candidate = request.src.slice(DOC_IMAGE_LOCATOR_PREFIX.length);
    if (/^[0-9a-f]{64}$/.test(candidate)) resolved = { sha256: candidate };
  }
  if (resolved === undefined || resolved === null) {
    throwFailure("unresolved_image", pointerOf("/document/text", request.line), {
      tabId: ctx.tabId,
      line: request.line,
      detail: { src: request.src },
    });
  }
  const image = resolved as DocResolvedImage;
  if (!/^[0-9a-f]{64}$/.test(image.sha256)) {
    throwFailure("unresolved_image", pointerOf("/document/text", request.line), {
      tabId: ctx.tabId,
      line: request.line,
      detail: { src: request.src, reason: "invalid_sha256" },
    });
  }
  const alignment = image.alignment ?? null;
  if (alignment !== null && alignment !== "left" && alignment !== "center" && alignment !== "right") {
    throwFailure("unresolved_image", pointerOf("/document/text", request.line), {
      tabId: ctx.tabId,
      line: request.line,
      detail: { src: request.src, reason: "invalid_alignment" },
    });
  }
  const width = image.width ?? null;
  if (request.altFormats.length > 0) {
    ctx.losses.push({
      nodeId,
      kind: "image_alt_formatting",
      reason: "alt_formatting_not_representable",
      detail: { formats: request.altFormats },
    });
  }
  return {
    nodeId,
    kind: "asset",
    sha256: image.sha256,
    alt: request.alt,
    caption: request.title,
    width,
    alignment,
  };
};

const parseParagraphBlocks = (
  ctx: ConversionContext,
  tokens: MdToken[],
  inlineIndex: number,
  nodeId: string,
): DocBlockNode[] => {
  const inlineToken = tokens[inlineIndex] as MdToken;
  const strip = ctx.taskStrips.has(inlineIndex);
  const converted = convertInlineTokens(ctx, inlineToken, nodeId, strip);
  const line = inlineToken.map === null ? 1 : inlineToken.map[0] + 1;
  if (converted.images.length > 0) {
    const textOnly = converted.nodes.some((node) => node.type !== "text" || node.text.trim().length > 0);
    if (converted.images.length === 1 && !textOnly) {
      const request = converted.images[0] as InlineImageRequest;
      const attrs = resolveImage(ctx, request, nodeId);
      const paragraphToken = tokens[inlineIndex - 1] as MdToken;
      const range = mapRange(paragraphToken) ?? mapRange(inlineToken);
      if (range !== null && ctx.suppressAnchorMeta === 0) {
        ctx.meta.set(nodeId, { type: "image", startLine: range.startLine, endLine: range.endLine });
      }
      return [{ type: "image", attrs }];
    }
    throwFailure("inline_image_not_representable", pointerOf("/document/text", line), {
      tabId: ctx.tabId,
      nodeId,
      line,
      detail: { images: converted.images.length },
    });
  }
  return [{ type: "paragraph", attrs: { nodeId }, content: converted.nodes }];
};

const plainTextOfInline = (token: MdToken): string => {
  let text = "";
  let stripNext = false;
  for (const child of token.children ?? []) {
    if (child.type === "text" || child.type === "code_inline") {
      let content = child.content;
      if (stripNext) {
        const match = /^\[([ xX])\](?:[ \t]+|$)/.exec(content);
        if (match !== null) content = content.slice(match[0].length);
        stripNext = false;
      }
      text += content;
    } else if (child.type === "softbreak" || child.type === "hardbreak") {
      text += " ";
    } else if (child.type === "image") {
      text += child.content;
    }
  }
  return text;
};

const parseTableCellTokens = (
  ctx: ConversionContext,
  tokens: MdToken[],
  state: { index: number },
  expected: "th" | "td",
): { inlineToken: MdToken; inlineIndex: number; alignment: DocImageAlignment | null; plain: string } => {
  const open = tokens[state.index];
  if (open === undefined || open.type !== `${expected}_open`) {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: "table_cell", expected },
    });
  }
  const style = attrOf(open as MdToken, "style") ?? "";
  const alignMatch = /text-align\s*:\s*(left|center|right)/.exec(style);
  const alignment = alignMatch === null ? null : (alignMatch[1] as DocImageAlignment);
  state.index += 1;
  const inlineToken = tokens[state.index];
  const inlineIndex = state.index;
  if (inlineToken === undefined || inlineToken.type !== "inline") {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: "table_cell_content" },
    });
  }
  state.index += 1;
  const close = tokens[state.index];
  if (close === undefined || close.type !== `${expected}_close`) {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: "table_cell_close" },
    });
  }
  state.index += 1;
  return { inlineToken, inlineIndex, alignment, plain: plainTextOfInline(inlineToken) };
};

type ParsedTableCell = {
  inlineToken: MdToken;
  inlineIndex: number;
  alignment: DocImageAlignment | null;
  plain: string;
};

const parseTableToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocTableNode => {
  const tableOpen = tokens[state.index] as MdToken;
  const tableLine = tableOpen.map === null ? undefined : tableOpen.map[0] + 1;
  const tableNodeId = allocateNodeId(ctx, "/document/text", tableLine);
  recordMeta(ctx, tableNodeId, "table", tableOpen);
  state.index += 1;
  const consume = (type: string): MdToken => {
    const token = tokens[state.index];
    if (token === undefined || token.type !== type) {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        detail: { construct: "table", expected: type, actual: token?.type ?? null },
      });
    }
    state.index += 1;
    return token as MdToken;
  };
  const parseRow = (expected: "th" | "td"): { cells: ParsedTableCell[]; rowId: string } => {
    const trOpen = consume("tr_open");
    const rowId = allocateNodeId(ctx, "/document/text", trOpen.map === null ? undefined : trOpen.map[0] + 1);
    const cells: ParsedTableCell[] = [];
    while (tokens[state.index]?.type === `${expected}_open`) {
      cells.push(parseTableCellTokens(ctx, tokens, state, expected));
    }
    consume("tr_close");
    return { cells, rowId };
  };
  consume("thead_open");
  const header = parseRow("th");
  consume("thead_close");
  const bodyRows: { cells: ParsedTableCell[]; rowId: string }[] = [];
  if (tokens[state.index]?.type === "tbody_open") {
    state.index += 1;
    while (tokens[state.index]?.type === "tr_open") bodyRows.push(parseRow("td"));
    consume("tbody_close");
  }
  consume("table_close");
  if (header.cells.length === 0) {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: "empty_table_header" },
    });
  }
  const columns: DocColumn[] = header.cells.map((cell, index) => ({
    key: `c${index + 1}`,
    label: cell.plain,
    type: "text",
    formula: null,
    ...(cell.alignment === null ? {} : { alignment: cell.alignment }),
  }));
  ctx.suppressAnchorMeta += 1;
  const headerCells: DocTableHeaderNode[] = header.cells.map((cell) => {
    const line = cell.inlineToken.map === null ? 1 : cell.inlineToken.map[0] + 1;
    const cellId = allocateNodeId(ctx, "/document/text", line);
    const content = parseParagraphBlocks(ctx, tokens, cell.inlineIndex, allocateNodeId(ctx, "/document/text", line));
    return { type: "tableHeader", attrs: { nodeId: cellId }, content };
  });
  const rows: DocTableRowNode[] = [{ type: "tableRow", attrs: { nodeId: header.rowId }, content: headerCells }];
  for (const row of bodyRows) {
    const cells: DocTableCellNode[] = row.cells.map((cell) => {
      const line = cell.inlineToken.map === null ? 1 : cell.inlineToken.map[0] + 1;
      const cellId = allocateNodeId(ctx, "/document/text", line);
      const content = parseParagraphBlocks(ctx, tokens, cell.inlineIndex, allocateNodeId(ctx, "/document/text", line));
      return { type: "tableCell", attrs: { nodeId: cellId }, content };
    });
    rows.push({ type: "tableRow", attrs: { nodeId: row.rowId }, content: cells });
  }
  ctx.suppressAnchorMeta -= 1;
  return { type: "table", attrs: { nodeId: tableNodeId, columns }, content: rows };
};

const parseListToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocBlockNode[] => {
  const open = tokens[state.index] as MdToken;
  const ordered = open.type === "ordered_list_open";
  const closeType = ordered ? "ordered_list_close" : "bullet_list_close";
  const startAttr = attrOf(open, "start");
  const start = startAttr === null ? 1 : Number(startAttr);
  state.index += 1;
  const items: { node: DocTaskItemNode | DocListItemNode; task: boolean }[] = [];
  while (tokens[state.index]?.type === "list_item_open") {
    const itemOpen = tokens[state.index] as MdToken;
    const itemLine = itemOpen.map === null ? 1 : itemOpen.map[0] + 1;
    const firstInlineIndex = peekFirstInlineIndex(tokens, state.index + 1);
    let checked: " " | "x" | null = null;
    if (firstInlineIndex !== null) {
      const inlineToken = tokens[firstInlineIndex] as MdToken;
      const firstText = (inlineToken.children ?? []).find((child) => child.type === "text");
      const match = firstText === undefined ? null : /^\[([ xX])\](?:[ \t]+|$)/.exec(firstText.content);
      if (match !== null) {
        checked = match[1] as " " | "x";
        ctx.taskStrips.set(firstInlineIndex, checked);
      }
    }
    if (checked !== null && ordered) {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        line: itemLine,
        detail: { construct: "ordered_task_list" },
      });
    }
    state.index += 1;
    const itemNodeId = allocateNodeId(ctx, "/document/text", itemLine);
    ctx.suppressAnchorMeta += 1;
    const content = parseBlockSequence(ctx, tokens, state, new Set(["list_item_close"]));
    ctx.suppressAnchorMeta -= 1;
    const close = tokens[state.index];
    if (close === undefined || close.type !== "list_item_close") {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        detail: { construct: "list_item_close" },
      });
    }
    state.index += 1;
    if (content.length === 0)
      content.push({
        type: "paragraph",
        attrs: { nodeId: allocateNodeId(ctx, "/document/text", itemLine) },
        content: [],
      });
    if (checked === null) {
      recordMeta(ctx, itemNodeId, "listItem", itemOpen);
      items.push({ node: { type: "listItem", attrs: { nodeId: itemNodeId }, content }, task: false });
    } else {
      recordMeta(ctx, itemNodeId, "taskItem", itemOpen);
      items.push({
        node: { type: "taskItem", attrs: { nodeId: itemNodeId, checked: checked !== " " }, content },
        task: true,
      });
    }
  }
  const close = tokens[state.index];
  if (close === undefined || close.type !== closeType) {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: closeType },
    });
  }
  state.index += 1;
  if (items.length === 0) return [];
  if (ordered) {
    const content = items.map((item) => item.node as DocListItemNode);
    const listNodeId = allocateNodeId(ctx, "/document/text", open.map === null ? undefined : open.map[0] + 1);
    return [
      {
        type: "orderedList",
        attrs: { nodeId: listNodeId, start: Number.isSafeInteger(start) && start >= 1 ? start : 1 },
        content,
      },
    ];
  }
  const blocks: DocBlockNode[] = [];
  let index = 0;
  while (index < items.length) {
    const task = items[index]?.task === true;
    const run: typeof items = [];
    while (index < items.length && (items[index]?.task === true) === task) {
      run.push(items[index] as (typeof items)[number]);
      index += 1;
    }
    const listNodeId = allocateNodeId(ctx, "/document/text", open.map === null ? undefined : open.map[0] + 1);
    if (task) {
      blocks.push({
        type: "taskList",
        attrs: { nodeId: listNodeId },
        content: run.map((item) => item.node as DocTaskItemNode),
      });
    } else {
      blocks.push({
        type: "bulletList",
        attrs: { nodeId: listNodeId },
        content: run.map((item) => item.node as DocListItemNode),
      });
    }
  }
  return blocks;
};

const peekFirstInlineIndex = (tokens: MdToken[], from: number): number | null => {
  for (let index = from; index < tokens.length; index += 1) {
    const token = tokens[index] as MdToken;
    if (token.type === "inline") return index;
    if (token.type === "list_item_open" || token.type === "bullet_list_open" || token.type === "ordered_list_open") {
      return null;
    }
    if (token.type === "list_item_close") return null;
  }
  return null;
};

const parseBlockSequence = (
  ctx: ConversionContext,
  tokens: MdToken[],
  state: { index: number },
  stopTypes: Set<string>,
): DocBlockNode[] => {
  const out: DocBlockNode[] = [];
  while (state.index < tokens.length) {
    const token = tokens[state.index] as MdToken;
    if (stopTypes.has(token.type)) break;
    const parsed = parseBlockToken(ctx, tokens, state);
    out.push(...parsed);
  }
  return out;
};

const parseFenceLanguage = (info: string): string | null => {
  const trimmed = info.trim();
  if (trimmed.length === 0) return null;
  const first = trimmed.split(/\s+/)[0] ?? "";
  return /^[A-Za-z0-9_+#.-]{1,32}$/.test(first) ? first : null;
};

const parseBlockToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocBlockNode[] => {
  const token = tokens[state.index] as MdToken;
  const line = token.map === null ? undefined : token.map[0] + 1;
  if (token.type === "heading_open") {
    const inlineToken = tokens[state.index + 1];
    const close = tokens[state.index + 2];
    if (
      inlineToken === undefined ||
      inlineToken.type !== "inline" ||
      close === undefined ||
      close.type !== "heading_close"
    ) {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        line,
        detail: { construct: "heading" },
      });
    }
    const headingInline = inlineToken as MdToken;
    const level = Number(token.tag.replace("h", ""));
    const nodeId = allocateNodeId(ctx, "/document/text", line);
    const converted = convertInlineTokens(ctx, headingInline, nodeId, false);
    if (converted.images.length > 0) {
      throwFailure("inline_image_not_representable", "/document/text", {
        tabId: ctx.tabId,
        nodeId,
        line: line ?? 1,
        detail: { construct: "heading_image" },
      });
    }
    recordMeta(ctx, nodeId, "heading", token);
    state.index += 3;
    return [{ type: "heading", attrs: { nodeId, level }, content: converted.nodes }];
  }
  if (token.type === "paragraph_open") {
    const inlineToken = tokens[state.index + 1];
    const close = tokens[state.index + 2];
    if (
      inlineToken === undefined ||
      inlineToken.type !== "inline" ||
      close === undefined ||
      close.type !== "paragraph_close"
    ) {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        line,
        detail: { construct: "paragraph" },
      });
    }
    const nodeId = allocateNodeId(ctx, "/document/text", line);
    const inlineIndex = state.index + 1;
    const blocks = parseParagraphBlocks(ctx, tokens, inlineIndex, nodeId);
    const block = blocks[0] as DocBlockNode;
    if (block.type === "paragraph") {
      recordMeta(ctx, nodeId, "paragraph", token);
    }
    state.index += 3;
    return blocks;
  }
  if (token.type === "blockquote_open") {
    const firstOpen = tokens[state.index + 1];
    const firstInline = tokens[state.index + 2];
    const firstClose = tokens[state.index + 3];
    if (
      firstOpen?.type === "paragraph_open" &&
      firstInline?.type === "inline" &&
      firstClose?.type === "paragraph_close"
    ) {
      const plain = plainTextOfInline(firstInline).trim();
      const marker = plain.includes("\n") ? null : parseDocRichMarker(plain);
      if (marker !== null) {
        const isCallout = marker.kind === "callout";
        const richId = allocateNodeId(ctx, "/document/text", line);
        state.index += 1;
        if (tokens[state.index]?.type === "paragraph_open" && tokens[state.index + 2]?.type === "paragraph_close") {
          state.index += 3;
        }
        ctx.suppressAnchorMeta += 1;
        const content = parseBlockSequence(ctx, tokens, state, new Set(["blockquote_close"]));
        ctx.suppressAnchorMeta -= 1;
        const close = tokens[state.index];
        if (close === undefined || close.type !== "blockquote_close") {
          throwFailure("unsupported_markdown_construct", "/document/text", {
            tabId: ctx.tabId,
            line,
            detail: { construct: "blockquote_close" },
          });
        }
        state.index += 1;
        if (content.length === 0) {
          content.push({
            type: "paragraph",
            attrs: { nodeId: allocateNodeId(ctx, "/document/text", line) },
            content: [],
          });
        }
        if (isCallout && marker.kind === "callout") {
          recordMeta(ctx, richId, "callout", token);
          return [
            {
              type: "callout",
              attrs: { nodeId: richId, kind: marker.calloutKind, title: marker.title },
              content,
            },
          ];
        }
        if (marker.kind === "toggle") {
          recordMeta(ctx, richId, "toggle", token);
          return [
            {
              type: "toggle",
              attrs: { nodeId: richId, open: marker.open, title: marker.title },
              content,
            },
          ];
        }
      }
    }
    const nodeId = allocateNodeId(ctx, "/document/text", line);
    state.index += 1;
    ctx.suppressAnchorMeta += 1;
    const content = parseBlockSequence(ctx, tokens, state, new Set(["blockquote_close"]));
    ctx.suppressAnchorMeta -= 1;
    const close = tokens[state.index];
    if (close === undefined || close.type !== "blockquote_close") {
      throwFailure("unsupported_markdown_construct", "/document/text", {
        tabId: ctx.tabId,
        line,
        detail: { construct: "blockquote_close" },
      });
    }
    state.index += 1;
    recordMeta(ctx, nodeId, "blockquote", token);
    return [{ type: "blockquote", attrs: { nodeId }, content }];
  }
  if (token.type === "bullet_list_open" || token.type === "ordered_list_open") {
    return parseListToken(ctx, tokens, state);
  }
  if (token.type === "fence" || token.type === "code_block") {
    const nodeId = allocateNodeId(ctx, "/document/text", line);
    let content = token.content;
    if (content.endsWith("\n")) content = content.slice(0, -1);
    const language = token.type === "fence" ? parseFenceLanguage(token.info) : null;
    const lower = language?.toLowerCase() ?? "";
    if (lower === "mermaid") {
      recordMeta(ctx, nodeId, "mermaidBlock", token);
      state.index += 1;
      return [{ type: "mermaidBlock", attrs: { nodeId, source: content } }];
    }
    if (lower === "math") {
      recordMeta(ctx, nodeId, "mathBlock", token);
      state.index += 1;
      return [{ type: "mathBlock", attrs: { nodeId, source: content } }];
    }
    if (token.type === "fence" && token.info.trim().length > 0 && language === null) {
      ctx.losses.push({
        nodeId,
        kind: "code_fence_info",
        reason: "fence_info_not_language_token",
        detail: { info: token.info.trim(), line: line ?? 1 },
      });
    } else if (token.type === "fence" && language !== null && token.info.trim() !== language) {
      ctx.losses.push({
        nodeId,
        kind: "code_fence_info",
        reason: "fence_info_extra_attributes",
        detail: { info: token.info.trim(), line: line ?? 1 },
      });
    }
    recordMeta(ctx, nodeId, "codeBlock", token);
    state.index += 1;
    return [
      {
        type: "codeBlock",
        attrs: { nodeId, language },
        content: content.length === 0 ? [] : [{ type: "text", text: content }],
      },
    ];
  }
  if (token.type === "hr") {
    const nodeId = allocateNodeId(ctx, "/document/text", line);
    recordMeta(ctx, nodeId, "horizontalRule", token);
    state.index += 1;
    return [{ type: "horizontalRule", attrs: { nodeId } }];
  }
  if (token.type === "table_open") {
    return [parseTableToken(ctx, tokens, state)];
  }
  if (token.type === "html_block") {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      line: line ?? 1,
      detail: { construct: "html_block" },
    });
  }
  throwFailure("unsupported_markdown_construct", "/document/text", {
    tabId: ctx.tabId,
    line,
    detail: { construct: token.type },
  });
};

export function markdownToDoc(
  text: string,
  options: DocMarkdownConversionOptions = {},
): DocConversionResult<MarkdownToDocValue> {
  try {
    if (typeof text !== "string") return failure("invalid_unicode", "/document/text");
    const unicodeError = checkSourceText(text);
    if (unicodeError !== null) return unicodeError;
    const tabId = options.tabId ?? "main";
    const ctx: ConversionContext = {
      artifactId: options.artifactId ?? "import",
      tabId,
      taken: new Set<string>(),
      mint: options.mintNodeId ?? (() => generateDocNodeId()),
      assets: options.assets,
      resolveImage: options.resolveImage,
      losses: [],
      meta: new Map(),
      taskStrips: new Map(),
      suppressAnchorMeta: 0,
    };
    const parsedTokens: unknown = markdownParser.parse(text, {});
    const tokens = parsedTokens as MdToken[];
    const state = { index: 0 };
    const content = parseBlockSequence(ctx, tokens, state, new Set());
    if (state.index !== tokens.length) {
      return failure("unsupported_markdown_construct", "/document/text", {
        tabId,
        detail: { unconsumed: tokens.length - state.index },
      });
    }
    const validated = validateDocState(
      {
        formatVersion: DOC_FORMAT_VERSION,
        kind: "doc",
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
      },
      {
        tabId,
        ...(options.limits === undefined ? {} : { limits: options.limits }),
      },
    );
    if (!validated.ok) {
      return failure("validation_failed", validated.error.pointer, {
        tabId,
        validation: validated.error,
      });
    }
    return { ok: true, value: { state: validated.value, losses: ctx.losses } };
  } catch (caught) {
    if (caught instanceof ConversionFailure) return caught.result;
    throw caught;
  }
}

const LINE_SPACE_ENTITY = "&#32;";
const LINE_TAB_ENTITY = "&#9;";

type EscapedInline = { text: string; lineStart: boolean };

const escapeInlineTextState = (text: string, table: boolean, initialLineStart: boolean): EscapedInline => {
  let out = "";
  let lineStart = initialLineStart;
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    if (char === "\n") {
      out += "\n";
      lineStart = true;
      index += 1;
      continue;
    }
    if (lineStart && (char === " " || char === "\t")) {
      while (index < text.length && (text[index] === " " || text[index] === "\t")) {
        out += text[index] === " " ? LINE_SPACE_ENTITY : LINE_TAB_ENTITY;
        index += 1;
      }
      lineStart = false;
      continue;
    }
    if (char === "\\" || "`*_~[]<>!&".includes(char) || (table && char === "|")) {
      out += `\\${char}`;
      lineStart = false;
      index += 1;
      continue;
    }
    if (lineStart && (char === "#" || char === "-" || char === "=" || char === "+")) {
      out += `\\${char}`;
      lineStart = false;
      index += 1;
      continue;
    }
    if (lineStart && /[0-9]/.test(char)) {
      const rest = text.slice(index);
      const ordered = /^([0-9]+)([.)])(\s|$)/.exec(rest);
      if (ordered !== null) {
        out += `${ordered[1]}\\${ordered[2]}`;
        index += (ordered[1] as string).length + 1;
        lineStart = false;
        continue;
      }
    }
    out += char;
    lineStart = false;
    index += 1;
  }
  return { text: out, lineStart };
};

const escapeInlineText = (text: string, table: boolean, initialLineStart = true): string =>
  escapeInlineTextState(text, table, initialLineStart).text;

const escapeCodeSpanText = (text: string): { text: string; hadNewline: boolean } => {
  const hadNewline = text.includes("\n");
  return { text: text.replace(/\n/g, " "), hadNewline };
};

const protectTablePipes = (text: string): string => {
  if (!text.includes("|")) return text;
  let out = "";
  for (const char of text) out += char === "|" ? "\\|" : char;
  return out;
};

const formatCodeSpan = (text: string, table: boolean): string => {
  const content = table ? protectTablePipes(text) : text;
  let longest = 0;
  for (const match of content.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(Math.max(1, longest + 1));
  const needsPadding =
    content.startsWith("`") || content.endsWith("`") || content.startsWith(" ") || content.endsWith(" ");
  return needsPadding ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
};

const formatLinkDestination = (href: string, table: boolean): string => {
  const destination = /[()<>]/.test(href) ? `<${href.replace(/>/g, "%3E")}>` : href;
  return table ? protectTablePipes(destination) : destination;
};

const escapeTitle = (title: string, table: boolean): string => {
  const escaped = title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return table ? protectTablePipes(escaped) : escaped;
};

const serializeInline = (
  content: readonly DocInlineNode[],
  parentNodeId: string,
  losses: DocConversionLoss[],
  table: boolean,
): string => {
  let out = "";
  let lineStart = true;
  for (const node of content) {
    if (node.type === "text") {
      const marks = node.marks ?? [];
      const code = marks.find((mark) => mark.type === "code");
      let segment: string;
      if (code !== undefined) {
        const escaped = escapeCodeSpanText(node.text);
        if (escaped.hadNewline) {
          losses.push({ nodeId: parentNodeId, kind: "code_span", reason: "newline_in_code_span_replaced" });
        }
        segment = formatCodeSpan(escaped.text, table);
        lineStart = false;
      } else {
        const escaped = escapeInlineTextState(node.text, table, lineStart);
        segment = escaped.text;
        lineStart = escaped.lineStart;
      }
      for (const mark of marks) {
        if (mark.type === "strike") segment = `~~${segment}~~`;
        else if (mark.type === "italic") segment = `*${segment}*`;
        else if (mark.type === "bold") segment = `**${segment}**`;
        else if (
          mark.type === "underline" ||
          mark.type === "highlight" ||
          mark.type === "subscript" ||
          mark.type === "superscript"
        ) {
          losses.push({
            nodeId: parentNodeId,
            kind: "inline_format",
            reason: "inline_format_not_gfm",
            detail: { mark: mark.type },
          });
        }
      }
      const link = marks.find((mark) => mark.type === "link");
      if (link !== undefined && link.type === "link") {
        const destination = formatLinkDestination(link.attrs.href, table);
        const title = link.attrs.title === null ? "" : ` "${escapeTitle(link.attrs.title, table)}"`;
        segment = `[${segment}](${destination}${title})`;
      }
      if (segment.length > 0 && !segment.endsWith("\n")) lineStart = false;
      out += segment;
      continue;
    }
    if (node.type === "hardBreak") {
      out += "\\\n";
      lineStart = true;
      continue;
    }
    if (node.type === "date") {
      losses.push({ nodeId: node.attrs.nodeId, kind: "date", reason: "date_not_gfm" });
      const escaped = escapeInlineTextState(docDateLabel(node.attrs.start, node.attrs.end), table, lineStart);
      out += escaped.text;
      lineStart = escaped.lineStart;
      continue;
    }
    if (node.type === "mention") {
      losses.push({ nodeId: node.attrs.nodeId, kind: "mention", reason: "mention_not_gfm" });
      const escaped = escapeInlineTextState(`@${node.attrs.label}`, table, lineStart);
      out += escaped.text;
      lineStart = escaped.lineStart;
      continue;
    }
    if (node.type === "localSelect") {
      losses.push({ nodeId: node.attrs.nodeId, kind: "local_select", reason: "local_select_not_gfm" });
      const escaped = escapeInlineTextState(node.attrs.values.join(", "), table, lineStart);
      out += escaped.text;
      lineStart = escaped.lineStart;
      continue;
    }
    if (node.type === "mathInline") {
      losses.push({ nodeId: node.attrs.nodeId, kind: "math_inline", reason: "math_not_gfm" });
      out += `$${escapeInlineText(node.attrs.source, table, false)}$`;
      lineStart = false;
      continue;
    }
    if (node.type === "internalRef") {
      losses.push({ nodeId: node.attrs.nodeId, kind: "internal_ref", reason: "internal_ref_not_gfm" });
      const escaped = escapeInlineTextState(
        node.attrs.label.length > 0 ? node.attrs.label : node.attrs.targetNodeId,
        table,
        lineStart,
      );
      out += escaped.text;
      lineStart = escaped.lineStart;
    }
  }
  return out;
};

const fenceFor = (content: string): string => {
  let longest = 0;
  for (const match of content.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
};

const serializeFencedBlock = (info: string, content: string): string => {
  const fence = fenceFor(content);
  if (content.length === 0) return `${fence}${info}\n${fence}`;
  return `${fence}${info}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`;
};

const serializeImage = (node: DocImageNode, losses: DocConversionLoss[], table: boolean): string => {
  const attrs = node.attrs;
  losses.push({ nodeId: attrs.nodeId, kind: "image_asset", reason: "asset_sha256_locator_not_source_url" });
  if (attrs.alignment !== null) {
    losses.push({
      nodeId: attrs.nodeId,
      kind: "image_alignment",
      reason: "alignment_not_represented_in_gfm",
      detail: { alignment: attrs.alignment },
    });
  }
  if (attrs.width !== null) {
    losses.push({
      nodeId: attrs.nodeId,
      kind: "image_width",
      reason: "width_not_represented_in_gfm",
      detail: { width: attrs.width },
    });
  }
  if (attrs.link !== undefined && attrs.link !== null) {
    losses.push({
      nodeId: attrs.nodeId,
      kind: "image_link",
      reason: "link_not_represented_in_gfm",
      detail: { link: attrs.link },
    });
  }
  const alt = escapeInlineTextState(attrs.alt, table, false).text;
  const title = attrs.caption === null ? "" : ` "${escapeTitle(attrs.caption, table)}"`;
  return `![${alt}](${DOC_IMAGE_LOCATOR_PREFIX}${attrs.sha256}${title})`;
};

const escapeTableCellText = (text: string): string =>
  text.replace(/\n/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

const flattenCellContent = (cell: DocTableCellNode | DocTableHeaderNode, losses: DocConversionLoss[]): string => {
  if (cell.content.length === 1 && cell.content[0]?.type === "paragraph") {
    return serializeInline(cell.content[0].content, cell.content[0].attrs.nodeId, losses, true);
  }
  losses.push({
    nodeId: cell.attrs.nodeId,
    kind: "table_cell_blocks",
    reason: "block_structure_not_represented_in_gfm_cell",
  });
  const parts: string[] = [];
  for (const block of cell.content) {
    if (block.type === "paragraph") {
      parts.push(serializeInline(block.content, block.attrs.nodeId, losses, true));
    } else if (block.type === "heading") {
      parts.push(serializeInline(block.content, block.attrs.nodeId, losses, true));
    } else if (block.type === "codeBlock") {
      parts.push(escapeTableCellText(block.content.map((child) => child.text).join("")));
    } else if (block.type === "image") {
      parts.push(serializeImage(block, losses, true).replace(/\n/g, " "));
    } else {
      parts.push(escapeTableCellText(plainTextOfDocNode(block)));
    }
  }
  return parts.filter((part) => part.length > 0).join(" ");
};

const columnDelimiter = (column: DocColumn): string => {
  if (column.alignment === "left") return ":---";
  if (column.alignment === "center") return ":---:";
  if (column.alignment === "right") return "---:";
  return "---";
};

const plainTextOfDocNode = (node: unknown): string => {
  if (!isPlainObject(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(plainTextOfDocNode).join("");
};

const serializeTable = (node: DocTableNode, losses: DocConversionLoss[]): string => {
  const columns = node.attrs.columns;
  for (const column of columns) {
    if (column.type !== "text" || column.formula !== null) {
      losses.push({
        nodeId: node.attrs.nodeId,
        kind: "table_column",
        reason: "column_semantics_not_represented_in_gfm",
        detail: { key: column.key, type: column.type, formula: column.formula },
      });
    }
    if (column.width !== undefined) {
      losses.push({
        nodeId: node.attrs.nodeId,
        kind: "table_column",
        reason: "column_width_not_represented_in_gfm",
        detail: { key: column.key, width: column.width },
      });
    }
  }
  const grid = buildDocTableGrid(node);
  const cellsGrid: string[][] = Array.from({ length: grid.rowCount }, () =>
    Array.from({ length: grid.columnCount }, () => ""),
  );
  for (const entry of grid.cells) {
    if (entry.rowSpan > 1 || entry.colSpan > 1) {
      losses.push({
        nodeId: entry.nodeId,
        kind: "table_cell_span",
        reason: "merged_cells_not_represented_in_gfm",
        detail: { rowSpan: entry.rowSpan, colSpan: entry.colSpan },
      });
    }
    const row = cellsGrid[entry.rowIndex];
    if (row !== undefined) {
      row[entry.columnIndex] = flattenCellContent(entry.cell as DocTableCellNode | DocTableHeaderNode, losses);
    }
  }
  const headerCells = cellsGrid[0] ?? Array.from({ length: columns.length }, () => "");
  const lines: string[] = [`| ${headerCells.join(" | ")} |`, `| ${columns.map(columnDelimiter).join(" | ")} |`];
  for (const row of cellsGrid.slice(1)) {
    lines.push(`| ${row.join(" | ")} |`);
  }
  return lines.join("\n");
};
const serializeListItemContent = (blocks: readonly DocBlockNode[], losses: DocConversionLoss[]): string => {
  let out = "";
  for (const [index, block] of blocks.entries()) {
    const rendered = serializeBlock(block, losses);
    if (index === 0) {
      out = rendered;
      continue;
    }
    const isList = block.type === "bulletList" || block.type === "orderedList" || block.type === "taskList";
    out += isList ? `\n${rendered}` : `\n\n${rendered}`;
  }
  return out;
};

const serializeList = (
  items: readonly (DocTaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocBlockNode[] })[],
  markerFor: (
    item: DocTaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocBlockNode[] },
    index: number,
  ) => string,
  indentFor: (
    item: DocTaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocBlockNode[] },
    index: number,
  ) => string,
  losses: DocConversionLoss[],
): string => {
  return items
    .map((item, index) => {
      const marker = markerFor(item, index);
      const inner = serializeListItemContent(item.content, losses);
      const lines = inner.split("\n");
      const indent = indentFor(item, index);
      return lines
        .map((line, lineIndex) => {
          if (lineIndex === 0) return `${marker}${line}`;
          if (line.length === 0) return "";
          return `${indent}${line}`;
        })
        .join("\n");
    })
    .join("\n");
};

const serializeTextAlignment = (
  nodeId: string,
  alignment: DocBlockNode extends infer _T ? "left" | "center" | "right" | undefined : never,
  losses: DocConversionLoss[],
): void => {
  if (alignment === undefined || alignment === "left") return;
  losses.push({
    nodeId,
    kind: "text_alignment",
    reason: "alignment_not_represented_in_gfm",
    detail: { alignment },
  });
};

const serializeBlock = (node: DocBlockNode, losses: DocConversionLoss[]): string => {
  if (node.type === "paragraph") {
    serializeTextAlignment(node.attrs.nodeId, node.attrs.alignment, losses);
    return serializeInline(node.content, node.attrs.nodeId, losses, false);
  }
  if (node.type === "heading") {
    serializeTextAlignment(node.attrs.nodeId, node.attrs.alignment, losses);
    const text = serializeInline(node.content, node.attrs.nodeId, losses, false);
    return `${"#".repeat(node.attrs.level)} ${text}`.trimEnd();
  }
  if (node.type === "blockquote") {
    const inner = serializeBlockList(node.content, losses);
    return inner
      .split("\n")
      .map((line) => (line.length === 0 ? ">" : `> ${line}`))
      .join("\n");
  }
  if (node.type === "callout" || node.type === "toggle") {
    const marker =
      node.type === "callout"
        ? docRichMarkerLine({ kind: "callout", calloutKind: node.attrs.kind, title: node.attrs.title })
        : docRichMarkerLine({ kind: "toggle", open: node.attrs.open, title: node.attrs.title });
    const inner = serializeBlockList(node.content, losses);
    const lines = [marker, ...(inner.length === 0 ? [] : ["", ...inner.split("\n")])];
    return lines.map((line) => (line.length === 0 ? ">" : `> ${line}`)).join("\n");
  }
  if (node.type === "bulletList") {
    return serializeList(
      node.content,
      () => "- ",
      () => "  ",
      losses,
    );
  }
  if (node.type === "orderedList") {
    return serializeList(
      node.content,
      (_item, index) => `${node.attrs.start + index}. `,
      (_item, index) => " ".repeat(`${node.attrs.start + index}. `.length),
      losses,
    );
  }
  if (node.type === "taskList") {
    return serializeList(
      node.content,
      (item) => {
        const checked = (item as DocTaskItemNode).attrs.checked;
        return checked ? "- [x] " : "- [ ] ";
      },
      () => "  ",
      losses,
    );
  }
  if (node.type === "codeBlock") {
    const text = node.content.map((child) => child.text).join("");
    return serializeFencedBlock(node.attrs.language ?? "", text);
  }
  if (node.type === "mermaidBlock") return serializeFencedBlock("mermaid", node.attrs.source);
  if (node.type === "mathBlock") {
    losses.push({ nodeId: node.attrs.nodeId, kind: "math_block", reason: "math_not_gfm" });
    return serializeFencedBlock("math", node.attrs.source);
  }
  if (node.type === "table") return serializeTable(node, losses);
  if (node.type === "image") return serializeImage(node, losses, false);
  if (node.type === "horizontalRule") return "---";
  return "";
};

const serializeBlockList = (blocks: readonly DocBlockNode[], losses: DocConversionLoss[]): string =>
  blocks
    .map((block) => serializeBlock(block, losses))
    .filter((block) => block.length > 0)
    .join("\n\n");

export function projectMarkdown(state: DocState, options: { limits?: Partial<DocLimits> } = {}): DocMarkdownProjection {
  const validation = validateDocState(state, options.limits === undefined ? {} : { limits: options.limits });
  if (!validation.ok) {
    throw new Error(`invalid doc state: ${validation.error.reason} at ${validation.error.pointer}`);
  }
  const losses: DocConversionLoss[] = [];
  const body = serializeBlockList(validation.value.doc.content, losses);
  return { markdown: body.length === 0 ? "" : `${body}\n`, losses };
}
