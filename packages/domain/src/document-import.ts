import { DOC_V2_LIMITS, validateDocV2State, type DocV2Limits, type DocV2State } from "./doc-v2.ts";
import { convertGfmMarkdownToDocV2 } from "./doc-v2-markdown.ts";
import { documentBlocks } from "./document-operations.ts";

export const DOCUMENT_IMPORT_FORMATS = ["markdown", "text", "html", "csv"] as const;
export type DocumentImportFormat = (typeof DOCUMENT_IMPORT_FORMATS)[number];

export const DOCUMENT_IMPORT_MAX_BYTES = 1_048_576;
export const DOCUMENT_IMPORT_MAX_ROWS = 500;
export const DOCUMENT_IMPORT_MAX_COLUMNS = 32;
export const DOCUMENT_IMPORT_MAX_CELL_CHARS = 4_000;

export type DocumentImportErrorReason =
  | "import_format_required"
  | "import_format_unsupported"
  | "import_empty"
  | "import_invalid_unicode"
  | "too_large"
  | "csv_invalid_shape"
  | "csv_row_limit"
  | "csv_column_limit"
  | "csv_cell_limit"
  | "unsupported_markdown_construct"
  | "unresolved_image"
  | "doc_invalid";

export type DocumentImportError = {
  readonly reason: DocumentImportErrorReason;
  readonly message?: string;
  readonly detail?: Record<string, unknown>;
  readonly maxBytes?: number;
  readonly observedBytes?: number;
};

export type DocumentImportResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly format: DocumentImportFormat;
        readonly markdown: string;
        readonly state: DocV2State;
      };
    }
  | { readonly ok: false; readonly error: DocumentImportError };

const fail = (
  reason: DocumentImportErrorReason,
  extra: Omit<DocumentImportError, "reason"> = {},
): DocumentImportResult => ({ ok: false, error: { reason, ...extra } });

const FORMAT_BY_EXTENSION: Readonly<Record<string, DocumentImportFormat>> = {
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  text: "text",
  html: "html",
  htm: "html",
  csv: "csv",
};

export const DEFERRED_IMPORT_EXTENSIONS = ["docx", "doc", "pdf", "rtf", "odt"] as const;

export function importFormatOfFilename(filename: string): DocumentImportFormat | "deferred" | null {
  const base = filename.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return null;
  const extension = base.slice(dot + 1);
  if ((DEFERRED_IMPORT_EXTENSIONS as readonly string[]).includes(extension)) return "deferred";
  return FORMAT_BY_EXTENSION[extension] ?? null;
}

const hasInvalidUnicode = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
};

const normalizeInput = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "");

const escapeMarkdownText = (text: string): string => {
  let out = "";
  for (const char of text) {
    if (char === "&") out += "&amp;";
    else if (char === "<") out += "&lt;";
    else if (char === ">") out += "&gt;";
    else if ("\\`*_{}[]()#+-.!|".includes(char)) out += `\\${char}`;
    else out += char;
  }
  return out;
};

export function markdownFromText(text: string): string {
  const normalized = normalizeInput(text);
  const lines = normalized.split("\n");
  const paragraphs: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    paragraphs.push(current.map((line) => escapeMarkdownText(line)).join("  \n"));
    current = [];
  };
  for (const line of lines) {
    if (line.trim().length === 0) flush();
    else current.push(line);
  }
  flush();
  return paragraphs.join("\n\n");
}

const csvEscapeCell = (value: string): string => value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();

export type CsvMarkdownResult =
  | { readonly ok: true; readonly value: { readonly markdown: string } }
  | { readonly ok: false; readonly error: DocumentImportError };

export function markdownFromCsv(text: string): CsvMarkdownResult {
  const normalized = normalizeInput(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let index = 0;
  const pushRow = (): CsvMarkdownResult | null => {
    row.push(cell);
    cell = "";
    const empty = row.length === 1 && (row[0] ?? "").trim().length === 0;
    if (!empty) rows.push(row);
    row = [];
    if (rows.length > DOCUMENT_IMPORT_MAX_ROWS)
      return fail("csv_row_limit", { detail: { maxRows: DOCUMENT_IMPORT_MAX_ROWS } });
    return null;
  };
  while (index < normalized.length) {
    const char = normalized[index] as string;
    if (quoted) {
      if (char === '"') {
        if (normalized[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      cell += char;
      if (cell.length > DOCUMENT_IMPORT_MAX_CELL_CHARS)
        return fail("csv_cell_limit", { detail: { maxChars: DOCUMENT_IMPORT_MAX_CELL_CHARS } });
      index += 1;
      continue;
    }
    if (char === '"' && cell.length === 0) {
      quoted = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      row.push(cell);
      cell = "";
      if (row.length > DOCUMENT_IMPORT_MAX_COLUMNS)
        return fail("csv_column_limit", { detail: { maxColumns: DOCUMENT_IMPORT_MAX_COLUMNS } });
      index += 1;
      continue;
    }
    if (char === "\n") {
      const pushed = pushRow();
      if (pushed !== null) return pushed;
      index += 1;
      continue;
    }
    cell += char;
    if (cell.length > DOCUMENT_IMPORT_MAX_CELL_CHARS)
      return fail("csv_cell_limit", { detail: { maxChars: DOCUMENT_IMPORT_MAX_CELL_CHARS } });
    index += 1;
  }
  if (quoted) return fail("csv_invalid_shape", { detail: { reason: "unclosed_quote" } });
  if (cell.length > 0 || row.length > 0) {
    const pushed = pushRow();
    if (pushed !== null) return pushed;
  }
  if (rows.length === 0) return fail("import_empty");
  const width = rows[0]?.length ?? 0;
  if (width === 0) return fail("import_empty");
  if (width > DOCUMENT_IMPORT_MAX_COLUMNS)
    return fail("csv_column_limit", { detail: { maxColumns: DOCUMENT_IMPORT_MAX_COLUMNS } });
  if (rows.some((entry) => entry.length !== width)) return fail("csv_invalid_shape", { detail: { reason: "ragged" } });
  const [header, ...body] = rows;
  const lines = [
    `| ${(header ?? []).map(csvEscapeCell).join(" | ")} |`,
    `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
    ...body.map((entry) => `| ${entry.map(csvEscapeCell).join(" | ")} |`),
  ];
  return { ok: true, value: { markdown: lines.join("\n") } };
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[entity] ?? match;
  });

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const DROPPED_CONTENT_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "math",
  "iframe",
  "object",
  "embed",
  "form",
  "select",
  "textarea",
  "title",
  "head",
]);
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "body",
  "html",
  "figure",
  "figcaption",
  "center",
]);
const SAFE_HREF = /^(?:https?:\/\/|mailto:|tel:)/i;

const hasControlOrSpace = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || /\s/.test(character)) return true;
  }
  return false;
};

const safeImportedHref = (raw: string): string | null => {
  const value = raw.trim();
  if (value.length === 0 || hasControlOrSpace(value) || value.includes("\\")) return null;
  return SAFE_HREF.test(value) ? value : null;
};

const parseAttributes = (raw: string): Map<string, string> => {
  const attributes = new Map<string, string>();
  for (const match of raw.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (name.length > 0) attributes.set(name, decodeEntities(value));
  }
  return attributes;
};

const markdownFromTableCell = (text: string): string => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();

export function sanitizeImportedHtml(html: string): string {
  const source = normalizeInput(html);
  let out = "";
  let linkStack: { safe: string | null; emitted: boolean }[] = [];
  const listStack: { ordered: boolean; index: number }[] = [];
  let inPre = 0;
  let preBuffer = "";
  let inInlineCode = 0;
  let tableRows: string[][] | null = null;
  let tableRow: string[] | null = null;
  let tableCell: string | null = null;
  const ensureBlock = (): void => {
    if (out.length > 0 && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
  };
  const ensureLine = (): void => {
    if (out.length > 0 && !out.endsWith("\n")) out += "\n";
  };
  let index = 0;
  const appendText = (raw: string): void => {
    const decoded = decodeEntities(raw);
    if (tableCell !== null) {
      tableCell += decoded;
      return;
    }
    if (inPre > 0) {
      preBuffer += decoded;
      return;
    }
    let text = decoded.replace(/[ \t\r\f\v]+/g, " ");
    if (inInlineCode > 0) {
      text = text.replace(/`/g, "'");
    } else {
      text = escapeMarkdownText(text);
    }
    out += text;
  };
  const skipDropped = (tag: string): void => {
    const needle = `</${tag}`;
    let search = index;
    while (search < source.length) {
      const found = source.indexOf(needle, search);
      if (found < 0) {
        index = source.length;
        return;
      }
      const after = found + needle.length;
      const boundary = source[after];
      if (boundary === undefined || boundary === ">" || /\s/.test(boundary)) {
        const close = source.indexOf(">", after);
        index = close < 0 ? source.length : close + 1;
        return;
      }
      search = found + needle.length;
    }
    index = source.length;
  };
  while (index < source.length) {
    const char = source[index] as string;
    if (char !== "<") {
      const next = source.indexOf("<", index);
      const raw = next < 0 ? source.slice(index) : source.slice(index, next);
      appendText(raw);
      index = next < 0 ? source.length : next;
      continue;
    }
    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", index) || source.startsWith("<?", index)) {
      const end = source.indexOf(">", index);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    const end = source.indexOf(">", index + 1);
    if (end < 0) {
      appendText(source.slice(index));
      break;
    }
    const rawTag = source.slice(index + 1, end);
    index = end + 1;
    const closing = rawTag.trimStart().startsWith("/");
    const body = closing ? rawTag.trimStart().slice(1) : rawTag;
    const nameMatch = /^([A-Za-z][A-Za-z0-9-]*)/.exec(body.trimStart());
    if (nameMatch === null) continue;
    const tag = (nameMatch[1] ?? "").toLowerCase();
    const attrText = body.slice(nameMatch[0].length);
    const selfClosing = /\/\s*$/.test(attrText);
    if (!closing && !selfClosing && !VOID_TAGS.has(tag) && DROPPED_CONTENT_TAGS.has(tag)) {
      skipDropped(tag);
      continue;
    }
    if (DROPPED_CONTENT_TAGS.has(tag)) continue;
    if (tableRows !== null) {
      if (tag === "table" && closing) {
        const width = Math.max(0, ...tableRows.map((row) => row.length));
        if (width > 0) {
          const normalized = tableRows.map((row) => [...row, ...Array.from({ length: width - row.length }, () => "")]);
          const [header, ...body] = normalized;
          ensureBlock();
          out += `| ${(header ?? []).map(markdownFromTableCell).join(" | ")} |\n`;
          out += `| ${Array.from({ length: width }, () => "---").join(" | ")} |\n`;
          for (const row of body) out += `| ${row.map(markdownFromTableCell).join(" | ")} |\n`;
          ensureBlock();
        }
        tableRows = null;
        tableRow = null;
        tableCell = null;
        continue;
      }
      if (tag === "tr") {
        if (!closing) {
          tableRow = [];
          if (tableRows.length >= DOCUMENT_IMPORT_MAX_ROWS)
            return `${out}\n\n[Import limit reached: ${DOCUMENT_IMPORT_MAX_ROWS} table rows]`;
        } else {
          if (tableRow !== null) tableRows.push(tableRow);
          tableRow = null;
        }
        continue;
      }
      if (tag === "th" || tag === "td") {
        if (!closing) tableCell = "";
        else {
          if (tableRow !== null) tableRow.push(tableCell ?? "");
          if ((tableRow?.length ?? 0) > DOCUMENT_IMPORT_MAX_COLUMNS)
            return `${out}\n\n[Import limit reached: ${DOCUMENT_IMPORT_MAX_COLUMNS} table columns]`;
          tableCell = null;
        }
        continue;
      }
      if (tableCell !== null && tag === "br" && !closing) tableCell += " ";
      continue;
    }
    if (tag === "table" && !closing) {
      ensureBlock();
      tableRows = [];
      continue;
    }
    if (tag === "br") {
      appendText("\n");
      continue;
    }
    if (tag === "hr") {
      ensureBlock();
      out += "---\n\n";
      continue;
    }
    if (tag === "img") {
      const attributes = parseAttributes(attrText);
      const alt = attributes.get("alt") ?? "";
      appendText(alt.length > 0 ? `[${alt}]` : "");
      continue;
    }
    if (tag === "a") {
      if (!closing) {
        const attributes = parseAttributes(attrText);
        const href = safeImportedHref(attributes.get("href") ?? "");
        if (href !== null) {
          linkStack.push({ safe: href, emitted: true });
          out += "[";
        } else {
          linkStack.push({ safe: null, emitted: false });
        }
      } else {
        const open = linkStack.pop();
        if (open !== undefined && open.emitted && open.safe !== null) out += `](${open.safe.replace(/ /g, "%20")})`;
      }
      continue;
    }
    if (inPre > 0) {
      if (tag === "pre" && closing) {
        inPre -= 1;
        const fence = preBuffer.includes("```") ? "````" : "```";
        ensureBlock();
        out += `${fence}\n${preBuffer.replace(/\n$/, "")}\n${fence}\n\n`;
        preBuffer = "";
      }
      continue;
    }
    if (tag === "pre" && !closing) {
      inPre += 1;
      preBuffer = "";
      continue;
    }
    if (tag === "code") {
      if (!closing) {
        inInlineCode += 1;
        out += "`";
      } else {
        inInlineCode = Math.max(0, inInlineCode - 1);
        out += "`";
      }
      continue;
    }
    if (/^h[1-6]$/.test(tag)) {
      if (!closing) {
        ensureBlock();
        out += `${"#".repeat(Number(tag.slice(1)))} `;
      } else {
        ensureBlock();
      }
      continue;
    }
    if (BLOCK_TAGS.has(tag)) {
      ensureBlock();
      continue;
    }
    if (tag === "blockquote") {
      ensureBlock();
      if (closing) ensureBlock();
      continue;
    }
    if (tag === "strong" || tag === "b") {
      out += "**";
      continue;
    }
    if (tag === "em" || tag === "i") {
      out += "*";
      continue;
    }
    if (tag === "ul" || tag === "ol") {
      if (!closing) {
        ensureLine();
        listStack.push({ ordered: tag === "ol", index: 0 });
      } else {
        listStack.pop();
        ensureBlock();
      }
      continue;
    }
    if (tag === "li") {
      if (!closing) {
        ensureLine();
        const top = listStack[listStack.length - 1];
        if (top !== undefined) {
          const indent = "  ".repeat(Math.max(0, listStack.length - 1));
          if (top.ordered) {
            top.index += 1;
            out += `${indent}${top.index}. `;
          } else out += `${indent}- `;
        } else out += "- ";
      } else ensureLine();
      continue;
    }
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const markdownFromHtml = (html: string): string => sanitizeImportedHtml(html);

export type ImportDocumentInput = {
  readonly text: string;
  readonly format?: DocumentImportFormat | string;
  readonly filename?: string;
  readonly limits?: Partial<DocV2Limits>;
  readonly mintNodeId?: () => string;
};

export function importDocument(input: ImportDocumentInput): DocumentImportResult {
  if (typeof input.text !== "string") return fail("import_format_required");
  const rawFormat = input.format ?? (input.filename === undefined ? undefined : importFormatOfFilename(input.filename));
  if (rawFormat === "deferred") return fail("import_format_unsupported", { detail: { deferred: true } });
  if (rawFormat === undefined || rawFormat === null) return fail("import_format_required");
  if (!(DOCUMENT_IMPORT_FORMATS as readonly string[]).includes(rawFormat))
    return fail("import_format_unsupported", { detail: { format: rawFormat } });
  const format = rawFormat as DocumentImportFormat;
  const bytes = new TextEncoder().encode(input.text);
  if (bytes.length > DOCUMENT_IMPORT_MAX_BYTES)
    return fail("too_large", {
      maxBytes: DOCUMENT_IMPORT_MAX_BYTES,
      observedBytes: bytes.length,
      message: "import exceeds the document import cap",
    });
  if (hasInvalidUnicode(input.text)) return fail("import_invalid_unicode");
  if (normalizeInput(input.text).trim().length === 0) return fail("import_empty");

  let markdown: string;
  if (format === "markdown") markdown = normalizeInput(input.text);
  else if (format === "text") markdown = markdownFromText(input.text);
  else if (format === "html") markdown = markdownFromHtml(input.text);
  else {
    const parsed = markdownFromCsv(input.text);
    if (!parsed.ok) return parsed;
    markdown = parsed.value.markdown;
  }
  if (markdown.trim().length === 0) {
    if (format === "html" || format === "csv") return fail("import_empty");
  }
  const blocks = documentBlocks(markdown).map((block, index) => ({
    id: `b_${(index + 1).toString(16).padStart(8, "0")}`,
    kind: block.kind,
    content: block.content,
  }));
  const converted = convertGfmMarkdownToDocV2(
    {
      artifactId: "import",
      tabId: "main",
      document: { formatVersion: 1, text: markdown },
      blocks,
      sourceBytes: new TextEncoder().encode(markdown),
    },
    {
      ...(input.limits === undefined ? {} : { limits: input.limits }),
      ...(input.mintNodeId === undefined ? {} : { mintNodeId: input.mintNodeId }),
    },
  );
  if (!converted.ok) {
    const reason = converted.error.reason;
    const mapped: DocumentImportErrorReason =
      reason === "unresolved_image"
        ? "unresolved_image"
        : reason === "unsupported_markdown_construct"
          ? "unsupported_markdown_construct"
          : "doc_invalid";
    return fail(mapped, {
      detail: {
        reason,
        ...(converted.error.pointer === undefined ? {} : { pointer: converted.error.pointer }),
        ...(converted.error.detail === undefined ? {} : { conversion: converted.error.detail }),
      },
    });
  }
  const validated = validateDocV2State(
    converted.value.state,
    input.limits === undefined ? {} : { limits: input.limits },
  );
  if (!validated.ok) return fail("doc_invalid", { detail: { reason: validated.error.reason } });
  return {
    ok: true,
    value: {
      format,
      markdown,
      state: validated.value,
    },
  };
}

export const DEFAULT_IMPORT_LIMITS: DocV2Limits = DOC_V2_LIMITS;
