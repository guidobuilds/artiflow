import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  validateDocV2State,
  type DocV2Limits,
  type DocV2Mark,
  type DocV2State,
  type DocV2ValidationError,
} from "./doc-v2.ts";

export const SUPPORTED_DOCUMENT_FORMAT_VERSIONS = [1, 2] as const;
export type SupportedDocumentFormatVersion = (typeof SUPPORTED_DOCUMENT_FORMAT_VERSIONS)[number];

export const DOC_V2_OPERATION_FORMAT = "doc-v2";
export const DOC_V2_OPERATION_SCHEMA_VERSION = 1;

export type DocumentVersionErrorCode = "unsupported_document_version" | "doc_invalid" | "document_invalid";

export type DocumentVersionError = {
  code: DocumentVersionErrorCode;
  reason: string;
  formatVersion?: unknown;
  pointer?: string;
  tabId?: string;
  detail?: Record<string, unknown>;
  validation?: DocV2ValidationError;
};

export type DocumentVersionResult<T> = { ok: true; value: T } | { ok: false; error: DocumentVersionError };

export type V1DocumentContent = { formatVersion: 1; text: string };
export type V2DocumentContent = DocV2State;
export type VersionedDocumentContent = V1DocumentContent | V2DocumentContent;

export type DocumentV1OperationLog = { formatVersion: 1; ops: readonly unknown[] };
export type DocumentV2OperationLog = {
  formatVersion: 2;
  opFormat: typeof DOC_V2_OPERATION_FORMAT;
  schemaVersion: typeof DOC_V2_OPERATION_SCHEMA_VERSION;
  ops: readonly unknown[];
};
export type ParsedOperationLog = DocumentV1OperationLog | DocumentV2OperationLog;

export type StructuredDocNode = {
  nodeId: string | null;
  type: string;
  attrs: Record<string, unknown>;
  text: string | null;
  marks: readonly DocV2Mark[];
  plainText: string;
  ordinal: number;
  pointer: string;
  children: readonly StructuredDocNode[];
};

export type StructuredDocIndexEntry = {
  nodeId: string;
  type: string;
  ordinal: number;
  pointer: string;
  parentNodeId: string | null;
  plainText: string;
};

export type StructuredDocModel = {
  formatVersion: 2;
  schemaVersion: 1;
  kind: "doc";
  root: StructuredDocNode;
  nodes: readonly StructuredDocIndexEntry[];
  byNodeId: ReadonlyMap<string, StructuredDocIndexEntry>;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const failure = (
  error: DocumentVersionError,
): { ok: false; error: DocumentVersionError } => ({ ok: false, error });

const unsupported = (
  formatVersion: unknown,
  reason = "unsupported_document_version",
  extra: { pointer?: string; tabId?: string; detail?: Record<string, unknown> } = {},
) => failure({ code: "unsupported_document_version", reason, formatVersion, ...extra });

const invalidDocument = (
  reason: string,
  extra: { pointer?: string; tabId?: string; detail?: Record<string, unknown> } = {},
) => failure({ code: "document_invalid", reason, ...extra });

export function isSupportedDocumentFormatVersion(value: unknown): value is SupportedDocumentFormatVersion {
  return value === 1 || value === 2;
}

export function parseDocumentFormatVersion(
  value: unknown,
  tabId?: string,
): DocumentVersionResult<SupportedDocumentFormatVersion> {
  if (isSupportedDocumentFormatVersion(value)) return { ok: true, value };
  return unsupported(value, "unsupported_document_version", {
    pointer: "/formatVersion",
    ...(tabId === undefined ? {} : { tabId }),
  });
}

const decodeStrictUtf8 = (
  bytes: Uint8Array,
): { ok: true; text: string } | { ok: false; error: DocumentVersionError } => {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return invalidDocument("not_valid_utf8", { pointer: "/bytes" });
  }
  const encoded = new TextEncoder().encode(text);
  if (encoded.length !== bytes.length) return invalidDocument("bytes_not_canonical", { pointer: "/bytes" });
  for (let index = 0; index < bytes.length; index += 1) {
    if (encoded[index] !== bytes[index]) return invalidDocument("bytes_not_canonical", { pointer: "/bytes" });
  }
  return { ok: true, text };
};

const validationFailure = (
  validation: DocV2ValidationError,
  tabId?: string,
): { ok: false; error: DocumentVersionError } => {
  if (validation.code === "unsupported_document_version") {
    return {
      ok: false,
      error: {
        code: "unsupported_document_version",
        reason: validation.reason,
        formatVersion: validation.detail?.formatVersion,
        pointer: validation.pointer,
        ...(validation.tabId ?? tabId) === undefined ? {} : { tabId: validation.tabId ?? tabId },
        detail: validation.detail,
        validation,
      },
    };
  }
  const resolvedTab = validation.tabId ?? tabId;
  return {
    ok: false,
    error: {
      code: "doc_invalid",
      reason: validation.reason,
      pointer: validation.pointer,
      ...(validation.nodeId === undefined ? {} : { detail: { nodeId: validation.nodeId } }),
      ...(resolvedTab === undefined ? {} : { tabId: resolvedTab }),
      validation,
    },
  };
};

export function readVersionedDocument(
  input: unknown,
  options: { tabId?: string; limits?: Partial<DocV2Limits>; formatVersion?: unknown } = {},
): DocumentVersionResult<VersionedDocumentContent> {
  if (!isPlainObject(input)) return invalidDocument("invalid_document", { pointer: "", ...(options.tabId ? { tabId: options.tabId } : {}) });
  const rawVersion = input.formatVersion ?? options.formatVersion;
  const parsed = parseDocumentFormatVersion(rawVersion, options.tabId);
  if (!parsed.ok) return parsed;
  if (options.formatVersion !== undefined && options.formatVersion !== parsed.value)
    return unsupported(options.formatVersion, "format_version_mismatch", {
      pointer: "/formatVersion",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    });
  if (parsed.value === 1) {
    if ("kind" in input || "doc" in input || "scene" in input)
      return invalidDocument("invalid_v1_state", {
        pointer: "",
        ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      });
    if (typeof input.text !== "string")
      return invalidDocument("invalid_v1_state", {
        pointer: "/text",
        ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      });
    return { ok: true, value: { formatVersion: 1, text: input.text } };
  }
  if (input.text !== undefined || input.scene !== undefined)
    return invalidDocument("invalid_v2_state", {
      pointer: "",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    });
  if (input.kind !== DOC_V2_KIND)
    return invalidDocument("invalid_envelope", {
      pointer: "/kind",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      detail: { expected: DOC_V2_KIND, actual: input.kind },
    });
  const validated = validateDocV2State(input, {
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  if (!validated.ok) return validationFailure(validated.error, options.tabId);
  return { ok: true, value: validated.value };
}

export function readRevisionBytes(
  bytes: Uint8Array,
  formatVersion: unknown,
  options: { tabId?: string; limits?: Partial<DocV2Limits> } = {},
): DocumentVersionResult<VersionedDocumentContent> {
  if (!(bytes instanceof Uint8Array)) return invalidDocument("invalid_revision_bytes", { pointer: "/bytes" });
  const parsed = parseDocumentFormatVersion(formatVersion, options.tabId);
  if (!parsed.ok) return parsed;
  const decoded = decodeStrictUtf8(bytes);
  if (!decoded.ok) return decoded;
  if (parsed.value === 1) return { ok: true, value: { formatVersion: 1, text: decoded.text } };
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decoded.text);
  } catch {
    return invalidDocument("invalid_json", {
      pointer: "",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    });
  }
  if (!isPlainObject(parsedJson) || parsedJson.formatVersion !== DOC_V2_FORMAT_VERSION)
    return invalidDocument("invalid_envelope", {
      pointer: "/formatVersion",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
      detail: { expected: DOC_V2_FORMAT_VERSION },
    });
  return readVersionedDocument(parsedJson, options);
}

const structuredWalk = (
  raw: unknown,
  pointer: string,
  parentNodeId: string | null,
  state: {
    ordinal: number;
    nodes: StructuredDocIndexEntry[];
    byNodeId: Map<string, StructuredDocIndexEntry>;
  },
): StructuredDocNode => {
  const record = isPlainObject(raw) ? raw : {};
  const ordinal = state.ordinal;
  state.ordinal += 1;
  const attrs = isPlainObject(record.attrs) ? cloneJson(record.attrs) : {};
  const nodeId = typeof attrs.nodeId === "string" ? attrs.nodeId : null;
  const type = typeof record.type === "string" ? record.type : "";
  const ownText = typeof record.text === "string" ? record.text : null;
  const rawMarks = Array.isArray(record.marks) ? cloneJson(record.marks) : [];
  const marks: DocV2Mark[] = [];
  for (const mark of rawMarks) {
    if (isPlainObject(mark) && typeof mark.type === "string") marks.push(mark as DocV2Mark);
  }
  const children = Array.isArray(record.content)
    ? record.content.map((child, index) =>
        structuredWalk(child, `${pointer}/content/${index}`, nodeId ?? parentNodeId, state),
      )
    : [];
  const plainText = ownText === null ? children.map((child) => child.plainText).join("") : ownText;
  if (nodeId !== null) {
    const entry: StructuredDocIndexEntry = {
      nodeId,
      type,
      ordinal,
      pointer,
      parentNodeId,
      plainText,
    };
    state.nodes.push(entry);
    state.byNodeId.set(nodeId, entry);
  }
  return {
    nodeId,
    type,
    attrs,
    text: ownText,
    marks,
    plainText,
    ordinal,
    pointer,
    children,
  };
};

export function buildStructuredDoc(state: DocV2State): StructuredDocModel {
  const walker = {
    ordinal: 0,
    nodes: [] as StructuredDocIndexEntry[],
    byNodeId: new Map<string, StructuredDocIndexEntry>(),
  };
  const root = structuredWalk(state.doc, "/doc", null, walker);
  return {
    formatVersion: DOC_V2_FORMAT_VERSION,
    schemaVersion: 1,
    kind: DOC_V2_KIND,
    root,
    nodes: walker.nodes,
    byNodeId: walker.byNodeId,
  };
}

export function readDocStructured(
  input: unknown,
  options: { tabId?: string; limits?: Partial<DocV2Limits> } = {},
): DocumentVersionResult<StructuredDocModel> {
  const document = readVersionedDocument(input, options);
  if (!document.ok) return document;
  if (document.value.formatVersion !== DOC_V2_FORMAT_VERSION)
    return unsupported(document.value.formatVersion, "unsupported_document_version", {
      pointer: "/formatVersion",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    });
  return { ok: true, value: buildStructuredDoc(document.value) };
}

export function readStructuredRevision(
  bytes: Uint8Array,
  formatVersion: unknown,
  options: { tabId?: string; limits?: Partial<DocV2Limits> } = {},
): DocumentVersionResult<StructuredDocModel> {
  const content = readRevisionBytes(bytes, formatVersion, options);
  if (!content.ok) return content;
  if (content.value.formatVersion !== DOC_V2_FORMAT_VERSION)
    return unsupported(content.value.formatVersion, "unsupported_document_version", {
      pointer: "/formatVersion",
      ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    });
  return { ok: true, value: buildStructuredDoc(content.value) };
}

const validOperationItem = (value: unknown): boolean => isPlainObject(value) && typeof value.op === "string";

export function parseOperationLog(
  input: unknown,
  options: { tabId?: string } = {},
): DocumentVersionResult<ParsedOperationLog> {
  const withTab = options.tabId === undefined ? {} : { tabId: options.tabId };
  if (Array.isArray(input)) {
    if (!input.every(validOperationItem))
      return invalidDocument("invalid_operation_log", { pointer: "/ops", ...withTab });
    return { ok: true, value: { formatVersion: 1, ops: input } };
  }
  if (!isPlainObject(input)) return invalidDocument("invalid_operation_log", { pointer: "", ...withTab });
  if (input.opFormat !== DOC_V2_OPERATION_FORMAT) {
    if (typeof input.opFormat === "string")
      return unsupported(input.opFormat, "unsupported_operation_format", { pointer: "/opFormat", ...withTab });
    return invalidDocument("invalid_operation_log", { pointer: "/opFormat", ...withTab });
  }
  if (input.schemaVersion !== DOC_V2_OPERATION_SCHEMA_VERSION) {
    return unsupported(input.schemaVersion, "unsupported_operation_schema_version", {
      pointer: "/schemaVersion",
      ...withTab,
    });
  }
  if (!Array.isArray(input.ops))
    return invalidDocument("invalid_operation_log", { pointer: "/ops", ...withTab });
  if (!input.ops.every(validOperationItem))
    return invalidDocument("invalid_operation_log", { pointer: "/ops", ...withTab });
  return {
    ok: true,
    value: {
      formatVersion: 2,
      opFormat: DOC_V2_OPERATION_FORMAT,
      schemaVersion: DOC_V2_OPERATION_SCHEMA_VERSION,
      ops: input.ops,
    },
  };
}

export const operationLogMatchesFormat = (
  formatVersion: SupportedDocumentFormatVersion,
  log: ParsedOperationLog,
): boolean => formatVersion === log.formatVersion;
