import { z } from "zod";

import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_LIMITS,
  DOC_V2_SCHEMA_VERSION,
  canonicalJsonValue,
  createDocV2SubtreeGuard,
  docV2Digest,
  validateDocV2State,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import {
  applyDocV2Operations,
  indexStateNodes,
  type DocV2DocumentOperation,
  type DocV2Guard,
  type DocV2InsertableNode,
  type DocV2NodeRef,
  type DocV2ParentRef,
  type DocV2TabOperation,
} from "@artiflow/domain/doc-v2-operations";
import { convertGfmMarkdownToDocV2, projectMarkdown, type DocV2ConversionLoss } from "@artiflow/domain/doc-v2-markdown";
import { buildStructuredDoc } from "@artiflow/domain/doc-readers";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";

import { versionStateOf, type VersionState } from "./constants.ts";
import { generationBlockSchema } from "./generation-tools.ts";
import type { McpDocV2Draft, McpDocV2ReadCall, McpResult } from "./ports.ts";

export const MAX_DOC_V2_READ_ENTRIES = 50;
export const MAX_DOC_V2_READ_BYTES = 65_536;
export const MAX_DOC_V2_APPLY_OPS = 50;
export const MAX_DOC_V2_MARKDOWN_BYTES = 262_144;

const TAB_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REQUEST_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const NODE_ID_PATTERN = /^n_[0-9a-f]{32}$/;

const tabIdSchema = z
  .string()
  .regex(TAB_ID_PATTERN)
  .describe(
    "Optional tab of the document, defaulting to main; an id the document does not hold refuses with unknown_tab.",
  );
const nodeIdListSchema = z.array(z.string().min(1).max(100)).min(1).max(MAX_DOC_V2_READ_ENTRIES);

export const docV2ReadInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  mode: z.enum(["outline", "nodes", "markdown"]).optional(),
  section: z.string().min(1).max(200).optional(),
  nodeIds: nodeIdListSchema.optional(),
  range: z
    .object({ start: z.number().int().min(0), end: z.number().int().min(1) })
    .optional()
    .describe(
      "Exclusive end: structural node ordinals in nodes mode, top-level block indices in outline and markdown modes.",
    ),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(MAX_DOC_V2_READ_ENTRIES).optional(),
  includeGuards: z.boolean().optional(),
  includeAttrs: z.boolean().optional(),
});
export type DocV2ReadToolInput = z.infer<typeof docV2ReadInput>;

export const docV2ApplyInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  baseSeq: z.number().int().min(0),
  idempotencyKey: z.string().min(1).max(100).regex(REQUEST_KEY_PATTERN),
  ops: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_DOC_V2_APPLY_OPS)
    .describe(
      "Granular operations: doc-v2 B2 operations, insert_markdown and replace_markdown; set_attrs is partial and preserves omitted attributes.",
    ),
  generation: generationBlockSchema
    .optional()
    .describe(
      "Progressive Docs v2 generation delivery: { sessionId, nextIntent?, close? } on an artifact with an active v2 session.",
    ),
});
export type DocV2ApplyToolInput = z.infer<typeof docV2ApplyInput>;
export const docV2HistoryInput = z.object({
  artifactId: z.string().min(1).max(100),
  kind: z.enum(["named", "automatic", "protection"]).optional(),
  tabId: tabIdSchema.optional(),
  surface: z.enum(["web", "mcp", "plugin", "api"]).optional(),
  authorKind: z.enum(["person", "agent"]).optional(),
  authorId: z.string().min(1).max(200).optional(),
  from: z.string().min(1).max(40).optional(),
  to: z.string().min(1).max(40).optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  versionId: z.string().min(1).max(128).optional(),
});
export type DocV2HistoryToolInput = z.infer<typeof docV2HistoryInput>;

export const docV2VersionCreateInput = z.object({
  artifactId: z.string().min(1).max(100),
  name: z.string().min(1).max(120),
});
export type DocV2VersionCreateToolInput = z.infer<typeof docV2VersionCreateInput>;

export const docV2RestoreInput = z.object({
  artifactId: z.string().min(1).max(100),
  versionId: z.string().min(1).max(128),
  scope: z.enum(["document", "tab", "section", "block", "cell"]),
  tabId: tabIdSchema.optional(),
  nodeId: z.string().min(1).max(120).optional(),
  expectedSeq: z.number().int().min(0).optional(),
  idempotencyKey: z.string().min(1).max(100).regex(REQUEST_KEY_PATTERN).optional(),
});
export type DocV2RestoreToolInput = z.infer<typeof docV2RestoreInput>;

export const docV2SuggestInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  baseSeq: z.number().int().min(0).optional(),
  ops: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_DOC_V2_APPLY_OPS)
    .describe("Doc v2 B2 operations, each stored with subtree guards against the current draft."),
  intervention: z.string().min(1).max(200).optional(),
});
export type DocV2SuggestToolInput = z.infer<typeof docV2SuggestInput>;

export const docV2SuggestionsInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  status: z.enum(["open", "accepted", "rejected", "withdrawn"]).optional(),
  groupBy: z.enum(["block", "section", "category", "author", "intervention"]).optional(),
});
export type DocV2SuggestionsToolInput = z.infer<typeof docV2SuggestionsInput>;

export const docV2DecideInput = z.object({
  artifactId: z.string().min(1).max(100),
  tabId: tabIdSchema.optional(),
  suggestionId: z.string().min(1).max(100).optional(),
  groupBy: z.enum(["block", "section", "category", "author", "intervention"]).optional(),
  groupKey: z.string().min(1).max(400).optional(),
  verdict: z.enum(["accept", "reject", "withdraw"]),
  idempotencyKey: z.string().min(1).max(160).regex(REQUEST_KEY_PATTERN).optional(),
  expectedSeq: z.number().int().min(0).optional(),
  asOf: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type DocV2DecideToolInput = z.infer<typeof docV2DecideInput>;

export type DocV2JsonObject = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
};

const objectFragmentOf = (schema: z.ZodType): DocV2JsonObject => {
  const generated = z.toJSONSchema(schema, { io: "input" }) as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return { type: "object", properties: generated.properties ?? {}, required: generated.required ?? [] };
};

export const docV2ReadInputSchema = objectFragmentOf(docV2ReadInput);
export const docV2ApplyInputSchema = objectFragmentOf(docV2ApplyInput);
export const docV2HistoryInputSchema = objectFragmentOf(docV2HistoryInput);
export const docV2VersionCreateInputSchema = objectFragmentOf(docV2VersionCreateInput);
export const docV2RestoreInputSchema = objectFragmentOf(docV2RestoreInput);
export const docV2SuggestInputSchema = objectFragmentOf(docV2SuggestInput);
export const docV2SuggestionsInputSchema = objectFragmentOf(docV2SuggestionsInput);
export const docV2DecideInputSchema = objectFragmentOf(docV2DecideInput);

export type DocV2RefusalBody = { error: string; message: string } & Record<string, unknown>;

export type DocV2ReadOutcome = { ok: true; value: Record<string, unknown> } | { ok: false; refusal: DocV2RefusalBody };
export type DocV2ApplyOutcome =
  | {
      ok: true;
      value: {
        artifactId: string;
        tabId: string;
        formatVersion: 2;
        schemaVersion: 1;
        baseSeq: number;
        seq?: number;
        requestKey: string;
        replayed: boolean;
        appliedOps: number;
        tabs: { tabId: string; seq: number; digest: string }[];
        affectedTabIds: string[];
        documentDigest: string;
        losses: DocV2ConversionLoss[];
        stored?: boolean;
        generation?: DocV2GenerationBatch;
      };
    }
  | { ok: false; refusal: DocV2RefusalBody };

export type DocV2GenerationIntent = { label: string; reservationId?: string } | null;

export type DocV2GenerationBatch = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: "markdown" | "canvas";
  formatVersion?: 2;
  title: string | null;
  status: "active" | "completed" | "cancelled" | "failed";
  activity: "working" | "idle";
  currentIntent: DocV2GenerationIntent;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly Record<string, unknown>[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
  draftSeq: number;
  publishedSeq: number;
  contentSeq: number;
  completedReservationIds: readonly string[];
  remaining: readonly string[];
};

export type DocV2ApplyHandler = (
  input: DocV2ApplyToolInput & { caller: { userId: string; scopes: readonly string[] } },
) => Promise<DocV2ApplyOutcome>;

export type DocV2ToolCaller = { userId: string; scopes: readonly string[] };
export type DocV2HistoryActorWire = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocV2HistoryEntryWire =
  | {
      type: "version";
      versionId: string;
      kind: "automatic" | "named";
      action: "edit" | "restore" | "named" | "published";
      name: string | null;
      formatVersion: 1 | 2;
      revisionNumber?: number;
      createdAt: string;
      actor: DocV2HistoryActorWire | null;
      tabs: { tabId: string; seq: number }[];
      restoredFromVersionId: string | null;
    }
  | {
      type: "protection";
      id: string;
      tabId: string;
      nodeId: string;
      action: "protect" | "unprotect";
      createdAt: string;
      actor: DocV2HistoryActorWire;
    };

export type DocV2HistoryListValue = {
  artifactId: string;
  entries: DocV2HistoryEntryWire[];
  total: number;
};

export type DocV2VersionDetailValue = {
  artifactId: string;
  version: {
    versionId: string;
    kind: "automatic" | "named" | "published";
    action: "edit" | "restore" | "named" | "published";
    name: string | null;
    formatVersion: 1 | 2;
    createdAt: string;
    actor: DocV2HistoryActorWire | null;
    restoredFromVersionId: string | null;
    tabs: { tabId: string; seq: number; state: DocV2State }[];
  };
};

export type DocV2VersionCreateValue = {
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: string;
  tabs: { tabId: string; seq: number }[];
};

export type DocV2RestoreValue = {
  artifactId: string;
  versionId: string;
  restoredFromVersionId: string;
  scope: "document" | "tab" | "section" | "block" | "cell";
  tabId: string;
  nodeId?: string;
  requestKey: string;
  replayed: boolean;
  tabs: { tabId: string; seq: number; digest: string }[];
  affectedTabIds: string[];
  documentDigest: string;
  losses?: DocV2ConversionLoss[];
};

export type DocV2HistoryOutcome<T> = { ok: true; value: T } | { ok: false; refusal: DocV2RefusalBody };

export type DocV2HistoryHandlers = {
  list(
    input: DocV2HistoryToolInput & { caller: DocV2ToolCaller },
  ): Promise<DocV2HistoryOutcome<DocV2HistoryListValue | DocV2VersionDetailValue>>;
  createVersion(
    input: DocV2VersionCreateToolInput & { caller: DocV2ToolCaller },
  ): Promise<DocV2HistoryOutcome<DocV2VersionCreateValue>>;
  restore(input: DocV2RestoreToolInput & { caller: DocV2ToolCaller }): Promise<DocV2HistoryOutcome<DocV2RestoreValue>>;
};

export type DocV2SuggestionActorWire = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocV2SuggestionPreviewWire = {
  nodeId: string;
  exists: boolean;
  kind: string | null;
  text: string | null;
};

export type DocV2SuggestionEntryWire = {
  id: string;
  artifactId: string;
  tabId: string;
  status: "open" | "accepted" | "rejected" | "withdrawn";
  category: "text" | "attributes" | "structure" | "table" | "mixed";
  intervention: string | null;
  author: DocV2SuggestionActorWire;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decidedAuthor: DocV2SuggestionActorWire | null;
  baseSeq: number;
  baseDigest: string;
  asOf: string;
  members: string[];
  sectionNodeId: string | null;
  operations: Record<string, unknown>[];
  original: DocV2SuggestionPreviewWire[];
  proposed: DocV2SuggestionPreviewWire[];
  current: DocV2SuggestionPreviewWire[];
  diverged: boolean;
};

export type DocV2SuggestionGroupWire = {
  groupBy: "block" | "section" | "category" | "author" | "intervention";
  groupKey: string;
  label: string;
  suggestionIds: string[];
  openSuggestionIds: string[];
  count: number;
  openCount: number;
};

export type DocV2SuggestionListValue = {
  artifactId: string;
  tabId: string;
  suggestions: DocV2SuggestionEntryWire[];
  groups?: DocV2SuggestionGroupWire[];
};

export type DocV2SuggestionDecisionEntryWire = {
  id: string;
  tabId: string;
  status: "open" | "accepted" | "rejected" | "withdrawn";
  decidedAt: string | null;
  decidedBy: string | null;
  decidedAuthor: DocV2SuggestionActorWire | null;
};

export type DocV2SuggestionAppliedWire = {
  requestKey: string;
  seq: number;
  tabs: { tabId: string; seq: number; digest: string }[];
  affectedTabIds: string[];
  documentDigest: string;
  appliedOps: number;
};

export type DocV2SuggestionDecisionValue = {
  artifactId: string;
  tabId: string;
  verdict: "accept" | "reject" | "withdraw";
  replayed: boolean;
  suggestions: DocV2SuggestionDecisionEntryWire[];
  applied: DocV2SuggestionAppliedWire | null;
};

export type DocV2SuggestionOutcome<T> = { ok: true; value: T } | { ok: false; refusal: DocV2RefusalBody };

export type DocV2SuggestionLooseCall = { caller: DocV2ToolCaller } & Record<string, unknown>;

export type DocV2SuggestionHandlers = {
  list(
    input: (DocV2SuggestionsToolInput & { caller: DocV2ToolCaller }) | DocV2SuggestionLooseCall,
  ): Promise<DocV2SuggestionOutcome<DocV2SuggestionListValue>>;
  create(
    input: (DocV2SuggestToolInput & { caller: DocV2ToolCaller }) | DocV2SuggestionLooseCall,
  ): Promise<DocV2SuggestionOutcome<DocV2SuggestionEntryWire>>;
  decide(
    input: (DocV2DecideToolInput & { caller: DocV2ToolCaller }) | DocV2SuggestionLooseCall,
  ): Promise<DocV2SuggestionOutcome<DocV2SuggestionDecisionValue>>;
};

export type DocV2WriteTransportInput = {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  requestKey: string;
  toolInputDigest: string;
  appliedOps: number;
  operations: readonly DocV2DocumentOperation[];
  caller: DocV2ToolCaller;
};

export type DocV2WriteTransportValue = {
  artifactId: string;
  requestKey: string;
  replayed: boolean;
  tabs: readonly { tabId: string; seq: number; digest: string }[];
  affectedTabIds: readonly string[];
  documentDigest: string;
  appliedOps?: number;
};

export type DocV2WriteReplayInput = {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  requestKey: string;
  toolInputDigest: string;
  caller: DocV2ToolCaller;
};

export type DocV2WriteTransport = {
  readonly surface: "mcp" | "plugin" | "api";
  readForWrite(input: McpDocV2ReadCall): Promise<McpResult<McpDocV2Draft>>;
  replay(input: DocV2WriteReplayInput): Promise<McpResult<DocV2WriteTransportValue | null>>;
  write(input: DocV2WriteTransportInput): Promise<McpResult<DocV2WriteTransportValue>>;
};

export type DocV2ReadPorts = {
  readDraft(input: McpDocV2ReadCall): Promise<McpResult<McpDocV2Draft>>;
};

export type DocV2ApplyPorts = {
  writeTransport?: DocV2WriteTransport;
};

export type DocV2FlatEntry = {
  node: Record<string, unknown>;
  nodeId: string | null;
  type: string;
  ordinal: number;
  pointer: string;
  parentNodeId: string | null;
  depth: number;
  childCount: number;
  topLevelIndex: number | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const nodeListOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(recordOf) : []);

const docRecordOf = (state: DocV2State): Record<string, unknown> => {
  const value: unknown = state.doc;
  return recordOf(value);
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const pointerOf = (base: string, key: string | number): string => {
  if (typeof key === "number") return `${base}/${key}`;
  return `${base}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
};

const attrsOf = (node: Record<string, unknown>): Record<string, unknown> => (isRecord(node.attrs) ? node.attrs : {});

const nodeIdOfRecord = (node: Record<string, unknown>): string | null => {
  const attrs = attrsOf(node);
  return typeof attrs.nodeId === "string" ? attrs.nodeId : null;
};

const flattenState = (state: DocV2State): DocV2FlatEntry[] => {
  const entries: DocV2FlatEntry[] = [];
  let ordinal = 0;
  const visit = (
    node: Record<string, unknown>,
    pointer: string,
    parentNodeId: string | null,
    depth: number,
    topLevelIndex: number | null,
  ): void => {
    const content = Array.isArray(node.content) ? node.content : [];
    const nodeId = nodeIdOfRecord(node);
    const type = typeof node.type === "string" ? node.type : "";
    entries.push({
      node,
      nodeId,
      type,
      ordinal,
      pointer,
      parentNodeId,
      depth,
      childCount: content.length,
      topLevelIndex,
    });
    ordinal += 1;
    content.forEach((child, index) => {
      if (isRecord(child))
        visit(child, pointerOf(pointerOf(pointer, "content"), index), nodeId ?? parentNodeId, depth + 1, topLevelIndex);
    });
  };
  const doc = docRecordOf(state);
  entries.push({
    node: doc,
    nodeId: null,
    type: typeof doc.type === "string" ? doc.type : "doc",
    ordinal: 0,
    pointer: "/doc",
    parentNodeId: null,
    depth: 0,
    childCount: Array.isArray(doc.content) ? doc.content.length : 0,
    topLevelIndex: null,
  });
  ordinal = 1;
  if (Array.isArray(doc.content)) {
    doc.content.forEach((child, index) => {
      if (isRecord(child)) visit(child, `/doc/content/${index}`, null, 1, index);
    });
  }
  return entries;
};

const failureRefusal = (
  failure: McpResult<never> | Extract<McpResult<unknown>, { ok: false }>,
  artifactId: string,
  tabId?: string,
): DocV2RefusalBody => {
  const {
    ok: _ok,
    kind,
    reason,
    ...rest
  } = failure as { ok?: false; kind: string; reason: string } & Record<string, unknown>;
  const error = kind === "operation_rejected" ? "invalid_operation" : kind;
  return {
    error,
    message: reason,
    artifactId,
    ...(tabId === undefined ? {} : { tabId }),
    ...rest,
  };
};

const operationRefusal = (
  error: {
    code: string;
    reason: string;
    pointer: string;
    opIndex: number;
    tabId?: string;
    nodeId?: string;
    expected?: string;
    detail?: Record<string, unknown>;
    validation?: unknown;
    currentSeq?: number;
    currentSourceSeq?: number;
    currentTargetSeq?: number;
  },
  opIndex: number,
  tabId: string,
): DocV2RefusalBody => {
  if (error.code === "concurrent_edit")
    return {
      error: "concurrent_edit",
      message: error.reason,
      tabId: error.tabId ?? tabId,
      opIndex,
      pointer: error.pointer,
      ...(error.currentSeq === undefined ? {} : { currentSeq: error.currentSeq }),
      ...(error.currentSourceSeq === undefined ? {} : { currentSourceSeq: error.currentSourceSeq }),
      ...(error.currentTargetSeq === undefined ? {} : { currentTargetSeq: error.currentTargetSeq }),
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    };
  if (error.code === "unsupported_document_version")
    return {
      error: "validation",
      message: "unsupported_document_version",
      tabId: error.tabId ?? tabId,
      opIndex,
      pointer: error.pointer,
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    };
  return {
    error: "invalid_operation",
    message: error.reason,
    tabId: error.tabId ?? tabId,
    opIndex,
    pointer: error.pointer,
    ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
    ...(error.expected === undefined ? {} : { expected: error.expected }),
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(error.validation === undefined ? {} : { validation: error.validation }),
  };
};

const guardOf = (state: DocV2State, nodeId: string): DocV2Guard | null => {
  const created = createDocV2SubtreeGuard(state, nodeId);
  return created.ok ? { kind: "id", guard: created.value } : null;
};

const sectionBlocks = (
  state: DocV2State,
  section: string,
):
  | { ok: true; blocks: readonly unknown[]; start: number; end: number; label: string }
  | { ok: false; refusal: DocV2RefusalBody } => {
  const content = nodeListOf(state.doc.content);
  const topLevel = content.map((node, index) => ({ node, index }));
  const headings = topLevel
    .filter(({ node }) => node.type === "heading")
    .map(({ node, index }) => ({
      index,
      nodeId: nodeIdOfRecord(node),
      level: typeof attrsOf(node).level === "number" ? (attrsOf(node).level as number) : 1,
      title: buildStructuredDoc(state).byNodeId.get(nodeIdOfRecord(node) ?? "")?.plainText ?? "",
    }));
  const direct = topLevel.find(({ node }) => nodeIdOfRecord(node) === section);
  if (direct !== undefined && !section.startsWith("n_")) {
    return { ok: true, blocks: [direct.node], start: direct.index, end: direct.index + 1, label: section };
  }
  if (section.startsWith("n_")) {
    const found = topLevel.find(({ node }) => nodeIdOfRecord(node) === section);
    if (found === undefined) return { ok: false, refusal: { error: "not_found", message: "unknown_section", section } };
    if (found.node.type !== "heading")
      return { ok: true, blocks: [found.node], start: found.index, end: found.index + 1, label: section };
    const level = typeof attrsOf(found.node).level === "number" ? (attrsOf(found.node).level as number) : 1;
    let end = found.index + 1;
    while (end < content.length) {
      const candidate = content[end] as Record<string, unknown>;
      if (candidate.type === "heading") {
        const candidateLevel = typeof attrsOf(candidate).level === "number" ? (attrsOf(candidate).level as number) : 1;
        if (candidateLevel <= level) break;
      }
      end += 1;
    }
    return { ok: true, blocks: content.slice(found.index, end), start: found.index, end, label: section };
  }
  const needle = section.trim().toLowerCase();
  const match = headings.find((heading) => heading.title.trim().toLowerCase() === needle);
  if (match === undefined)
    return {
      ok: false,
      refusal: {
        error: "not_found",
        message: "unknown_section",
        section,
        headings: headings.slice(0, 50).map((heading) => ({
          nodeId: heading.nodeId,
          level: heading.level,
          title: heading.title.slice(0, 160),
        })),
      },
    };
  let end = match.index + 1;
  while (end < content.length) {
    const candidate = content[end] as Record<string, unknown>;
    if (candidate.type === "heading") {
      const candidateLevel = typeof attrsOf(candidate).level === "number" ? (attrsOf(candidate).level as number) : 1;
      if (candidateLevel <= match.level) break;
    }
    end += 1;
  }
  return { ok: true, blocks: content.slice(match.index, end), start: match.index, end, label: section };
};

const entryProjection = (
  entry: DocV2FlatEntry,
  state: DocV2State,
  structured: ReturnType<typeof buildStructuredDoc>,
  includeGuards: boolean,
  includeAttrs: boolean,
): Record<string, unknown> => {
  const node = entry.node;
  const attrs = attrsOf(node);
  const marks = Array.isArray(node.marks) ? node.marks : [];
  const plainText = entry.nodeId === null ? undefined : structured.byNodeId.get(entry.nodeId)?.plainText;
  const guard = includeGuards && entry.nodeId !== null ? guardOf(state, entry.nodeId) : null;
  return {
    nodeId: entry.nodeId,
    type: entry.type,
    ordinal: entry.ordinal,
    pointer: entry.pointer,
    parentNodeId: entry.parentNodeId,
    depth: entry.depth,
    childCount: entry.childCount,
    ...(includeAttrs && Object.keys(attrs).length > 0 ? { attrs: clone(attrs) } : {}),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(marks.length > 0 ? { marks: clone(marks) } : {}),
    ...(plainText === undefined ? {} : { plainText }),
    ...(guard === null ? {} : { guard }),
  };
};

const addVersion = (draft: McpDocV2Draft): VersionState =>
  versionStateOf({
    content: "draft",
    draftSeq: draft.seq,
    publishedSeq: draft.publishedSeq,
    revisionId: draft.revisionId,
  });

const pageOf = <T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { page: T[]; truncated: boolean; nextOffset?: number } => {
  const page = items.slice(offset, offset + limit);
  const next = offset + page.length;
  return {
    page,
    truncated: next < items.length,
    ...(next < items.length ? { nextOffset: next } : {}),
  };
};

export async function docV2ReadOf(
  ports: DocV2ReadPorts,
  input: DocV2ReadToolInput & { caller: DocV2ToolCaller },
): Promise<DocV2ReadOutcome> {
  const tabId = input.tabId ?? "main";
  if (input.mode === "markdown" && input.nodeIds !== undefined)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "node_ids_not_supported_in_markdown",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.mode === "markdown" && (input.offset !== undefined || input.limit !== undefined))
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "pagination_not_supported_in_markdown",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.mode === "outline" && input.nodeIds !== undefined)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "node_ids_not_supported_in_outline",
        artifactId: input.artifactId,
        tabId,
      },
    };
  const selectedSources = [input.nodeIds, input.section, input.range].filter((value) => value !== undefined).length;
  if (selectedSources > 1)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "read_source_is_exclusive",
        artifactId: input.artifactId,
        tabId,
      },
    };
  const draft = await ports.readDraft({
    artifactId: input.artifactId,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    caller: input.caller,
  });
  if (!draft.ok) return { ok: false, refusal: failureRefusal(draft, input.artifactId, tabId) };
  const state = draft.value.state;
  const digest = docV2Digest(state);
  const versionState = addVersion(draft.value);
  const mode = input.mode ?? "outline";
  const content = nodeListOf(state.doc.content);
  const structured = buildStructuredDoc(state);
  const includeGuards = input.includeGuards ?? true;
  const includeAttrs = input.includeAttrs ?? true;

  if (mode === "markdown") {
    let blocks: readonly unknown[] = content;
    if (input.section !== undefined) {
      const selected = sectionBlocks(state, input.section);
      if (!selected.ok) return { ok: false, refusal: { ...selected.refusal, artifactId: input.artifactId, tabId } };
      blocks = selected.blocks;
    } else if (input.range !== undefined) {
      const { start, end } = input.range;
      if (start >= end || start < 0 || end > content.length)
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "range_out_of_bounds",
            artifactId: input.artifactId,
            tabId,
            start,
            end,
            totalTopLevel: content.length,
          },
        };
      blocks = content.slice(start, end);
    }
    const projected = projectMarkdown({
      ...state,
      doc: { ...state.doc, content: blocks as DocV2State["doc"]["content"] },
    });
    const observedBytes = new TextEncoder().encode(projected.markdown).length;
    if (observedBytes > MAX_DOC_V2_READ_BYTES)
      return {
        ok: false,
        refusal: {
          error: "too_large",
          message: "read_window_exceeds_the_byte_cap",
          artifactId: input.artifactId,
          tabId,
          maxBytes: MAX_DOC_V2_READ_BYTES,
          observedBytes,
        },
      };
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_V2_FORMAT_VERSION,
        schemaVersion: DOC_V2_SCHEMA_VERSION,
        seq: draft.value.seq,
        digest,
        versionState,
        mode,
        totalNodes: flattenState(state).length,
        blockCount: content.length,
        selectedBlockCount: blocks.length,
        markdown: projected.markdown,
        losses: projected.losses,
      },
    };
  }

  if (mode === "outline") {
    let indices = content.map((_, index) => index);
    if (input.section !== undefined) {
      const selected = sectionBlocks(state, input.section);
      if (!selected.ok) return { ok: false, refusal: { ...selected.refusal, artifactId: input.artifactId, tabId } };
      indices = content.map((_, index) => index).slice(selected.start, selected.end);
    } else if (input.range !== undefined) {
      const { start, end } = input.range;
      if (start >= end || start < 0 || end > content.length)
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "range_out_of_bounds",
            artifactId: input.artifactId,
            tabId,
            start,
            end,
            totalTopLevel: content.length,
          },
        };
      indices = indices.slice(start, end);
    }
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 20;
    const page = pageOf(indices, offset, limit);
    const blocks = page.page.map((index) => {
      const node = content[index] as Record<string, unknown>;
      const nodeId = nodeIdOfRecord(node);
      const structuredEntry = nodeId === null ? undefined : structured.byNodeId.get(nodeId);
      const guard = includeGuards && nodeId !== null ? guardOf(state, nodeId) : null;
      const level = node.type === "heading" ? attrsOf(node).level : undefined;
      return {
        index,
        nodeId,
        type: typeof node.type === "string" ? node.type : "",
        ordinal: structuredEntry?.ordinal ?? index + 1,
        pointer: `/doc/content/${index}`,
        ...(typeof level === "number" ? { level } : {}),
        textPreview: (structuredEntry?.plainText ?? "").slice(0, 160),
        childCount: Array.isArray(node.content) ? node.content.length : 0,
        ...(guard === null ? {} : { guard }),
      };
    });
    const observedBytes = new TextEncoder().encode(JSON.stringify(blocks)).length;
    if (observedBytes > MAX_DOC_V2_READ_BYTES)
      return {
        ok: false,
        refusal: {
          error: "too_large",
          message: "read_window_exceeds_the_byte_cap",
          artifactId: input.artifactId,
          tabId,
          maxBytes: MAX_DOC_V2_READ_BYTES,
          observedBytes,
        },
      };
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_V2_FORMAT_VERSION,
        schemaVersion: DOC_V2_SCHEMA_VERSION,
        seq: draft.value.seq,
        digest,
        versionState,
        mode,
        totalNodes: flattenState(state).length,
        blockCount: content.length,
        offset,
        limit,
        truncated: page.truncated,
        ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
        blocks,
      },
    };
  }

  const flat = flattenState(state);
  const byNodeId = new Map<string, number>();
  for (const [index, entry] of flat.entries()) if (entry.nodeId !== null) byNodeId.set(entry.nodeId, index);
  let selected = flat;
  let selector: Record<string, unknown> = { kind: "all" };
  if (input.nodeIds !== undefined) {
    const seen = new Set<number>();
    const picked: DocV2FlatEntry[] = [];
    for (const rawId of input.nodeIds) {
      const rootIndex = NODE_ID_PATTERN.test(rawId) ? byNodeId.get(rawId) : undefined;
      if (rootIndex === undefined)
        return {
          ok: false,
          refusal: {
            error: "not_found",
            message: "node_not_found",
            artifactId: input.artifactId,
            tabId,
            nodeId: rawId,
          },
        };
      const rootDepth = (flat[rootIndex] as DocV2FlatEntry).depth;
      let index = rootIndex;
      while (index < flat.length) {
        const entry = flat[index] as DocV2FlatEntry;
        if (index > rootIndex && entry.depth <= rootDepth) break;
        if (!seen.has(index)) {
          seen.add(index);
          picked.push(entry);
        }
        index += 1;
      }
    }
    selected = picked;
    selector = { kind: "node_ids", nodeIds: [...input.nodeIds] };
  } else if (input.section !== undefined) {
    const section = sectionBlocks(state, input.section);
    if (!section.ok) return { ok: false, refusal: { ...section.refusal, artifactId: input.artifactId, tabId } };
    selected = flat.filter(
      (entry) =>
        entry.topLevelIndex !== null && entry.topLevelIndex >= section.start && entry.topLevelIndex < section.end,
    );
    selector = { kind: "section", section: input.section, start: section.start, end: section.end };
  } else if (input.range !== undefined) {
    const { start, end } = input.range;
    if (start >= end || start < 0 || end > flat.length)
      return {
        ok: false,
        refusal: {
          error: "validation",
          message: "range_out_of_bounds",
          artifactId: input.artifactId,
          tabId,
          start,
          end,
          totalNodes: flat.length,
        },
      };
    selected = flat.slice(start, end);
    selector = { kind: "range", start, end };
  }
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 20;
  const page = pageOf(selected, offset, limit);
  const entries = page.page.map((entry) => entryProjection(entry, state, structured, includeGuards, includeAttrs));
  const observedBytes = new TextEncoder().encode(JSON.stringify(entries)).length;
  if (observedBytes > MAX_DOC_V2_READ_BYTES)
    return {
      ok: false,
      refusal: {
        error: "too_large",
        message: "read_window_exceeds_the_byte_cap",
        artifactId: input.artifactId,
        tabId,
        maxBytes: MAX_DOC_V2_READ_BYTES,
        observedBytes,
      },
    };
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId,
      formatVersion: DOC_V2_FORMAT_VERSION,
      schemaVersion: DOC_V2_SCHEMA_VERSION,
      seq: draft.value.seq,
      digest,
      versionState,
      mode,
      selector,
      totalNodes: flat.length,
      matchCount: selected.length,
      offset,
      limit,
      truncated: page.truncated,
      ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
      entries,
    },
  };
}

type Located = {
  node: Record<string, unknown>;
  parent: Record<string, unknown> | null;
  parentPath: readonly number[];
  index: number;
  path: readonly number[];
  nodeId: string | null;
};

const nodeAtPath = (state: DocV2State, path: readonly number[]): Located | null => {
  if (path.length === 0) return null;
  const root = docRecordOf(state);
  let parent: Record<string, unknown> = root;
  let current: Record<string, unknown> = root;
  let index = -1;
  for (const step of path) {
    const content = Array.isArray(current.content) ? current.content : null;
    if (content === null) return null;
    const child = content[step];
    if (!isRecord(child)) return null;
    parent = current;
    current = child;
    index = step;
  }
  return {
    node: current,
    parent,
    parentPath: path.slice(0, -1),
    index,
    path: [...path],
    nodeId: nodeIdOfRecord(current),
  };
};

const locateInState = (state: DocV2State, ref: unknown): Located | null => {
  if (!isRecord(ref)) return null;
  if ("nodeId" in ref) {
    if (typeof ref.nodeId !== "string" || !NODE_ID_PATTERN.test(ref.nodeId)) return null;
    const walk = (
      node: Record<string, unknown>,
      parent: Record<string, unknown> | null,
      index: number,
      path: number[],
    ): Located | null => {
      if (nodeIdOfRecord(node) === ref.nodeId)
        return { node, parent, parentPath: path.slice(0, -1), index, path, nodeId: ref.nodeId as string };
      const content = Array.isArray(node.content) ? node.content : [];
      for (let childIndex = 0; childIndex < content.length; childIndex += 1) {
        const child = content[childIndex];
        if (!isRecord(child)) continue;
        const found = walk(child, node, childIndex, path.concat(childIndex));
        if (found !== null) return found;
      }
      return null;
    };
    return walk(docRecordOf(state), null, -1, []);
  }
  if ("path" in ref) {
    if (!Array.isArray(ref.path) || ref.path.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
    return nodeAtPath(state, ref.path as number[]);
  }
  return null;
};

const nodeRefOf = (located: Located): DocV2NodeRef =>
  located.nodeId !== null ? { nodeId: located.nodeId } : { path: [...located.path] };

const parentRefOf = (located: Located): DocV2ParentRef | null => {
  if (located.parent === null) return null;
  if (located.path.length === 1) return "doc";
  const parentId = nodeIdOfRecord(located.parent);
  if (parentId !== null) return { nodeId: parentId };
  return { path: located.path.slice(0, -1) };
};

const convertMarkdownSnippet = (
  state: DocV2State,
  artifactId: string,
  tabId: string,
  markdown: string,
  seed: string,
):
  | { ok: true; blocks: Record<string, unknown>[]; losses: DocV2ConversionLoss[] }
  | { ok: false; refusal: DocV2RefusalBody } => {
  if (markdown.trim().length === 0)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "markdown_empty",
        artifactId,
        tabId,
      },
    };
  const taken = new Set(indexStateNodes(state).map((entry) => entry.nodeId));
  let minted = 0;
  const converted = convertGfmMarkdownToDocV2(
    { artifactId, tabId, document: { formatVersion: 1, text: markdown } },
    {
      mintNodeId: () => {
        for (;;) {
          const digest = sha256HexOfUtf8(`${seed}:${minted}`);
          minted += 1;
          const id = `n_${digest.slice(0, 32)}`;
          if (!taken.has(id)) {
            taken.add(id);
            return id;
          }
        }
      },
    },
  );
  if (!converted.ok)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: converted.error.reason,
        artifactId,
        tabId,
        pointer: converted.error.pointer,
        ...(converted.error.nodeId === undefined ? {} : { nodeId: converted.error.nodeId }),
        ...(converted.error.line === undefined ? {} : { line: converted.error.line }),
        ...(converted.error.detail === undefined ? {} : { detail: converted.error.detail }),
        ...(converted.error.validation === undefined ? {} : { validation: converted.error.validation }),
      },
    };
  const blocks = nodeListOf(converted.value.state.doc.content);
  if (blocks.length === 0)
    return {
      ok: false,
      refusal: { error: "validation", message: "markdown_empty", artifactId, tabId },
    };
  return { ok: true, blocks: clone(blocks), losses: converted.value.losses };
};

export type PreparedDocV2Operations = {
  operations: DocV2TabOperation[];
  losses: DocV2ConversionLoss[];
};

export function prepareDocV2TabOperations(
  initialState: DocV2State,
  input: { artifactId: string; tabId: string; ops: readonly unknown[]; requestKey?: string },
): { ok: true; value: PreparedDocV2Operations } | { ok: false; refusal: DocV2RefusalBody } {
  let state = initialState;
  const prepared: DocV2TabOperation[] = [];
  const losses: DocV2ConversionLoss[] = [];
  const seedBase = `${input.requestKey ?? `${input.artifactId}:${input.tabId}`}:${input.artifactId}:${input.tabId}`;
  for (let opIndex = 0; opIndex < input.ops.length; opIndex += 1) {
    const raw = input.ops[opIndex];
    if (!isRecord(raw) || typeof raw.op !== "string")
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "invalid_arguments",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}`,
          expected: "operation object with an op name",
        },
      };
    const opName = raw.op;
    const guards = Array.isArray(raw.guards) ? (raw.guards as DocV2Guard[]) : undefined;
    let derived: DocV2TabOperation[];
    if (opName === "restore_state")
      return {
        ok: false,
        refusal: {
          error: "validation",
          message: "invalid_operation",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}/op`,
        },
      };
    if (opName === "insert_markdown") {
      const markdown = raw.markdown;
      if (typeof markdown !== "string")
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/markdown`,
            expected: "string",
          },
        };
      if (raw.parent === undefined || !Number.isSafeInteger(raw.index) || (raw.index as number) < 0)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}`,
            expected: "parent and non-negative index",
          },
        };
      const converted = convertMarkdownSnippet(
        state,
        input.artifactId,
        input.tabId,
        markdown,
        `${seedBase}:${opIndex}:${markdown}`,
      );
      if (!converted.ok) return { ok: false, refusal: { ...converted.refusal, opIndex } };
      losses.push(...converted.losses);
      derived = [
        {
          op: "insert_nodes",
          parent: raw.parent as DocV2ParentRef,
          index: raw.index as number,
          nodes: converted.blocks as DocV2InsertableNode[],
          ...(guards === undefined ? {} : { guards }),
        },
      ];
    } else if (opName === "replace_markdown") {
      const markdown = raw.markdown;
      if (typeof markdown !== "string")
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/markdown`,
            expected: "string",
          },
        };
      const located = locateInState(state, raw.node);
      if (located === null || located.nodeId === null || located.parent === null)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: located === null ? "node_not_found" : "invalid_target",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/node`,
            ...(located?.nodeId === null || located?.nodeId === undefined ? {} : { nodeId: located.nodeId }),
          },
        };
      const converted = convertMarkdownSnippet(
        state,
        input.artifactId,
        input.tabId,
        markdown,
        `${seedBase}:${opIndex}:${markdown}`,
      );
      if (!converted.ok) return { ok: false, refusal: { ...converted.refusal, opIndex } };
      losses.push(...converted.losses);
      const [first, ...rest] = converted.blocks;
      if (first === undefined) continue;
      const firstAttrs = attrsOf(first);
      first.attrs = { ...firstAttrs, nodeId: located.nodeId };
      const replaceOp: DocV2TabOperation = {
        op: "replace_node",
        node: nodeRefOf(located),
        replacement: first as DocV2InsertableNode,
        ...(guards === undefined ? {} : { guards }),
      };
      derived = [replaceOp];
      if (rest.length > 0) {
        const parent = parentRefOf(located);
        if (parent === null)
          return {
            ok: false,
            refusal: {
              error: "invalid_operation",
              message: "invalid_target",
              artifactId: input.artifactId,
              tabId: input.tabId,
              opIndex,
              pointer: `/ops/${opIndex}/node`,
            },
          };
        derived.push({
          op: "insert_nodes",
          parent,
          index: located.index + 1,
          nodes: rest as DocV2InsertableNode[],
        });
      }
    } else if (opName === "set_attrs") {
      const located = locateInState(state, raw.node);
      if (located === null || located.nodeId === null)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: located === null ? "node_not_found" : "invalid_target",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/node`,
          },
        };
      if (!isRecord(raw.attrs))
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/attrs`,
            expected: "object",
          },
        };
      const requested = raw.attrs;
      if ("nodeId" in requested && requested.nodeId !== located.nodeId)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "identity_mismatch",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/attrs/nodeId`,
            nodeId: located.nodeId,
            expected: located.nodeId,
          },
        };
      const computedGuard = createDocV2SubtreeGuard(state, located.nodeId);
      if (!computedGuard.ok)
        return {
          ok: false,
          refusal: operationRefusal(
            {
              code: computedGuard.error.code,
              reason: computedGuard.error.reason,
              pointer: `/ops/${opIndex}/node`,
              opIndex,
              nodeId: computedGuard.error.nodeId,
              expected: computedGuard.error.expected,
              detail: computedGuard.error.detail,
              validation: computedGuard.error,
            },
            opIndex,
            input.tabId,
          ),
        };
      const currentAttrs = clone(attrsOf(located.node));
      const merged = { ...currentAttrs, ...clone(requested), nodeId: located.nodeId };
      const combinedGuards: DocV2Guard[] = [...(guards ?? []), { kind: "id", guard: computedGuard.value }];
      derived = [
        {
          op: "set_attrs",
          node: nodeRefOf(located),
          attrs: merged,
          guards: combinedGuards,
        },
      ];
    } else {
      derived = [clone(raw) as DocV2TabOperation];
    }
    for (const candidate of derived) {
      const applied = applyDocV2Operations(state, [candidate], { tabId: input.tabId });
      if (!applied.ok) return { ok: false, refusal: operationRefusal(applied.error, opIndex, input.tabId) };
      state = applied.value.state;
      prepared.push(candidate);
    }
    if (prepared.length > DOC_V2_LIMITS.maxOpsPerBatch)
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "limit_exceeded",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}`,
          detail: { limit: "maxOpsPerBatch", max: DOC_V2_LIMITS.maxOpsPerBatch },
        },
      };
  }
  return { ok: true, value: { operations: prepared, losses } };
}

export async function docV2ApplyOf(
  ports: DocV2ApplyPorts,
  input: DocV2ApplyToolInput & { caller: DocV2ToolCaller },
): Promise<DocV2ApplyOutcome> {
  const tabId = input.tabId ?? "main";
  const transport = ports.writeTransport;
  if (transport === undefined)
    return {
      ok: false,
      refusal: {
        error: "unavailable",
        message: "doc_v2_write_transport_required",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.caller.userId.length === 0)
    return {
      ok: false,
      refusal: {
        error: "invalid_token",
        message: "the access token carries no subject claim",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (!input.caller.scopes.includes("artifacts:write"))
    return {
      ok: false,
      refusal: {
        error: "insufficient_scope",
        message: 'WWW-Authenticate: Bearer error="insufficient_scope", scope="artifacts:write"',
        artifactId: input.artifactId,
        tabId,
        scope: "artifacts:write",
      },
    };
  const toolInputDigest = sha256HexOfUtf8(
    canonicalJsonValue({
      artifactId: input.artifactId,
      tabId,
      baseSeq: input.baseSeq,
      idempotencyKey: input.idempotencyKey,
      ops: input.ops,
    }),
  );
  const replay = await transport.replay({
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    requestKey: input.idempotencyKey,
    toolInputDigest,
    caller: input.caller,
  });
  if (!replay.ok) return { ok: false, refusal: failureRefusal(replay, input.artifactId, tabId) };
  if (replay.value !== null)
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_V2_FORMAT_VERSION,
        schemaVersion: DOC_V2_SCHEMA_VERSION,
        baseSeq: input.baseSeq,
        requestKey: input.idempotencyKey,
        replayed: true,
        appliedOps: replay.value.appliedOps ?? 0,
        tabs: replay.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
        affectedTabIds: [...replay.value.affectedTabIds],
        documentDigest: replay.value.documentDigest,
        losses: [],
      },
    };
  const draft = await transport.readForWrite({
    artifactId: input.artifactId,
    tabId,
    caller: input.caller,
  });
  if (!draft.ok) return { ok: false, refusal: failureRefusal(draft, input.artifactId, tabId) };
  if (draft.value.seq !== input.baseSeq)
    return {
      ok: false,
      refusal: {
        error: "concurrent_edit",
        message: "concurrent_edit",
        artifactId: input.artifactId,
        tabId,
        currentSeq: draft.value.seq,
        baseSeq: input.baseSeq,
      },
    };
  const prepared = prepareDocV2TabOperations(draft.value.state, {
    artifactId: input.artifactId,
    tabId,
    ops: input.ops,
    requestKey: input.idempotencyKey,
  });
  if (!prepared.ok) return prepared;
  const operations: DocV2DocumentOperation[] = [
    {
      kind: "tab_batch",
      tabId,
      baseSeq: input.baseSeq,
      operations: prepared.value.operations,
    },
  ];
  const written = await transport.write({
    artifactId: input.artifactId,
    tabId,
    baseSeq: input.baseSeq,
    requestKey: input.idempotencyKey,
    toolInputDigest,
    appliedOps: prepared.value.operations.length,
    operations,
    caller: input.caller,
  });
  if (!written.ok) return { ok: false, refusal: failureRefusal(written, input.artifactId, tabId) };
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId,
      formatVersion: DOC_V2_FORMAT_VERSION,
      schemaVersion: DOC_V2_SCHEMA_VERSION,
      baseSeq: input.baseSeq,
      requestKey: input.idempotencyKey,
      replayed: written.value.replayed,
      appliedOps: written.value.appliedOps ?? prepared.value.operations.length,
      tabs: written.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
      affectedTabIds: [...written.value.affectedTabIds],
      documentDigest: written.value.documentDigest,
      losses: prepared.value.losses,
    },
  };
}

export const validateDocV2DraftState = (input: unknown, tabId?: string): McpResult<DocV2State> => {
  const validated = validateDocV2State(input, tabId === undefined ? {} : { tabId });
  if (validated.ok) return { ok: true, value: validated.value };
  return {
    ok: false,
    kind: "validation",
    reason: validated.error.reason,
    pointer: validated.error.pointer,
    ...(validated.error.nodeId === undefined ? {} : { nodeId: validated.error.nodeId }),
    ...(validated.error.tabId === undefined ? {} : { tabId: validated.error.tabId }),
    ...(validated.error.expected === undefined ? {} : { expected: validated.error.expected }),
    ...(validated.error.detail === undefined ? {} : { detail: validated.error.detail }),
    validation: validated.error,
    ...(validated.error.detail?.formatVersion === undefined
      ? {}
      : { formatVersion: validated.error.detail.formatVersion }),
  };
};
