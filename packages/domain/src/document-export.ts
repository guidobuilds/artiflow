import { Document as DocxDocument, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import MarkdownIt from "markdown-it";
import { PDFDocument, StandardFonts } from "pdf-lib";

import type { DocumentExportFormat } from "@artiflow/contracts/document";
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

export type ExportRun = { text: string; bold?: boolean; italic?: boolean; code?: boolean };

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

const sameFlags = (left: ExportRun, right: ExportRun): boolean =>
  (left.bold ?? false) === (right.bold ?? false) &&
  (left.italic ?? false) === (right.italic ?? false) &&
  (left.code ?? false) === (right.code ?? false);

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
  for (const child of token.children ?? []) {
    switch (child.type) {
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
        });
        break;
      case "code_inline":
        appendRun(runs, { text: child.content, code: true });
        break;
      case "image":
        appendRun(runs, { text: child.content, ...(italic > 0 ? { italic: true } : {}) });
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

const plainOf = (runs: readonly ExportRun[]): string =>
  runs
    .map((run) => run.text)
    .join("")
    .trimEnd();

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

export function renderHtml(markdownText: string, title: string): string {
  const renderer = new MarkdownIt({ html: false, linkify: false, typographer: false });
  renderer.renderer.rules.image = (tokens, index) => escapeHtml((tokens[index] as { content: string }).content);
  const body = renderer.render(markdownText, {});
  return `<!doctype html>
<html lang="en">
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

const docxRuns = (runs: readonly ExportRun[]): TextRun[] =>
  runs.map(
    (run) =>
      new TextRun({
        text: run.text,
        ...(run.bold === true ? { bold: true } : {}),
        ...(run.italic === true ? { italics: true } : {}),
        ...(run.code === true ? { font: "Courier New" } : {}),
      }),
  );

export async function renderDocx(markdownText: string): Promise<Uint8Array> {
  const children: (Paragraph | Table)[] = [];
  for (const block of exportBlocks(markdownText)) {
    switch (block.kind) {
      case "heading":
        children.push(new Paragraph({ heading: docxHeading(block.level), children: docxRuns(block.runs) }));
        break;
      case "paragraph":
        children.push(
          new Paragraph({
            children: docxRuns(block.runs),
            ...(block.quote ? { indent: { left: 360 } } : {}),
          }),
        );
        break;
      case "item":
        children.push(
          block.ordered
            ? new Paragraph({
                children: [new TextRun({ text: `${block.index}. ` }), ...docxRuns(block.runs)],
                indent: { left: 360 * (block.depth + 1) },
              })
            : new Paragraph({
                children: docxRuns(block.runs),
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
              (row) =>
                new TableRow({
                  children: row.map(
                    (cells) => new TableCell({ children: [new Paragraph({ children: docxRuns(cells) })] }),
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

const PDF_PAGE = { width: 595.28, height: 841.89, margin: 56 };
const PDF_LINE = { body: 15, heading: 26 };

const pdfSafe = (text: string): string =>
  [...text]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      if (code === 0x09) return "    ";
      if (code < 0x20) return " ";
      if (code > 0x7e && code < 0xa0) return "?";
      if (code > 0xff) {
        const folded: Record<string, string> = {
          "\u2014": "-",
          "\u2013": "-",
          "\u2018": "'",
          "\u2019": "'",
          "\u201c": '"',
          "\u201d": '"',
          "\u2022": "-",
          "\u2026": "...",
        };
        return folded[char] ?? "?";
      }
      return char;
    })
    .join("");

type PdfFonts = {
  regular: Awaited<ReturnType<PDFDocument["embedFont"]>>;
  bold: Awaited<ReturnType<PDFDocument["embedFont"]>>;
  italic: Awaited<ReturnType<PDFDocument["embedFont"]>>;
  mono: Awaited<ReturnType<PDFDocument["embedFont"]>>;
};

export async function renderPdf(markdownText: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const fonts: PdfFonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    italic: await pdf.embedFont(StandardFonts.HelveticaOblique),
    mono: await pdf.embedFont(StandardFonts.Courier),
  };
  let page = pdf.addPage([PDF_PAGE.width, PDF_PAGE.height]);
  let cursor = PDF_PAGE.height - PDF_PAGE.margin;
  const contentWidth = PDF_PAGE.width - PDF_PAGE.margin * 2;
  const wrap = (text: string, font: PdfFonts["regular"], size: number, width: number): string[] => {
    const words = pdfSafe(text.replace(/\s+/g, " ").trim())
      .split(" ")
      .filter((word) => word.length > 0);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const candidate = current.length === 0 ? word : `${current} ${word}`;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        current = candidate;
        continue;
      }
      if (current.length > 0) lines.push(current);
      current = word;
      while (font.widthOfTextAtSize(current, size) > width && current.length > 1) {
        let cut = current.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(current.slice(0, cut), size) > width) cut -= 1;
        lines.push(current.slice(0, cut));
        current = current.slice(cut);
      }
    }
    if (current.length > 0 || lines.length === 0) lines.push(current);
    return lines;
  };
  const write = (text: string, font: PdfFonts["regular"], size: number, indent: number): void => {
    const lines = wrap(text, font, size, contentWidth - indent);
    for (const line of lines) {
      if (cursor - size < PDF_PAGE.margin) {
        page = pdf.addPage([PDF_PAGE.width, PDF_PAGE.height]);
        cursor = PDF_PAGE.height - PDF_PAGE.margin;
      }
      page.drawText(line, { x: PDF_PAGE.margin + indent, y: cursor - size, size, font });
      cursor -= PDF_LINE.body;
    }
  };
  const space = (amount: number): void => {
    cursor -= amount;
    if (cursor < PDF_PAGE.margin) {
      page = pdf.addPage([PDF_PAGE.width, PDF_PAGE.height]);
      cursor = PDF_PAGE.height - PDF_PAGE.margin;
    }
  };
  for (const block of exportBlocks(markdownText)) {
    switch (block.kind) {
      case "heading":
        write(plainOf(block.runs), fonts.bold, [22, 18, 15, 13, 12, 12][block.level - 1] ?? 12, 0);
        space(PDF_LINE.heading - PDF_LINE.body + 6);
        break;
      case "paragraph":
        write(plainOf(block.runs), block.quote ? fonts.italic : fonts.regular, 11.5, block.quote ? 18 : 0);
        space(10);
        break;
      case "item":
        write(
          `${block.ordered ? `${block.index}.` : "-"} ${plainOf(block.runs)}`,
          fonts.regular,
          11.5,
          18 + block.depth * 18,
        );
        space(4);
        break;
      case "code":
        for (const line of block.text.split("\n")) write(line.length === 0 ? " " : line, fonts.mono, 10, 12);
        space(12);
        break;
      case "table":
        for (const row of block.rows) write(row.map(plainOf).join("  |  "), fonts.regular, 10.5, 0);
        space(12);
        break;
      case "rule":
        space(8);
        break;
    }
  }
  return pdf.save();
}

export async function renderDocumentExport(input: {
  text: string;
  format: DocumentExportFormat;
  title: string;
}): Promise<Uint8Array> {
  const visible = withoutPendingBlocks(input.text);
  switch (input.format) {
    case "markdown":
      return new TextEncoder().encode(visible);
    case "text":
      return new TextEncoder().encode(renderPlainText(visible));
    case "html":
      return new TextEncoder().encode(renderHtml(visible, input.title));
    case "docx":
      return renderDocx(visible);
    case "pdf":
      return renderPdf(visible);
    default: {
      const exhaustive: never = input.format;
      throw new Error(`document_export: unsupported format ${String(exhaustive)}`);
    }
  }
}
