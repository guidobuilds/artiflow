import {
  Bookmark,
  Document as DocxDocument,
  ExternalHyperlink,
  HeadingLevel,
  InternalHyperlink,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  type ParagraphChild,
} from "docx";

import { validateDocV2State, type DocV2Limits, type DocV2State } from "./doc-v2.ts";
import { projectMarkdown } from "./doc-v2-markdown.ts";
import {
  buildDocV2ReadingModel,
  renderDocV2HtmlDocument,
  type DocV2HtmlDocumentOptions,
  type DocV2ReadingBlock,
  type DocV2ReadingInline,
  type DocV2ReadingLinkDecision,
  type DocV2ReadingRefDecision,
  type DocV2ReadingRenderOptions,
  type DocV2ReadingTableRow,
} from "./doc-v2-render.ts";
import { docV2SpecializedRenderOptions } from "./doc-v2-specialized.ts";
import { docV2DateLabel } from "./doc-v2-rich.ts";

export type DocV2ExportOptions = {
  limits?: Partial<DocV2Limits>;
  tabId?: string;
  tabs?: readonly { tabId: string; state: DocV2State }[];
  allowedTabIds?: readonly string[];
  resolveLink?: (link: { href: string; title: string | null; text: string }) => DocV2ReadingLinkDecision;
  resolveInternalRef?: (ref: { nodeId: string; targetNodeId: string; label: string }) => DocV2ReadingRefDecision;
  readonly [key: string]: unknown;
};

type PendingNode = {
  type?: string;
  text?: string;
  attrs?: { nodeId?: string; [key: string]: unknown };
  content?: PendingNode[];
  [key: string]: unknown;
};

const textOfNode = (node: PendingNode): string => {
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(textOfNode).join("");
};

const stripPendingNode = (node: PendingNode): PendingNode => {
  const copy: PendingNode = { ...node };
  if (Array.isArray(node.content)) {
    const next: PendingNode[] = [];
    for (const child of node.content) {
      if (typeof child.type === "string" && child.type !== "doc") {
        if (textOfNode(child).trimStart().startsWith("[!pending]")) continue;
        next.push(stripPendingNode(child));
      } else next.push(child);
    }
    copy.content = next;
  }
  return copy;
};

export const docV2ImageDigests = (state: DocV2State): ReadonlySet<string> => {
  const used = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const record = node as { type?: unknown; attrs?: unknown; content?: unknown };
    if (record.type === "image" && typeof record.attrs === "object" && record.attrs !== null) {
      const sha256 = (record.attrs as { sha256?: unknown }).sha256;
      if (typeof sha256 === "string") used.add(sha256);
    }
    if (Array.isArray(record.content)) for (const child of record.content) walk(child);
  };
  walk(state.doc);
  return used;
};

export function exportableDocV2State(state: DocV2State, limits?: Partial<DocV2Limits>): DocV2State {
  const root = state.doc as PendingNode;
  const stripped = stripPendingNode({ ...root, type: "doc", attrs: { schemaVersion: 1 } });
  const validated = validateDocV2State(
    { formatVersion: 2, kind: "doc", doc: stripped },
    limits === undefined ? {} : { limits },
  );
  if (!validated.ok) throw new Error(`invalid doc-v2 state after stripping pending blocks: ${validated.error.reason}`);
  return validated.value;
}

const nodeIdsIn = (node: PendingNode, into: Set<string>): void => {
  const attrs = node.attrs;
  if (attrs !== undefined && typeof attrs.nodeId === "string") into.add(attrs.nodeId);
  if (Array.isArray(node.content)) for (const child of node.content) nodeIdsIn(child, into);
};

export type DocV2SelectionResult =
  | { readonly ok: true; readonly value: DocV2State }
  | { readonly ok: false; readonly reason: "selection_empty" | "selection_invalid" | "validation" };

export function selectDocV2State(
  state: DocV2State,
  nodeIds: readonly string[],
  limits?: Partial<DocV2Limits>,
): DocV2SelectionResult {
  const wanted = new Set(nodeIds);
  if (wanted.size === 0) return { ok: false, reason: "selection_empty" };
  const known = new Set<string>();
  nodeIdsIn(state.doc, known);
  for (const nodeId of wanted) if (!known.has(nodeId)) return { ok: false, reason: "selection_invalid" };
  const content = state.doc.content.filter((block) => {
    const ids = new Set<string>();
    nodeIdsIn(block as PendingNode, ids);
    for (const id of wanted) if (ids.has(id)) return true;
    return false;
  });
  if (content.length === 0) return { ok: false, reason: "selection_empty" };
  const validated = validateDocV2State(
    { formatVersion: 2, kind: "doc", doc: { ...state.doc, content } },
    limits === undefined ? {} : { limits },
  );
  return validated.ok ? { ok: true, value: validated.value } : { ok: false, reason: "validation" };
}

const NODE_REF_HREF = /^#(n_[0-9a-f]{32})(?:$|[?#])/;

export function redactDocV2ExternalRefs(state: DocV2State, limits?: Partial<DocV2Limits>): DocV2State {
  const base = exportableDocV2State(state, limits);
  const known = new Set<string>();
  nodeIdsIn(base.doc as PendingNode, known);
  const walk = (node: PendingNode): PendingNode => {
    const copy: PendingNode = { ...node };
    if (copy.type === "internalRef") {
      const attrs = copy.attrs;
      const target = typeof attrs?.targetNodeId === "string" ? attrs.targetNodeId : "";
      if (!known.has(target)) {
        const label = typeof attrs?.label === "string" && attrs.label.length > 0 ? attrs.label : "";
        return { type: "text", text: label };
      }
    }
    if (copy.type === "text" && Array.isArray(copy.marks)) {
      const marks = (copy.marks as { type?: string; attrs?: { href?: string } }[]).filter((mark) => {
        if (mark.type !== "link") return true;
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        const match = NODE_REF_HREF.exec(href);
        return match === null || match[1] === undefined || known.has(match[1]);
      });
      copy.marks = marks;
    }
    if (Array.isArray(copy.content)) copy.content = copy.content.map(walk);
    return copy;
  };
  const redacted = walk({ ...(base.doc as PendingNode), type: "doc", attrs: { schemaVersion: 1 } });
  const validated = validateDocV2State(
    { formatVersion: 2, kind: "doc", doc: redacted },
    limits === undefined ? {} : { limits },
  );
  if (!validated.ok) throw new Error(`invalid doc-v2 state after redacting external refs: ${validated.error.reason}`);
  return validated.value;
}

export function renderDocV2Markdown(state: DocV2State, limits?: Partial<DocV2Limits>): string {
  return projectMarkdown(exportableDocV2State(state, limits)).markdown;
}

const EXTERNAL_HREF = /^(?:https?:\/\/|mailto:|tel:)/i;

const safeHref = (href: string): string | null => {
  if (href.length === 0 || href !== href.trim()) return null;
  for (let index = 0; index < href.length; index += 1) {
    const code = href.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  if (/\s/.test(href) || href.includes("\\") || href.startsWith("//")) return null;
  if (href.startsWith("#")) return href;
  if (EXTERNAL_HREF.test(href)) return href;
  return null;
};

const linkDecisionOf = (
  href: string,
  title: string | null,
  text: string,
  options: DocV2ExportOptions,
): DocV2ReadingLinkDecision => {
  const decision = options.resolveLink?.({ href, title, text }) ?? { kind: "link" as const };
  if (decision.kind === "plain") return decision;
  const target = safeHref(decision.href ?? href);
  return target === null ? { kind: "plain" } : { kind: "link", href: target };
};

const refDecisionOf = (
  ref: { nodeId: string; targetNodeId: string; label: string },
  options: DocV2ExportOptions,
): DocV2ReadingRefDecision => {
  const decision = options.resolveInternalRef?.(ref);
  if (decision !== undefined) return decision;
  return { kind: "link", href: `#${ref.targetNodeId}` };
};

const plainInlines = (inlines: readonly DocV2ReadingInline[], options: DocV2ExportOptions): string => {
  let out = "";
  let index = 0;
  while (index < inlines.length) {
    const inline = inlines[index] as DocV2ReadingInline;
    if (inline.kind === "text") {
      const link = inline.marks.find((mark) => mark.type === "link");
      if (link !== undefined && link.type === "link") {
        const decision = linkDecisionOf(link.attrs.href, link.attrs.title, inline.text, options);
        if (decision.kind === "link" && decision.href !== undefined && EXTERNAL_HREF.test(decision.href)) {
          let next = index;
          let linked = "";
          while (next < inlines.length) {
            const candidate = inlines[next] as DocV2ReadingInline;
            if (candidate.kind !== "text") break;
            const mark = candidate.marks.find((entry) => entry.type === "link");
            if (mark === undefined || mark.type !== "link" || mark.attrs.href !== link.attrs.href) break;
            const candidateDecision = linkDecisionOf(mark.attrs.href, mark.attrs.title, candidate.text, options);
            if (candidateDecision.kind !== "link" || candidateDecision.href !== decision.href) break;
            linked += candidate.text;
            next += 1;
          }
          out += linked;
          if (linked.trim() !== decision.href) out += ` (${decision.href})`;
          index = next;
          continue;
        }
      }
      out += inline.text;
      index += 1;
      continue;
    }
    switch (inline.kind) {
      case "mathInline":
        out += inline.source;
        break;
      case "hardBreak":
        out += "\n";
        break;
      case "internalRef":
        out += inline.label;
        break;
      case "date":
        out += docV2DateLabel(inline.start, inline.end);
        break;
      case "mention":
        out += inline.label;
        break;
      case "localSelect":
        out += inline.values.length === 0 ? "No selection" : inline.values.join(", ");
        break;
    }
    index += 1;
  }
  return out;
};

const plainBlocks = (blocks: readonly DocV2ReadingBlock[], options: DocV2ExportOptions, depth = 0): string[] => {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  const append = (text: string): void => {
    if (text.length > 0) lines.push(text);
  };
  for (const block of blocks) {
    switch (block.kind) {
      case "heading":
      case "paragraph":
        append(`${indent}${plainInlines(block.inlines, options)}`);
        lines.push("");
        break;
      case "blockquote": {
        const inner = plainBlocks(block.blocks, options, depth)
          .join("\n")
          .replace(/\n+$/, "")
          .split("\n")
          .map((line) => `${indent}> ${line}`.trimEnd())
          .join("\n");
        if (inner.length > 0) lines.push(inner, "");
        break;
      }
      case "callout":
      case "toggle": {
        const title = block.kind === "callout" ? (block.title ?? block.calloutKind) : block.title;
        append(`${indent}${title}`);
        const inner = plainBlocks(block.blocks, options, depth + 1)
          .join("\n")
          .replace(/\n+$/, "");
        if (inner.length > 0) lines.push(inner);
        lines.push("");
        break;
      }
      case "bulletList":
      case "orderedList":
      case "taskList": {
        for (const [index, item] of block.items.entries()) {
          const prefix =
            block.kind === "orderedList"
              ? `${index + block.start}. `
              : block.kind === "taskList"
                ? "checked" in item && item.checked
                  ? "[x] "
                  : "[ ] "
                : "- ";
          const rendered = plainBlocks(item.blocks, options, depth + 1)
            .join("\n")
            .replace(/\n+$/, "");
          const parts = rendered.split("\n");
          const first = parts.shift() ?? "";
          lines.push(`${indent}${prefix}${first.trimStart()}`);
          for (const part of parts) lines.push(part);
        }
        lines.push("");
        break;
      }
      case "codeBlock":
      case "mermaidBlock":
      case "mathBlock": {
        const source = block.kind === "codeBlock" ? block.text : block.source;
        for (const line of source.split("\n")) lines.push(`${indent}${line}`);
        lines.push("");
        break;
      }
      case "table": {
        const rowText = (row: DocV2ReadingTableRow): string =>
          row.cells
            .map((cell) => plainBlocks(cell.blocks, options, 0).join("\n").replace(/\n+/g, " ").trim())
            .join(" | ");
        for (const row of block.rows) lines.push(rowText(row));
        if (block.totals !== undefined && block.totals.length > 0) {
          const totals = new Map(block.totals.map((entry) => [entry.columnKey, entry] as const));
          const cells = block.columns.map((column) => {
            const total = totals.get(column.key);
            return total === undefined ? "" : total.display;
          });
          lines.push(cells.join(" | "));
        }
        lines.push("");
        break;
      }
      case "image": {
        const label = block.alt.length > 0 ? block.alt : "Image";
        const caption = block.caption === null || block.caption.length === 0 ? "" : ` (${block.caption})`;
        lines.push(`${indent}[${label}]${caption}`);
        lines.push("");
        break;
      }
      case "horizontalRule":
        lines.push(`${indent}---`, "");
        break;
      case "index":
        for (const entry of block.entries) lines.push(`${indent}- ${entry.label}`);
        lines.push("");
        break;
    }
  }
  return lines;
};

const buildModel = (state: DocV2State, options: DocV2ExportOptions) =>
  buildDocV2ReadingModel(exportableDocV2State(state, options.limits), {
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    ...(options.tabs === undefined ? {} : { tabs: options.tabs }),
    ...(options.allowedTabIds === undefined ? {} : { allowedTabIds: options.allowedTabIds }),
  });

export function renderDocV2PlainText(state: DocV2State, options: DocV2ExportOptions = {}): string {
  const model = buildModel(state, options);
  if (!model.ok) throw new Error(`invalid doc-v2 state: ${model.error.reason}`);
  const lines = plainBlocks(model.value.blocks, options);
  const collapsed: string[] = [];
  for (const line of lines) {
    if (line === "" && (collapsed.length === 0 || collapsed[collapsed.length - 1] === "")) continue;
    collapsed.push(line);
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === "") collapsed.pop();
  return collapsed.length === 0 ? "" : `${collapsed.join("\n")}\n`;
}

export type DocV2HtmlExportResult =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly reason: string; readonly pointer?: string };

export function renderDocV2ExportHtml(
  state: DocV2State,
  options: Omit<DocV2HtmlDocumentOptions, "mode"> & { readonly mode?: DocV2HtmlDocumentOptions["mode"] } = {},
): DocV2HtmlExportResult {
  const stripped = exportableDocV2State(state, options.limits);
  const rendered = renderDocV2HtmlDocument(stripped, {
    ...options,
    mode: options.mode ?? "screen",
    ...docV2SpecializedRenderOptions(),
  });
  if (!rendered.ok) {
    return {
      ok: false,
      reason: rendered.error.reason,
      ...(rendered.error.pointer === undefined ? {} : { pointer: rendered.error.pointer }),
    };
  }
  return { ok: true, html: rendered.value.html };
}

const DOCX_BOOKMARK = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const bookmarkName = (nodeId: string, used: Set<string>): string => {
  let candidate = DOCX_BOOKMARK.test(nodeId)
    ? nodeId
    : `N_${nodeId.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+/, "")}`;
  if (!DOCX_BOOKMARK.test(candidate)) candidate = "N_node";
  candidate = candidate.slice(0, 40);
  let unique = candidate;
  let suffix = 1;
  while (used.has(unique)) {
    suffix += 1;
    const tail = `_${suffix}`;
    unique = `${candidate.slice(0, 40 - tail.length)}${tail}`;
  }
  used.add(unique);
  return unique;
};

const docxHeadingOf = (level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] => {
  const levels = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];
  return levels[Math.min(Math.max(level, 1), 6) - 1] as (typeof HeadingLevel)[keyof typeof HeadingLevel];
};

type DocxContext = {
  options: DocV2ExportOptions;
  bookmarks: ReadonlyMap<string, string>;
  usedBookmarks: Set<string>;
};

const docxTextRun = (
  text: string,
  marks: readonly { type: string }[] = [],
  extra: { code?: boolean; forceBold?: boolean; break?: number } = {},
): TextRun =>
  new TextRun({
    text,
    ...(extra.break === undefined ? {} : { break: extra.break }),
    ...(marks.some((mark) => mark.type === "bold") || extra.forceBold === true ? { bold: true } : {}),
    ...(marks.some((mark) => mark.type === "italic") ? { italics: true } : {}),
    ...(marks.some((mark) => mark.type === "strike") ? { strike: true } : {}),
    ...(marks.some((mark) => mark.type === "underline") ? { underline: {} } : {}),
    ...(marks.some((mark) => mark.type === "code") || extra.code === true ? { font: "Courier New" } : {}),
  });

const docxLinkChildren = (href: string, children: ParagraphChild[], ctx: DocxContext): ParagraphChild[] => {
  if (children.length === 0) return children;
  const target = safeHref(href);
  if (target === null) return children;
  if (EXTERNAL_HREF.test(target)) return [new ExternalHyperlink({ link: target, children })];
  if (target.startsWith("#")) {
    let id = target.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      id = "";
    }
    const bookmark = ctx.bookmarks.get(id);
    if (bookmark === undefined) return children;
    return [new InternalHyperlink({ anchor: bookmark, children })];
  }
  return children;
};

const docxInlines = (inlines: readonly DocV2ReadingInline[], ctx: DocxContext, forceBold = false): ParagraphChild[] => {
  const children: ParagraphChild[] = [];
  let index = 0;
  while (index < inlines.length) {
    const inline = inlines[index] as DocV2ReadingInline;
    if (inline.kind === "text") {
      const link = inline.marks.find((mark) => mark.type === "link");
      if (link !== undefined && link.type === "link") {
        const decision = linkDecisionOf(link.attrs.href, link.attrs.title, inline.text, ctx.options);
        if (decision.kind === "link" && decision.href !== undefined) {
          let next = index;
          const linked: ParagraphChild[] = [];
          while (next < inlines.length) {
            const candidate = inlines[next] as DocV2ReadingInline;
            if (candidate.kind !== "text") break;
            const mark = candidate.marks.find((entry) => entry.type === "link");
            if (mark === undefined || mark.type !== "link" || mark.attrs.href !== link.attrs.href) break;
            const candidateDecision = linkDecisionOf(mark.attrs.href, mark.attrs.title, candidate.text, ctx.options);
            if (candidateDecision.kind !== "link" || candidateDecision.href !== decision.href) break;
            linked.push(docxTextRun(candidate.text, candidate.marks, { forceBold }));
            next += 1;
          }
          children.push(...docxLinkChildren(decision.href, linked, ctx));
          index = next;
          continue;
        }
      }
      children.push(docxTextRun(inline.text, inline.marks, { forceBold }));
      index += 1;
      continue;
    }
    switch (inline.kind) {
      case "mathInline":
        children.push(docxTextRun(inline.source, [], { code: true, forceBold }));
        break;
      case "hardBreak":
        children.push(new TextRun({ text: "", break: 1 }));
        break;
      case "internalRef": {
        const decision = refDecisionOf(inline, ctx.options);
        const label = docxTextRun(inline.label, [], { forceBold });
        if (decision.kind === "link" && decision.href !== undefined) {
          children.push(...docxLinkChildren(decision.href, [label], ctx));
        } else children.push(label);
        break;
      }
      case "date":
        children.push(docxTextRun(docV2DateLabel(inline.start, inline.end), [], { forceBold }));
        break;
      case "mention":
        children.push(docxTextRun(inline.label, [], { forceBold }));
        break;
      case "localSelect":
        children.push(
          docxTextRun(inline.values.length === 0 ? "No selection" : inline.values.join(", "), [], { forceBold }),
        );
        break;
    }
    index += 1;
  }
  return children;
};

const docxBlocks = (blocks: readonly DocV2ReadingBlock[], ctx: DocxContext): (Paragraph | Table)[] => {
  const children: (Paragraph | Table)[] = [];
  const paragraphFor = (block: { readonly nodeId: string }, runs: ParagraphChild[]): Paragraph => {
    const bookmark = ctx.bookmarks.get(block.nodeId);
    return new Paragraph({
      children: bookmark === undefined ? runs : [new Bookmark({ id: bookmark, children: runs })],
    });
  };
  for (const block of blocks) {
    switch (block.kind) {
      case "heading": {
        const bookmark = ctx.bookmarks.get(block.nodeId);
        const runs = docxInlines(block.inlines, ctx);
        children.push(
          new Paragraph({
            heading: docxHeadingOf(block.level),
            children: bookmark === undefined ? runs : [new Bookmark({ id: bookmark, children: runs })],
          }),
        );
        break;
      }
      case "paragraph":
        children.push(paragraphFor(block, docxInlines(block.inlines, ctx)));
        break;
      case "blockquote":
        children.push(...docxBlocks(block.blocks, ctx));
        break;
      case "callout":
      case "toggle": {
        const title = block.kind === "callout" ? (block.title ?? block.calloutKind) : block.title;
        children.push(new Paragraph({ children: [docxTextRun(title, [], { forceBold: true })] }));
        children.push(...docxBlocks(block.blocks, ctx));
        break;
      }
      case "bulletList":
      case "orderedList":
      case "taskList": {
        for (const [index, item] of block.items.entries()) {
          const prefix =
            block.kind === "orderedList"
              ? `${block.start + index}. `
              : block.kind === "taskList"
                ? "checked" in item && item.checked
                  ? "☑ "
                  : "☐ "
                : "";
          const itemBlocks = [...item.blocks];
          const first = itemBlocks[0];
          const listProps = block.kind === "bulletList" ? { bullet: { level: 0 } } : { indent: { left: 360 } };
          if (first !== undefined && first.kind === "paragraph") {
            const runs = docxInlines(first.inlines, ctx);
            children.push(
              new Paragraph({
                children: prefix.length === 0 ? runs : [docxTextRun(prefix), ...runs],
                ...listProps,
              }),
            );
            itemBlocks.shift();
          } else if (prefix.length > 0) {
            children.push(new Paragraph({ children: [docxTextRun(prefix)], ...listProps }));
          }
          children.push(...docxBlocks(itemBlocks, ctx));
        }
        break;
      }
      case "codeBlock":
      case "mermaidBlock":
      case "mathBlock": {
        const source = block.kind === "codeBlock" ? block.text : block.source;
        children.push(
          new Paragraph({
            children: source.split("\n").map(
              (line, lineIndex) =>
                new TextRun({
                  text: line,
                  font: "Courier New",
                  size: 19,
                  ...(lineIndex === 0 ? {} : { break: 1 }),
                }),
            ),
          }),
        );
        break;
      }
      case "table": {
        const rows: TableRow[] = [];
        for (const row of block.rows) {
          rows.push(
            new TableRow({
              ...(row.header ? { tableHeader: true } : {}),
              children: row.cells.map(
                (cell) =>
                  new TableCell({
                    children: docxBlocks(cell.blocks, ctx).map((child) =>
                      child instanceof Paragraph ? child : new Paragraph({ children: [] }),
                    ),
                  }),
              ),
            }),
          );
        }
        if (block.totals !== undefined && block.totals.length > 0) {
          const totals = new Map(block.totals.map((entry) => [entry.columnKey, entry] as const));
          rows.push(
            new TableRow({
              children: block.columns.map(
                (column) =>
                  new TableCell({
                    children: [
                      new Paragraph({
                        children: [docxTextRun(totals.get(column.key)?.display ?? "", [], { forceBold: true })],
                      }),
                    ],
                  }),
              ),
            }),
          );
        }
        children.push(new Table({ rows }));
        break;
      }
      case "image": {
        const label = block.alt.length > 0 ? block.alt : "Image";
        const text =
          block.caption === null || block.caption.length === 0 ? `[${label}]` : `[${label}] ${block.caption}`;
        children.push(paragraphFor(block, [docxTextRun(text)]));
        break;
      }
      case "horizontalRule":
        children.push(new Paragraph({ text: "" }));
        break;
      case "index":
        for (const entry of block.entries)
          children.push(new Paragraph({ children: [docxTextRun(`- ${entry.label}`)] }));
        break;
    }
  }
  return children;
};

export async function renderDocV2Docx(state: DocV2State, options: DocV2ExportOptions = {}): Promise<Uint8Array> {
  const model = buildModel(state, options);
  if (!model.ok) throw new Error(`invalid doc-v2 state: ${model.error.reason}`);
  const usedBookmarks = new Set<string>();
  const bookmarks = new Map<string, string>();
  for (const nodeId of model.value.nodeIds) bookmarks.set(nodeId, bookmarkName(nodeId, usedBookmarks));
  const ctx: DocxContext = { options, bookmarks, usedBookmarks };
  const children = docxBlocks(model.value.blocks, ctx);
  const document = new DocxDocument({ sections: [{ children }] });
  return new Uint8Array(await Packer.toBuffer(document));
}

export type DocV2RenderOptions = DocV2ExportOptions &
  Omit<DocV2ReadingRenderOptions, "resolveLink" | "resolveInternalRef">;
