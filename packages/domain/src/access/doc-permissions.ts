import { canonicalJsonValue, type DocState } from "../doc/doc.ts";
import { applyDocDocumentBatch, applyDocOperations } from "../doc/doc-operations.ts";
import { contentOf, findNodeById, isPlainObject, nodeIdOf, type LocatedNode } from "../doc/doc-nodes.ts";
import { collectSubtreeNodeIds, findNodeByPath, indexStateNodes, locateNode } from "../doc/doc-operations-tree.ts";
import type {
  DocDestination,
  DocDocumentOperation,
  DocNodeRef,
  DocParentRef,
  DocTabOperation,
} from "../doc/doc-operations-types.ts";

export const DOC_PERMISSION_SURFACES = ["web", "mcp", "plugin", "api"] as const;
export type DocPermissionSurface = (typeof DOC_PERMISSION_SURFACES)[number];

export const DOC_ARTIFACT_ROLES = ["owner", "editor", "commenter", "reader", "none"] as const;
export type DocArtifactRole = (typeof DOC_ARTIFACT_ROLES)[number];

export type DocPermissionActor = {
  readonly authorId: string;
  readonly authorKind?: "person" | "agent";
  readonly surface: DocPermissionSurface;
  readonly scopes?: readonly string[];
};

export type DocAuthorKind = "person" | "agent";

export type DocPermissionFailureReason =
  | "actor_required"
  | "author_id_required"
  | "scopes_invalid"
  | "unknown_surface"
  | "unknown_role"
  | "artifact_forbidden"
  | "insufficient_scope"
  | "block_protected"
  | "agent_cannot_manage_protection"
  | "operation_rejected"
  | "artifact_kind_not_supported";

export type DocPermissionFailure = {
  ok: false;
  kind: "validation" | "forbidden" | "operation_rejected" | "wrong_kind";
  reason: DocPermissionFailureReason;
  opIndex?: number;
  tabId?: string;
  nodeId?: string;
  pointer?: string;
  detail?: Record<string, unknown>;
};

export type DocPermissionResult = { ok: true } | DocPermissionFailure;

export type DocAuthorizationTab = {
  readonly tabId: string;
  readonly state: DocState;
  readonly protectedNodes?: readonly string[];
};

export type DocAccessAuthorizationInput = {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly mode: "read" | "write" | "replay" | "protect";
  readonly scopes?: readonly string[];
};

export type DocOperationsAuthorizationInput = {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly tabs: readonly DocAuthorizationTab[];
  readonly operations: readonly DocDocumentOperation[];
  readonly scopes?: readonly string[];
};

export type DocProtectionAuthorizationInput = {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly scopes?: readonly string[];
};

export const DOC_CHANNEL_SCOPES: Readonly<
  Record<DocPermissionSurface, Readonly<{ read: string | null; write: string | null }>>
> = {
  web: { read: null, write: null },
  mcp: { read: "artifacts:read", write: "artifacts:write" },
  plugin: { read: "artifacts:read", write: "artifacts:write" },
  api: { read: "artifacts:read", write: "artifacts:write" },
};

const isSurface = (value: unknown): value is DocPermissionSurface =>
  typeof value === "string" && (DOC_PERMISSION_SURFACES as readonly string[]).includes(value);

const isArtifactRole = (value: unknown): value is DocArtifactRole =>
  typeof value === "string" && (DOC_ARTIFACT_ROLES as readonly string[]).includes(value);

const fail = (
  kind: DocPermissionFailure["kind"],
  reason: DocPermissionFailureReason,
  extra: Partial<Omit<DocPermissionFailure, "ok" | "kind" | "reason">> = {},
): DocPermissionFailure => ({ ok: false, kind, reason, ...extra });

export const isAgentDocActor = (actor: DocPermissionActor): boolean =>
  actor.authorKind === "agent" || actor.surface !== "web";

export const deriveDocAuthorKind = (surface: DocPermissionSurface): DocAuthorKind =>
  surface === "web" ? "person" : "agent";

export const requiredDocScope = (
  surface: DocPermissionSurface,
  mode: DocAccessAuthorizationInput["mode"],
): string | null => DOC_CHANNEL_SCOPES[surface][mode === "read" || mode === "replay" ? "read" : "write"];

export const canWriteDocRole = (role: string): boolean => role === "owner" || role === "editor";

export const canSuggestDocRole = (role: string): boolean =>
  role === "owner" || role === "editor" || role === "commenter";

export const canReadDocRole = (role: string): boolean => isArtifactRole(role) && role !== "none";

export const docSurfaceLabel = (surface: DocPermissionSurface): string => {
  if (surface === "mcp") return "MCP";
  if (surface === "plugin") return "Plugin";
  if (surface === "api") return "API";
  return "Web";
};

export const docAuthorLabel = (input: { name: string; surface: DocPermissionSurface }): string =>
  `${input.name} (${docSurfaceLabel(input.surface)})`;

export const normalizeDocRole = (role: unknown): DocArtifactRole | null => (isArtifactRole(role) ? role : null);

const validateActor = (actor: unknown): DocPermissionFailure | DocPermissionActor => {
  if (typeof actor !== "object" || actor === null) return fail("validation", "actor_required");
  const candidate = actor as Record<string, unknown>;
  if (typeof candidate.authorId !== "string" || candidate.authorId.length === 0)
    return fail("validation", "author_id_required");
  if (!isSurface(candidate.surface)) return fail("validation", "unknown_surface");
  if (candidate.authorKind !== undefined && candidate.authorKind !== "person" && candidate.authorKind !== "agent")
    return fail("validation", "actor_required");
  if (
    candidate.scopes !== undefined &&
    (!Array.isArray(candidate.scopes) || candidate.scopes.some((scope) => typeof scope !== "string"))
  )
    return fail("validation", "scopes_invalid");
  return {
    authorId: candidate.authorId,
    surface: candidate.surface,
    ...(candidate.authorKind === undefined ? {} : { authorKind: candidate.authorKind }),
    ...(candidate.scopes === undefined ? {} : { scopes: candidate.scopes as string[] }),
  };
};

const checkScopes = (
  actor: DocPermissionActor,
  mode: DocAccessAuthorizationInput["mode"],
  scopes: readonly string[] | undefined,
): DocPermissionFailure | null => {
  const required = requiredDocScope(actor.surface, mode);
  const effective = scopes ?? actor.scopes;
  if (effective !== undefined && (!Array.isArray(effective) || effective.some((scope) => typeof scope !== "string")))
    return fail("validation", "scopes_invalid");
  if (required === null) return null;
  if (effective === undefined || !effective.includes(required))
    return fail("forbidden", "insufficient_scope", {
      detail: {
        requiredScope: required,
        surface: actor.surface,
        ...(effective === undefined ? { reason: "scopes_required" } : {}),
      },
    });
  return null;
};

export const authorizeDocAccess = (input: DocAccessAuthorizationInput): DocPermissionResult => {
  if (typeof input !== "object" || input === null) return fail("validation", "actor_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (normalizeDocRole(input.role) === null)
    return fail("validation", "unknown_role", { detail: { role: input.role } });
  const mode = input.mode;
  const scopeFailure = checkScopes(actor, mode, input.scopes);
  if (scopeFailure !== null) return scopeFailure;
  if (mode === "read" || mode === "replay") {
    if (!canReadDocRole(input.role)) return fail("forbidden", "artifact_forbidden");
    return { ok: true };
  }
  if (!canWriteDocRole(input.role)) return fail("forbidden", "artifact_forbidden");
  return { ok: true };
};

export const authorizeDocProtectionChange = (input: DocProtectionAuthorizationInput): DocPermissionResult => {
  const access = authorizeDocAccess({ ...input, mode: "protect" });
  if (!access.ok) return access;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (isAgentDocActor(actor)) return fail("forbidden", "agent_cannot_manage_protection");
  return { ok: true };
};

export const authorizeDocRead = (input: {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly scopes?: readonly string[];
}): DocPermissionResult => authorizeDocAccess({ ...input, mode: "read" });

export const authorizeDocSuggestionCreate = (input: {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly scopes?: readonly string[];
}): DocPermissionResult => {
  if (typeof input !== "object" || input === null) return fail("validation", "actor_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (normalizeDocRole(input.role) === null)
    return fail("validation", "unknown_role", { detail: { role: input.role } });
  const scopeFailure = checkScopes(actor, "write", input.scopes);
  if (scopeFailure !== null) return scopeFailure;
  if (!canSuggestDocRole(input.role)) return fail("forbidden", "artifact_forbidden");
  return { ok: true };
};

export const authorizeDocSuggestionDecision = (input: {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly scopes?: readonly string[];
  readonly verdict: "accept" | "reject" | "withdraw";
}): DocPermissionResult => {
  if (typeof input !== "object" || input === null) return fail("validation", "actor_required");
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (normalizeDocRole(input.role) === null)
    return fail("validation", "unknown_role", { detail: { role: input.role } });
  const scopeFailure = checkScopes(actor, "write", input.scopes);
  if (scopeFailure !== null) return scopeFailure;
  if (input.verdict === "withdraw") {
    if (!canSuggestDocRole(input.role)) return fail("forbidden", "artifact_forbidden");
    return { ok: true };
  }
  if (!canWriteDocRole(input.role)) return fail("forbidden", "artifact_forbidden");
  return { ok: true };
};

export const authorizeDocReplay = (input: {
  readonly actor: DocPermissionActor;
  readonly role: string;
  readonly scopes?: readonly string[];
}): DocPermissionResult => authorizeDocAccess({ ...input, mode: "replay" });

const ancestorIdsOf = (state: DocState, located: LocatedNode): string[] => {
  const ancestors: string[] = [];
  const path = located.path;
  for (let length = 1; length < path.length; length += 1) {
    const ancestor = findNodeByPath(state, path.slice(0, length));
    if (ancestor?.nodeId !== undefined) ancestors.push(ancestor.nodeId);
  }
  return ancestors;
};

const contextIdsOfNode = (state: DocState, located: LocatedNode): string[] => {
  const ids: string[] = [];
  if (located.nodeId !== undefined) ids.push(located.nodeId);
  ids.push(...collectSubtreeNodeIds(located.node));
  ids.push(...ancestorIdsOf(state, located));
  return ids;
};

const contextIdsOfRef = (state: DocState, ref: DocNodeRef): string[] => {
  const located = locateNode(state, ref);
  return contextIdsOfNode(state, located);
};

const parentIdsOfRef = (state: DocState, ref: DocParentRef): string[] => {
  if (ref === "doc") return [];
  const located = locateNode(state, ref);
  return contextIdsOfNode(state, located);
};

const destinationParentIds = (state: DocState, destination: DocDestination): string[] => {
  if ("parent" in destination) return parentIdsOfRef(state, destination.parent);
  const ref = "before" in destination ? destination.before : destination.after;
  const located = locateNode(state, ref);
  const parentId = parentIdOfNode(located.parent);
  if (parentId === undefined) return [];
  const parentLocated = findNodeById(state, parentId);
  return parentLocated === null ? [parentId] : contextIdsOfNode(state, parentLocated);
};

const parentIdOfNode = (node: unknown): string | undefined => {
  if (typeof node !== "object" || node === null) return undefined;
  const candidate = nodeIdOf(node as never);
  return typeof candidate === "string" ? candidate : undefined;
};

const tabOperationTouchedIds = (state: DocState, op: DocTabOperation): string[] => {
  switch (op.op) {
    case "restore_state": {
      if (!isPlainObject(op.state) || !isPlainObject((op.state as { doc?: unknown }).doc))
        return indexStateNodes(state).map((entry) => entry.nodeId);
      const target = op.state;
      const oldIds = new Set(indexStateNodes(state).map((entry) => entry.nodeId));
      const newIds = new Set(indexStateNodes(target).map((entry) => entry.nodeId));
      const touched: string[] = [];
      for (const nodeId of new Set([...oldIds, ...newIds])) {
        const before = findNodeById(state, nodeId)?.node;
        const after = findNodeById(target, nodeId)?.node;
        if (before === undefined || after === undefined || canonicalJsonValue(before) !== canonicalJsonValue(after))
          touched.push(nodeId);
      }
      return touched;
    }
    case "insert_nodes": {
      const ids = parentIdsOfRef(state, op.parent);
      ids.push(...op.nodes.flatMap((node) => collectSubtreeNodeIds(node)));
      return ids;
    }
    case "move_node": {
      const ids = contextIdsOfRef(state, op.node);
      ids.push(...destinationParentIds(state, op.destination));
      return ids;
    }
    case "copy_node":
      return destinationParentIds(state, op.destination);
    case "replace_node":
      return [...contextIdsOfRef(state, op.node), ...collectSubtreeNodeIds(op.replacement)];
    case "delete_node":
      return contextIdsOfRef(state, op.node);
    case "set_attrs":
      return contextIdsOfRef(state, op.node);
    case "replace_range":
      return contextIdsOfRef(state, op.target);
    case "format_range":
      return contextIdsOfRef(state, op.target);
    case "split_node":
      return [...contextIdsOfRef(state, op.target), op.newNodeId];
    case "merge_nodes":
      return contextIdsOfRef(state, op.target);
    case "insert_table_row":
    case "delete_table_row":
    case "move_table_row":
    case "insert_table_column":
    case "delete_table_column":
    case "move_table_column": {
      const table = locateNode(state, op.table);
      return contextIdsOfNode(state, table);
    }
    default:
      return [];
  }
};

const mergeNodeTouchedIds = (state: DocState, op: Extract<DocTabOperation, { op: "merge_nodes" }>): string[] => {
  const ids = contextIdsOfRef(state, op.target);
  const target = locateNode(state, op.target);
  if (target.parent === null) return ids;
  const parentContent = contentOf(target.parent);
  if (parentContent === null) return ids;
  const otherIndex = target.index + (op.direction === "next" ? 1 : -1);
  const other = parentContent[otherIndex];
  if (other === undefined) return ids;
  const otherId = parentIdOfNode(other);
  if (otherId !== undefined) {
    const located = findNodeById(state, otherId);
    if (located !== null) ids.push(...contextIdsOfNode(state, located));
  }
  return ids;
};

const touchedIdsForOperation = (state: DocState, op: DocTabOperation): string[] => {
  if (op.op === "merge_nodes") return mergeNodeTouchedIds(state, op);
  return tabOperationTouchedIds(state, op);
};

const protectedHit = (
  tabId: string,
  state: DocState,
  touched: readonly string[],
  protectedNodes: readonly string[] | undefined,
  opIndex: number,
  innerIndex: number | undefined,
): DocPermissionFailure | null => {
  if (protectedNodes === undefined || protectedNodes.length === 0) return null;
  const protectedSet = new Set(protectedNodes);
  const seen = new Set<string>();
  for (const nodeId of touched) {
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    if (!protectedSet.has(nodeId)) continue;
    const located = findNodeById(state, nodeId);
    const pointer =
      innerIndex === undefined ? `/operations/${opIndex}` : `/operations/${opIndex}/operations/${innerIndex}`;
    return fail("operation_rejected", "block_protected", {
      opIndex,
      tabId,
      nodeId,
      pointer,
      detail: {
        nodeId,
        tabId,
        ...(innerIndex === undefined ? {} : { tabOperationIndex: innerIndex }),
        ...(located === null ? {} : { path: located.path }),
      },
    });
  }
  return null;
};

type WorkingTab = { tabId: string; state: DocState; seq: number };

const cloneState = (state: DocState): DocState => JSON.parse(JSON.stringify(state)) as DocState;

const simulateTabOperation = (state: DocState, op: DocTabOperation, tabId: string): DocState => {
  const applied = applyDocOperations(state, [op], { tabId });
  return applied.ok ? applied.value.state : state;
};

const simulateDocumentOperation = (tabs: WorkingTab[], artifactId: string, operation: DocDocumentOperation): void => {
  const applied = applyDocDocumentBatch({
    artifactId: artifactId.length > 0 ? artifactId : "authorization-check",
    tabs: tabs.map((tab) => ({
      tabId: tab.tabId,
      state: tab.state,
      seq: tab.seq,
    })),
    operations: [operation],
  });
  if (!applied.ok) return;
  for (const tab of applied.value.tabs) {
    const current = tabs.find((candidate) => candidate.tabId === tab.tabId);
    if (current === undefined) continue;
    current.state = tab.state;
    current.seq = tab.seq;
  }
};

const documentOperationTouched = (
  states: Map<string, DocState>,
  op: DocDocumentOperation,
): { tabId: string; nodeId?: string }[] => {
  const touched: { tabId: string; nodeId?: string }[] = [];
  if (op.kind === "tab_batch") {
    const state = states.get(op.tabId);
    if (state === undefined) return touched;
    for (const inner of op.operations) {
      for (const nodeId of touchedIdsForOperation(state, inner)) touched.push({ tabId: op.tabId, nodeId });
    }
    return touched;
  }
  if (op.kind === "move_between_tabs") {
    const source = states.get(op.source.tabId);
    const target = states.get(op.target.tabId);
    if (source !== undefined) {
      for (const ref of op.nodes) {
        for (const nodeId of contextIdsOfRef(source, ref)) touched.push({ tabId: op.source.tabId, nodeId });
      }
    }
    if (target !== undefined) {
      for (const nodeId of destinationParentIds(target, op.target.destination)) {
        touched.push({ tabId: op.target.tabId, nodeId });
      }
    }
    return touched;
  }
  const target = states.get(op.target.tabId);
  if (target !== undefined) {
    for (const nodeId of destinationParentIds(target, op.target.destination)) {
      touched.push({ tabId: op.target.tabId, nodeId });
    }
  }
  return touched;
};

export const authorizeDocOperations = (input: DocOperationsAuthorizationInput): DocPermissionResult => {
  if (typeof input !== "object" || input === null) return fail("validation", "actor_required");
  const access = authorizeDocAccess({
    actor: input.actor,
    role: input.role,
    mode: "write",
    ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
  });
  if (!access.ok) return access;
  const actor = validateActor(input.actor);
  if ("ok" in actor) return actor;
  if (!isAgentDocActor(actor)) return { ok: true };
  if (!Array.isArray(input.operations)) return { ok: true };
  const protectedByTab = new Map<string, readonly string[] | undefined>();
  const states = new Map<string, DocState>();
  const seqs = new Map<string, number>();
  for (const tab of input.tabs) {
    states.set(tab.tabId, cloneState(tab.state));
    protectedByTab.set(tab.tabId, tab.protectedNodes);
    seqs.set(tab.tabId, 0);
  }
  let artifactId = "authorization-check";
  for (let opIndex = 0; opIndex < input.operations.length; opIndex += 1) {
    const operation = input.operations[opIndex];
    if (operation === undefined || typeof operation !== "object") continue;
    if (operation.kind === "tab_batch") {
      let state = states.get(operation.tabId);
      if (state === undefined) continue;
      for (let innerIndex = 0; innerIndex < operation.operations.length; innerIndex += 1) {
        const inner = operation.operations[innerIndex];
        if (inner === undefined) continue;
        let touched: string[];
        try {
          touched = touchedIdsForOperation(state, inner);
        } catch {
          return { ok: true };
        }
        const hit = protectedHit(
          operation.tabId,
          state,
          touched,
          protectedByTab.get(operation.tabId),
          opIndex,
          innerIndex,
        );
        if (hit !== null) return hit;
        state = simulateTabOperation(state, inner, operation.tabId);
        states.set(operation.tabId, state);
      }
      continue;
    }
    let touchedEntries: { tabId: string; nodeId?: string }[];
    try {
      touchedEntries = documentOperationTouched(states, operation);
    } catch {
      return { ok: true };
    }
    for (const entry of touchedEntries) {
      const state = states.get(entry.tabId);
      if (state === undefined) continue;
      const hit = protectedHit(
        entry.tabId,
        state,
        entry.nodeId === undefined ? [] : [entry.nodeId],
        protectedByTab.get(entry.tabId),
        opIndex,
        undefined,
      );
      if (hit !== null) return hit;
    }
    const working: WorkingTab[] = [];
    for (const [tabId, state] of states) {
      working.push({ tabId, state, seq: seqs.get(tabId) ?? 0 });
    }
    simulateDocumentOperation(working, artifactId, operation);
    for (const tab of working) {
      states.set(tab.tabId, tab.state);
      seqs.set(tab.tabId, tab.seq);
    }
  }
  return { ok: true };
};

export const docStateContainsNode = (state: DocState, nodeId: string): boolean => findNodeById(state, nodeId) !== null;

export const docProtectedNodesOfTab = (state: DocState, protectedNodes: readonly string[]): string[] => {
  const present = new Set<string>();
  for (const nodeId of protectedNodes) {
    if (findNodeById(state, nodeId) !== null) present.add(nodeId);
  }
  return [...present].sort();
};
