import MarkdownIt from "markdown-it";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_LEGACY_BLOCK_ID_PATTERN,
  DOC_V2_NODE_ID_PATTERN,
  canonicalJsonValue,
  generateDocV2NodeId,
  validateDocV2State,
  type DocV2BlockNode,
  type DocV2Column,
  type DocV2ImageAlignment,
  type DocV2ImageNode,
  type DocV2InlineNode,
  type DocV2Limits,
  type DocV2ListItemNode,
  type DocV2Mark,
  type DocV2State,
  type DocV2TableCellNode,
  type DocV2TableHeaderNode,
  type DocV2TableNode,
  type DocV2TableRowNode,
  type DocV2TaskItemNode,
  type DocV2ValidationError,
} from "./doc-v2.ts";
import { docV2DateLabel, docV2RichMarkerLine, parseDocV2RichMarker } from "./doc-v2-rich.ts";
import { buildDocV2TableGrid } from "./doc-v2-table-grid.ts";
import { documentBlocks, type BlockKind, type DocumentBlock } from "./document-operations.ts";
import { sha256HexOfBytes } from "./sha256.ts";

export const DOC_V2_CONVERSION_MAP_FORMAT_VERSION = 1;
export const DOC_V2_CONVERSION_MAP_KIND = "doc-v2-conversion-map";
export const DOC_V2_CONVERSION_MAP_SCHEMA_VERSION = 1;
export const DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN = "gfm-markdown";
export const DOC_V2_CONVERSION_ARTIFACT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const DOC_V2_CONVERSION_TAB_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
export const DOC_V2_IMAGE_LOCATOR_PREFIX = "artiflow-asset://";

export type DocV2ConversionOrigin = typeof DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN;

export type DocV2ConversionSource = {
  encoding: "base64";
  bytesBase64: string;
  sha256: string;
  byteLength: number;
};

export type DocV2ConversionBoundary = {
  sourceSeq: number | null;
  boundarySeq: number | null;
};

export type DocV2ConversionLegacyMap = {
  bToN: Record<string, string>;
  nToB: Record<string, string>;
  nodeIds: string[];
};

export type DocV2ConversionTabRecord = {
  tabId: string;
  origin: DocV2ConversionOrigin;
  source: DocV2ConversionSource;
  boundary: DocV2ConversionBoundary;
  legacy: DocV2ConversionLegacyMap;
};

export type DocV2ConversionMap = {
  formatVersion: 1;
  kind: "doc-v2-conversion-map";
  schemaVersion: 1;
  artifactId: string;
  tabs: Record<string, DocV2ConversionTabRecord>;
};

export type DocV2ConversionErrorReason =
  | "unsupported_document_version"
  | "invalid_artifact_id"
  | "invalid_tab_id"
  | "invalid_v1_document"
  | "invalid_block_id"
  | "invalid_block_kind"
  | "duplicate_block_id"
  | "block_mismatch"
  | "invalid_map"
  | "invalid_origin"
  | "map_conflict"
  | "legacy_block_unmappable"
  | "legacy_block_ambiguous"
  | "unresolved_image"
  | "inline_image_not_representable"
  | "unsupported_markdown_construct"
  | "invalid_unicode"
  | "invalid_character"
  | "invalid_boundary"
  | "node_id_collision"
  | "invalid_node_id"
  | "validation_failed";

export type DocV2ConversionError = {
  code: "doc_invalid" | "unsupported_document_version";
  reason: DocV2ConversionErrorReason;
  pointer: string;
  tabId?: string;
  nodeId?: string;
  line?: number;
  detail?: Record<string, unknown>;
  validation?: DocV2ValidationError;
};

export type DocV2ConversionFailure = { ok: false; error: DocV2ConversionError };
export type DocV2ConversionResult<T> = { ok: true; value: T } | DocV2ConversionFailure;

export type DocV2ConversionLoss = {
  nodeId: string;
  kind: string;
  reason: string;
  detail?: Record<string, unknown>;
};

export type DocV2ConversionAmbiguity = {
  kind: string;
  detail: Record<string, unknown>;
};

export type DocV2ResolvedImage = {
  sha256: string;
  alignment?: DocV2ImageAlignment | null;
  width?: number | null;
};

export type DocV2MarkdownProjection = {
  markdown: string;
  losses: DocV2ConversionLoss[];
};

export type DocV2MarkdownConversionOptions = {
  map?: DocV2ConversionMap;
  limits?: Partial<DocV2Limits>;
  mintNodeId?: () => string;
  assets?: Readonly<Record<string, DocV2ResolvedImage>>;
  resolveImage?: (image: { src: string; alt: string; title: string | null }) => DocV2ResolvedImage | null | undefined;
};

export type ConvertGfmMarkdownInput = {
  artifactId: string;
  tabId: string;
  document: { formatVersion: number; text: string };
  blocks?: readonly { id: string; kind: string; content: string }[];
  sourceBytes?: Uint8Array;
  sourceSeq?: number | null;
  boundarySeq?: number | null;
};

export type ConvertGfmMarkdownValue = {
  artifactId: string;
  tabId: string;
  state: DocV2State;
  map: DocV2ConversionMap;
  mappedBlocks: Record<string, string>;
  source: DocV2ConversionSource;
  boundary: DocV2ConversionBoundary;
  losses: DocV2ConversionLoss[];
  ambiguities: DocV2ConversionAmbiguity[];
};

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const encodeBase64 = (bytes: Uint8Array): string => {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] as number;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    out += BASE64_ALPHABET[first >> 2] as string;
    out += BASE64_ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)] as string;
    out += second === undefined ? "=" : (BASE64_ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)] as string);
    out += third === undefined ? "=" : (BASE64_ALPHABET[third & 0x3f] as string);
  }
  return out;
};

const decodeBase64 = (text: string): Uint8Array | null => {
  if (typeof text !== "string" || text.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const output = new Uint8Array((text.length / 4) * 3 - padding);
  let offset = 0;
  for (let index = 0; index < text.length; index += 4) {
    const chunk = text.slice(index, index + 4);
    const values = [...chunk].map((char) => (char === "=" ? 0 : BASE64_ALPHABET.indexOf(char)));
    if (values.some((value) => value < 0)) return null;
    const [a, b, c, d] = values as [number, number, number, number];
    output[offset] = (a << 2) | (b >> 4);
    offset += 1;
    if (chunk[2] !== "=") {
      output[offset] = ((b & 0x0f) << 4) | (c >> 2);
      offset += 1;
    }
    if (chunk[3] !== "=") {
      output[offset] = ((c & 0x03) << 6) | d;
      offset += 1;
    }
  }
  return encodeBase64(output) === text ? output : null;
};

const strictUtf8Decode = (bytes: Uint8Array): string | null => {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const encoded = new TextEncoder().encode(text);
  if (encoded.length !== bytes.length) return null;
  for (let index = 0; index < bytes.length; index += 1) {
    if (encoded[index] !== bytes[index]) return null;
  }
  return text;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
};

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const sortRecord = (record: Record<string, string>): Record<string, string> => {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) sorted[key] = record[key] as string;
  return sorted;
};

const conversionError = (
  reason: DocV2ConversionErrorReason,
  pointer: string,
  extra: {
    code?: "doc_invalid" | "unsupported_document_version";
    tabId?: string;
    nodeId?: string;
    line?: number;
    detail?: Record<string, unknown>;
    validation?: DocV2ValidationError;
  } = {},
): DocV2ConversionError => ({
  code: extra.code ?? "doc_invalid",
  reason,
  pointer,
  ...(extra.tabId === undefined ? {} : { tabId: extra.tabId }),
  ...(extra.nodeId === undefined ? {} : { nodeId: extra.nodeId }),
  ...(extra.line === undefined ? {} : { line: extra.line }),
  ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  ...(extra.validation === undefined ? {} : { validation: extra.validation }),
});

const failure = (
  reason: DocV2ConversionErrorReason,
  pointer: string,
  extra: Parameters<typeof conversionError>[2] = {},
): DocV2ConversionFailure => ({ ok: false, error: conversionError(reason, pointer, extra) });

const assertAllowedKeys = (
  record: Record<string, unknown>,
  allowed: readonly string[],
  pointer: string,
  reason: DocV2ConversionErrorReason,
  tabId?: string,
): DocV2ConversionFailure | null => {
  for (const key of Object.keys(record).sort()) {
    if (allowed.includes(key)) continue;
    return failure(reason, pointerOf(pointer, key), { tabId, detail: { unexpected: key } });
  }
  return null;
};

const validateBoundaryValue = (value: unknown): value is number | null =>
  value === null || (Number.isSafeInteger(value) && (value as number) >= 0);

export function validateDocV2ConversionMap(input: unknown): DocV2ConversionResult<DocV2ConversionMap> {
  if (!isPlainObject(input))
    return failure("invalid_map", "", { detail: { expected: "doc-v2-conversion-map object" } });
  const record = input as Record<string, unknown>;
  for (const key of ["formatVersion", "kind", "schemaVersion", "artifactId", "tabs"]) {
    if (!(key in record)) return failure("invalid_map", pointerOf("", key), { detail: { expected: key } });
  }
  const unexpected = assertAllowedKeys(
    record,
    ["formatVersion", "kind", "schemaVersion", "artifactId", "tabs"],
    "",
    "invalid_map",
  );
  if (unexpected !== null) return unexpected;
  if (record.formatVersion !== DOC_V2_CONVERSION_MAP_FORMAT_VERSION) {
    return failure("invalid_map", "/formatVersion", {
      detail: { expected: DOC_V2_CONVERSION_MAP_FORMAT_VERSION, actual: record.formatVersion },
    });
  }
  if (record.kind !== DOC_V2_CONVERSION_MAP_KIND) {
    return failure("invalid_map", "/kind", { detail: { expected: DOC_V2_CONVERSION_MAP_KIND } });
  }
  if (record.schemaVersion !== DOC_V2_CONVERSION_MAP_SCHEMA_VERSION) {
    return failure("invalid_map", "/schemaVersion", {
      detail: { expected: DOC_V2_CONVERSION_MAP_SCHEMA_VERSION, actual: record.schemaVersion },
    });
  }
  if (typeof record.artifactId !== "string" || !DOC_V2_CONVERSION_ARTIFACT_ID_PATTERN.test(record.artifactId)) {
    return failure("invalid_artifact_id", "/artifactId", {
      detail: { expected: "1..128 characters matching [A-Za-z0-9._:-]" },
    });
  }
  if (!isPlainObject(record.tabs)) return failure("invalid_map", "/tabs", { detail: { expected: "object of tabs" } });
  const tabsRecord = record.tabs as Record<string, unknown>;
  const seenNodeIds = new Map<string, string>();
  const tabs: Record<string, DocV2ConversionTabRecord> = {};
  for (const tabId of Object.keys(tabsRecord).sort()) {
    const tabPointer = pointerOf("/tabs", tabId);
    if (!DOC_V2_CONVERSION_TAB_ID_PATTERN.test(tabId)) return failure("invalid_tab_id", tabPointer, { tabId });
    const rawTab = tabsRecord[tabId];
    if (!isPlainObject(rawTab))
      return failure("invalid_map", tabPointer, { tabId, detail: { expected: "tab record" } });
    const tabRecord = rawTab as Record<string, unknown>;
    const tabUnexpected = assertAllowedKeys(
      tabRecord,
      ["tabId", "origin", "source", "boundary", "legacy"],
      tabPointer,
      "invalid_map",
      tabId,
    );
    if (tabUnexpected !== null) return tabUnexpected;
    if (tabRecord.tabId !== tabId) {
      return failure("invalid_map", pointerOf(tabPointer, "tabId"), { tabId, detail: { expected: tabId } });
    }
    if (tabRecord.origin !== DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN) {
      return failure("invalid_origin", pointerOf(tabPointer, "origin"), {
        tabId,
        detail: { expected: DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN, actual: tabRecord.origin },
      });
    }
    const sourcePointer = pointerOf(tabPointer, "source");
    if (!isPlainObject(tabRecord.source)) {
      return failure("invalid_map", sourcePointer, { tabId, detail: { expected: "source object" } });
    }
    const sourceRecord = tabRecord.source as Record<string, unknown>;
    const sourceUnexpected = assertAllowedKeys(
      sourceRecord,
      ["encoding", "bytesBase64", "sha256", "byteLength"],
      sourcePointer,
      "invalid_map",
      tabId,
    );
    if (sourceUnexpected !== null) return sourceUnexpected;
    if (sourceRecord.encoding !== "base64") {
      return failure("invalid_map", pointerOf(sourcePointer, "encoding"), { tabId, detail: { expected: "base64" } });
    }
    if (typeof sourceRecord.bytesBase64 !== "string") {
      return failure("invalid_map", pointerOf(sourcePointer, "bytesBase64"), {
        tabId,
        detail: { expected: "base64 string" },
      });
    }
    const bytes = decodeBase64(sourceRecord.bytesBase64);
    if (bytes === null) {
      return failure("invalid_map", pointerOf(sourcePointer, "bytesBase64"), {
        tabId,
        detail: { invalidBase64: true },
      });
    }
    if (typeof sourceRecord.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sourceRecord.sha256)) {
      return failure("invalid_map", pointerOf(sourcePointer, "sha256"), { tabId, detail: { expected: "64 hex" } });
    }
    if (sha256HexOfBytes(bytes) !== sourceRecord.sha256) {
      return failure("invalid_map", pointerOf(sourcePointer, "sha256"), { tabId, detail: { mismatch: true } });
    }
    if (!Number.isSafeInteger(sourceRecord.byteLength) || sourceRecord.byteLength !== bytes.length) {
      return failure("invalid_map", pointerOf(sourcePointer, "byteLength"), {
        tabId,
        detail: { actual: bytes.length },
      });
    }
    if (strictUtf8Decode(bytes) === null) {
      return failure("invalid_map", pointerOf(sourcePointer, "bytesBase64"), { tabId, detail: { invalidUtf8: true } });
    }
    const boundaryPointer = pointerOf(tabPointer, "boundary");
    if (!isPlainObject(tabRecord.boundary)) {
      return failure("invalid_boundary", boundaryPointer, { tabId, detail: { expected: "boundary object" } });
    }
    const boundaryRecord = tabRecord.boundary as Record<string, unknown>;
    const boundaryUnexpected = assertAllowedKeys(
      boundaryRecord,
      ["sourceSeq", "boundarySeq"],
      boundaryPointer,
      "invalid_boundary",
      tabId,
    );
    if (boundaryUnexpected !== null) return boundaryUnexpected;
    if (!validateBoundaryValue(boundaryRecord.sourceSeq) || !validateBoundaryValue(boundaryRecord.boundarySeq)) {
      return failure("invalid_boundary", boundaryPointer, {
        tabId,
        detail: { expected: "null or non-negative integer" },
      });
    }
    const legacyPointer = pointerOf(tabPointer, "legacy");
    if (!isPlainObject(tabRecord.legacy)) {
      return failure("invalid_map", legacyPointer, { tabId, detail: { expected: "legacy object" } });
    }
    const legacyRecord = tabRecord.legacy as Record<string, unknown>;
    const legacyUnexpected = assertAllowedKeys(
      legacyRecord,
      ["bToN", "nToB", "nodeIds"],
      legacyPointer,
      "invalid_map",
      tabId,
    );
    if (legacyUnexpected !== null) return legacyUnexpected;
    if (
      !isPlainObject(legacyRecord.bToN) ||
      !isPlainObject(legacyRecord.nToB) ||
      !Array.isArray(legacyRecord.nodeIds)
    ) {
      return failure("invalid_map", legacyPointer, { tabId, detail: { expected: "bToN, nToB and nodeIds" } });
    }
    const nodeIdSet = new Set<string>();
    const nodeIdsPointer = pointerOf(legacyPointer, "nodeIds");
    for (const [index, rawNodeId] of (legacyRecord.nodeIds as unknown[]).entries()) {
      const entryPointer = pointerOf(nodeIdsPointer, index);
      if (typeof rawNodeId !== "string" || !DOC_V2_NODE_ID_PATTERN.test(rawNodeId)) {
        return failure("invalid_node_id", entryPointer, { tabId });
      }
      if (nodeIdSet.has(rawNodeId)) {
        return failure("invalid_map", entryPointer, { tabId, nodeId: rawNodeId, detail: { duplicateWithinTab: true } });
      }
      const firstTab = seenNodeIds.get(rawNodeId);
      if (firstTab !== undefined) {
        return failure("invalid_map", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { duplicateAcrossTabs: firstTab },
        });
      }
      seenNodeIds.set(rawNodeId, tabId);
      nodeIdSet.add(rawNodeId);
    }
    const rawBToN = legacyRecord.bToN as Record<string, unknown>;
    const rawNToB = legacyRecord.nToB as Record<string, unknown>;
    const bKeys = Object.keys(rawBToN).sort();
    const nKeys = Object.keys(rawNToB).sort();
    if (bKeys.length !== nKeys.length) {
      return failure("invalid_map", legacyPointer, {
        tabId,
        detail: { bToN: bKeys.length, nToB: nKeys.length },
      });
    }
    const bToN: Record<string, string> = {};
    const nToB: Record<string, string> = {};
    for (const blockId of bKeys) {
      const entryPointer = pointerOf(pointerOf(legacyPointer, "bToN"), blockId);
      if (!DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(blockId)) return failure("invalid_block_id", entryPointer, { tabId });
      const rawNodeId = rawBToN[blockId];
      if (typeof rawNodeId !== "string" || !DOC_V2_NODE_ID_PATTERN.test(rawNodeId)) {
        return failure("invalid_node_id", entryPointer, { tabId });
      }
      if (!nodeIdSet.has(rawNodeId)) {
        return failure("invalid_map", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { missingFromNodeIds: rawNodeId },
        });
      }
      if (rawNToB[rawNodeId] !== blockId) {
        return failure("invalid_map", entryPointer, {
          tabId,
          nodeId: rawNodeId,
          detail: { expectedReverse: blockId },
        });
      }
      bToN[blockId] = rawNodeId;
      nToB[rawNodeId] = blockId;
    }
    for (const nodeId of nKeys) {
      const entryPointer = pointerOf(pointerOf(legacyPointer, "nToB"), nodeId);
      if (!DOC_V2_NODE_ID_PATTERN.test(nodeId)) return failure("invalid_node_id", entryPointer, { tabId });
      if (!nodeIdSet.has(nodeId)) {
        return failure("invalid_map", entryPointer, { tabId, nodeId, detail: { missingFromNodeIds: nodeId } });
      }
      const rawBlockId = rawNToB[nodeId];
      if (typeof rawBlockId !== "string" || !DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(rawBlockId)) {
        return failure("invalid_block_id", entryPointer, { tabId });
      }
      if (rawBToN[rawBlockId] !== nodeId) {
        return failure("invalid_map", entryPointer, { tabId, nodeId, detail: { expectedForward: rawBlockId } });
      }
    }
    tabs[tabId] = {
      tabId,
      origin: DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN,
      source: {
        encoding: "base64",
        bytesBase64: sourceRecord.bytesBase64,
        sha256: sourceRecord.sha256,
        byteLength: bytes.length,
      },
      boundary: {
        sourceSeq: boundaryRecord.sourceSeq as number | null,
        boundarySeq: boundaryRecord.boundarySeq as number | null,
      },
      legacy: {
        bToN: sortRecord(bToN),
        nToB: sortRecord(nToB),
        nodeIds: [...nodeIdSet].sort(),
      },
    };
  }
  return {
    ok: true,
    value: {
      formatVersion: DOC_V2_CONVERSION_MAP_FORMAT_VERSION,
      kind: DOC_V2_CONVERSION_MAP_KIND,
      schemaVersion: DOC_V2_CONVERSION_MAP_SCHEMA_VERSION,
      artifactId: record.artifactId,
      tabs,
    },
  };
}

export function canonicalDocV2ConversionMap(map: DocV2ConversionMap): string {
  return canonicalJsonValue(map);
}

export function docV2NodeIdOfLegacyBlockInMap(map: DocV2ConversionMap, tabId: string, blockId: string): string | null {
  const tab = map.tabs[tabId];
  if (tab === undefined) return null;
  return tab.legacy.bToN[blockId] ?? null;
}

export function legacyBlockIdOfDocV2NodeInMap(map: DocV2ConversionMap, tabId: string, nodeId: string): string | null {
  const tab = map.tabs[tabId];
  if (tab === undefined) return null;
  return tab.legacy.nToB[nodeId] ?? null;
}

export function sourceBytesOfConversionTab(map: DocV2ConversionMap, tabId: string): Uint8Array | null {
  const tab = map.tabs[tabId];
  if (tab === undefined) return null;
  const decoded = decodeBase64(tab.source.bytesBase64);
  return decoded === null ? null : new Uint8Array(decoded);
}

export function sourceTextOfConversionTab(map: DocV2ConversionMap, tabId: string): string | null {
  const bytes = sourceBytesOfConversionTab(map, tabId);
  return bytes === null ? null : strictUtf8Decode(bytes);
}

const checkSourceText = (text: string): DocV2ConversionFailure | null => {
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
  assets: Readonly<Record<string, DocV2ResolvedImage>> | undefined;
  resolveImage: DocV2MarkdownConversionOptions["resolveImage"];
  losses: DocV2ConversionLoss[];
  meta: Map<string, NodeSourceMeta>;
  taskStrips: Map<number, " " | "x" | "X">;
  suppressAnchorMeta: number;
};

class ConversionFailure extends Error {
  readonly result: DocV2ConversionFailure;
  constructor(result: DocV2ConversionFailure) {
    super(result.error.reason);
    this.result = result;
  }
}

function throwFailure(
  reason: DocV2ConversionErrorReason,
  pointer: string,
  extra: Parameters<typeof conversionError>[2] = {},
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
    if (!DOC_V2_NODE_ID_PATTERN.test(candidate)) {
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

const markKey = (marks: readonly DocV2Mark[]): string =>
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

const normalizeMarks = (marks: readonly DocV2Mark[]): DocV2Mark[] => {
  const seen = new Set<string>();
  const unique: DocV2Mark[] = [];
  for (const mark of marks) {
    if (seen.has(mark.type)) continue;
    seen.add(mark.type);
    unique.push(mark);
  }
  unique.sort((left, right) => (markRank[left.type] ?? 99) - (markRank[right.type] ?? 99));
  return unique;
};

const mergeText = (nodes: DocV2InlineNode[], text: string, marks: DocV2Mark[]): void => {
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
  nodes: DocV2InlineNode[];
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
  const nodes: DocV2InlineNode[] = [];
  const images: InlineImageRequest[] = [];
  const markStack: DocV2Mark[][] = [[]];
  let stripped: boolean = stripCheckbox ? false : true;
  const line = token.map === null ? 1 : token.map[0] + 1;
  for (const child of children) {
    const active = markStack[markStack.length - 1] as DocV2Mark[];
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

const resolveImage = (ctx: ConversionContext, request: InlineImageRequest, nodeId: string): DocV2ImageNode["attrs"] => {
  let resolved: DocV2ResolvedImage | null | undefined;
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
  } else if (request.src.startsWith(DOC_V2_IMAGE_LOCATOR_PREFIX)) {
    const candidate = request.src.slice(DOC_V2_IMAGE_LOCATOR_PREFIX.length);
    if (/^[0-9a-f]{64}$/.test(candidate)) resolved = { sha256: candidate };
  }
  if (resolved === undefined || resolved === null) {
    throwFailure("unresolved_image", pointerOf("/document/text", request.line), {
      tabId: ctx.tabId,
      line: request.line,
      detail: { src: request.src },
    });
  }
  const image = resolved as DocV2ResolvedImage;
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
): DocV2BlockNode[] => {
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
): { inlineToken: MdToken; inlineIndex: number; alignment: DocV2ImageAlignment | null; plain: string } => {
  const open = tokens[state.index];
  if (open === undefined || open.type !== `${expected}_open`) {
    throwFailure("unsupported_markdown_construct", "/document/text", {
      tabId: ctx.tabId,
      detail: { construct: "table_cell", expected },
    });
  }
  const style = attrOf(open as MdToken, "style") ?? "";
  const alignMatch = /text-align\s*:\s*(left|center|right)/.exec(style);
  const alignment = alignMatch === null ? null : (alignMatch[1] as DocV2ImageAlignment);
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
  alignment: DocV2ImageAlignment | null;
  plain: string;
};

const parseTableToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocV2TableNode => {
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
  const columns: DocV2Column[] = header.cells.map((cell, index) => ({
    key: `c${index + 1}`,
    label: cell.plain,
    type: "text",
    formula: null,
    ...(cell.alignment === null ? {} : { alignment: cell.alignment }),
  }));
  ctx.suppressAnchorMeta += 1;
  const headerCells: DocV2TableHeaderNode[] = header.cells.map((cell) => {
    const line = cell.inlineToken.map === null ? 1 : cell.inlineToken.map[0] + 1;
    const cellId = allocateNodeId(ctx, "/document/text", line);
    const content = parseParagraphBlocks(ctx, tokens, cell.inlineIndex, allocateNodeId(ctx, "/document/text", line));
    return { type: "tableHeader", attrs: { nodeId: cellId }, content };
  });
  const rows: DocV2TableRowNode[] = [{ type: "tableRow", attrs: { nodeId: header.rowId }, content: headerCells }];
  for (const row of bodyRows) {
    const cells: DocV2TableCellNode[] = row.cells.map((cell) => {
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

const parseListToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocV2BlockNode[] => {
  const open = tokens[state.index] as MdToken;
  const ordered = open.type === "ordered_list_open";
  const closeType = ordered ? "ordered_list_close" : "bullet_list_close";
  const startAttr = attrOf(open, "start");
  const start = startAttr === null ? 1 : Number(startAttr);
  state.index += 1;
  const items: { node: DocV2TaskItemNode | DocV2ListItemNode; task: boolean }[] = [];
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
    const content = items.map((item) => item.node as DocV2ListItemNode);
    const listNodeId = allocateNodeId(ctx, "/document/text", open.map === null ? undefined : open.map[0] + 1);
    return [
      {
        type: "orderedList",
        attrs: { nodeId: listNodeId, start: Number.isSafeInteger(start) && start >= 1 ? start : 1 },
        content,
      },
    ];
  }
  const blocks: DocV2BlockNode[] = [];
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
        content: run.map((item) => item.node as DocV2TaskItemNode),
      });
    } else {
      blocks.push({
        type: "bulletList",
        attrs: { nodeId: listNodeId },
        content: run.map((item) => item.node as DocV2ListItemNode),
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
): DocV2BlockNode[] => {
  const out: DocV2BlockNode[] = [];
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

const parseBlockToken = (ctx: ConversionContext, tokens: MdToken[], state: { index: number }): DocV2BlockNode[] => {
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
    const block = blocks[0] as DocV2BlockNode;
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
      const marker = plain.includes("\n") ? null : parseDocV2RichMarker(plain);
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

type ParsedLegacyBlock = {
  id: string;
  kind: BlockKind | "pending";
  content: string;
  line: number;
  endLine: number;
};

const V1_BLOCK_KINDS: readonly string[] = ["heading", "paragraph", "list-item", "code-fence", "table", "pending"];

const parseLegacyBlocks = (
  ctx: ConversionContext,
  text: string,
  rawBlocks: ConvertGfmMarkdownInput["blocks"],
): ParsedLegacyBlock[] => {
  const scanned = documentBlocks(text);
  if (rawBlocks === undefined) return [];
  if (!Array.isArray(rawBlocks)) throwFailure("invalid_v1_document", "/blocks", { tabId: ctx.tabId });
  if (scanned.length !== rawBlocks.length) {
    throwFailure("block_mismatch", "/blocks", {
      tabId: ctx.tabId,
      detail: { expected: scanned.length, actual: rawBlocks.length },
    });
  }
  const seen = new Set<string>();
  const parsed: ParsedLegacyBlock[] = [];
  for (const [index, rawBlock] of rawBlocks.entries()) {
    const pointer = pointerOf("/blocks", index);
    if (!isPlainObject(rawBlock)) throwFailure("invalid_v1_document", pointer, { tabId: ctx.tabId });
    const block = rawBlock as Record<string, unknown>;
    const blockId = block.id;
    if (typeof blockId !== "string" || !DOC_V2_LEGACY_BLOCK_ID_PATTERN.test(blockId)) {
      throwFailure("invalid_block_id", pointerOf(pointer, "id"), { tabId: ctx.tabId });
    }
    const id = blockId as string;
    if (seen.has(id)) {
      throwFailure("duplicate_block_id", pointerOf(pointer, "id"), { tabId: ctx.tabId, detail: { blockId: id } });
    }
    seen.add(id);
    const blockKind = block.kind;
    if (typeof blockKind !== "string" || !V1_BLOCK_KINDS.includes(blockKind)) {
      throwFailure("invalid_block_kind", pointerOf(pointer, "kind"), { tabId: ctx.tabId });
    }
    const kind = blockKind as ParsedLegacyBlock["kind"];
    const blockContent = block.content;
    if (typeof blockContent !== "string") {
      throwFailure("invalid_v1_document", pointerOf(pointer, "content"), { tabId: ctx.tabId });
    }
    const content = blockContent as string;
    const scannedBlock = scanned[index] as DocumentBlock;
    if (scannedBlock.content !== content) {
      throwFailure("block_mismatch", pointerOf(pointer, "content"), {
        tabId: ctx.tabId,
        detail: { index, blockId: id },
      });
    }
    if (kind === "pending") {
      if (scannedBlock.kind !== "paragraph") {
        throwFailure("block_mismatch", pointerOf(pointer, "kind"), {
          tabId: ctx.tabId,
          detail: { expected: scannedBlock.kind },
        });
      }
    } else if (kind !== scannedBlock.kind) {
      throwFailure("block_mismatch", pointerOf(pointer, "kind"), {
        tabId: ctx.tabId,
        detail: { expected: scannedBlock.kind, actual: kind },
      });
    }
    parsed.push({
      id,
      kind,
      content,
      line: scannedBlock.line,
      endLine: scannedBlock.endLine,
    });
  }
  return parsed;
};

const expectedLegacyTypes = (kind: ParsedLegacyBlock["kind"]): string[] => {
  if (kind === "heading") return ["heading"];
  if (kind === "list-item") return ["taskItem", "listItem"];
  if (kind === "code-fence") return ["codeBlock", "mermaidBlock", "mathBlock"];
  if (kind === "table") return ["table"];
  return ["paragraph", "image", "horizontalRule", "blockquote", "heading", "codeBlock", "callout", "toggle"];
};

const walkNodeIds = (node: unknown): string[] => {
  const ids: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as { attrs?: { nodeId?: unknown }; content?: unknown };
    if (typeof record.attrs?.nodeId === "string") ids.push(record.attrs.nodeId);
    if (Array.isArray(record.content)) for (const child of record.content) visit(child);
  };
  visit(node);
  return ids;
};

const rewriteNodeIds = (node: unknown, remap: ReadonlyMap<string, string>): void => {
  if (typeof node !== "object" || node === null) return;
  const record = node as {
    attrs?: { nodeId?: unknown; targetNodeId?: unknown };
    content?: unknown;
  };
  if (record.attrs !== undefined) {
    if (typeof record.attrs.nodeId === "string" && remap.has(record.attrs.nodeId)) {
      record.attrs.nodeId = remap.get(record.attrs.nodeId) as string;
    }
    if (typeof record.attrs.targetNodeId === "string" && remap.has(record.attrs.targetNodeId)) {
      record.attrs.targetNodeId = remap.get(record.attrs.targetNodeId) as string;
    }
  }
  if (Array.isArray(record.content)) for (const child of record.content) rewriteNodeIds(child, remap);
};

const headingSlug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s+/g, "-");

const collectAmbiguities = (doc: unknown): DocV2ConversionAmbiguity[] => {
  const ambiguities: DocV2ConversionAmbiguity[] = [];
  const bySlug = new Map<string, string[]>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as {
      type?: unknown;
      attrs?: { nodeId?: unknown; level?: unknown };
      content?: unknown;
    };
    if (record.type === "heading" && typeof record.attrs?.nodeId === "string") {
      const text = plainTextOfDocNode(record);
      const slug = headingSlug(text);
      const list = bySlug.get(slug) ?? [];
      list.push(record.attrs.nodeId);
      bySlug.set(slug, list);
    }
    if (Array.isArray(record.content)) for (const child of record.content) visit(child);
  };
  visit(doc);
  for (const [slug, nodeIds] of bySlug) {
    if (nodeIds.length > 1) ambiguities.push({ kind: "heading_anchor_duplicate", detail: { slug, nodeIds } });
  }
  return ambiguities;
};

const plainTextOfDocNode = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const record = node as {
    type?: unknown;
    text?: unknown;
    attrs?: { source?: unknown; label?: unknown };
    content?: unknown;
  };
  if (typeof record.text === "string") return record.text;
  if (record.type === "mathInline" || record.type === "mathBlock")
    return typeof record.attrs?.source === "string" ? record.attrs.source : "";
  if (record.type === "internalRef" || record.type === "mention")
    return typeof record.attrs?.label === "string" ? record.attrs.label : "";
  if (record.type === "date") {
    const attrs = record.attrs as { start?: unknown; end?: unknown } | undefined;
    const start = typeof attrs?.start === "string" ? attrs.start : "";
    const end = typeof attrs?.end === "string" ? attrs.end : null;
    return docV2DateLabel(start, end);
  }
  if (record.type === "localSelect") {
    const attrs = record.attrs as { values?: unknown } | undefined;
    return Array.isArray(attrs?.values) ? attrs.values.join(", ") : "";
  }
  if (Array.isArray(record.content)) return record.content.map((child) => plainTextOfDocNode(child)).join("");
  return "";
};

export function convertGfmMarkdownToDocV2(
  input: ConvertGfmMarkdownInput,
  options: DocV2MarkdownConversionOptions = {},
): DocV2ConversionResult<ConvertGfmMarkdownValue> {
  try {
    if (!isPlainObject(input)) return failure("invalid_v1_document", "", { detail: { expected: "conversion input" } });
    if (typeof input.artifactId !== "string" || !DOC_V2_CONVERSION_ARTIFACT_ID_PATTERN.test(input.artifactId)) {
      return failure("invalid_artifact_id", "/artifactId");
    }
    if (typeof input.tabId !== "string" || !DOC_V2_CONVERSION_TAB_ID_PATTERN.test(input.tabId)) {
      return failure("invalid_tab_id", "/tabId", { tabId: typeof input.tabId === "string" ? input.tabId : undefined });
    }
    const tabId = input.tabId;
    const document = input.document;
    if (!isPlainObject(document)) return failure("invalid_v1_document", "/document", { tabId });
    if (document.formatVersion !== 1) {
      return failure("unsupported_document_version", "/document/formatVersion", {
        code: "unsupported_document_version",
        tabId,
        detail: { formatVersion: document.formatVersion, supported: [1] },
      });
    }
    if (typeof document.text !== "string") return failure("invalid_v1_document", "/document/text", { tabId });
    const text = document.text;
    const unicodeError = checkSourceText(text);
    if (unicodeError !== null) {
      return { ok: false, error: { ...unicodeError.error, tabId } };
    }
    let sourceBytes: Uint8Array;
    if (input.sourceBytes !== undefined) {
      if (!(input.sourceBytes instanceof Uint8Array)) {
        return failure("invalid_v1_document", "/sourceBytes", { tabId, detail: { expected: "Uint8Array" } });
      }
      const decoded = strictUtf8Decode(input.sourceBytes);
      if (decoded === null || decoded !== text) {
        return failure("invalid_v1_document", "/sourceBytes", {
          tabId,
          detail: { reason: decoded === null ? "invalid_utf8" : "bytes_text_mismatch" },
        });
      }
      sourceBytes = new Uint8Array(input.sourceBytes);
    } else {
      sourceBytes = new TextEncoder().encode(text);
    }
    const sourceSeq = input.sourceSeq === undefined ? null : input.sourceSeq;
    const boundarySeq = input.boundarySeq === undefined ? null : input.boundarySeq;
    if (!validateBoundaryValue(sourceSeq) || !validateBoundaryValue(boundarySeq)) {
      return failure("invalid_boundary", "/sourceSeq", {
        tabId,
        detail: { expected: "null or non-negative integer" },
      });
    }
    const emptyMap: DocV2ConversionMap = {
      formatVersion: DOC_V2_CONVERSION_MAP_FORMAT_VERSION,
      kind: DOC_V2_CONVERSION_MAP_KIND,
      schemaVersion: DOC_V2_CONVERSION_MAP_SCHEMA_VERSION,
      artifactId: input.artifactId,
      tabs: {},
    };
    const existingMapResult: DocV2ConversionResult<DocV2ConversionMap> =
      options.map === undefined ? { ok: true, value: emptyMap } : validateDocV2ConversionMap(options.map);
    if (!existingMapResult.ok) return { ok: false, error: { ...existingMapResult.error, tabId } };
    if (existingMapResult.value.artifactId !== input.artifactId) {
      return failure("map_conflict", "/artifactId", {
        tabId,
        detail: { expected: input.artifactId, actual: existingMapResult.value.artifactId },
      });
    }
    const map = cloneJson(existingMapResult.value);
    const taken = new Set<string>();
    for (const tab of Object.values(map.tabs)) {
      for (const nodeId of tab.legacy.nodeIds) taken.add(nodeId);
      for (const nodeId of Object.keys(tab.legacy.nToB)) taken.add(nodeId);
    }
    const mint = options.mintNodeId ?? (() => generateDocV2NodeId());
    const ctx: ConversionContext = {
      artifactId: input.artifactId,
      tabId,
      taken,
      mint,
      assets: options.assets,
      resolveImage: options.resolveImage,
      losses: [],
      meta: new Map(),
      taskStrips: new Map(),
      suppressAnchorMeta: 0,
    };
    const parsedBlocks = parseLegacyBlocks(ctx, text, input.blocks);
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
    const existingTab = map.tabs[tabId];
    const oldLegacy = existingTab?.legacy.bToN ?? {};
    const matched: { block: ParsedLegacyBlock; nodeId: string }[] = [];
    const usedNodes = new Set<string>();
    for (const block of parsedBlocks) {
      const allowed = expectedLegacyTypes(block.kind);
      const candidates = [...ctx.meta.entries()].filter(
        ([, meta]) => allowed.includes(meta.type) && meta.startLine === block.line,
      );
      if (candidates.length === 0) {
        return failure("legacy_block_unmappable", "/blocks", {
          tabId,
          line: block.line,
          detail: { blockId: block.id, kind: block.kind, allowed },
        });
      }
      if (candidates.length > 1) {
        return failure("legacy_block_ambiguous", "/blocks", {
          tabId,
          line: block.line,
          detail: {
            blockId: block.id,
            candidates: candidates.map(([nodeId, meta]) => ({ nodeId, type: meta.type })),
          },
        });
      }
      const [nodeId] = candidates[0] as [string, NodeSourceMeta];
      if (usedNodes.has(nodeId)) {
        return failure("legacy_block_ambiguous", "/blocks", {
          tabId,
          line: block.line,
          nodeId,
          detail: { blockId: block.id, reason: "node_already_mapped" },
        });
      }
      usedNodes.add(nodeId);
      matched.push({ block, nodeId });
    }
    const existingIds = Object.keys(oldLegacy);
    for (const legacyId of existingIds) {
      if (!parsedBlocks.some((block) => block.id === legacyId)) {
        return failure("map_conflict", "/map", {
          tabId,
          detail: { staleLegacyId: legacyId },
        });
      }
    }
    const remap = new Map<string, string>();
    const finalMapping: Record<string, string> = {};
    for (const entry of matched) {
      const desired = oldLegacy[entry.block.id] ?? entry.nodeId;
      if (desired !== entry.nodeId) remap.set(entry.nodeId, desired);
      finalMapping[entry.block.id] = desired;
    }
    const newIds = [...remap.values()];
    if (new Set(newIds).size !== newIds.length) {
      return failure("map_conflict", "/map", { tabId, detail: { reason: "duplicate_target_node_id" } });
    }
    const stateValue: DocV2State = {
      formatVersion: DOC_V2_FORMAT_VERSION,
      kind: "doc",
      doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
    };
    if (remap.size > 0) rewriteNodeIds(stateValue.doc, remap);
    const validation = validateDocV2State(stateValue, {
      tabId,
      ...(options.limits === undefined ? {} : { limits: options.limits }),
    });
    if (!validation.ok) {
      return failure("validation_failed", validation.error.pointer, {
        tabId,
        nodeId: validation.error.nodeId,
        validation: validation.error,
        detail: { reason: validation.error.reason },
      });
    }
    for (const entry of matched) {
      if (!Number.isSafeInteger(entry.block.line)) {
        return failure("legacy_block_unmappable", "/blocks", { tabId });
      }
    }
    const stateNodeIds = [...new Set(walkNodeIds(validation.value.doc))].sort();
    const stateNodeIdSet = new Set(stateNodeIds);
    for (const nodeId of Object.values(finalMapping)) {
      if (!stateNodeIdSet.has(nodeId)) {
        return failure("map_conflict", "/map", { tabId, nodeId, detail: { reason: "mapped_node_missing" } });
      }
    }
    const nToB: Record<string, string> = {};
    for (const [legacyId, nodeId] of Object.entries(finalMapping)) {
      if (nToB[nodeId] !== undefined && nToB[nodeId] !== legacyId) {
        return failure("map_conflict", "/map", { tabId, nodeId, detail: { reason: "non_bijective" } });
      }
      nToB[nodeId] = legacyId;
    }
    const boundary: DocV2ConversionBoundary = {
      sourceSeq: sourceSeq ?? existingTab?.boundary.sourceSeq ?? null,
      boundarySeq: boundarySeq ?? existingTab?.boundary.boundarySeq ?? null,
    };
    const source: DocV2ConversionSource = {
      encoding: "base64",
      bytesBase64: encodeBase64(sourceBytes),
      sha256: sha256HexOfBytes(sourceBytes),
      byteLength: sourceBytes.length,
    };
    map.tabs[tabId] = {
      tabId,
      origin: DOC_V2_CONVERSION_ORIGIN_GFM_MARKDOWN,
      source,
      boundary,
      legacy: {
        bToN: sortRecord(finalMapping),
        nToB: sortRecord(nToB),
        nodeIds: stateNodeIds,
      },
    };
    const validatedMap = validateDocV2ConversionMap(map);
    if (!validatedMap.ok) return { ok: false, error: { ...validatedMap.error, tabId } };
    const ambiguities = collectAmbiguities(validation.value.doc);
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        state: validation.value,
        map: validatedMap.value,
        mappedBlocks: sortRecord(finalMapping),
        source,
        boundary,
        losses: ctx.losses,
        ambiguities,
      },
    };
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

const formatCodeSpan = (text: string, table: boolean): string => {
  const content = table ? text.replace(/\|/g, "\\|") : text;
  let longest = 0;
  for (const match of content.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(Math.max(1, longest + 1));
  const needsPadding =
    content.startsWith("`") || content.endsWith("`") || content.startsWith(" ") || content.endsWith(" ");
  return needsPadding ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
};

const formatLinkDestination = (href: string): string => (/[()<>]/.test(href) ? `<${href.replace(/>/g, "%3E")}>` : href);

const escapeTitle = (title: string): string => title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

const serializeInline = (
  content: readonly DocV2InlineNode[],
  parentNodeId: string,
  losses: DocV2ConversionLoss[],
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
        const destination = formatLinkDestination(link.attrs.href);
        const title = link.attrs.title === null ? "" : ` "${escapeTitle(link.attrs.title)}"`;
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
      const escaped = escapeInlineTextState(docV2DateLabel(node.attrs.start, node.attrs.end), table, lineStart);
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

const serializeImage = (node: DocV2ImageNode, losses: DocV2ConversionLoss[]): string => {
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
  const alt = escapeInlineTextState(attrs.alt, false, false).text;
  const title = attrs.caption === null ? "" : ` "${escapeTitle(attrs.caption)}"`;
  return `![${alt}](${DOC_V2_IMAGE_LOCATOR_PREFIX}${attrs.sha256}${title})`;
};

const flattenCellContent = (cell: DocV2TableCellNode | DocV2TableHeaderNode, losses: DocV2ConversionLoss[]): string => {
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
      parts.push(
        block.content
          .map((child) => child.text)
          .join("")
          .replace(/\n/g, " ")
          .replace(/\|/g, "\\|"),
      );
    } else if (block.type === "image") {
      parts.push(serializeImage(block, losses).replace(/\n/g, " ").replace(/\|/g, "\\|"));
    } else {
      parts.push(plainTextOfDocNode(block).replace(/\n/g, " ").replace(/\|/g, "\\|"));
    }
  }
  return parts.filter((part) => part.length > 0).join(" ");
};

const columnDelimiter = (column: DocV2Column): string => {
  if (column.alignment === "left") return ":---";
  if (column.alignment === "center") return ":---:";
  if (column.alignment === "right") return "---:";
  return "---";
};

const serializeTable = (node: DocV2TableNode, losses: DocV2ConversionLoss[]): string => {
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
  const grid = buildDocV2TableGrid(node);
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
      row[entry.columnIndex] = flattenCellContent(entry.cell as DocV2TableCellNode | DocV2TableHeaderNode, losses);
    }
  }
  const headerCells = cellsGrid[0] ?? Array.from({ length: columns.length }, () => "");
  const lines: string[] = [`| ${headerCells.join(" | ")} |`, `| ${columns.map(columnDelimiter).join(" | ")} |`];
  for (const row of cellsGrid.slice(1)) {
    lines.push(`| ${row.join(" | ")} |`);
  }
  return lines.join("\n");
};
const serializeListItemContent = (blocks: readonly DocV2BlockNode[], losses: DocV2ConversionLoss[]): string => {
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
  items: readonly (DocV2TaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocV2BlockNode[] })[],
  markerFor: (
    item: DocV2TaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocV2BlockNode[] },
    index: number,
  ) => string,
  indentFor: (
    item: DocV2TaskItemNode | { type: "listItem"; attrs: { nodeId: string }; content: DocV2BlockNode[] },
    index: number,
  ) => string,
  losses: DocV2ConversionLoss[],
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
  alignment: DocV2BlockNode extends infer _T ? "left" | "center" | "right" | undefined : never,
  losses: DocV2ConversionLoss[],
): void => {
  if (alignment === undefined || alignment === "left") return;
  losses.push({
    nodeId,
    kind: "text_alignment",
    reason: "alignment_not_represented_in_gfm",
    detail: { alignment },
  });
};

const serializeBlock = (node: DocV2BlockNode, losses: DocV2ConversionLoss[]): string => {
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
        ? docV2RichMarkerLine({ kind: "callout", calloutKind: node.attrs.kind, title: node.attrs.title })
        : docV2RichMarkerLine({ kind: "toggle", open: node.attrs.open, title: node.attrs.title });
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
        const checked = (item as DocV2TaskItemNode).attrs.checked;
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
  if (node.type === "image") return serializeImage(node, losses);
  if (node.type === "horizontalRule") return "---";
  return "";
};

const serializeBlockList = (blocks: readonly DocV2BlockNode[], losses: DocV2ConversionLoss[]): string =>
  blocks
    .map((block) => serializeBlock(block, losses))
    .filter((block) => block.length > 0)
    .join("\n\n");

export function projectMarkdown(
  state: DocV2State,
  options: { limits?: Partial<DocV2Limits> } = {},
): DocV2MarkdownProjection {
  const validation = validateDocV2State(state, options.limits === undefined ? {} : { limits: options.limits });
  if (!validation.ok) {
    throw new Error(`invalid doc-v2 state: ${validation.error.reason} at ${validation.error.pointer}`);
  }
  const losses: DocV2ConversionLoss[] = [];
  const body = serializeBlockList(validation.value.doc.content, losses);
  return { markdown: body.length === 0 ? "" : `${body}\n`, losses };
}
