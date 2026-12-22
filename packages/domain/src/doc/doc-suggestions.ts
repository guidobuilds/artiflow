import { canonicalJsonValue, createDocSubtreeGuard, type DocState } from "./doc.ts";
import { applyDocOperations, type DocOperationError, type DocTabOperation } from "./doc-operations.ts";
import { findNodeById, isPlainObject, type LocatedNode } from "./doc-nodes.ts";
import { locateNode } from "./doc-operations-tree.ts";
import { sha256HexOfUtf8 } from "../sha256.ts";

export const DOC_SUGGESTION_ID_PATTERN = /^sgv_[0-9a-z]{12}$/;
export const DOC_SUGGESTION_CATEGORIES = ["text", "attributes", "structure", "table", "mixed"] as const;
export type DocSuggestionCategory = (typeof DOC_SUGGESTION_CATEGORIES)[number];
export const DOC_SUGGESTION_STATUSES = ["open", "accepted", "rejected", "withdrawn"] as const;
export type DocSuggestionStatus = (typeof DOC_SUGGESTION_STATUSES)[number];
export const DOC_SUGGESTION_VERDICTS = ["accept", "reject", "withdraw"] as const;
export type DocSuggestionVerdict = (typeof DOC_SUGGESTION_VERDICTS)[number];
export const DOC_SUGGESTION_GROUP_BYS = ["block", "section", "category", "author", "intervention"] as const;
export type DocSuggestionGroupBy = (typeof DOC_SUGGESTION_GROUP_BYS)[number];
export const DOC_SUGGESTION_SURFACES = ["web", "mcp", "plugin", "api"] as const;
export type DocSuggestionSurface = (typeof DOC_SUGGESTION_SURFACES)[number];
export const DOC_SUGGESTION_INTERVENTION_MAX_CHARS = 200;
export const DOC_SUGGESTION_EXCERPT_LIMIT = 2000;

export type DocSuggestionPreview = {
  readonly nodeId: string;
  readonly exists: boolean;
  readonly kind: string | null;
  readonly text: string | null;
  readonly guard: string | null;
};

export type DocSuggestionNormalized = {
  readonly operations: DocTabOperation[];
  readonly category: DocSuggestionCategory;
  readonly members: string[];
  readonly original: DocSuggestionPreview[];
  readonly proposed: DocSuggestionPreview[];
  readonly sectionNodeId: string | null;
  readonly anchorNodeId: string | null;
  readonly baseDigest: string;
};

export type DocSuggestionNormalizeResult =
  | { ok: true; value: DocSuggestionNormalized }
  | {
      ok: false;
      reason: string;
      opIndex?: number;
      pointer?: string;
      nodeId?: string;
      detail?: Record<string, unknown>;
    };

const SUGGESTION_OPERATION_CATEGORY: Readonly<Record<string, DocSuggestionCategory>> = {
  replace_range: "text",
  format_range: "text",
  set_attrs: "attributes",
  insert_nodes: "structure",
  move_node: "structure",
  copy_node: "structure",
  replace_node: "structure",
  delete_node: "structure",
  split_node: "structure",
  merge_nodes: "structure",
  insert_table_row: "table",
  delete_table_row: "table",
  move_table_row: "table",
  insert_table_column: "table",
  delete_table_column: "table",
  move_table_column: "table",
  merge_table_cells: "table",
  split_table_cell: "table",
};

export const docSuggestionOperationNames = Object.keys(SUGGESTION_OPERATION_CATEGORY);

export const categoryOfDocSuggestionOperation = (op: unknown): DocSuggestionCategory | null => {
  if (!isPlainObject(op) || typeof op.op !== "string") return null;
  return SUGGESTION_OPERATION_CATEGORY[op.op] ?? null;
};

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const nodeIdOfNode = (node: unknown): string | null => {
  if (!isPlainObject(node) || !isPlainObject(node.attrs)) return null;
  return typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
};

const collectNodeIds = (node: unknown, out: Set<string>): void => {
  if (!Array.isArray(node) && !isPlainObject(node)) return;
  if (Array.isArray(node)) {
    for (const entry of node) collectNodeIds(entry, out);
    return;
  }
  const id = nodeIdOfNode(node);
  if (id !== null) out.add(id);
  if (Array.isArray(node.content)) for (const child of node.content) collectNodeIds(child, out);
};

const truncateText = (text: string): string => {
  const chars = Array.from(text);
  if (chars.length <= DOC_SUGGESTION_EXCERPT_LIMIT) return text;
  return chars.slice(0, DOC_SUGGESTION_EXCERPT_LIMIT).join("");
};

const plainTextOf = (value: unknown): string => {
  if (!isPlainObject(value)) return "";
  if (value.type === "text") return typeof value.text === "string" ? value.text : "";
  if (value.type === "hardBreak") return "\n";
  if (value.type === "mermaidBlock" || value.type === "mathBlock") {
    return isPlainObject(value.attrs) && typeof value.attrs.source === "string" ? value.attrs.source : "";
  }
  if (value.type === "image") {
    if (!isPlainObject(value.attrs)) return "";
    const caption = typeof value.attrs.caption === "string" ? value.attrs.caption : "";
    const alt = typeof value.attrs.alt === "string" ? value.attrs.alt : "";
    return caption !== "" ? caption : alt;
  }
  if (!Array.isArray(value.content)) return "";
  return value.content.map((child) => plainTextOf(child)).join("");
};

const previewOf = (state: DocState, nodeId: string): DocSuggestionPreview => {
  const located = findNodeById(state, nodeId);
  if (located === null) return { nodeId, exists: false, kind: null, text: null, guard: null };
  const guard = createDocSubtreeGuard(state, nodeId);
  return {
    nodeId,
    exists: true,
    kind: located.node.type,
    text: truncateText(plainTextOf(located.node)),
    guard: guard.ok ? guard.value.digest : null,
  };
};

export const docSuggestionPreviews = (state: DocState, nodeIds: readonly string[]): DocSuggestionPreview[] =>
  nodeIds.map((nodeId) => previewOf(state, nodeId));

const resolveNodeRef = (
  state: DocState,
  value: unknown,
  pointer: string,
):
  | { ok: true; ref: { nodeId: string }; nodeId: string }
  | { ok: false; failure: NonNullable<Extract<DocSuggestionNormalizeResult, { ok: false }>> } => {
  if (!isPlainObject(value) || (!("nodeId" in value) && !("path" in value))) {
    return {
      ok: false,
      failure: { ok: false, reason: "invalid_arguments", pointer, detail: { expected: "node reference" } },
    };
  }
  try {
    const located = locateNode(state, value as never);
    if (located.nodeId === undefined)
      return { ok: false, failure: { ok: false, reason: "identity_mismatch", pointer } };
    return { ok: true, ref: { nodeId: located.nodeId }, nodeId: located.nodeId };
  } catch (caught) {
    const error = caught as { message?: string };
    return {
      ok: false,
      failure: { ok: false, reason: error.message ?? "invalid_arguments", pointer },
    };
  }
};

const resolveParentRef = (
  state: DocState,
  value: unknown,
  pointer: string,
):
  | { ok: true; parent: unknown; nodeId: string | null }
  | { ok: false; failure: NonNullable<Extract<DocSuggestionNormalizeResult, { ok: false }>> } => {
  if (value === "doc") return { ok: true, parent: "doc", nodeId: null };
  const resolved = resolveNodeRef(state, value, pointer);
  if (!resolved.ok) return resolved;
  return { ok: true, parent: resolved.ref, nodeId: resolved.nodeId };
};

const resolveDestinationRef = (
  state: DocState,
  value: unknown,
  pointer: string,
):
  | { ok: true; destination: Record<string, unknown>; nodeIds: string[] }
  | { ok: false; failure: NonNullable<Extract<DocSuggestionNormalizeResult, { ok: false }>> } => {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      failure: { ok: false, reason: "invalid_arguments", pointer, detail: { expected: "destination object" } },
    };
  }
  if ("parent" in value) {
    const resolved = resolveParentRef(state, value.parent, `${pointer}/parent`);
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      destination: { parent: resolved.parent },
      nodeIds: resolved.nodeId === null ? [] : [resolved.nodeId],
    };
  }
  const key = "before" in value ? "before" : "after" in value ? "after" : null;
  if (key === null) {
    return {
      ok: false,
      failure: { ok: false, reason: "invalid_arguments", pointer, detail: { expected: "before or after" } },
    };
  }
  const resolved = resolveNodeRef(state, value[key], `${pointer}/${key}`);
  if (!resolved.ok) return resolved;
  return { ok: true, destination: { [key]: resolved.ref }, nodeIds: [resolved.nodeId] };
};

const ensureGuards = (
  op: Record<string, unknown>,
  guardNodeIds: readonly string[],
  state: DocState,
): Record<string, unknown> => {
  const existing = Array.isArray(op.guards) ? [...op.guards] : [];
  const guarded = new Set<string>();
  for (const entry of existing) {
    if (!isPlainObject(entry)) continue;
    if (entry.kind === "id" && isPlainObject(entry.guard) && typeof entry.guard.nodeId === "string")
      guarded.add(entry.guard.nodeId);
    if (entry.kind === "position" && typeof entry.nodeId === "string") guarded.add(entry.nodeId);
  }
  for (const nodeId of guardNodeIds) {
    if (guarded.has(nodeId)) continue;
    const guard = createDocSubtreeGuard(state, nodeId);
    if (!guard.ok) continue;
    existing.push({ kind: "id", guard: guard.value });
    guarded.add(nodeId);
  }
  if (existing.length === 0) return op;
  return { ...op, guards: existing };
};

type ResolvedOperation = {
  op: Record<string, unknown>;
  existingRefs: string[];
  createdIds: string[];
};

const resolveOperationRefs = (
  state: DocState,
  raw: unknown,
  index: number,
):
  | { ok: true; value: ResolvedOperation }
  | { ok: false; failure: NonNullable<Extract<DocSuggestionNormalizeResult, { ok: false }>> } => {
  const pointer = `/ops/${index}`;
  if (!isPlainObject(raw) || typeof raw.op !== "string") {
    return { ok: false, failure: { ok: false, reason: "invalid_operation", opIndex: index, pointer } };
  }
  const category = SUGGESTION_OPERATION_CATEGORY[raw.op];
  if (category === undefined) {
    return {
      ok: false,
      failure: {
        ok: false,
        reason: raw.op === "restore_state" ? "suggestion_operation_not_allowed" : "unknown_operation",
        opIndex: index,
        pointer,
        detail: { operation: raw.op },
      },
    };
  }
  const op = cloneJson(raw);
  const existing = new Set<string>();
  const created = new Set<string>();
  const failAt = (reason: string, at: string, detail?: Record<string, unknown>) => ({
    ok: false as const,
    failure: { ok: false as const, reason, opIndex: index, pointer: at, ...(detail === undefined ? {} : { detail }) },
  });
  for (const field of ["node", "target", "table", "row", "cell"]) {
    if (!(field in op)) continue;
    const resolved = resolveNodeRef(state, op[field], `${pointer}/${field}`);
    if (!resolved.ok) return { ok: false, failure: resolved.failure };
    op[field] = resolved.ref;
    existing.add(resolved.nodeId);
  }
  if ("parent" in op) {
    const resolved = resolveParentRef(state, op.parent, `${pointer}/parent`);
    if (!resolved.ok) return { ok: false, failure: resolved.failure };
    op.parent = resolved.parent;
    if (resolved.nodeId !== null) existing.add(resolved.nodeId);
  }
  if (op.op === "move_node" || op.op === "copy_node") {
    if (!("destination" in op)) return failAt("invalid_arguments", `${pointer}/destination`);
    const resolved = resolveDestinationRef(state, op.destination, `${pointer}/destination`);
    if (!resolved.ok) return { ok: false, failure: resolved.failure };
    op.destination = resolved.destination;
    for (const id of resolved.nodeIds) existing.add(id);
  }
  if (op.op === "copy_node") {
    if (!isPlainObject(op.idMap)) return failAt("invalid_arguments", `${pointer}/idMap`);
    for (const value of Object.values(op.idMap)) {
      if (typeof value === "string") created.add(value);
    }
  }
  if (op.op === "split_node") {
    if (typeof op.newNodeId === "string") created.add(op.newNodeId);
  }
  for (const field of ["nodes", "replacement", "row"]) {
    if (field in op) collectNodeIds(op[field], created);
  }
  if (Array.isArray(op.cells)) collectNodeIds(op.cells, created);
  if (Array.isArray(op.newCells)) {
    for (const entry of op.newCells) {
      if (isPlainObject(entry)) collectNodeIds(entry.cell, created);
    }
  }
  const guardNodeIds = [...existing];
  const guarded = ensureGuards(op, guardNodeIds, state);
  return {
    ok: true,
    value: { op: guarded, existingRefs: [...existing], createdIds: [...created] },
  };
};

const categoryOfOperations = (operations: readonly DocTabOperation[]): DocSuggestionCategory => {
  const categories = new Set<DocSuggestionCategory>();
  for (const op of operations) {
    const category = categoryOfDocSuggestionOperation(op);
    if (category !== null) categories.add(category);
  }
  if (categories.size === 0) return "structure";
  if (categories.size === 1) return [...categories][0] as DocSuggestionCategory;
  return "mixed";
};

export const docSuggestionSectionOf = (state: DocState | null, nodeId: string): string | null => {
  if (state === null) return null;
  const located = findNodeById(state, nodeId);
  if (located === null) return null;
  if (located.node.type === "heading") return nodeId;
  const topIndex = located.path[0];
  if (topIndex === undefined) return null;
  const content = state.doc.content;
  for (let index = Math.min(topIndex, content.length - 1); index >= 0; index -= 1) {
    const block = content[index];
    if (block?.type === "heading") return block.attrs.nodeId;
  }
  return null;
};

export function normalizeDocSuggestionOperations(input: {
  state: DocState;
  tabId: string;
  ops: readonly unknown[];
  maxOps?: number;
}): DocSuggestionNormalizeResult {
  const maxOps = input.maxOps ?? 50;
  if (!Array.isArray(input.ops) || input.ops.length === 0) {
    return { ok: false, reason: "suggestion_ops_required", pointer: "/ops" };
  }
  if (input.ops.length > maxOps) {
    return {
      ok: false,
      reason: "limit_exceeded",
      pointer: "/ops",
      detail: { limit: "maxOpsPerBatch", max: maxOps },
    };
  }
  const operations: DocTabOperation[] = [];
  const memberSet = new Set<string>();
  const existingRefs: string[] = [];
  for (let index = 0; index < input.ops.length; index += 1) {
    const resolved = resolveOperationRefs(input.state, input.ops[index], index);
    if (!resolved.ok) return resolved.failure;
    operations.push(resolved.value.op as DocTabOperation);
    for (const id of resolved.value.existingRefs) {
      memberSet.add(id);
      existingRefs.push(id);
    }
    for (const id of resolved.value.createdIds) memberSet.add(id);
  }
  const applied = applyDocOperations(input.state, operations, { tabId: input.tabId });
  if (!applied.ok) {
    const error: DocOperationError = applied.error;
    return {
      ok: false,
      reason: error.reason,
      opIndex: error.opIndex,
      pointer: error.pointer,
      ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    };
  }
  const members = [...memberSet];
  const original = docSuggestionPreviews(input.state, members);
  const proposed = docSuggestionPreviews(applied.value.state, members);
  const primary = existingRefs.find((nodeId) => findNodeById(input.state, nodeId) !== null) ?? null;
  return {
    ok: true,
    value: {
      operations,
      category: categoryOfOperations(operations),
      members,
      original,
      proposed,
      sectionNodeId: primary === null ? null : docSuggestionSectionOf(input.state, primary),
      anchorNodeId: primary,
      baseDigest: applied.ok ? docStateDigestOf(input.state) : "",
    },
  };
}

const docStateDigestOf = (state: DocState): string => sha256HexOfUtf8(canonicalJsonValue(state));

export const docSuggestionAsOf = (input: {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  baseDigest: string;
  intervention: string | null;
  operations: readonly DocTabOperation[];
  members: readonly string[];
  category: string;
}): string =>
  sha256HexOfUtf8(
    canonicalJsonValue({
      artifactId: input.artifactId,
      tabId: input.tabId,
      baseSeq: input.baseSeq,
      baseDigest: input.baseDigest,
      intervention: input.intervention,
      operations: input.operations,
      members: input.members,
      category: input.category,
    }),
  );

export const docSuggestionDiverged = (
  original: readonly DocSuggestionPreview[],
  current: readonly DocSuggestionPreview[],
): boolean => {
  const currentById = new Map(current.map((entry) => [entry.nodeId, entry] as const));
  for (const entry of original) {
    const now = currentById.get(entry.nodeId);
    if (now === undefined) return true;
    if (now.exists !== entry.exists || now.kind !== entry.kind || now.guard !== entry.guard) return true;
  }
  return false;
};

export type DocSuggestionGroupInput = {
  readonly id: string;
  readonly tabId: string;
  readonly status: DocSuggestionStatus;
  readonly category: DocSuggestionCategory;
  readonly authorId: string;
  readonly authorKind: string;
  readonly surface: DocSuggestionSurface;
  readonly authorName?: string | null;
  readonly intervention: string | null;
  readonly members: readonly string[];
  readonly sectionNodeId: string | null;
  readonly original: readonly DocSuggestionPreview[];
};

export type DocSuggestionGroup = {
  readonly groupBy: DocSuggestionGroupBy;
  readonly groupKey: string;
  readonly label: string;
  readonly suggestionIds: string[];
  readonly openSuggestionIds: string[];
  readonly count: number;
  readonly openCount: number;
};

const primaryMemberOf = (suggestion: DocSuggestionGroupInput): string | null => suggestion.members[0] ?? null;

export const docSuggestionGroupKeyOf = (suggestion: DocSuggestionGroupInput, groupBy: DocSuggestionGroupBy): string => {
  if (groupBy === "block") return `block:${primaryMemberOf(suggestion) ?? "document"}`;
  if (groupBy === "section") return `section:${suggestion.sectionNodeId ?? "document"}`;
  if (groupBy === "category") return `category:${suggestion.category}`;
  if (groupBy === "author") return `author:${suggestion.authorId}:${suggestion.surface}`;
  return `intervention:${suggestion.intervention ?? suggestion.id}`;
};

const GROUP_LABEL_SNIPPET_LIMIT = 36;

const groupSnippetOf = (suggestion: DocSuggestionGroupInput): string => {
  const text = suggestion.original
    .map((preview) => (preview.exists ? (preview.text ?? "") : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return "";
  const characters = Array.from(text);
  return characters.length <= GROUP_LABEL_SNIPPET_LIMIT
    ? text
    : `${characters.slice(0, GROUP_LABEL_SNIPPET_LIMIT - 1).join("")}…`;
};

const groupLabelOf = (suggestion: DocSuggestionGroupInput, groupBy: DocSuggestionGroupBy): string => {
  const snippet = groupSnippetOf(suggestion);
  if (groupBy === "block") return snippet === "" ? "Empty block" : `Block “${snippet}”`;
  if (groupBy === "section") return snippet === "" ? "Document section" : `Section “${snippet}”`;
  if (groupBy === "category") return `Category ${suggestion.category}`;
  if (groupBy === "author") {
    const name = suggestion.authorName ?? suggestion.authorId;
    return `Author ${name} (${suggestion.surface})`;
  }
  return `Intervention ${suggestion.intervention ?? suggestion.id}`;
};

export const groupDocSuggestions = (
  suggestions: readonly DocSuggestionGroupInput[],
  groupBy: DocSuggestionGroupBy,
): DocSuggestionGroup[] => {
  const groups = new Map<string, { label: string; suggestionIds: string[]; openSuggestionIds: string[] }>();
  for (const suggestion of suggestions) {
    const key = docSuggestionGroupKeyOf(suggestion, groupBy);
    const existing = groups.get(key) ?? {
      label: groupLabelOf(suggestion, groupBy),
      suggestionIds: [],
      openSuggestionIds: [],
    };
    existing.suggestionIds.push(suggestion.id);
    if (suggestion.status === "open") existing.openSuggestionIds.push(suggestion.id);
    groups.set(key, existing);
  }
  return [...groups.entries()]
    .map(([groupKey, group]) => ({
      groupBy,
      groupKey,
      label: group.label,
      suggestionIds: group.suggestionIds,
      openSuggestionIds: group.openSuggestionIds,
      count: group.suggestionIds.length,
      openCount: group.openSuggestionIds.length,
    }))
    .sort((left, right) => (left.groupKey < right.groupKey ? -1 : left.groupKey > right.groupKey ? 1 : 0));
};

export const validateDocSuggestionIntervention = (value: unknown): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || Array.from(trimmed).length > DOC_SUGGESTION_INTERVENTION_MAX_CHARS) return undefined;
  return trimmed;
};

export type DocSuggestionRowLike = {
  readonly id: string;
  readonly artifactId: string;
  readonly tabId: string;
  readonly status: DocSuggestionStatus;
  readonly authorId: string;
  readonly authorKind: "person" | "agent";
  readonly surface: DocSuggestionSurface;
  readonly sessionId: string;
  readonly incarnation: string;
  readonly baseSeq: number;
  readonly baseDigest: string;
  readonly category: DocSuggestionCategory;
  readonly intervention: string | null;
  readonly members: readonly string[];
  readonly operations: readonly DocTabOperation[];
  readonly original: readonly DocSuggestionPreview[];
  readonly proposed: readonly DocSuggestionPreview[];
  readonly sectionNodeId: string | null;
  readonly anchorNodeId: string | null;
  readonly asOf: string;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
  readonly decidedBy: string | null;
  readonly decidedKind: "person" | "agent" | null;
  readonly decidedSurface: DocSuggestionSurface | null;
  readonly decidedSessionId: string | null;
  readonly decidedIncarnation: string | null;
  readonly authorName?: string | null;
};

export type DocSuggestionLocatedNode = LocatedNode;
