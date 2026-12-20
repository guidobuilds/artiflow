import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_LEGACY_BLOCK_ID_PATTERN,
  DOC_V2_NODE_ID_PATTERN,
  canonicalJsonValue,
  generateDocV2NodeId,
  validateDocV2State,
  type DocV2BlockNode,
  type DocV2Column,
  type DocV2HeadingNode,
  type DocV2InlineNode,
  type DocV2Limits,
  type DocV2Mark,
  type DocV2State,
  type DocV2TableCellNode,
  type DocV2TableHeaderNode,
  type DocV2TableNode,
  type DocV2TableRowNode,
  type DocV2ValidationError,
} from "./doc-v2.ts";
import { documentBlocks } from "./document-operations.ts";

export const DOC_V2_V1_MAP_FORMAT_VERSION = 2;
export const DOC_V2_V1_MAP_KIND = "doc-v1-map";
export const DOC_V2_V1_MAP_SCHEMA_VERSION = 1;
export const DOC_V2_TAB_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export type DocV2V1TabMap = {
  tabId: string;
  bToN: Record<string, string>;
  nToB: Record<string, string>;
  nodeIds: string[];
};

export type DocV2V1Map = {
  formatVersion: 2;
  kind: "doc-v1-map";
  schemaVersion: 1;
  tabs: Record<string, DocV2V1TabMap>;
};

export type DocV2V1ErrorReason =
  | "unsupported_document_version"
  | "invalid_v1_document"
  | "invalid_tab_id"
  | "invalid_block_id"
  | "invalid_block_kind"
  | "duplicate_block_id"
  | "block_mismatch"
  | "invalid_map"
  | "invalid_map_bijection"
  | "node_id_collision"
  | "invalid_node_id"
  | "invalid_v1_table"
  | "validation_failed";

export type DocV2V1Error = {
  code: "doc_invalid" | "unsupported_document_version";
  reason: DocV2V1ErrorReason;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  detail?: Record<string, unknown>;
  validation?: DocV2ValidationError;
};

export type DocV2V1Failure = { ok: false; error: DocV2V1Error };

export type DocV2V1Result<T> = { ok: true; value: T } | DocV2V1Failure;

export type DocV2V1BlockKind = "heading" | "paragraph" | "list-item" | "code-fence" | "table" | "pending";

export type DocV2V1Block = {
  id: string;
  kind: DocV2V1BlockKind;
  content: string;
};

export type DocV2V1Document = {
  formatVersion: number;
  text: string;
};

export type ConvertV1TabInput = {
  tabId: string;
  document: DocV2V1Document;
  blocks: readonly DocV2V1Block[];
};

export type ConvertV1TabOptions = {
  map?: DocV2V1Map;
  limits?: Partial<DocV2Limits>;
  mintNodeId?: () => string;
};

export type ConvertV1TabValue = {
  tabId: string;
  state: DocV2State;
  map: DocV2V1Map;
  mappedBlocks: Record<string, string>;
};

const V1_BLOCK_KINDS: readonly DocV2V1BlockKind[] = [
  "heading",
  "paragraph",
  "list-item",
  "code-fence",
  "table",
  "pending",
];

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
};

const error = (
  reason: DocV2V1ErrorReason,
  pointer: string,
  extra: {
    code?: "doc_invalid" | "unsupported_document_version";
    tabId?: string;
    nodeId?: string;
    detail?: Record<string, unknown>;
    validation?: DocV2ValidationError;
  } = {},
): DocV2V1Failure => ({
  ok: false,
  error: {
    code: extra.code ?? "doc_invalid",
    reason,
    pointer,
    ...(extra.tabId === undefined ? {} : { tabId: extra.tabId }),
    ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    ...(extra.validation === undefined ? {} : { validation: extra.validation }),
  },
});

const sortRecord = (record: Record<string, string>): Record<string, string> => {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) sorted[key] = record[key] as string;
  return sorted;
};

export function validateDocV2V1Map(input: unknown): DocV2V1Result<DocV2V1Map> {
  if (!isPlainObject(input)) return error("invalid_map", "", { detail: { expected: "doc-v1-map object" } });
  const record = input as Record<string, unknown>;
  for (const key of ["formatVersion", "kind", "schemaVersion", "tabs"]) {
    if (!(key in record)) return error("invalid_map", pointerOf("", key), { detail: { expected: key } });
  }
  for (const key of Object.keys(record).sort()) {
    if (!["formatVersion", "kind", "schemaVersion", "tabs"].includes(key)) {
      return error("invalid_map", pointerOf("", key), { detail: { unexpected: key } });
    }
  }
  if (record.formatVersion !== DOC_V2_V1_MAP_FORMAT_VERSION) {
    return error("invalid_map", "/formatVersion", {
      detail: { expected: DOC_V2_V1_MAP_FORMAT_VERSION, actual: record.formatVersion },
    });
  }
  if (record.kind !== DOC_V2_V1_MAP_KIND) {
    return error("invalid_map", "/kind", { detail: { expected: DOC_V2_V1_MAP_KIND } });
  }
  if (record.schemaVersion !== DOC_V2_V1_MAP_SCHEMA_VERSION) {
    return error("invalid_map", "/schemaVersion", {
      detail: { expected: DOC_V2_V1_MAP_SCHEMA_VERSION, actual: record.schemaVersion },
    });
  }
  if (!isPlainObject(record.tabs)) return error("invalid_map", "/tabs", { detail: { expected: "object of tabs" } });
  const tabsRecord = record.tabs as Record<string, unknown>;
  const seenNodeIds = new Map<string, string>();
  const tabs: Record<string, DocV2V1TabMap> = {};
  for (const tabId of Object.keys(tabsRecord).sort()) {
    const tabPointer = pointerOf("/tabs", tabId);
    if (!DOC_V2_TAB_ID_PATTERN.test(tabId)) return error("invalid_tab_id", tabPointer, { tabId });
    const rawTab = tabsRecord[tabId];
    if (!isPlainObject(rawTab))
      return error("invalid_map", tabPointer, { tabId, detail: { expected: "tab map object" } });
    const tabRecord = rawTab as Record<string, unknown>;
    for (const key of Object.keys(tabRecord).sort()) {
      if (!["tabId", "bToN", "nToB", "nodeIds"].includes(key)) {
        return error("invalid_map", pointerOf(tabPointer, key), { tabId, detail: { unexpected: key } });
      }
    }
    if (tabRecord.tabId !== tabId) {
      return error("invalid_map", pointerOf(tabPointer, "tabId"), { tabId, detail: { expected: tabId } });
    }
    if (!isPlainObject(tabRecord.bToN) || !isPlainObject(tabRecord.nToB) || !Array.isArray(tabRecord.nodeIds)) {
      return error("invalid_map", tabPointer, { tabId, detail: { expected: "bToN, nToB and nodeIds" } });
    }
    const rawNodeIds = tabRecord.nodeIds as unknown[];
    const nodeIdsPointer = pointerOf(tabPointer, "nodeIds");
    const nodeIdSet = new Set<string>();
    for (const [index, rawNodeId] of rawNodeIds.entries()) {
      const entryPointer = pointerOf(nodeIdsPointer, index);
      if (typeof rawNodeId !== "string" || !DOC_V2_NODE_ID_PATTERN.test(rawNodeId)) {
        return error("invalid_node_id", entryPointer, { tabId });
      }
      if (nodeIdSet.has(rawNodeId)) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { duplicateWithinTab: true },
        });
      }
      const firstTab = seenNodeIds.get(rawNodeId);
      if (firstTab !== undefined) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { duplicateAcrossTabs: firstTab },
        });
      }
      seenNodeIds.set(rawNodeId, tabId);
      nodeIdSet.add(rawNodeId);
    }
    const rawBToN = tabRecord.bToN as Record<string, unknown>;
    const rawNToB = tabRecord.nToB as Record<string, unknown>;
    const bKeys = Object.keys(rawBToN).sort();
    const nKeys = Object.keys(rawNToB).sort();
    const bToN: Record<string, string> = {};
    const nToB: Record<string, string> = {};
    if (bKeys.length !== nKeys.length) {
      return error("invalid_map_bijection", tabPointer, { tabId, detail: { bToN: bKeys.length, nToB: nKeys.length } });
    }
    for (const bId of bKeys) {
      const entryPointer = pointerOf(pointerOf(tabPointer, "bToN"), bId);
      if (!DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(bId)) {
        return error("invalid_block_id", entryPointer, { tabId });
      }
      const rawNodeId = rawBToN[bId];
      if (typeof rawNodeId !== "string" || !DOC_V2_NODE_ID_PATTERN.test(rawNodeId)) {
        return error("invalid_node_id", entryPointer, { tabId });
      }
      if (!nodeIdSet.has(rawNodeId)) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { missingFromNodeIds: rawNodeId },
        });
      }
      if (rawNToB[rawNodeId] !== bId) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { expectedReverse: bId },
        });
      }
      bToN[bId] = rawNodeId;
      nToB[rawNodeId] = bId;
    }
    for (const nodeId of nKeys) {
      const entryPointer = pointerOf(pointerOf(tabPointer, "nToB"), nodeId);
      if (!DOC_V2_NODE_ID_PATTERN.test(nodeId)) return error("invalid_node_id", entryPointer, { tabId });
      if (!nodeIdSet.has(nodeId)) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId,
          detail: { missingFromNodeIds: nodeId },
        });
      }
      const rawBlockId = rawNToB[nodeId];
      if (typeof rawBlockId !== "string" || !DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(rawBlockId)) {
        return error("invalid_block_id", entryPointer, { tabId });
      }
      if (rawBToN[rawBlockId] !== nodeId) {
        return error("invalid_map_bijection", entryPointer, {
          tabId,
          nodeId,
          detail: { expectedForward: rawBlockId },
        });
      }
    }
    tabs[tabId] = {
      tabId,
      bToN: sortRecord(bToN),
      nToB: sortRecord(nToB),
      nodeIds: [...nodeIdSet].sort(),
    };
  }
  return {
    ok: true,
    value: {
      formatVersion: DOC_V2_V1_MAP_FORMAT_VERSION,
      kind: "doc-v1-map",
      schemaVersion: DOC_V2_V1_MAP_SCHEMA_VERSION,
      tabs,
    },
  };
}

export function canonicalDocV2V1Map(map: DocV2V1Map): string {
  return canonicalJsonValue(map);
}

export function legacyBlockIdOf(map: DocV2V1Map, tabId: string, nodeId: string): string | null {
  const tab = map.tabs[tabId];
  if (tab === undefined) return null;
  return tab.nToB[nodeId] ?? null;
}

export function docV2NodeIdOfLegacyBlock(map: DocV2V1Map, tabId: string, blockId: string): string | null {
  const tab = map.tabs[tabId];
  if (tab === undefined) return null;
  return tab.bToN[blockId] ?? null;
}

const emptyMap = (): DocV2V1Map => ({
  formatVersion: DOC_V2_V1_MAP_FORMAT_VERSION,
  kind: DOC_V2_V1_MAP_KIND,
  schemaVersion: DOC_V2_V1_MAP_SCHEMA_VERSION,
  tabs: {},
});

const cloneMap = (map: DocV2V1Map): DocV2V1Map => {
  const tabs: Record<string, DocV2V1TabMap> = {};
  for (const [tabId, tab] of Object.entries(map.tabs)) {
    tabs[tabId] = { tabId: tab.tabId, bToN: { ...tab.bToN }, nToB: { ...tab.nToB }, nodeIds: [...tab.nodeIds] };
  }
  return {
    formatVersion: map.formatVersion,
    kind: map.kind,
    schemaVersion: map.schemaVersion,
    tabs,
  };
};

const isSafeHref = (href: string): boolean => {
  if (href.length === 0 || href !== href.trim() || /\s/.test(href) || href.includes("\\") || href.startsWith("//"))
    return false;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme === null) return true;
  const name = (scheme[1] as string).toLowerCase();
  return name === "http" || name === "https" || name === "mailto";
};

type InlinePiece = { text: string; marks: DocV2Mark[] };

const markKey = (marks: readonly DocV2Mark[]): string =>
  marks
    .map((mark) => (mark.type === "link" ? `link:${mark.attrs.href}:${mark.attrs.title ?? ""}` : mark.type))
    .join("|");

const pushPiece = (pieces: InlinePiece[], text: string, marks: readonly DocV2Mark[]): void => {
  if (text.length === 0) return;
  const last = pieces[pieces.length - 1];
  if (last !== undefined && markKey(last.marks) === markKey(marks)) {
    last.text += text;
    return;
  }
  pieces.push({ text, marks: [...marks] });
};

const findClosing = (source: string, delimiter: string, from: number): number => {
  let index = from;
  while (index < source.length) {
    const found = source.indexOf(delimiter, index);
    if (found === -1) return -1;
    if (found > 0 && source[found - 1] === "\\") {
      index = found + delimiter.length;
      continue;
    }
    return found;
  }
  return -1;
};

const parseInlinePieces = (source: string, marks: DocV2Mark[]): InlinePiece[] => {
  const pieces: InlinePiece[] = [];
  let index = 0;
  let buffer = "";
  const flush = (): void => {
    if (buffer.length > 0) {
      pushPiece(pieces, buffer, marks);
      buffer = "";
    }
  };
  while (index < source.length) {
    const char = source[index] as string;
    if (char === "\\" && index + 1 < source.length) {
      buffer += source[index + 1] as string;
      index += 2;
      continue;
    }
    if (char === "`") {
      const close = findClosing(source, "`", index + 1);
      if (close > index + 1) {
        flush();
        const inner = source.slice(index + 1, close);
        pushPiece(pieces, inner, [...marks, { type: "code" }]);
        index = close + 1;
        continue;
      }
    }
    if (source.startsWith("**", index)) {
      const close = findClosing(source, "**", index + 2);
      if (close > index + 2) {
        flush();
        for (const piece of parseInlinePieces(source.slice(index + 2, close), [...marks, { type: "bold" }])) {
          pushPiece(pieces, piece.text, piece.marks);
        }
        index = close + 2;
        continue;
      }
    }
    if (source.startsWith("~~", index)) {
      const close = findClosing(source, "~~", index + 2);
      if (close > index + 2) {
        flush();
        for (const piece of parseInlinePieces(source.slice(index + 2, close), [...marks, { type: "strike" }])) {
          pushPiece(pieces, piece.text, piece.marks);
        }
        index = close + 2;
        continue;
      }
    }
    if (char === "*" || char === "_") {
      const close = findClosing(source, char, index + 1);
      if (close > index + 1) {
        flush();
        for (const piece of parseInlinePieces(source.slice(index + 1, close), [...marks, { type: "italic" }])) {
          pushPiece(pieces, piece.text, piece.marks);
        }
        index = close + 1;
        continue;
      }
    }
    if (char === "[") {
      const labelEnd = source.indexOf("](", index + 1);
      if (labelEnd > index + 1) {
        const hrefEnd = source.indexOf(")", labelEnd + 2);
        if (hrefEnd > labelEnd + 2) {
          const label = source.slice(index + 1, labelEnd);
          const href = source.slice(labelEnd + 2, hrefEnd);
          if (isSafeHref(href)) {
            flush();
            for (const piece of parseInlinePieces(label, [...marks, { type: "link", attrs: { href, title: null } }])) {
              pushPiece(pieces, piece.text, piece.marks);
            }
            index = hrefEnd + 1;
            continue;
          }
        }
      }
    }
    buffer += char;
    index += 1;
  }
  flush();
  return pieces;
};

const markRank: Record<string, number> = { bold: 0, italic: 1, strike: 2, code: 3, link: 4 };

const inlineOfMarkdown = (source: string): DocV2InlineNode[] => {
  const pieces = parseInlinePieces(source, []);
  const nodes: DocV2InlineNode[] = [];
  for (const piece of pieces) {
    if (piece.text.length === 0) continue;
    const seen = new Set<string>();
    const unique: DocV2Mark[] = [];
    for (const mark of piece.marks) {
      if (seen.has(mark.type)) continue;
      seen.add(mark.type);
      unique.push(mark);
    }
    unique.sort((left, right) => (markRank[left.type] ?? 99) - (markRank[right.type] ?? 99));
    nodes.push({ type: "text", text: piece.text, ...(unique.length === 0 ? {} : { marks: unique }) });
  }
  return nodes;
};

const plainOfMarkdown = (source: string): string =>
  inlineOfMarkdown(source)
    .map((node) => (node.type === "text" ? node.text : ""))
    .join("");

type ConversionState = {
  tabId: string;
  map: DocV2V1Map;
  tabMap: DocV2V1TabMap;
  taken: Set<string>;
  mint: () => string;
  limits?: Partial<DocV2Limits>;
};

const allocate = (state: ConversionState, pointer: string): DocV2V1Failure | string => {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    let candidate: string;
    try {
      candidate = state.mint();
    } catch {
      return error("node_id_collision", pointer, { tabId: state.tabId, detail: { mintFailed: true } });
    }
    if (typeof candidate !== "string" || !DOC_V2_NODE_ID_PATTERN.test(candidate)) {
      return error("invalid_node_id", pointer, {
        tabId: state.tabId,
        nodeId: typeof candidate === "string" ? candidate.slice(0, 128) : undefined,
      });
    }
    if (!state.taken.has(candidate)) {
      state.taken.add(candidate);
      return candidate;
    }
  }
  return error("node_id_collision", pointer, { tabId: state.tabId, detail: { exhausted: true } });
};

const isError = (value: DocV2V1Failure | string): value is DocV2V1Failure => typeof value !== "string";

const mintChild = (state: ConversionState, pointer: string): string => {
  const result = allocate(state, pointer);
  if (isError(result)) throw new ConversionFailure(result);
  return result;
};

class ConversionFailure extends Error {
  readonly result: DocV2V1Failure;
  constructor(result: DocV2V1Failure) {
    super(result.error.reason);
    this.result = result;
  }
}

const parseTableBlock = (
  state: ConversionState,
  block: DocV2V1Block,
  blockPointer: string,
  nodeId: string,
): DocV2TableNode | DocV2V1Failure => {
  const lines = block.content.split("\n");
  if (lines.length < 2)
    return error("invalid_v1_table", blockPointer, { tabId: state.tabId, detail: { blockId: block.id } });
  const splitRow = (line: string): string[] => {
    const trimmed = line.trim();
    const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
    return inner.split("|").map((cell) => cell.trim());
  };
  const delimiter = splitRow(lines[1] as string);
  if (delimiter.length === 0 || delimiter.some((cell) => !/^:?-+:?$/.test(cell))) {
    return error("invalid_v1_table", pointerOf(blockPointer, "content"), {
      tabId: state.tabId,
      detail: { blockId: block.id, reason: "delimiter_row" },
    });
  }
  const header = splitRow(lines[0] as string);
  if (header.length === 0 || delimiter.length !== header.length) {
    return error("invalid_v1_table", pointerOf(blockPointer, "content"), {
      tabId: state.tabId,
      detail: { blockId: block.id, reason: "column_count" },
    });
  }
  const dataRows: string[][] = [];
  for (let index = 2; index < lines.length; index += 1) {
    const cells = splitRow(lines[index] as string);
    if (cells.length !== header.length) {
      return error("invalid_v1_table", pointerOf(blockPointer, "content"), {
        tabId: state.tabId,
        detail: { blockId: block.id, row: index, expectedCells: header.length, actualCells: cells.length },
      });
    }
    dataRows.push(cells);
  }
  const tableNodeId = nodeId;
  const columns: DocV2Column[] = header.map((cell, index) => ({
    key: `c${index + 1}`,
    label: plainOfMarkdown(cell),
    type: "text",
    formula: null,
  }));
  const headerCells: DocV2TableHeaderNode[] = header.map((cell, index) => {
    const cellPointer = pointerOf(blockPointer, `header/${index}`);
    const cellNodeId = mintChild(state, cellPointer);
    const paragraphNodeId = mintChild(state, cellPointer);
    return {
      type: "tableHeader",
      attrs: { nodeId: cellNodeId },
      content: [{ type: "paragraph", attrs: { nodeId: paragraphNodeId }, content: inlineOfMarkdown(cell) }],
    };
  });
  const headerRow: DocV2TableRowNode = {
    type: "tableRow",
    attrs: { nodeId: mintChild(state, blockPointer) },
    content: headerCells,
  };
  const bodyRows: DocV2TableRowNode[] = dataRows.map((cells, rowIndex) => {
    const rowPointer = pointerOf(blockPointer, `row/${rowIndex}`);
    const rowCells: DocV2TableCellNode[] = cells.map((cell, cellIndex) => {
      const cellPointer = pointerOf(rowPointer, cellIndex);
      return {
        type: "tableCell",
        attrs: { nodeId: mintChild(state, cellPointer) },
        content: [
          {
            type: "paragraph",
            attrs: { nodeId: mintChild(state, cellPointer) },
            content: inlineOfMarkdown(cell),
          },
        ],
      };
    });
    return { type: "tableRow", attrs: { nodeId: mintChild(state, rowPointer) }, content: rowCells };
  });
  return {
    type: "table",
    attrs: { nodeId: tableNodeId, columns },
    content: [headerRow, ...bodyRows],
  };
};

const convertBlock = (
  state: ConversionState,
  block: DocV2V1Block,
  blockPointer: string,
  nodeId: string,
): DocV2BlockNode => {
  if (block.kind === "heading") {
    const match = /^ {0,3}(#{1,6})(?:\s+(.*))?$/.exec(block.content.split("\n")[0] ?? "");
    const level = match === null ? 1 : (match[1] as string).length;
    const text = (match === null ? block.content : (match[2] ?? "")).trim();
    const node: DocV2HeadingNode = {
      type: "heading",
      attrs: { nodeId, level },
      content: inlineOfMarkdown(text),
    };
    return node;
  }
  if (block.kind === "paragraph" || block.kind === "pending") {
    return {
      type: "paragraph",
      attrs: { nodeId },
      content: inlineOfMarkdown(block.content),
    };
  }
  if (block.kind === "code-fence") {
    const lines = block.content.split("\n");
    const opening = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)?/.exec(lines[0] ?? "");
    const marker = opening?.[1] ?? "```";
    const rawInfo = opening?.[2] ?? "";
    const language = /^[A-Za-z0-9_+#.-]{1,32}$/.test(rawInfo) ? rawInfo : null;
    const last = lines.length > 1 ? (lines[lines.length - 1] ?? "") : "";
    const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(last);
    const hasClosing =
      closing !== null &&
      closing[1] !== undefined &&
      (closing[1][0] === marker[0] || closing[1].length === 0) &&
      (closing[1] as string).length >= marker.length;
    const bodyLines = lines.slice(1, hasClosing ? lines.length - 1 : lines.length);
    const text = bodyLines.join("\n");
    return {
      type: "codeBlock",
      attrs: { nodeId, language },
      content: text.length === 0 ? [] : [{ type: "text", text }],
    };
  }
  if (block.kind === "list-item") {
    const lines = block.content.split("\n");
    const firstLine = lines[0] ?? "";
    const ordered = /^(\s*)(\d{1,9})([.)])\s+(.*)$/.exec(firstLine);
    const bullet = ordered === null ? /^(\s*)([-*+])\s+(.*)$/.exec(firstLine) : null;
    const restLines = lines.slice(1).map((line) => line.replace(/^\s{0,4}/, ""));
    const firstText = ordered !== null ? (ordered[4] as string) : bullet !== null ? (bullet[3] as string) : firstLine;
    const text = [firstText, ...restLines].join("\n");
    const listItemNodeId = mintChild(state, blockPointer);
    const paragraphNodeId = mintChild(state, blockPointer);
    const listItem = {
      type: "listItem" as const,
      attrs: { nodeId: listItemNodeId },
      content: [
        {
          type: "paragraph" as const,
          attrs: { nodeId: paragraphNodeId },
          content: inlineOfMarkdown(text),
        },
      ],
    };
    if (ordered !== null) {
      const start = Number(ordered[2]);
      return {
        type: "orderedList",
        attrs: { nodeId, start: Number.isSafeInteger(start) && start >= 1 ? start : 1 },
        content: [listItem],
      };
    }
    return { type: "bulletList", attrs: { nodeId }, content: [listItem] };
  }
  if (block.kind === "table") {
    const table = parseTableBlock(state, block, blockPointer, nodeId);
    if ("ok" in table) throw new ConversionFailure(table);
    return table;
  }
  throw new ConversionFailure(
    error("invalid_block_kind", blockPointer, { tabId: state.tabId, detail: { kind: block.kind } }),
  );
};

export function convertV1TabToDocV2(
  input: ConvertV1TabInput,
  options: ConvertV1TabOptions = {},
): DocV2V1Result<ConvertV1TabValue> {
  if (!isPlainObject(input)) return error("invalid_v1_document", "", { detail: { expected: "convert input" } });
  const tabId = input.tabId;
  if (typeof tabId !== "string" || !DOC_V2_TAB_ID_PATTERN.test(tabId)) {
    return error("invalid_tab_id", "/tabId", { tabId: typeof tabId === "string" ? tabId : undefined });
  }
  const document = input.document;
  if (!isPlainObject(document)) return error("invalid_v1_document", "/document", { tabId });
  if (document.formatVersion !== 1) {
    return error("unsupported_document_version", "/document/formatVersion", {
      code: "unsupported_document_version",
      tabId,
      detail: { formatVersion: document.formatVersion, supported: [1] },
    });
  }
  if (typeof document.text !== "string") return error("invalid_v1_document", "/document/text", { tabId });
  const rawBlocks = input.blocks;
  if (!Array.isArray(rawBlocks)) return error("invalid_v1_document", "/blocks", { tabId });
  const blocks = rawBlocks as unknown[];
  const scanned = documentBlocks(document.text);
  if (scanned.length !== blocks.length) {
    return error("block_mismatch", "/blocks", {
      tabId,
      detail: { expected: scanned.length, actual: blocks.length },
    });
  }
  const seenBlockIds = new Set<string>();
  const parsedBlocks: DocV2V1Block[] = [];
  for (const [index, rawBlock] of blocks.entries()) {
    const blockPointer = pointerOf("/blocks", index);
    if (!isPlainObject(rawBlock)) return error("invalid_v1_document", blockPointer, { tabId });
    const block = rawBlock as Record<string, unknown>;
    if (typeof block.id !== "string" || !DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(block.id)) {
      return error("invalid_block_id", pointerOf(blockPointer, "id"), { tabId });
    }
    if (seenBlockIds.has(block.id)) {
      return error("duplicate_block_id", pointerOf(blockPointer, "id"), { tabId, detail: { blockId: block.id } });
    }
    seenBlockIds.add(block.id);
    if (typeof block.kind !== "string" || !(V1_BLOCK_KINDS as readonly string[]).includes(block.kind)) {
      return error("invalid_block_kind", pointerOf(blockPointer, "kind"), { tabId });
    }
    if (typeof block.content !== "string")
      return error("invalid_v1_document", pointerOf(blockPointer, "content"), { tabId });
    const scannedBlock = scanned[index];
    if (scannedBlock === undefined || scannedBlock.content !== block.content) {
      return error("block_mismatch", pointerOf(blockPointer, "content"), {
        tabId,
        detail: { index, blockId: block.id },
      });
    }
    const kind = block.kind as DocV2V1BlockKind;
    if (kind === "pending") {
      if (scannedBlock.kind !== "paragraph") {
        return error("block_mismatch", pointerOf(blockPointer, "kind"), {
          tabId,
          detail: { expected: scannedBlock.kind },
        });
      }
    } else if (kind !== scannedBlock.kind) {
      return error("block_mismatch", pointerOf(blockPointer, "kind"), {
        tabId,
        detail: { expected: scannedBlock.kind, actual: kind },
      });
    }
    parsedBlocks.push({ id: block.id, kind, content: block.content });
  }
  const baseMap = options.map === undefined ? emptyMap() : cloneMap(options.map);
  const validatedMap = validateDocV2V1Map(baseMap);
  if (!validatedMap.ok) {
    return error("invalid_map", "/map", { tabId, detail: { validation: validatedMap.error } });
  }
  const map = cloneMap(validatedMap.value);
  const taken = new Set<string>();
  for (const tab of Object.values(map.tabs)) {
    for (const nodeId of tab.nodeIds) taken.add(nodeId);
    for (const nodeId of Object.keys(tab.nToB)) taken.add(nodeId);
  }
  let tabMap = map.tabs[tabId];
  if (tabMap === undefined) {
    tabMap = { tabId, bToN: {}, nToB: {}, nodeIds: [] };
    map.tabs[tabId] = tabMap;
  }
  const mint = options.mintNodeId ?? (() => generateDocV2NodeId());
  const state: ConversionState = {
    tabId,
    map,
    tabMap,
    taken,
    mint,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  };
  const mappedBlocks: Record<string, string> = {};
  for (const [index, block] of parsedBlocks.entries()) {
    const blockPointer = pointerOf("/blocks", index);
    const existing = tabMap.bToN[block.id];
    let nodeId: string;
    if (existing !== undefined) {
      nodeId = existing;
    } else {
      const allocated = allocate(state, pointerOf(blockPointer, "id"));
      if (isError(allocated)) return allocated;
      nodeId = allocated;
      tabMap.bToN[block.id] = nodeId;
      tabMap.nToB[nodeId] = block.id;
    }
    mappedBlocks[block.id] = nodeId;
  }
  try {
    const content: DocV2BlockNode[] = parsedBlocks.map((block, index) => {
      const blockPointer = pointerOf("/blocks", index);
      return convertBlock(state, block, blockPointer, mappedBlocks[block.id] as string);
    });
    const stateValue: DocV2State = {
      formatVersion: DOC_V2_FORMAT_VERSION,
      kind: "doc",
      doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
    };
    const validation = validateDocV2State(stateValue, {
      tabId,
      ...(options.limits === undefined ? {} : { limits: options.limits }),
    });
    if (!validation.ok) {
      return error("validation_failed", validation.error.pointer, {
        tabId,
        nodeId: validation.error.nodeId,
        validation: validation.error,
        detail: { reason: validation.error.reason },
      });
    }
    const stateNodeIds = new Set<string>();
    const collect = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      const candidate = node as { attrs?: { nodeId?: unknown }; content?: unknown };
      if (typeof candidate.attrs?.nodeId === "string") stateNodeIds.add(candidate.attrs.nodeId);
      if (Array.isArray(candidate.content)) for (const child of candidate.content) collect(child);
    };
    collect(validation.value.doc);
    tabMap.nodeIds = [...stateNodeIds].sort();
    const normalizedMap = validateDocV2V1Map(map);
    if (!normalizedMap.ok) {
      return error("invalid_map", "/map", { tabId, detail: { validation: normalizedMap.error } });
    }
    return {
      ok: true,
      value: { tabId, state: validation.value, map: normalizedMap.value, mappedBlocks },
    };
  } catch (caught) {
    if (caught instanceof ConversionFailure) return caught.result;
    throw caught;
  }
}
