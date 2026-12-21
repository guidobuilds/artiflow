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
import MarkdownIt, { type Token } from "markdown-it";

import type { DocumentExportFormat } from "@artiflow/contracts/document";
import { DOC_V2_READING_CSS, DOC_V2_READING_TOKENS } from "./doc-v2-render.ts";
import { pendingIntent } from "./document-blocks.ts";
import { documentBlocks } from "./document-operations.ts";

export const exportFileStem = (title: string): string => {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return stem.length === 0 ? "document" : stem;
};

export type ExportRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  href?: string;
};

export type ExportBlock =
  | { kind: "heading"; level: number; runs: ExportRun[] }
  | { kind: "paragraph"; runs: ExportRun[]; quote: boolean }
  | { kind: "item"; ordered: boolean; index: number; depth: number; runs: ExportRun[]; quote: boolean }
  | { kind: "code"; text: string }
  | { kind: "table"; rows: ExportRun[][][] }
  | { kind: "rule" };

type ExportToken = {
  type: string;
  tag: string;
  content: string;
  children: ExportToken[] | null;
  attrGet: (name: string) => string | null;
};

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false });

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export function withoutPendingBlocks(text: string): string {
  const lines = text.split("\n");
  const dropped = new Set<number>();
  for (const block of documentBlocks(text)) {
    if (pendingIntent(block.content) === undefined) continue;
    for (let index = block.line - 1; index <= block.endLine - 1; index += 1) dropped.add(index);
    const separator = block.endLine;
    if (separator < lines.length && (lines[separator] ?? "").trim() === "") dropped.add(separator);
  }
  if (dropped.size === 0) return text;
  return lines.filter((_, index) => !dropped.has(index)).join("\n");
}

export function selectMarkdownText(text: string, ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  const visible = withoutPendingBlocks(text);
  const blocks = documentBlocks(visible);
  const wanted = new Set(ids);
  const found = new Set(blocks.map((block) => block.id));
  if (ids.some((id) => !found.has(id))) return null;
  const chosen = blocks.filter((block) => wanted.has(block.id));
  if (chosen.length === 0) return null;
  return `${chosen.map((block) => block.content).join("\n\n")}\n`;
}

const sameFlags = (left: ExportRun, right: ExportRun): boolean =>
  (left.bold ?? false) === (right.bold ?? false) &&
  (left.italic ?? false) === (right.italic ?? false) &&
  (left.code ?? false) === (right.code ?? false) &&
  (left.href ?? null) === (right.href ?? null);

const appendRun = (runs: ExportRun[], run: ExportRun): void => {
  if (run.text.length === 0) return;
  const last = runs[runs.length - 1];
  if (last !== undefined && sameFlags(last, run)) last.text += run.text;
  else runs.push({ ...run });
};

const runsOf = (token: ExportToken): ExportRun[] => {
  const runs: ExportRun[] = [];
  let bold = 0;
  let italic = 0;
  const links: (string | null)[] = [];
  for (const child of token.children ?? []) {
    const activeHref = (): string | undefined => {
      for (let index = links.length - 1; index >= 0; index -= 1) {
        const value = links[index];
        if (value !== null && value !== undefined && value.length > 0) return value;
      }
      return undefined;
    };
    switch (child.type) {
      case "link_open":
        links.push(child.attrGet("href"));
        break;
      case "link_close":
        links.pop();
        break;
      case "strong_open":
        bold += 1;
        break;
      case "strong_close":
        bold = Math.max(0, bold - 1);
        break;
      case "em_open":
        italic += 1;
        break;
      case "em_close":
        italic = Math.max(0, italic - 1);
        break;
      case "text":
      case "emoji":
        appendRun(runs, {
          text: child.content,
          ...(bold > 0 ? { bold: true } : {}),
          ...(italic > 0 ? { italic: true } : {}),
          ...(activeHref() === undefined ? {} : { href: activeHref() }),
        });
        break;
      case "code_inline":
        appendRun(runs, {
          text: child.content,
          code: true,
          ...(activeHref() === undefined ? {} : { href: activeHref() }),
        });
        break;
      case "image":
        appendRun(runs, {
          text: child.content,
          ...(italic > 0 ? { italic: true } : {}),
          ...(activeHref() === undefined ? {} : { href: activeHref() }),
        });
        break;
      case "softbreak":
      case "hardbreak":
        appendRun(runs, { text: " " });
        break;
      default:
        break;
    }
  }
  return runs;
};

const headingLevelOf = (tag: string): number => {
  const level = Number.parseInt(tag.slice(1), 10);
  return Number.isFinite(level) ? Math.min(Math.max(level, 1), 6) : 1;
};

export function exportBlocks(markdownText: string): ExportBlock[] {
  // SAFETY: markdown-it tokens are plain objects matching ExportToken at this boundary.
  const tokens = markdown.parse(markdownText, {}) as unknown as ExportToken[];
  const blocks: ExportBlock[] = [];
  const lists: { ordered: boolean; counter: number }[] = [];
  let headingLevel: number | null = null;
  let quote = 0;
  let itemOpen = false;
  let tableRows: ExportRun[][][] | null = null;
  let tableRow: ExportRun[][] | null = null;
  let cell: ExportRun[] | null = null;
  for (const token of tokens) {
    switch (token.type) {
      case "heading_open":
        headingLevel = headingLevelOf(token.tag);
        break;
      case "heading_close":
        headingLevel = null;
        break;
      case "blockquote_open":
        quote += 1;
        break;
      case "blockquote_close":
        quote = Math.max(0, quote - 1);
        break;
      case "bullet_list_open":
      case "ordered_list_open": {
        const start = Number.parseInt(token.attrGet("start") ?? "1", 10);
        lists.push({ ordered: token.type === "ordered_list_open", counter: Number.isFinite(start) ? start - 1 : 0 });
        break;
      }
      case "bullet_list_close":
      case "ordered_list_close":
        lists.pop();
        break;
      case "list_item_open":
        itemOpen = true;
        break;
      case "list_item_close":
        itemOpen = false;
        break;
      case "table_open":
        tableRows = [];
        break;
      case "table_close":
        if (tableRows !== null) blocks.push({ kind: "table", rows: tableRows });
        tableRows = null;
        break;
      case "tr_open":
        tableRow = [];
        break;
      case "tr_close":
        if (tableRow !== null && tableRows !== null) tableRows.push(tableRow);
        tableRow = null;
        break;
      case "th_open":
      case "td_open":
        cell = [];
        break;
      case "th_close":
      case "td_close":
        if (cell !== null && tableRow !== null) tableRow.push(cell);
        cell = null;
        break;
      case "fence":
      case "code_block":
        blocks.push({ kind: "code", text: token.content.replace(/\n$/, "") });
        break;
      case "hr":
        blocks.push({ kind: "rule" });
        break;
      case "inline": {
        const runs = runsOf(token);
        if (cell !== null) cell.push(...runs);
        else if (headingLevel !== null) blocks.push({ kind: "heading", level: headingLevel, runs });
        else if (itemOpen && lists.length > 0) {
          const top = lists[lists.length - 1] as { ordered: boolean; counter: number };
          top.counter += 1;
          blocks.push({
            kind: "item",
            ordered: top.ordered,
            index: top.counter,
            depth: lists.length - 1,
            runs,
            quote: quote > 0,
          });
        } else blocks.push({ kind: "paragraph", runs, quote: quote > 0 });
        break;
      }
      default:
        break;
    }
  }
  return blocks;
}

const isExternalDocHref = (href: string): boolean => /^(?:https?:\/\/|mailto:|tel:)/i.test(href);

const plainOf = (runs: readonly ExportRun[]): string => {
  let out = "";
  let index = 0;
  while (index < runs.length) {
    const run = runs[index] as ExportRun;
    const href = run.href;
    if (href !== undefined && isExternalDocHref(href)) {
      let next = index;
      let linked = "";
      while (next < runs.length && runs[next]?.href === href) {
        linked += runs[next]?.text ?? "";
        next += 1;
      }
      out += linked;
      if (linked.trim() !== href) out += ` (${href})`;
      index = next;
      continue;
    }
    out += run.text;
    index += 1;
  }
  return out.trimEnd();
};

export function renderPlainText(markdownText: string): string {
  const lines: string[] = [];
  let afterItem = false;
  const separate = (): void => {
    if (afterItem) {
      lines.push("");
      afterItem = false;
    }
  };
  for (const block of exportBlocks(markdownText)) {
    switch (block.kind) {
      case "heading":
      case "paragraph":
        separate();
        lines.push(plainOf(block.runs), "");
        break;
      case "item":
        lines.push(`${block.ordered ? `${block.index}.` : "-"} ${plainOf(block.runs)}`);
        afterItem = true;
        break;
      case "code":
        separate();
        lines.push(block.text, "");
        break;
      case "table":
        separate();
        for (const row of block.rows) lines.push(row.map(plainOf).join(" | "));
        lines.push("");
        break;
      case "rule":
        separate();
        lines.push("---", "");
        break;
    }
  }
  const collapsed: string[] = [];
  for (const line of lines) {
    if (line === "" && (collapsed.length === 0 || collapsed[collapsed.length - 1] === "")) continue;
    collapsed.push(line);
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === "") collapsed.pop();
  return collapsed.length === 0 ? "" : `${collapsed.join("\n")}\n`;
}

const HTML_STYLES = `:root { color-scheme: light dark; }
  body { margin: 0; padding: 2.5rem 1.25rem; background: #ffffff; color: #1f2328;
    font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  main { max-width: 46rem; margin: 0 auto; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 2rem 0 0.75rem; }
  h1 { font-size: 2rem; } h2 { font-size: 1.5rem; } h3 { font-size: 1.25rem; }
  h4, h5, h6 { font-size: 1rem; }
  p, ul, ol { margin: 0 0 1rem; }
  ul, ol { padding-left: 1.5rem; }
  li { margin: 0.25rem 0; }
  code { font: 0.9em/1.5 ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
    background: #f2f3f5; border-radius: 4px; padding: 0.15em 0.35em; }
  pre { margin: 0 0 1rem; background: #f6f8fa; border-radius: 8px; padding: 1rem; overflow-x: auto; }
  pre code { background: none; padding: 0; font-size: 0.9em; }
  blockquote { margin: 0 0 1rem; padding: 0.25rem 0 0.25rem 1rem; border-left: 4px solid #d0d7de; color: #59636e; }
  table { border-collapse: collapse; width: 100%; margin: 0 0 1rem; font-size: 0.95em; }
  th, td { border: 1px solid #d0d7de; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
  th { background: #f2f3f5; }
  hr { border: 0; border-top: 1px solid #d0d7de; margin: 1.5rem 0; }
  a { color: #0969da; }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1117; color: #e6edf3; }
    code, pre, th { background: #161b22; }
    blockquote { border-left-color: #30363d; color: #9198a1; }
    th, td, hr { border-color: #30363d; }
    a { color: #4493f8; }
  }`;

const normalizedLang = (lang: string | undefined): string =>
  lang !== undefined && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(lang) ? lang : "en";

export function renderHtml(markdownText: string, title: string, options: { lang?: string } = {}): string {
  const renderer = new MarkdownIt({ html: false, linkify: false, typographer: false });
  renderer.renderer.rules.image = (tokens, index) => escapeHtml((tokens[index] as { content: string }).content);
  const body = renderer.render(markdownText, {});
  return `<!doctype html>
<html lang="${escapeHtml(normalizedLang(options.lang))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  ${HTML_STYLES}
</style>
</head>
<body>
<main>
${body}</main>
</body>
</html>
`;
}

const headingSlugOf = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s+/g, "-");

const docxHeading = (level: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] => {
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

const DOCX_EXTERNAL_HREF = /^(?:https?:\/\/|mailto:|tel:)/i;
const DOCX_BOOKMARK = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const docxBookmarkName = (slug: string, used: Set<string>): string => {
  let candidate = DOCX_BOOKMARK.test(slug) ? slug : `B_${slug.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+/, "")}`;
  if (!DOCX_BOOKMARK.test(candidate)) candidate = "B_section";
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

const docxRun = (run: ExportRun, forceBold = false): TextRun =>
  new TextRun({
    text: run.text,
    ...(run.bold === true || forceBold ? { bold: true } : {}),
    ...(run.italic === true ? { italics: true } : {}),
    ...(run.code === true ? { font: "Courier New" } : {}),
  });

const docxChildren = (
  runs: readonly ExportRun[],
  slugToBookmark: ReadonlyMap<string, string>,
  forceBold = false,
): ParagraphChild[] => {
  const children: ParagraphChild[] = [];
  const styled = (run: ExportRun): TextRun => docxRun(run, forceBold);
  let index = 0;
  while (index < runs.length) {
    const run = runs[index] as ExportRun;
    const href = run.href;
    if (href !== undefined && DOCX_EXTERNAL_HREF.test(href)) {
      let next = index;
      const group: ParagraphChild[] = [];
      while (next < runs.length && runs[next]?.href === href) {
        const current = runs[next] as ExportRun;
        group.push(styled(current));
        next += 1;
      }
      children.push(new ExternalHyperlink({ link: href, children: group }));
      index = next;
      continue;
    }
    if (href !== undefined && href.startsWith("#")) {
      let target = href.slice(1);
      try {
        target = decodeURIComponent(target);
      } catch {
        target = "";
      }
      const bookmark = slugToBookmark.get(target);
      if (bookmark !== undefined) {
        let next = index;
        const group: ParagraphChild[] = [];
        while (next < runs.length && runs[next]?.href === href) {
          group.push(styled(runs[next] as ExportRun));
          next += 1;
        }
        children.push(new InternalHyperlink({ anchor: bookmark, children: group }));
        index = next;
        continue;
      }
    }
    children.push(styled(run));
    index += 1;
  }
  return children;
};

export async function renderDocx(markdownText: string): Promise<Uint8Array> {
  const blocks = exportBlocks(markdownText);
  const slugToBookmark = new Map<string, string>();
  const usedBookmarks = new Set<string>();
  const slugCounts = new Map<string, number>();
  const headingSlugs = blocks.map((block) => {
    if (block.kind !== "heading") return null;
    const base = headingSlugOf(plainOf(block.runs)) || "section";
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    const slug = count === 0 ? base : `${base}-${count}`;
    const bookmark = docxBookmarkName(slug, usedBookmarks);
    slugToBookmark.set(slug, bookmark);
    return bookmark;
  });
  const children: (Paragraph | Table)[] = [];
  for (const [blockIndex, block] of blocks.entries()) {
    switch (block.kind) {
      case "heading": {
        const bookmark = headingSlugs[blockIndex] ?? null;
        const runs = docxChildren(block.runs, slugToBookmark);
        children.push(
          new Paragraph({
            heading: docxHeading(block.level),
            children: bookmark === null ? runs : [new Bookmark({ id: bookmark, children: runs })],
          }),
        );
        break;
      }
      case "paragraph":
        children.push(
          new Paragraph({
            children: docxChildren(block.runs, slugToBookmark),
            ...(block.quote ? { indent: { left: 360 } } : {}),
          }),
        );
        break;
      case "item":
        children.push(
          block.ordered
            ? new Paragraph({
                children: [new TextRun({ text: `${block.index}. ` }), ...docxChildren(block.runs, slugToBookmark)],
                indent: { left: 360 * (block.depth + 1) },
              })
            : new Paragraph({
                children: docxChildren(block.runs, slugToBookmark),
                bullet: { level: Math.min(block.depth, 4) },
              }),
        );
        break;
      case "code":
        children.push(
          new Paragraph({
            children: block.text.split("\n").map(
              (line, index) =>
                new TextRun({
                  text: line,
                  font: "Courier New",
                  size: 19,
                  ...(index === 0 ? {} : { break: 1 }),
                }),
            ),
          }),
        );
        break;
      case "table":
        children.push(
          new Table({
            rows: block.rows.map(
              (row, rowIndex) =>
                new TableRow({
                  ...(rowIndex === 0 ? { tableHeader: true } : {}),
                  children: row.map(
                    (cells) =>
                      new TableCell({
                        children: [
                          new Paragraph({
                            children: docxChildren(cells, slugToBookmark, rowIndex === 0),
                          }),
                        ],
                      }),
                  ),
                }),
            ),
          }),
        );
        break;
      case "rule":
        children.push(new Paragraph({ text: "" }));
        break;
    }
  }
  const document = new DocxDocument({ sections: [{ children }] });
  return new Uint8Array(await Packer.toBuffer(document));
}

const plainInlineOf = (token: Token | undefined): string => {
  if (token === undefined) return "";
  if (token.type === "text" || token.type === "code_inline" || token.type === "emoji") return token.content;
  if (token.type === "image") return String(token.content || token.attrGet("alt") || "");
  if (token.type === "softbreak" || token.type === "hardbreak") return " ";
  return (token.children ?? []).map(plainInlineOf).join("");
};

const printHrefOf = (href: string, headingIds: ReadonlySet<string>): boolean => {
  if (href.length === 0 || href !== href.trim() || /\s/.test(href) || href.includes("\\")) return false;
  for (let index = 0; index < href.length; index += 1) {
    const code = href.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (href.startsWith("#")) {
    let target = href.slice(1);
    try {
      target = decodeURIComponent(target);
    } catch {
      return false;
    }
    return headingIds.has(target);
  }
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(href);
};

export function renderPrintHtml(markdownText: string, title: string): string {
  const renderer = new MarkdownIt({ html: false, linkify: true, typographer: false });
  const tokens = renderer.parse(markdownText, {});
  const headingIds = new Set<string>();
  const slugCounts = new Map<string, number>();
  const uniqueSlug = (base: string): string => {
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.type !== "heading_open") continue;
    const slug = uniqueSlug(headingSlugOf(plainInlineOf(tokens[index + 1])) || "section");
    token.attrSet("id", slug);
    headingIds.add(slug);
  }
  const droppedLinks = new Set<Token>();
  const markDroppedLinks = (list: Token[]): void => {
    const openLinks: { token: Token; valid: boolean }[] = [];
    for (const token of list) {
      if (token.type === "link_open") {
        const valid = printHrefOf(String(token.attrGet("href") ?? ""), headingIds);
        openLinks.push({ token, valid });
        if (!valid) droppedLinks.add(token);
      } else if (token.type === "link_close") {
        const open = openLinks.pop();
        if (open !== undefined && !open.valid) droppedLinks.add(token);
      }
      if (token.children !== null) markDroppedLinks(token.children);
    }
  };
  markDroppedLinks(tokens);
  const defaultLinkOpen = renderer.renderer.rules.link_open;
  const defaultLinkClose = renderer.renderer.rules.link_close;
  renderer.renderer.rules.link_open = (list, index, options, env, self) => {
    const token = list[index];
    if (token !== undefined && droppedLinks.has(token)) return "";
    return defaultLinkOpen === undefined
      ? self.renderToken(list, index, options)
      : defaultLinkOpen(list, index, options, env, self);
  };
  renderer.renderer.rules.link_close = (list, index, options, env, self) => {
    const token = list[index];
    if (token !== undefined && droppedLinks.has(token)) return "";
    return defaultLinkClose === undefined
      ? self.renderToken(list, index, options)
      : defaultLinkClose(list, index, options, env, self);
  };
  renderer.renderer.rules.image = (list, index) => {
    const token = list[index];
    if (token === undefined) return "";
    const alt = String(token.content || token.attrGet("alt") || "");
    return `<span class="doc-image-placeholder" role="img" aria-label="${escapeHtml(alt)}">${escapeHtml(alt)}</span>`;
  };
  const body = renderer.renderer.render(tokens, renderer.options, {});
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${DOC_V2_READING_TOKENS}</style>
<style>${DOC_V2_READING_CSS}</style>
</head>
<body class="docv2-page">
<article class="docv2" data-format-version="1">${body}</article>
</body>
</html>
`;
}

export type DocumentPdfRenderer = (html: string) => Promise<Uint8Array>;

export async function renderDocumentExport(input: {
  text: string;
  format: DocumentExportFormat;
  title: string;
  lang?: string;
  pdfRenderer?: DocumentPdfRenderer;
}): Promise<Uint8Array> {
  const visible = withoutPendingBlocks(input.text);
  switch (input.format) {
    case "markdown":
      return new TextEncoder().encode(visible);
    case "text":
      return new TextEncoder().encode(renderPlainText(visible));
    case "html":
      return new TextEncoder().encode(
        renderHtml(visible, input.title, input.lang === undefined ? {} : { lang: input.lang }),
      );
    case "docx":
      return renderDocx(visible);
    case "pdf": {
      if (input.pdfRenderer === undefined) throw new Error("document_export_pdf_renderer_required");
      return input.pdfRenderer(renderPrintHtml(visible, input.title));
    }
    default: {
      const exhaustive: never = input.format;
      throw new Error(`document_export: unsupported format ${String(exhaustive)}`);
    }
  }
}
