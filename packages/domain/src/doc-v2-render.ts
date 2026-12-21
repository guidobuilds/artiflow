import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2BlockNode,
  type DocV2Column,
  type DocV2ColumnAggregate,
  type DocV2InlineNode,
  type DocV2Limits,
  type DocV2Mark,
  type DocV2State,
  type DocV2ValidationError,
} from "./doc-v2.ts";
import { docV2DateLabel } from "./doc-v2-rich.ts";
import { buildDocV2TableGrid } from "./doc-v2-table-grid.ts";
import { docV2IndexEntries, indexConfigOf } from "./doc-v2-navigation.ts";
import { computeDocV2TableData } from "./doc-v2-table-data.ts";

export const DOC_V2_READING_KIND = "doc-v2-reading";
export const DOC_V2_READING_CLASS = "docv2";

export type DocV2ReadingAlignment = "left" | "center" | "right";

export type DocV2ReadingMark = DocV2Mark;

export type DocV2ReadingInternalRef = {
  kind: "internalRef";
  nodeId: string;
  targetNodeId: string;
  label: string;
};

export type DocV2ReadingInline =
  | { kind: "text"; text: string; marks: readonly DocV2ReadingMark[] }
  | { kind: "mathInline"; nodeId: string; source: string }
  | { kind: "hardBreak" }
  | DocV2ReadingInternalRef
  | { kind: "date"; nodeId: string; start: string; end: string | null }
  | { kind: "mention"; nodeId: string; label: string; userId: string | null }
  | { kind: "localSelect"; nodeId: string; options: readonly string[]; values: readonly string[]; multiple: boolean };

export type DocV2ReadingListItem = { nodeId: string; blocks: readonly DocV2ReadingBlock[] };
export type DocV2ReadingTaskItem = {
  nodeId: string;
  checked: boolean;
  blocks: readonly DocV2ReadingBlock[];
};

export type DocV2ReadingColumn = {
  key: string;
  label: string;
  type: DocV2Column["type"];
  alignment: DocV2ReadingAlignment | null;
  formula: string | null;
  width: number | null;
  aggregate?: DocV2ColumnAggregate | null;
};

export type DocV2ReadingTableCellData = {
  columnKey: string;
  computed: boolean;
  display: string;
  errorReason: string | null;
  errorMessage: string | null;
};

export type DocV2ReadingTableAggregate = {
  columnKey: string;
  aggregate: DocV2ColumnAggregate;
  display: string;
  errorReason: string | null;
  errorMessage: string | null;
};

export type DocV2ReadingTableCell = {
  kind: "tableHeader" | "tableCell";
  nodeId: string;
  column: number;
  rowSpan: number;
  colSpan: number;
  alignment: DocV2ReadingAlignment | null;
  blocks: readonly DocV2ReadingBlock[];
  data?: DocV2ReadingTableCellData;
};

export type DocV2ReadingTableRow = {
  nodeId: string;
  header: boolean;
  cells: readonly DocV2ReadingTableCell[];
};

export type DocV2ReadingIndexEntry = {
  nodeId: string;
  level: number;
  label: string;
  tabId?: string;
};

export type DocV2ReadingBlock =
  | {
      kind: "index";
      nodeId: string;
      levels: readonly number[];
      scope: "tab" | "document";
      entries: readonly DocV2ReadingIndexEntry[];
    }
  | {
      kind: "paragraph";
      nodeId: string;
      alignment: DocV2ReadingAlignment | null;
      inlines: readonly DocV2ReadingInline[];
    }
  | {
      kind: "heading";
      nodeId: string;
      level: number;
      alignment: DocV2ReadingAlignment | null;
      inlines: readonly DocV2ReadingInline[];
    }
  | { kind: "blockquote"; nodeId: string; blocks: readonly DocV2ReadingBlock[] }
  | { kind: "callout"; nodeId: string; calloutKind: string; title: string | null; blocks: readonly DocV2ReadingBlock[] }
  | { kind: "toggle"; nodeId: string; open: boolean; title: string; blocks: readonly DocV2ReadingBlock[] }
  | { kind: "bulletList"; nodeId: string; items: readonly DocV2ReadingListItem[] }
  | { kind: "orderedList"; nodeId: string; start: number; items: readonly DocV2ReadingListItem[] }
  | { kind: "taskList"; nodeId: string; items: readonly DocV2ReadingTaskItem[] }
  | { kind: "codeBlock"; nodeId: string; language: string | null; text: string }
  | { kind: "mermaidBlock"; nodeId: string; source: string }
  | { kind: "mathBlock"; nodeId: string; source: string }
  | {
      kind: "table";
      nodeId: string;
      columns: readonly DocV2ReadingColumn[];
      rows: readonly DocV2ReadingTableRow[];
      totals?: readonly DocV2ReadingTableAggregate[];
    }
  | {
      kind: "image";
      nodeId: string;
      sha256: string;
      alt: string;
      caption: string | null;
      width: number | null;
      alignment: DocV2ReadingAlignment | null;
      link: string | null;
    }
  | { kind: "horizontalRule"; nodeId: string };

export type DocV2ReadingAsset = {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
};

export type DocV2ReadingLink = { href: string; title: string | null; text: string };

export type DocV2ReadingDocument = {
  formatVersion: typeof DOC_V2_FORMAT_VERSION;
  schemaVersion: typeof DOC_V2_SCHEMA_VERSION;
  kind: typeof DOC_V2_READING_KIND;
  blocks: readonly DocV2ReadingBlock[];
  nodeIds: readonly string[];
  assets: readonly DocV2ReadingAsset[];
  internalRefs: readonly DocV2ReadingInternalRef[];
  links: readonly DocV2ReadingLink[];
};

export type DocV2ReadingBuildOptions = {
  limits?: Partial<DocV2Limits>;
  tabId?: string;
  tabs?: readonly { tabId: string; state: DocV2State }[];
  allowedTabIds?: readonly string[];
};

export type DocV2ReadingBuildResult =
  { ok: true; value: DocV2ReadingDocument } | { ok: false; error: DocV2ValidationError };

export type DocV2ReadingLinkDecision = { kind: "link"; href?: string } | { kind: "plain" };

export type DocV2ReadingImageDecision = { kind: "authorized"; src: string } | { kind: "unavailable" };

export type DocV2ReadingRefDecision =
  { kind: "link"; href?: string } | { kind: "missing" } | { kind: "out-of-scope" } | { kind: "plain" };

export type DocV2ReadingSpecializedBlock = Extract<
  DocV2ReadingBlock,
  { kind: "mermaidBlock" | "mathBlock" | "codeBlock" }
>;
export type DocV2ReadingMathInline = Extract<DocV2ReadingInline, { kind: "mathInline" }>;

export type DocV2ReadingRenderMode = "screen" | "print";

export type DocV2ReadingRenderOptions = {
  mode?: DocV2ReadingRenderMode;
  resolveLink?: (link: DocV2ReadingLink) => DocV2ReadingLinkDecision;
  resolveImage?: (image: DocV2ReadingAsset) => DocV2ReadingImageDecision;
  resolveInternalRef?: (ref: DocV2ReadingInternalRef) => DocV2ReadingRefDecision;
  renderSpecializedBlock?: (block: DocV2ReadingSpecializedBlock) => string | null;
  renderSpecializedInline?: (inline: DocV2ReadingMathInline) => string | null;
};

export type DocV2ReadingRenderResult =
  { ok: true; value: { html: string; model: DocV2ReadingDocument } } | { ok: false; error: DocV2ValidationError };

export type DocV2ReadingRenderInput = DocV2ReadingBuildOptions & DocV2ReadingRenderOptions;

export type DocV2HtmlDocumentOptions = DocV2ReadingRenderInput & {
  title?: string | null;
  lang?: string;
};

export type DocV2HtmlDocumentResult =
  { ok: true; value: { html: string; model: DocV2ReadingDocument } } | { ok: false; error: DocV2ValidationError };

export const DOC_V2_READING_TOKENS = `:root{color-scheme:light dark;--bg:#ffffff;--surface:#f2f3f5;--line:#d0d7de;--line-strong:#b8b8b8;--fg:#1f2328;--fg-muted:#59636e;--accent-text:#0969da}
@media(prefers-color-scheme:dark){:root{--bg:#0d1117;--surface:#161b22;--line:#30363d;--line-strong:#484f58;--fg:#e6edf3;--fg-muted:#9198a1;--accent-text:#4493f8}}
@media print{:root{color-scheme:light;--bg:#ffffff;--surface:#ffffff;--line:#d0d7de;--line-strong:#b8b8b8;--fg:#111111;--fg-muted:#444444;--accent-text:#174f86}}`;

export const DOC_V2_READING_CSS = `.docv2 *{box-sizing:border-box}
.docv2{width:660px;max-width:calc(100% - 48px);margin:0 auto;font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg,CanvasText);overflow-wrap:anywhere}
.mdpage .docv2{width:auto;max-width:none;margin:0}
.docv2-page{margin:0;padding:2.5rem 1.25rem;background:var(--bg,Canvas);color:var(--fg,CanvasText)}
.docv2-page .docv2 h1{margin-top:0}
.docv2 h1,.docv2 h2,.docv2 h3,.docv2 h4,.docv2 h5,.docv2 h6{font-weight:600;line-height:1.2;letter-spacing:-.02em;margin:1.4em 0 .5em}
.docv2 h1{font-size:36px;line-height:1.15;margin:0 0 14px}
.docv2 h2{font-size:21px;line-height:1.3;margin:28px 0 8px}
.docv2 h3{font-size:18px;line-height:1.3}
.docv2 h4{font-size:16px}
.docv2 h5,.docv2 h6{font-size:14px}
.docv2 p{margin:.75em 0}
.docv2 a{color:var(--accent-text,LinkText);text-decoration:underline;text-underline-offset:2px}
.docv2 code{background:var(--surface,Canvas);border:1px solid var(--line,GrayText);border-radius:4px;padding:.1em .35em;font:.92em ui-monospace,SFMono-Regular,Consolas,monospace}
.docv2 pre{background:var(--surface,Canvas);border:1px solid var(--line,GrayText);border-radius:8px;padding:12px 14px;overflow:auto;font:.92em/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
.docv2 pre code{border:0;background:none;padding:0;font:inherit}
.docv2 blockquote{margin:1em 0;padding:.1em 1em;border-left:3px solid var(--line-strong,GrayText);color:var(--fg-muted,GrayText)}
.docv2 ul,.docv2 ol{margin:1em 0;padding-left:1.4em}
.docv2 ul{list-style:disc}
.docv2 ol{list-style:decimal}
.docv2 li{margin:.25em 0}
.docv2 li>ul,.docv2 li>ol{margin:.25em 0}
.docv2 .doc-task-list{list-style:none;padding-left:0}
.docv2 .doc-task-item{display:flex;gap:.5em;align-items:flex-start;margin:.25em 0}
.docv2 .doc-task-item>input{flex:0 0 auto;margin:.35em 0 0}
.docv2 .doc-task-content{flex:1 1 auto;min-width:0}
.docv2 .doc-task-content>p:first-child{margin-top:0}
.docv2 .doc-task-content>p:last-child{margin-bottom:0}
.docv2 u{text-decoration:underline;text-underline-offset:2px}
.docv2 mark{background:color-mix(in srgb,yellow 45%,transparent);color:inherit;padding:0 .1em;border-radius:2px}
.docv2 sub,.docv2 sup{font-size:.72em;line-height:0}
.docv2 .doc-callout{margin:1em 0;padding:.75em 1em;border:1px solid var(--line,GrayText);border-left:4px solid var(--accent-text,LinkText);border-radius:8px;background:var(--surface,Canvas)}
.docv2 .doc-callout-info{border-left-color:var(--accent-text,LinkText)}
.docv2 .doc-callout-note{border-left-color:var(--fg-muted,GrayText)}
.docv2 .doc-callout-warning{border-left-color:orange}
.docv2 .doc-callout-error{border-left-color:red}
.docv2 .doc-callout-success{border-left-color:green}
.docv2 .doc-callout-custom{border-left-color:var(--line-strong,GrayText)}
.docv2 .doc-callout-title{margin:0 0 .35em;font-weight:600;font-size:.95em}
.docv2 .doc-callout>p:last-child,.docv2 .doc-callout-body>p:last-child{margin-bottom:0}
.docv2 .doc-toggle{margin:1em 0;border:1px solid var(--line,GrayText);border-radius:8px;padding:.55em .9em;background:var(--surface,Canvas)}
.docv2 .doc-toggle>summary{cursor:pointer;font-weight:600;list-style-position:inside}
.docv2 .doc-toggle-content{margin-top:.5em}
.docv2 .doc-toggle-content>p:first-child{margin-top:0}
.docv2 .doc-toggle-content>p:last-child{margin-bottom:0}
.docv2 .doc-date{font-variant-numeric:tabular-nums;border-bottom:1px dotted var(--line-strong,GrayText)}
.docv2 .doc-mention{display:inline-block;border-radius:4px;background:var(--surface,Canvas);padding:0 .3em;font-weight:600}
.docv2 .doc-local-select{display:inline-flex;flex-wrap:wrap;gap:.25em;vertical-align:baseline}
.docv2 .doc-local-select-value{display:inline-block;border:1px solid var(--line,GrayText);border-radius:999px;padding:0 .5em;font-size:.88em}
.docv2 .doc-local-select-empty{color:var(--fg-muted,GrayText);font-size:.88em}
.docv2 table{border-collapse:collapse;margin:1em 0;width:100%}
.docv2 th,.docv2 td{border:1px solid var(--line-strong,GrayText);padding:6px 10px;text-align:left;vertical-align:top}
.docv2 th{background:var(--surface,Canvas);font-weight:600}
.docv2 th>p:first-child,.docv2 td>p:first-child{margin-top:0}
.docv2 th>p:last-child,.docv2 td>p:last-child{margin-bottom:0}
.docv2 figure{margin:1.25em 0}
.docv2 .doc-image{text-align:left}
.docv2 .doc-image img{max-width:100%;height:auto;border-radius:6px}
.docv2 .doc-align-left{text-align:left}
.docv2 .doc-align-center{text-align:center}
.docv2 .doc-align-right{text-align:right}
.docv2 .doc-image figcaption{margin-top:.45em;color:var(--fg-muted,GrayText);font-size:.9em}
.docv2 .doc-image-placeholder{display:inline-block;padding:.75em 1em;border:1px dashed var(--line-strong,GrayText);border-radius:6px;color:var(--fg-muted,GrayText);font-size:.9em}
.docv2 .doc-ref{text-decoration:underline;text-underline-offset:2px}
.docv2 .doc-ref-broken{color:var(--fg-muted,GrayText);text-decoration:underline dotted}
.docv2 .doc-ref-unavailable{color:var(--fg-muted,GrayText)}
.docv2 .doc-math-inline{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.docv2 .doc-specialized-source{margin:0}
.docv2 hr{border:0;border-top:1px solid var(--line,GrayText);margin:2em 0}
.docv2 .doc-table-wrap{overflow-x:auto}
.docv2 .doc-table-cell-error{outline:1px solid var(--danger-text,DarkRed);outline-offset:-1px}
.docv2 .doc-table-total{font-weight:600;background:var(--surface-2,transparent)}
.docv2 .doc-table-total-label{margin-right:.35em}
@media print{
.docv2{width:auto;max-width:none;margin:0;color:black;background:white;font-size:11pt;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.docv2-page{padding:0;background:white;color:black}
.docv2 a{color:LinkText;text-decoration:underline}
.docv2 h1,.docv2 h2,.docv2 h3,.docv2 h4,.docv2 h5,.docv2 h6{break-after:avoid-page;page-break-after:avoid}
.docv2 p{orphans:3;widows:3}
.docv2 table{width:100%}
.docv2 thead{display:table-header-group}
.docv2 tfoot{display:table-footer-group}
.docv2 tr,.docv2 img,.docv2 pre,.docv2 blockquote,.docv2 figure{break-inside:avoid;page-break-inside:avoid}
.docv2 pre{white-space:pre-wrap;overflow-wrap:anywhere;overflow:visible}
.docv2 th,.docv2 td{border-color:gray}
.docv2 pre,.docv2 code,.docv2 blockquote{background:white}
.docv2 pre,.docv2 blockquote{border-color:gray}
}`;

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const nodeAttrs = (nodeId: string): string => ` id="${nodeId}" data-node-id="${nodeId}"`;

const SAFE_PRINT_LINK = /^(?:#[^\s]*|https?:\/\/[^\s]+|mailto:[^\s]+)$/i;
const WHITESPACE = /\s/;

const hasControl = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const safeLinkTarget = (href: string, mode: DocV2ReadingRenderMode): string | null => {
  if (href.length === 0 || href !== href.trim() || WHITESPACE.test(href) || hasControl(href)) return null;
  if (href.includes("\\") || href.startsWith("//")) return null;
  if (mode === "print") {
    if (!SAFE_PRINT_LINK.test(href)) return null;
    if (href.startsWith("#")) return href;
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
    if (scheme === null) return null;
    const name = (scheme[1] ?? "").toLowerCase();
    return name === "http" || name === "https" || name === "mailto" ? href : null;
  }
  const colon = href.indexOf(":");
  const slash = href.indexOf("/");
  if (colon !== -1 && (slash === -1 || colon < slash)) {
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
    if (scheme === null) return null;
    const name = (scheme[1] ?? "").toLowerCase();
    return name === "http" || name === "https" || name === "mailto" ? href : null;
  }
  return href;
};

const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/;
const SAME_ORIGIN_ASSET = /^\/(?!\/)[^\s"'<>]*$/;

const safeImageSource = (src: string, mode: DocV2ReadingRenderMode): string | null => {
  if (src.length === 0 || src !== src.trim() || WHITESPACE.test(src) || hasControl(src)) return null;
  if (DATA_IMAGE.test(src)) return src;
  if (mode === "print") return null;
  if (SAME_ORIGIN_ASSET.test(src)) return src;
  return null;
};

const buildDocument = (state: DocV2State, options: DocV2ReadingBuildOptions): DocV2ReadingDocument => {
  const nodeIds: string[] = [];
  const assets: DocV2ReadingAsset[] = [];
  const internalRefs: DocV2ReadingInternalRef[] = [];
  const links: DocV2ReadingLink[] = [];

  const register = (nodeId: string): string => {
    nodeIds.push(nodeId);
    return nodeId;
  };

  const inlineOf = (node: DocV2InlineNode): DocV2ReadingInline => {
    if (node.type === "text") {
      const marks = node.marks ?? [];
      const link = marks.find((mark) => mark.type === "link");
      if (link !== undefined && link.type === "link") {
        links.push({ href: link.attrs.href, title: link.attrs.title, text: node.text });
      }
      return { kind: "text", text: node.text, marks };
    }
    if (node.type === "hardBreak") return { kind: "hardBreak" };
    if (node.type === "mathInline") {
      register(node.attrs.nodeId);
      return { kind: "mathInline", nodeId: node.attrs.nodeId, source: node.attrs.source };
    }
    if (node.type === "date") {
      register(node.attrs.nodeId);
      return { kind: "date", nodeId: node.attrs.nodeId, start: node.attrs.start, end: node.attrs.end };
    }
    if (node.type === "mention") {
      register(node.attrs.nodeId);
      return { kind: "mention", nodeId: node.attrs.nodeId, label: node.attrs.label, userId: node.attrs.userId };
    }
    if (node.type === "localSelect") {
      register(node.attrs.nodeId);
      return {
        kind: "localSelect",
        nodeId: node.attrs.nodeId,
        options: node.attrs.options,
        values: node.attrs.values,
        multiple: node.attrs.multiple,
      };
    }
    register(node.attrs.nodeId);
    const ref: DocV2ReadingInternalRef = {
      kind: "internalRef",
      nodeId: node.attrs.nodeId,
      targetNodeId: node.attrs.targetNodeId,
      label: node.attrs.label,
    };
    internalRefs.push(ref);
    return ref;
  };

  const inlinesOf = (nodes: readonly DocV2InlineNode[]): readonly DocV2ReadingInline[] => nodes.map(inlineOf);

  const blockOf = (node: DocV2BlockNode): DocV2ReadingBlock => {
    const nodeId = register(node.attrs.nodeId);
    const indexConfig = indexConfigOf(node);
    if (indexConfig !== null) {
      const allowed = options.allowedTabIds === undefined ? null : new Set(options.allowedTabIds);
      const tabs =
        options.tabs === undefined
          ? [{ tabId: options.tabId ?? "main", state }]
          : options.tabs.filter((tab) => allowed === null || allowed.has(tab.tabId));
      const entries = docV2IndexEntries(state, indexConfig, {
        ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
        ...(options.tabs === undefined ? {} : { tabs }),
      });
      return {
        kind: "index",
        nodeId,
        levels: indexConfig.levels,
        scope: indexConfig.scope,
        entries: entries
          .filter((entry) => entry.tabId === undefined || allowed === null || allowed.has(entry.tabId))
          .map((entry) => ({
            nodeId: entry.nodeId,
            level: entry.level,
            label: entry.title,
            ...(entry.tabId === undefined ? {} : { tabId: entry.tabId }),
          })),
      };
    }
    if (node.type === "paragraph")
      return {
        kind: "paragraph",
        nodeId,
        alignment: node.attrs.alignment ?? null,
        inlines: inlinesOf(node.content),
      };
    if (node.type === "heading")
      return {
        kind: "heading",
        nodeId,
        level: node.attrs.level,
        alignment: node.attrs.alignment ?? null,
        inlines: inlinesOf(node.content),
      };
    if (node.type === "blockquote") return { kind: "blockquote", nodeId, blocks: node.content.map(blockOf) };
    if (node.type === "callout")
      return {
        kind: "callout",
        nodeId,
        calloutKind: node.attrs.kind,
        title: node.attrs.title,
        blocks: node.content.map(blockOf),
      };
    if (node.type === "toggle")
      return {
        kind: "toggle",
        nodeId,
        open: node.attrs.open,
        title: node.attrs.title,
        blocks: node.content.map(blockOf),
      };
    if (node.type === "bulletList")
      return {
        kind: "bulletList",
        nodeId,
        items: node.content.map((item) => ({
          nodeId: register(item.attrs.nodeId),
          blocks: item.content.map(blockOf),
        })),
      };
    if (node.type === "orderedList")
      return {
        kind: "orderedList",
        nodeId,
        start: node.attrs.start,
        items: node.content.map((item) => ({
          nodeId: register(item.attrs.nodeId),
          blocks: item.content.map(blockOf),
        })),
      };
    if (node.type === "taskList")
      return {
        kind: "taskList",
        nodeId,
        items: node.content.map((item) => ({
          nodeId: register(item.attrs.nodeId),
          checked: item.attrs.checked,
          blocks: item.content.map(blockOf),
        })),
      };
    if (node.type === "codeBlock")
      return {
        kind: "codeBlock",
        nodeId,
        language: node.attrs.language,
        text: node.content.map((child) => child.text).join(""),
      };
    if (node.type === "mermaidBlock") return { kind: "mermaidBlock", nodeId, source: node.attrs.source };
    if (node.type === "mathBlock") return { kind: "mathBlock", nodeId, source: node.attrs.source };
    if (node.type === "table") {
      const columns: DocV2ReadingColumn[] = node.attrs.columns.map((column) => ({
        key: column.key,
        label: column.label,
        type: column.type,
        alignment: column.alignment ?? null,
        formula: column.formula,
        width: column.width ?? null,
        aggregate: column.aggregate ?? null,
      }));
      const grid = buildDocV2TableGrid(node);
      const tableData = computeDocV2TableData(node);
      const dataCellOf = (rowIndex: number, columnIndex: number) => {
        if (rowIndex < 1) return undefined;
        const row = tableData.rows[rowIndex - 1];
        return row?.cells.find((cell) => cell.columnIndex === columnIndex && cell.isOrigin);
      };
      const rows: DocV2ReadingTableRow[] = node.content.map((row, rowIndex) => ({
        nodeId: register(row.attrs.nodeId),
        header: rowIndex === 0,
        cells: grid.cells
          .filter((entry) => entry.rowIndex === rowIndex)
          .sort((left, right) => left.columnIndex - right.columnIndex)
          .map((entry) => {
            const dataCell = dataCellOf(entry.rowIndex, entry.columnIndex);
            const firstNodeId = entry.cell.content[0]?.attrs.nodeId;
            const computedBlock: readonly DocV2ReadingBlock[] | null =
              dataCell !== undefined && dataCell.computed
                ? [
                    {
                      kind: "paragraph",
                      nodeId: firstNodeId === undefined ? entry.nodeId : register(firstNodeId),
                      alignment: null,
                      inlines: dataCell.display === "" ? [] : [{ kind: "text", text: dataCell.display, marks: [] }],
                    },
                  ]
                : null;
            const blocks: readonly DocV2ReadingBlock[] = computedBlock ?? entry.cell.content.map(blockOf);
            const cellData: DocV2ReadingTableCellData | undefined =
              dataCell === undefined
                ? undefined
                : {
                    columnKey: dataCell.columnKey,
                    computed: dataCell.computed,
                    display: dataCell.display,
                    errorReason: dataCell.error?.reason ?? null,
                    errorMessage: dataCell.error?.message ?? null,
                  };
            return {
              kind: entry.kind,
              nodeId: register(entry.nodeId),
              column: entry.columnIndex,
              rowSpan: entry.rowSpan,
              colSpan: entry.colSpan,
              alignment: columns[entry.columnIndex]?.alignment ?? null,
              blocks,
              ...(cellData === undefined ? {} : { data: cellData }),
            };
          }),
      }));
      const totals: DocV2ReadingTableAggregate[] = tableData.totals
        .filter((entry) => entry.aggregate !== "none")
        .map((entry) => ({
          columnKey: entry.columnKey,
          aggregate: entry.aggregate,
          display: entry.display,
          errorReason: entry.error?.reason ?? null,
          errorMessage: entry.error?.message ?? null,
        }));
      return {
        kind: "table",
        nodeId,
        columns,
        rows,
        ...(totals.length === 0 ? {} : { totals }),
      };
    }
    if (node.type === "image") {
      const attrs = node.attrs;
      assets.push({ nodeId, sha256: attrs.sha256, alt: attrs.alt, caption: attrs.caption });
      return {
        kind: "image",
        nodeId,
        sha256: attrs.sha256,
        alt: attrs.alt,
        caption: attrs.caption,
        width: attrs.width,
        alignment: attrs.alignment,
        link: attrs.link ?? null,
      };
    }
    return { kind: "horizontalRule", nodeId };
  };

  const blocks = state.doc.content.map(blockOf);
  return {
    formatVersion: DOC_V2_FORMAT_VERSION,
    schemaVersion: DOC_V2_SCHEMA_VERSION,
    kind: DOC_V2_READING_KIND,
    blocks,
    nodeIds,
    assets,
    internalRefs,
    links,
  };
};

export function buildDocV2ReadingModel(
  input: unknown,
  options: DocV2ReadingBuildOptions = {},
): DocV2ReadingBuildResult {
  const validated = validateDocV2State(input, {
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
  });
  if (!validated.ok) return validated;
  return { ok: true, value: buildDocument(validated.value, options) };
}

type RenderContext = {
  mode: DocV2ReadingRenderMode;
  options: DocV2ReadingRenderOptions;
  nodeIds: ReadonlySet<string>;
};

const resolveLinkTarget = (href: string, title: string | null, text: string, ctx: RenderContext): string | null => {
  const decision = ctx.options.resolveLink?.({ href, title, text }) ?? { kind: "link" as const };
  if (decision.kind !== "link") return null;
  return safeLinkTarget(decision.href ?? href, ctx.mode);
};

const renderTextMarks = (text: string, marks: readonly DocV2ReadingMark[], ctx: RenderContext): string => {
  let html = escapeHtml(text);
  const nonLink = marks.filter((mark) => mark.type !== "link");
  const link = marks.find((mark) => mark.type === "link");
  for (const mark of [...nonLink].reverse()) {
    if (mark.type === "bold") html = `<strong>${html}</strong>`;
    else if (mark.type === "italic") html = `<em>${html}</em>`;
    else if (mark.type === "underline") html = `<u>${html}</u>`;
    else if (mark.type === "strike") html = `<s>${html}</s>`;
    else if (mark.type === "highlight") html = `<mark>${html}</mark>`;
    else if (mark.type === "subscript") html = `<sub>${html}</sub>`;
    else if (mark.type === "superscript") html = `<sup>${html}</sup>`;
    else if (mark.type === "code") html = `<code>${html}</code>`;
  }
  if (link !== undefined && link.type === "link") {
    const target = resolveLinkTarget(link.attrs.href, link.attrs.title, text, ctx);
    if (target !== null) {
      const title = link.attrs.title === null ? "" : ` title="${escapeHtml(link.attrs.title)}"`;
      const safe = /^(?:https?:\/\/|mailto:)/i.test(target) ? ' target="_blank" rel="noopener noreferrer"' : "";
      html = `<a href="${escapeHtml(target)}"${title}${safe}>${html}</a>`;
    }
  }
  return html;
};

const renderInternalRef = (ref: DocV2ReadingInternalRef, ctx: RenderContext): string => {
  const explicit = ctx.options.resolveInternalRef?.(ref);
  let decision: DocV2ReadingRefDecision;
  if (explicit !== undefined) decision = explicit;
  else
    decision = ctx.nodeIds.has(ref.targetNodeId) ? { kind: "link", href: `#${ref.targetNodeId}` } : { kind: "missing" };
  const attrs = `${nodeAttrs(ref.nodeId)} class="doc-ref`;
  if (decision.kind === "out-of-scope") {
    const label = ref.label.length > 0 ? ref.label : "Reference unavailable";
    return `<span${attrs} doc-ref-unavailable" data-ref-state="out-of-scope">${escapeHtml(label)}</span>`;
  }
  if (decision.kind === "missing") {
    const label = ref.label.length > 0 ? ref.label : ref.targetNodeId;
    return `<span${attrs} doc-ref-broken" data-ref-state="missing">${escapeHtml(label)}</span>`;
  }
  if (decision.kind === "plain") {
    const label = ref.label.length > 0 ? ref.label : ref.targetNodeId;
    return `<span${attrs}" data-ref-state="plain">${escapeHtml(label)}</span>`;
  }
  const rawTarget = decision.href ?? `#${ref.targetNodeId}`;
  const target = safeLinkTarget(rawTarget, ctx.mode);
  if (target === null) {
    const label = ref.label.length > 0 ? ref.label : ref.targetNodeId;
    return `<span${attrs} doc-ref-broken" data-ref-state="missing">${escapeHtml(label)}</span>`;
  }
  const label = ref.label.length > 0 ? ref.label : ref.targetNodeId;
  return `<a href="${escapeHtml(target)}"${attrs}" data-ref-state="resolved">${escapeHtml(label)}</a>`;
};

const renderInline = (inline: DocV2ReadingInline, ctx: RenderContext): string => {
  if (inline.kind === "text") return renderTextMarks(inline.text, inline.marks, ctx);
  if (inline.kind === "hardBreak") return "<br>";
  if (inline.kind === "internalRef") return renderInternalRef(inline, ctx);
  if (inline.kind === "date") {
    const datetime = inline.end === null ? inline.start : `${inline.start}/${inline.end}`;
    return `<time${nodeAttrs(inline.nodeId)} class="doc-date" datetime="${escapeHtml(datetime)}">${escapeHtml(docV2DateLabel(inline.start, inline.end))}</time>`;
  }
  if (inline.kind === "mention") {
    const target = inline.userId === null ? "" : ` data-mention-user-id="${escapeHtml(inline.userId)}"`;
    return `<span${nodeAttrs(inline.nodeId)} class="doc-mention"${target}>@${escapeHtml(inline.label)}</span>`;
  }
  if (inline.kind === "localSelect") {
    const options = inline.options.map((option) => escapeHtml(option)).join(",");
    const values =
      inline.values.length === 0
        ? `<span class="doc-local-select-empty">No selection</span>`
        : inline.values
            .map(
              (value) =>
                `<span class="doc-local-select-value" data-value="${escapeHtml(value)}">${escapeHtml(value)}</span>`,
            )
            .join("");
    return `<span${nodeAttrs(inline.nodeId)} class="doc-local-select" role="group" aria-label="Local selection" data-multiple="${inline.multiple}" data-options="${options}">${values}</span>`;
  }
  const specialized = ctx.options.renderSpecializedInline?.(inline);
  const inner = specialized === undefined || specialized === null ? escapeHtml(inline.source) : specialized;
  return `<span${nodeAttrs(inline.nodeId)} class="doc-math-inline" data-specialized="math-inline">${inner}</span>`;
};

const renderInlines = (inlines: readonly DocV2ReadingInline[], ctx: RenderContext): string =>
  inlines.map((inline) => renderInline(inline, ctx)).join("");

const renderImage = (block: Extract<DocV2ReadingBlock, { kind: "image" }>, ctx: RenderContext): string => {
  const alignment = block.alignment ?? "left";
  const decision = ctx.options.resolveImage?.({
    nodeId: block.nodeId,
    sha256: block.sha256,
    alt: block.alt,
    caption: block.caption,
  }) ?? { kind: "unavailable" as const };
  const src = decision.kind === "authorized" ? safeImageSource(decision.src, ctx.mode) : null;
  const caption = block.caption === null ? "" : `<figcaption>${escapeHtml(block.caption)}</figcaption>`;
  if (src === null) {
    const label = block.alt.length > 0 ? block.alt : "Image unavailable";
    return `<figure${nodeAttrs(block.nodeId)} class="doc-image doc-align-${alignment} doc-image-unavailable" data-image-state="unavailable"><span class="doc-image-placeholder" role="img" aria-label="${escapeHtml(label)}">${escapeHtml(label)}</span>${caption}</figure>`;
  }
  const width = block.width === null ? "" : ` width="${block.width}"`;
  const image = `<img src="${escapeHtml(src)}" alt="${escapeHtml(block.alt)}"${width}>`;
  const linkTarget = block.link === null ? null : safeLinkTarget(block.link, ctx.mode);
  const linked =
    linkTarget === null
      ? image
      : `<a href="${escapeHtml(linkTarget)}"${/^(?:https?:\/\/|mailto:)/i.test(linkTarget) ? ' target="_blank" rel="noopener noreferrer"' : ""}>${image}</a>`;
  return `<figure${nodeAttrs(block.nodeId)} class="doc-image doc-align-${alignment}" data-image-state="authorized">${linked}${caption}</figure>`;
};

const indexEntryHtml = (entry: DocV2ReadingIndexEntry, ctx: RenderContext): string => {
  const ref: DocV2ReadingInternalRef = {
    kind: "internalRef",
    nodeId: entry.nodeId,
    targetNodeId: entry.nodeId,
    label: entry.label,
  };
  const explicit = ctx.options.resolveInternalRef?.(ref);
  const decision: DocV2ReadingRefDecision =
    explicit ?? (ctx.nodeIds.has(entry.nodeId) ? { kind: "link", href: `#${entry.nodeId}` } : { kind: "missing" });
  if (decision.kind === "link") {
    const target = safeLinkTarget(decision.href ?? `#${entry.nodeId}`, ctx.mode);
    if (target !== null)
      return `<a class="doc-index-link" href="${escapeHtml(target)}" data-index-target="${entry.nodeId}" data-ref-state="resolved">${escapeHtml(entry.label)}</a>`;
    return `<span class="doc-index-label doc-ref-broken" data-ref-state="missing">${escapeHtml(entry.label)}</span>`;
  }
  if (decision.kind === "out-of-scope") {
    return `<span class="doc-index-label doc-ref-unavailable" data-ref-state="out-of-scope">${escapeHtml(entry.label)}</span>`;
  }
  return `<span class="doc-index-label doc-ref-broken" data-ref-state="${decision.kind}">${escapeHtml(entry.label)}</span>`;
};

const renderIndexTree = (
  entries: readonly DocV2ReadingIndexEntry[],
  start: number,
  level: number,
  ctx: RenderContext,
): { html: string; next: number } => {
  const items: string[] = [];
  let index = start;
  while (index < entries.length) {
    const entry = entries[index] as DocV2ReadingIndexEntry;
    if (entry.level < level) break;
    index += 1;
    let nested = "";
    const following = entries[index];
    if (following !== undefined && following.level > entry.level) {
      const child = renderIndexTree(entries, index, following.level, ctx);
      nested = child.html === "" ? "" : `<ul class="doc-index">${child.html}</ul>`;
      index = child.next;
    }
    items.push(
      `<li class="doc-index-item" data-index-level="${entry.level}">${indexEntryHtml(entry, ctx)}${nested}</li>`,
    );
  }
  return { html: items.join(""), next: index };
};

const renderIndex = (block: Extract<DocV2ReadingBlock, { kind: "index" }>, ctx: RenderContext): string => {
  if (block.entries.length === 0) {
    return `<nav${nodeAttrs(block.nodeId)} class="doc-index doc-index-empty" data-index-scope="${block.scope}"></nav>`;
  }
  const rootLevel = Math.min(...block.entries.map((entry) => entry.level));
  return `<nav${nodeAttrs(block.nodeId)} class="doc-index" data-index-scope="${block.scope}"><ul class="doc-index">${renderIndexTree(block.entries, 0, rootLevel, ctx).html}</ul></nav>`;
};

const textAlignmentAttrs = (alignment: DocV2ReadingAlignment | null): string =>
  alignment === null || alignment === "left" ? "" : ` class="doc-align-${alignment}"`;

const renderBlock = (block: DocV2ReadingBlock, ctx: RenderContext): string => {
  if (block.kind === "index") return renderIndex(block, ctx);
  if (block.kind === "paragraph")
    return `<p${nodeAttrs(block.nodeId)}${textAlignmentAttrs(block.alignment)}>${renderInlines(block.inlines, ctx)}</p>`;
  if (block.kind === "heading") {
    const tag = `h${block.level}`;
    return `<${tag}${nodeAttrs(block.nodeId)}${textAlignmentAttrs(block.alignment)}>${renderInlines(block.inlines, ctx)}</${tag}>`;
  }
  if (block.kind === "blockquote")
    return `<blockquote${nodeAttrs(block.nodeId)}>${block.blocks.map((child) => renderBlock(child, ctx)).join("")}</blockquote>`;
  if (block.kind === "callout") {
    const title = block.title === null ? "" : `<p class="doc-callout-title">${escapeHtml(block.title)}</p>`;
    const label = block.title ?? block.calloutKind;
    return `<aside${nodeAttrs(block.nodeId)} class="doc-callout doc-callout-${escapeHtml(block.calloutKind)}" role="note" aria-label="${escapeHtml(label)}" data-callout-kind="${escapeHtml(block.calloutKind)}">${title}<div class="doc-callout-body">${block.blocks.map((child) => renderBlock(child, ctx)).join("")}</div></aside>`;
  }
  if (block.kind === "toggle") {
    const open = block.open ? " open" : "";
    return `<details${nodeAttrs(block.nodeId)} class="doc-toggle"${open}><summary class="doc-toggle-title">${escapeHtml(block.title)}</summary><div class="doc-toggle-content">${block.blocks.map((child) => renderBlock(child, ctx)).join("")}</div></details>`;
  }
  if (block.kind === "bulletList")
    return `<ul${nodeAttrs(block.nodeId)} class="doc-list">${block.items
      .map(
        (item) => `<li${nodeAttrs(item.nodeId)}>${item.blocks.map((child) => renderBlock(child, ctx)).join("")}</li>`,
      )
      .join("")}</ul>`;
  if (block.kind === "orderedList") {
    const start = block.start !== 1 ? ` start="${block.start}"` : "";
    return `<ol${nodeAttrs(block.nodeId)} class="doc-list"${start}>${block.items
      .map(
        (item) => `<li${nodeAttrs(item.nodeId)}>${item.blocks.map((child) => renderBlock(child, ctx)).join("")}</li>`,
      )
      .join("")}</ol>`;
  }
  if (block.kind === "taskList")
    return `<ul${nodeAttrs(block.nodeId)} class="doc-list doc-task-list">${block.items
      .map((item) => {
        const label = item.checked ? "Completed task" : "Incomplete task";
        const checked = item.checked ? " checked" : "";
        return `<li${nodeAttrs(item.nodeId)} class="doc-task-item" data-checked="${item.checked}"><input type="checkbox" disabled${checked} aria-label="${label}"><div class="doc-task-content">${item.blocks.map((child) => renderBlock(child, ctx)).join("")}</div></li>`;
      })
      .join("")}</ul>`;
  if (block.kind === "codeBlock") {
    const specialized = ctx.options.renderSpecializedBlock?.(block);
    const inner = specialized === undefined || specialized === null ? escapeHtml(block.text) : specialized;
    const language = block.language === null ? "" : ` data-language="${escapeHtml(block.language)}"`;
    const codeClass = block.language === null ? "" : ` class="language-${escapeHtml(block.language)}"`;
    return `<pre${nodeAttrs(block.nodeId)} class="doc-code"${language}><code${codeClass}>${inner}</code></pre>`;
  }
  if (block.kind === "mermaidBlock" || block.kind === "mathBlock") {
    const specialized = ctx.options.renderSpecializedBlock?.(block);
    const tag = block.kind === "mermaidBlock" ? "mermaid" : "math";
    const inner =
      specialized === undefined || specialized === null
        ? `<pre class="doc-specialized-source"><code class="language-${tag}">${escapeHtml(block.source)}</code></pre>`
        : specialized;
    return `<div${nodeAttrs(block.nodeId)} class="doc-block doc-${block.kind}" data-specialized="${tag === "mermaid" ? "mermaid" : "math"}">${inner}</div>`;
  }
  if (block.kind === "table") {
    const columnMeta = (index: number): string => {
      const column = block.columns[index];
      if (column === undefined) return "";
      const align = column.alignment === null ? "" : ` style="text-align:${column.alignment}"`;
      return `${align} data-column-key="${escapeHtml(column.key)}" data-column-type="${escapeHtml(column.type)}"`;
    };
    const alignAttr = (alignment: DocV2ReadingAlignment | null): string =>
      alignment === null ? "" : ` style="text-align:${alignment}"`;
    const headerRows = block.rows.filter((row) => row.header);
    const bodyRows = block.rows.filter((row) => !row.header);
    const cellDataAttrs = (cell: DocV2ReadingTableCell): string => {
      if (cell.data === undefined) return "";
      if (cell.data.errorReason !== null) {
        const kind = cell.data.computed ? "data-formula-error" : "data-cell-error";
        return ` class="doc-table-cell-error" ${kind}="${escapeHtml(cell.data.errorReason)}" title="${escapeHtml(cell.data.errorMessage ?? "")}"`;
      }
      return cell.data.computed ? ' data-formula-cell="true"' : "";
    };
    const renderRow = (row: DocV2ReadingTableRow, header: boolean): string => {
      const cells = row.cells
        .map((cell) => {
          const tag = cell.kind === "tableHeader" || header ? "th" : "td";
          const scope = tag === "th" ? ' scope="col"' : "";
          const spans =
            (cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : "") +
            (cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : "");
          const meta = tag === "th" ? columnMeta(cell.column) : alignAttr(cell.alignment);
          const dataAttrs = header ? "" : cellDataAttrs(cell);
          return `<${tag}${nodeAttrs(cell.nodeId)}${spans}${scope}${meta}${dataAttrs}>${cell.blocks
            .map((child) => renderBlock(child, ctx))
            .join("")}</${tag}>`;
        })
        .join("");
      return `<tr${nodeAttrs(row.nodeId)}>${cells}</tr>`;
    };
    const colgroup = block.columns.some((column) => column.width !== null)
      ? `<colgroup>${block.columns
          .map((column) => `<col${column.width === null ? "" : ` style="width:${column.width}px"`}></col>`)
          .join("")}</colgroup>`
      : "";
    const head =
      headerRows.length === 0 ? "" : `<thead>${headerRows.map((row) => renderRow(row, true)).join("")}</thead>`;
    const body = bodyRows.length === 0 ? "" : `<tbody>${bodyRows.map((row) => renderRow(row, false)).join("")}</tbody>`;
    const totals = block.totals ?? [];
    const totalByColumn = new Map(totals.map((entry) => [entry.columnKey, entry]));
    const totalCells = block.columns
      .map((column, index) => {
        const total = totalByColumn.get(column.key);
        if (total === undefined) {
          return index === 0
            ? '<th scope="row" data-total-label="true"><span class="doc-table-total-label">Total</span></th>'
            : "<td></td>";
        }
        const errorAttrs =
          total.errorReason === null
            ? ""
            : ` class="doc-table-cell-error" data-aggregate-error="${escapeHtml(total.errorReason)}" title="${escapeHtml(total.errorMessage ?? "")}"`;
        const meta = ` data-column-key="${escapeHtml(column.key)}" data-aggregate="${escapeHtml(total.aggregate)}"`;
        if (index === 0) {
          return `<th scope="row"${meta}${errorAttrs}><span class="doc-table-total-label">Total</span> <span data-aggregate-value="true">${escapeHtml(total.display)}</span></th>`;
        }
        return `<td${meta}${errorAttrs}><span data-aggregate-value="true">${escapeHtml(total.display)}</span></td>`;
      })
      .join("");
    const foot = totals.length === 0 ? "" : `<tfoot><tr class="doc-table-total">${totalCells}</tr></tfoot>`;
    return `<div class="doc-table-wrap"><table${nodeAttrs(block.nodeId)} class="doc-table">${colgroup}${head}${body}${foot}</table></div>`;
  }
  if (block.kind === "image") return renderImage(block, ctx);
  return `<hr${nodeAttrs(block.nodeId)}>`;
};

export function renderDocV2ReadingHtml(model: DocV2ReadingDocument, options: DocV2ReadingRenderOptions = {}): string {
  const ctx: RenderContext = {
    mode: options.mode ?? "screen",
    options,
    nodeIds: new Set(model.nodeIds),
  };
  const blocks = model.blocks.map((block) => renderBlock(block, ctx)).join("");
  return `<article class="${DOC_V2_READING_CLASS}" data-format-version="2" data-schema-version="1">${blocks}</article>`;
}

export function renderDocV2Reading(input: unknown, options: DocV2ReadingRenderInput = {}): DocV2ReadingRenderResult {
  const model = buildDocV2ReadingModel(input, options);
  if (!model.ok) return model;
  return { ok: true, value: { html: renderDocV2ReadingHtml(model.value, options), model: model.value } };
}

export function renderDocV2HtmlDocument(
  input: unknown,
  options: DocV2HtmlDocumentOptions = {},
): DocV2HtmlDocumentResult {
  const rendered = renderDocV2Reading(input, options);
  if (!rendered.ok) return rendered;
  const title =
    options.title === null || options.title === undefined || options.title.trim().length === 0
      ? "Document"
      : options.title;
  const lang =
    options.lang === undefined || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(options.lang) ? "en" : options.lang;
  const html = `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${DOC_V2_READING_TOKENS}
</style>
<style>
${DOC_V2_READING_CSS}
</style>
</head>
<body class="docv2-page">
${rendered.value.html}
</body>
</html>
`;
  return { ok: true, value: { html, model: rendered.value.model } };
}
