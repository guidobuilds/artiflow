import { createHash, randomUUID } from "node:crypto";

import type { DocSyncAck } from "@artiflow/contracts/document-sync";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { planDocRestore, type DocRestorePlanResult, type DocRestoreSelection } from "@artiflow/domain/doc-history";
import { readRevisionBytes } from "@artiflow/domain/doc-readers";
import type { DocConversionLoss } from "@artiflow/domain/doc-markdown";
import { docOperationBases } from "@artiflow/domain/doc-sync";
import type { DocDocumentOperation, DocTabOperation } from "@artiflow/domain/doc-operations";
import {
  docHistoryInput,
  docRestoreInput,
  docVersionCreateInput,
  type DocHistoryToolInput,
  type DocRestoreToolInput,
} from "@artiflow/contracts/doc-operations";
import {
  type DocHistoryEntryWire,
  type DocHistoryHandlers,
  type DocHistoryListValue,
  type DocHistoryOutcome,
  type DocRefusalBody,
  type DocRestoreValue,
  type DocToolCaller,
  type DocVersionCreateValue,
  type DocVersionDetailValue,
} from "@artiflow/domain/doc-handlers";

import {
  deriveApiDocActor,
  deriveMcpDocActor,
  derivePluginDocActor,
  deriveWebDocActor,
  type DocIdentityResult,
} from "../../identity/doc-actor.ts";
import type { DocSyncExternalInput } from "../../collab/doc-sync.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  createDocNamedVersion,
  readDocDocumentAuthorized,
  type DocActor,
  type DocPersistFailure,
  type DocPersistenceStore,
  type DocVersionRow,
  type DocVersionSummaryRow,
} from "./doc-persistence.ts";

export type DocHistorySurface = "web" | "mcp" | "plugin" | "api";

export type DocHistoryHandlersInput = {
  readonly store: DocPersistenceStore;
  readonly artifactStore: ArtifactStore;
  readonly surface: DocHistorySurface;
  readonly applyExternal?: (input: DocSyncExternalInput) => Promise<DocSyncAck>;
  readonly now?: () => Date;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_PREFIX = "revision:";
const CONTEXT_MAX = 200;

const shaPrefix = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);

const sessionIdOf = (surface: DocHistorySurface, userId: string): string =>
  `doc2-${surface}-${shaPrefix(userId)}`.slice(0, CONTEXT_MAX);

const incarnationIdOf = (surface: DocHistorySurface, userId: string, context: string): string =>
  `doc2-${surface}-${shaPrefix(`${userId}:${context}`)}`.slice(0, CONTEXT_MAX);

const actorFor = (surface: DocHistorySurface, caller: DocToolCaller, context: string): DocIdentityResult => {
  const sessionId = sessionIdOf(surface, caller.userId);
  const incarnation = incarnationIdOf(surface, caller.userId, context);
  if (surface === "web") return deriveWebDocActor({ userId: caller.userId, sessionId, incarnation });
  if (surface === "mcp")
    return deriveMcpDocActor({
      claims: { userId: caller.userId, scopes: [...caller.scopes] },
      sessionId,
      incarnation,
    });
  if (surface === "plugin")
    return derivePluginDocActor({ userId: caller.userId, scopes: caller.scopes, sessionId, incarnation });
  return deriveApiDocActor({ userId: caller.userId, scopes: caller.scopes, sessionId, incarnation });
};

const identityRefusal = (failure: Extract<DocIdentityResult, { ok: false }>, artifactId: string): DocRefusalBody => ({
  error: failure.kind,
  message: failure.reason,
  artifactId,
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
});

const persistFailureRefusal = (failure: DocPersistFailure, artifactId: string): DocRefusalBody => {
  const {
    ok: _ok,
    kind,
    reason,
    ...rest
  } = failure as { ok?: false; kind: string; reason: string } & Record<string, unknown>;
  const error = kind === "operation_rejected" ? "invalid_operation" : kind;
  return { error, message: reason, artifactId, ...rest };
};

const validationRefusal = (
  message: string,
  artifactId: string,
  extra: Record<string, unknown> = {},
): DocRefusalBody => ({
  error: "validation",
  message,
  artifactId,
  ...extra,
});

const failure = (failureValue: DocPersistFailure, artifactId: string) => ({
  ok: false as const,
  refusal: persistFailureRefusal(failureValue, artifactId),
});

type ResolvedVersion = {
  versionId: string;
  kind: "automatic" | "named" | "published";
  action: "edit" | "restore" | "named" | "published";
  name: string | null;
  formatVersion: 1 | 2;
  createdAt: Date;
  actor: {
    authorId: string;
    authorKind: "person" | "agent";
    surface: "web" | "mcp" | "plugin" | "api";
    authorName: string | null;
  } | null;
  restoredFromVersionId: string | null;
  tabs: { tabId: string; seq: number; state: DocState }[];
  losses?: DocConversionLoss[];
};

const resolveStoredVersion = async (input: {
  store: DocPersistenceStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocRefusalBody }> => {
  if (typeof input.store.getDocVersion !== "function")
    return {
      ok: false,
      refusal: { error: "error", message: "doc_history_unavailable", artifactId: input.artifactId },
    };
  const rows = await input.store.getDocVersion({ artifactId: input.artifactId, versionId: input.versionId });
  if (rows.length === 0)
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  const tabs: { tabId: string; seq: number; state: DocState }[] = [];
  for (const row of rows) {
    const validated = validateDocState(row.state, { tabId: row.tabId });
    if (!validated.ok)
      return {
        ok: false,
        refusal: {
          error: "error",
          message: "version_state_invalid",
          artifactId: input.artifactId,
          tabId: row.tabId,
        },
      };
    tabs.push({ tabId: row.tabId, seq: row.seq, state: validated.value });
  }
  const first = rows[0] as DocVersionRow;
  return {
    ok: true,
    value: {
      versionId: first.versionId,
      kind: first.kind,
      action: first.action,
      name: first.name,
      formatVersion: 2,
      createdAt: first.createdAt,
      actor: {
        authorId: first.authorId,
        authorKind: first.authorKind,
        surface: first.surface,
        authorName: first.authorName ?? null,
      },
      restoredFromVersionId: first.restoredFromVersionId,
      tabs,
    },
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const resolveRevisionVersion = async (input: {
  store: DocPersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocRefusalBody }> => {
  const revisionId = input.versionId.slice(REVISION_PREFIX.length);
  if (!UUID_PATTERN.test(revisionId))
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  if (typeof input.store.getDocPublishedRevision !== "function")
    return {
      ok: false,
      refusal: { error: "error", message: "doc_history_unavailable", artifactId: input.artifactId },
    };
  const detail = await input.store.getDocPublishedRevision({ artifactId: input.artifactId, revisionId });
  if (detail === null)
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  const read = await input.artifactStore.getRevision(detail.storageKey, detail.sha256);
  if (!read.ok)
    return {
      ok: false,
      refusal: { error: "error", message: "version_bytes_unavailable", artifactId: input.artifactId },
    };
  const decoded = readRevisionBytes(read.value.bytes, detail.formatVersion, { tabId: detail.tabId });
  if (!decoded.ok)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: decoded.error.reason,
        artifactId: input.artifactId,
        tabId: detail.tabId,
      },
    };
  return {
    ok: true,
    value: {
      versionId: input.versionId,
      kind: "published",
      action: "published",
      name: null,
      formatVersion: 2,
      createdAt: detail.createdAt,
      actor: null,
      restoredFromVersionId: null,
      tabs: [{ tabId: detail.tabId, seq: detail.seqTo, state: decoded.value }],
    },
  };
};

const resolveVersion = async (input: {
  store: DocPersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocRefusalBody }> => {
  if (input.versionId.startsWith(REVISION_PREFIX)) return resolveRevisionVersion(input);
  if (!UUID_PATTERN.test(input.versionId))
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  return resolveStoredVersion(input);
};

type VersionGroupMeta = {
  versionId: string;
  kind: "automatic" | "named";
  action: "edit" | "restore" | "named";
  name: string | null;
  createdAt: Date;
  actor: {
    authorId: string;
    authorKind: "person" | "agent";
    surface: "web" | "mcp" | "plugin" | "api";
    authorName: string | null;
  };
  restoredFromVersionId: string | null;
  tabs: { tabId: string; seq: number }[];
};

const groupVersionRows = (rows: readonly DocVersionSummaryRow[]): VersionGroupMeta[] => {
  const groups = new Map<string, VersionGroupMeta>();
  for (const row of rows) {
    const existing = groups.get(row.versionId);
    if (existing === undefined) {
      groups.set(row.versionId, {
        versionId: row.versionId,
        kind: row.kind,
        action: row.action,
        name: row.name,
        createdAt: row.createdAt,
        actor: {
          authorId: row.authorId,
          authorKind: row.authorKind,
          surface: row.surface,
          authorName: row.authorName ?? null,
        },
        restoredFromVersionId: row.restoredFromVersionId,
        tabs: [{ tabId: row.tabId, seq: row.seq }],
      });
      continue;
    }
    existing.tabs.push({ tabId: row.tabId, seq: row.seq });
  }
  return [...groups.values()].sort(
    (left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() ||
      (left.versionId < right.versionId ? 1 : left.versionId > right.versionId ? -1 : 0),
  );
};

type FilterInput = {
  kind?: "named" | "automatic" | "protection";
  tabId?: string;
  surface?: "web" | "mcp" | "plugin" | "api";
  authorKind?: "person" | "agent";
  authorId?: string;
  from?: Date;
  to?: Date;
  search?: string;
};

type ParsedDateFilter = { ok: true; date: Date | null } | { ok: false; refusal: DocRefusalBody };

const parseDateFilter = (value: string | undefined, field: "from" | "to", artifactId: string): ParsedDateFilter => {
  if (value === undefined || value.length === 0) return { ok: true, date: null };
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed))
    return { ok: false, refusal: validationRefusal("invalid_history_filter", artifactId, { pointer: `/${field}` }) };
  return { ok: true, date: new Date(parsed) };
};

const entryMatches = (entry: DocHistoryEntryWire, filters: FilterInput): boolean => {
  if (entry.type === "version") {
    if (filters.kind === "protection") return false;
    if (filters.kind === "named" && entry.kind !== "named") return false;
    if (filters.kind === "automatic" && entry.kind !== "automatic") return false;
    if (filters.tabId !== undefined && !entry.tabs.some((tab) => tab.tabId === filters.tabId)) return false;
    if (filters.surface !== undefined && entry.actor?.surface !== filters.surface) return false;
    if (filters.authorKind !== undefined && entry.actor?.authorKind !== filters.authorKind) return false;
    if (filters.authorId !== undefined && entry.actor?.authorId !== filters.authorId) return false;
  } else {
    if (filters.kind !== undefined && filters.kind !== "protection") return false;
    if (filters.tabId !== undefined && entry.tabId !== filters.tabId) return false;
    if (filters.surface !== undefined && entry.actor.surface !== filters.surface) return false;
    if (filters.authorKind !== undefined && entry.actor.authorKind !== filters.authorKind) return false;
    if (filters.authorId !== undefined && entry.actor.authorId !== filters.authorId) return false;
  }
  if (filters.from !== undefined && Date.parse(entry.createdAt) < filters.from.getTime()) return false;
  if (filters.to !== undefined && Date.parse(entry.createdAt) > filters.to.getTime()) return false;
  if (filters.search !== undefined && filters.search.trim() !== "") {
    const needle = filters.search.trim().toLowerCase();
    const haystack =
      entry.type === "version"
        ? [entry.name ?? "", entry.action, entry.actor?.authorId ?? "", entry.actor?.authorName ?? ""]
            .join(" ")
            .toLowerCase()
        : [entry.action, entry.nodeId, entry.tabId, entry.actor.authorId, entry.actor.authorName ?? ""]
            .join(" ")
            .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
};

const versionDetailValue = (resolved: ResolvedVersion, artifactId: string): DocVersionDetailValue => ({
  artifactId,
  version: {
    versionId: resolved.versionId,
    kind: resolved.kind,
    action: resolved.action,
    name: resolved.name,
    formatVersion: resolved.formatVersion,
    createdAt: resolved.createdAt.toISOString(),
    actor: resolved.actor,
    restoredFromVersionId: resolved.restoredFromVersionId,
    tabs: resolved.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, state: tab.state })),
  },
});

const historyListOf = async (input: {
  store: DocPersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  actor: DocActor;
  tool: DocHistoryToolInput;
}): Promise<DocHistoryOutcome<DocHistoryListValue | DocVersionDetailValue>> => {
  const authorized = await readDocDocumentAuthorized({
    store: input.store,
    artifactId: input.artifactId,
    actor: input.actor,
    ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
  });
  if (!authorized.ok) return failure(authorized, input.artifactId);
  if (input.tool.versionId !== undefined) {
    const resolved = await resolveVersion({
      store: input.store,
      artifactStore: input.artifactStore,
      artifactId: input.artifactId,
      versionId: input.tool.versionId,
    });
    if (!resolved.ok) return { ok: false, refusal: resolved.refusal };
    return { ok: true, value: versionDetailValue(resolved.value, input.artifactId) };
  }
  const from = parseDateFilter(input.tool.from, "from", input.artifactId);
  if (!from.ok) return { ok: false, refusal: from.refusal };
  const to = parseDateFilter(input.tool.to, "to", input.artifactId);
  if (!to.ok) return { ok: false, refusal: to.refusal };
  const filters: FilterInput = {
    ...(input.tool.kind === undefined ? {} : { kind: input.tool.kind }),
    ...(input.tool.tabId === undefined ? {} : { tabId: input.tool.tabId }),
    ...(input.tool.surface === undefined ? {} : { surface: input.tool.surface }),
    ...(input.tool.authorKind === undefined ? {} : { authorKind: input.tool.authorKind }),
    ...(input.tool.authorId === undefined ? {} : { authorId: input.tool.authorId }),
    ...(input.tool.search === undefined ? {} : { search: input.tool.search }),
    ...(from.date === null ? {} : { from: from.date }),
    ...(to.date === null ? {} : { to: to.date }),
  };
  const entries: DocHistoryEntryWire[] = [];
  const versionRows =
    typeof input.store.listDocVersions === "function"
      ? await input.store.listDocVersions({ artifactId: input.artifactId, limit: 400 })
      : [];
  for (const group of groupVersionRows(versionRows)) {
    entries.push({
      type: "version",
      versionId: group.versionId,
      kind: group.kind,
      action: group.action,
      name: group.name,
      formatVersion: 2,
      createdAt: group.createdAt.toISOString(),
      actor: group.actor,
      tabs: group.tabs.sort((left, right) => (left.tabId < right.tabId ? -1 : left.tabId > right.tabId ? 1 : 0)),
      restoredFromVersionId: group.restoredFromVersionId,
    });
  }
  const revisions =
    typeof input.store.listDocPublishedRevisions === "function"
      ? await input.store.listDocPublishedRevisions({ artifactId: input.artifactId })
      : [];
  for (const revision of revisions) {
    entries.push({
      type: "version",
      versionId: `revision:${revision.id}`,
      kind: "automatic",
      action: "published",
      name: null,
      formatVersion: revision.formatVersion === 2 ? 2 : 1,
      revisionNumber: revision.revision,
      createdAt: revision.createdAt.toISOString(),
      actor: null,
      tabs: [{ tabId: revision.tabId, seq: revision.seqTo }],
      restoredFromVersionId: null,
    });
  }
  const protectionEvents =
    typeof input.store.listDocProtectionEvents === "function"
      ? await input.store.listDocProtectionEvents({ artifactId: input.artifactId, limit: 400 })
      : [];
  for (const event of protectionEvents) {
    entries.push({
      type: "protection",
      id: event.id,
      tabId: event.tabId,
      nodeId: event.nodeId,
      action: event.action,
      createdAt: event.createdAt.toISOString(),
      actor: {
        authorId: event.authorId,
        authorKind: event.authorKind,
        surface: event.surface,
        authorName: event.authorName ?? null,
      },
    });
  }
  const filtered = entries
    .filter((entry) => entryMatches(entry, filters))
    .sort((left, right) => {
      const delta = Date.parse(right.createdAt) - Date.parse(left.createdAt);
      if (delta !== 0) return delta;
      const leftKey = left.type === "version" ? `v:${left.versionId}` : `p:${left.id}`;
      const rightKey = right.type === "version" ? `v:${right.versionId}` : `p:${right.id}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
  const limit = input.tool.limit ?? 100;
  return {
    ok: true,
    value: { artifactId: input.artifactId, entries: filtered.slice(0, limit), total: filtered.length },
  };
};

const restoreSelectionOf = (input: DocRestoreToolInput): DocRestoreSelection => {
  if (input.scope === "document") return { scope: "document" };
  if (input.scope === "tab") return { scope: "tab", tabId: input.tabId ?? "main" };
  return {
    scope: input.scope,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    nodeId: input.nodeId ?? "",
  };
};

export function createDocHistoryHandlers(input: DocHistoryHandlersInput): DocHistoryHandlers {
  const now = input.now ?? ((): Date => new Date());

  const list: DocHistoryHandlers["list"] = async (call) => {
    const parsed = docHistoryInput.safeParse(call);
    if (!parsed.success) return { ok: false, refusal: validationRefusal("invalid_arguments", call.artifactId) };
    const actorResult = actorFor(input.surface, call.caller, "history");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, parsed.data.artifactId) };
    return historyListOf({
      store: input.store,
      artifactStore: input.artifactStore,
      artifactId: parsed.data.artifactId,
      actor: actorResult.actor,
      tool: parsed.data,
    });
  };

  const createVersion: DocHistoryHandlers["createVersion"] = async (call) => {
    const parsed = docVersionCreateInput.safeParse(call);
    if (!parsed.success) return { ok: false, refusal: validationRefusal("invalid_arguments", call.artifactId) };
    const actorResult = actorFor(input.surface, call.caller, "version");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, parsed.data.artifactId) };
    const created = await createDocNamedVersion({
      store: input.store,
      artifactId: parsed.data.artifactId,
      actor: actorResult.actor,
      name: parsed.data.name,
      ...(actorResult.actor.scopes === undefined ? {} : { scopes: actorResult.actor.scopes }),
      now: now(),
    });
    if (!created.ok) return failure(created, parsed.data.artifactId);
    const value: DocVersionCreateValue = {
      artifactId: created.value.artifactId,
      versionId: created.value.versionId,
      name: created.value.name,
      createdAt: created.value.createdAt.toISOString(),
      tabs: created.value.tabs,
    };
    return { ok: true, value };
  };

  const restore: DocHistoryHandlers["restore"] = async (call) => {
    const parsed = docRestoreInput.safeParse(call);
    if (!parsed.success) return { ok: false, refusal: validationRefusal("invalid_arguments", call.artifactId) };
    const tool = parsed.data;
    const actorResult = actorFor(input.surface, call.caller, tool.idempotencyKey ?? "restore");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, tool.artifactId) };
    const actor = actorResult.actor;
    const authorized = await readDocDocumentAuthorized({
      store: input.store,
      artifactId: tool.artifactId,
      actor,
      ...(actor.scopes === undefined ? {} : { scopes: actor.scopes }),
    });
    if (!authorized.ok) return failure(authorized, tool.artifactId);
    if (input.applyExternal === undefined)
      return {
        ok: false,
        refusal: {
          error: "unavailable",
          message: "doc_write_transport_required",
          artifactId: tool.artifactId,
        },
      };
    if (tool.idempotencyKey !== undefined && typeof input.store.readDocRequest === "function") {
      const existing = await input.store.readDocRequest(tool.idempotencyKey);
      if (existing !== null) {
        if (
          existing.artifactId !== tool.artifactId ||
          existing.authorId !== actor.authorId ||
          existing.authorKind !== actor.authorKind ||
          existing.surface !== actor.surface
        )
          return {
            ok: false,
            refusal: {
              error: "forbidden",
              message: "request_actor_mismatch",
              artifactId: tool.artifactId,
            },
          };
        const logs =
          typeof input.store.readDocLog === "function"
            ? await input.store.readDocLog({ artifactId: tool.artifactId })
            : [];
        const relevant = logs.find((entry) => existing.transactionIds.includes(entry.transactionId));
        if (relevant !== undefined && isRecord(relevant.ops) && Array.isArray(relevant.ops.ops)) {
          const inner = relevant.ops.ops.find(
            (operation): operation is Record<string, unknown> =>
              isRecord(operation) && operation.op === "restore_state",
          );
          if (
            inner !== undefined &&
            (inner.restoredFromVersionId !== tool.versionId ||
              inner.restoreScope !== tool.scope ||
              (tool.nodeId !== undefined && inner.restoreNodeId !== tool.nodeId))
          )
            return {
              ok: false,
              refusal: {
                error: "invalid_operation",
                message: "request_payload_mismatch",
                artifactId: tool.artifactId,
                detail: { requestKey: tool.idempotencyKey },
              },
            };
        }
        const topTabId =
          tool.scope === "document" ? (existing.result.affectedTabIds[0] ?? "main") : (tool.tabId ?? "main");
        const replayValue: DocRestoreValue = {
          artifactId: tool.artifactId,
          versionId: tool.versionId,
          restoredFromVersionId: tool.versionId,
          scope: tool.scope,
          tabId: topTabId,
          ...(tool.nodeId === undefined ? {} : { nodeId: tool.nodeId }),
          requestKey: tool.idempotencyKey,
          replayed: true,
          tabs: existing.result.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
          affectedTabIds: [...existing.result.affectedTabIds],
          documentDigest: existing.result.documentDigest,
        };
        return { ok: true, value: replayValue };
      }
    }
    if (tool.expectedSeq !== undefined) {
      const tabId = tool.tabId ?? "main";
      const draft = authorized.value.drafts.find((candidate) => candidate.tabId === tabId);
      if (draft === undefined)
        return {
          ok: false,
          refusal: { error: "not_found", message: "unknown_tab", artifactId: tool.artifactId, tabId },
        };
      if (draft.seq !== tool.expectedSeq)
        return {
          ok: false,
          refusal: {
            error: "concurrent_edit",
            message: "concurrent_edit",
            artifactId: tool.artifactId,
            tabId,
            currentSeq: draft.seq,
          },
        };
    }
    const resolved = await resolveVersion({
      store: input.store,
      artifactStore: input.artifactStore,
      artifactId: tool.artifactId,
      versionId: tool.versionId,
    });
    if (!resolved.ok) return { ok: false, refusal: resolved.refusal };
    const currentTabs: { tabId: string; state: DocState }[] = [];
    const drafts = new Map(authorized.value.drafts.map((draft) => [draft.tabId, draft] as const));
    for (const draft of authorized.value.drafts) {
      if (draft.formatVersion !== 2) continue;
      const validated = validateDocState(draft.state, { tabId: draft.tabId });
      if (!validated.ok)
        return failure(
          {
            ok: false,
            kind: "error",
            reason: "draft_state_invalid",
            tabId: draft.tabId,
          },
          tool.artifactId,
        );
      currentTabs.push({ tabId: draft.tabId, state: validated.value });
    }
    const selection = restoreSelectionOf(tool);
    const plan: DocRestorePlanResult = planDocRestore({
      sourceTabs: resolved.value.tabs,
      currentTabs,
      selection,
    });
    if (!plan.ok) {
      const failureValue: DocPersistFailure = {
        ok: false,
        kind: plan.kind,
        reason: plan.reason,
        ...(plan.tabId === undefined ? {} : { tabId: plan.tabId }),
        ...(plan.nodeId === undefined ? {} : { nodeId: plan.nodeId }),
        ...(plan.detail === undefined ? {} : { detail: plan.detail }),
      };
      return failure(failureValue, tool.artifactId);
    }
    const operations: DocDocumentOperation[] = [];
    for (const tab of plan.tabs) {
      const draft = drafts.get(tab.tabId);
      if (draft === undefined || draft.formatVersion !== 2)
        return failure(
          {
            ok: false,
            kind: draft !== undefined && draft.formatVersion === 1 ? "operation_rejected" : "not_found",
            reason: draft !== undefined && draft.formatVersion === 1 ? "version_mismatch" : "unknown_tab",
            tabId: tab.tabId,
            ...(draft !== undefined && draft.formatVersion === 1
              ? { detail: { expectedFormatVersion: 2, actualFormatVersion: 1 } }
              : {}),
          },
          tool.artifactId,
        );
      const inner: DocTabOperation = {
        op: "restore_state",
        state: tab.state,
        restoredFromVersionId: tool.versionId,
        restoreScope: tool.scope,
        restoreTabId: tab.tabId,
        ...(tool.nodeId === undefined ? {} : { restoreNodeId: tool.nodeId }),
      };
      operations.push({ kind: "tab_batch", tabId: tab.tabId, baseSeq: draft.seq, operations: [inner] });
    }
    const bases = docOperationBases(operations);
    if (!bases.ok) return { ok: false, refusal: validationRefusal(bases.reason, tool.artifactId) };
    const requestKey = tool.idempotencyKey ?? `restore-${randomUUID()}`;
    const topTabId = tool.scope === "document" ? (plan.tabs[0]?.tabId ?? "main") : (tool.tabId ?? "main");
    const ack = await input.applyExternal({
      artifactId: tool.artifactId,
      tabId: topTabId,
      requestKey,
      actor,
      bases: bases.bases,
      operations,
    });
    if (ack.status === "conflict") {
      const reason = ack.reason === "concurrent_edit" ? "concurrent_edit" : ack.reason;
      return {
        ok: false,
        refusal: {
          error: ack.reason === "concurrent_edit" ? "concurrent_edit" : "invalid_operation",
          message: reason,
          artifactId: tool.artifactId,
          tabId: ack.failedTabId ?? topTabId,
          ...(ack.currentSeq === undefined ? {} : { currentSeq: ack.currentSeq }),
          ...(ack.currentSourceSeq === undefined ? {} : { currentSourceSeq: ack.currentSourceSeq }),
          ...(ack.currentTargetSeq === undefined ? {} : { currentTargetSeq: ack.currentTargetSeq }),
          ...(ack.detail === undefined ? {} : { detail: ack.detail }),
        },
      };
    }
    if (ack.status === "rejected") {
      const error = ack.kind === "operation_rejected" ? "invalid_operation" : ack.kind;
      return {
        ok: false,
        refusal: {
          error,
          message: ack.reason,
          artifactId: tool.artifactId,
          tabId: ack.failedTabId ?? topTabId,
          ...(ack.opIndex === undefined ? {} : { opIndex: ack.opIndex }),
          ...(ack.nodeId === undefined ? {} : { nodeId: ack.nodeId }),
          ...(ack.pointer === undefined ? {} : { pointer: ack.pointer }),
          ...(ack.detail === undefined ? {} : { detail: ack.detail }),
        },
      };
    }
    const value: DocRestoreValue = {
      artifactId: tool.artifactId,
      versionId: resolved.value.versionId,
      restoredFromVersionId: tool.versionId,
      scope: tool.scope,
      tabId: topTabId,
      ...(tool.nodeId === undefined ? {} : { nodeId: tool.nodeId }),
      requestKey,
      replayed: ack.replayed,
      tabs: ack.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
      affectedTabIds: plan.tabs.map((tab) => tab.tabId).sort(),
      documentDigest: ack.documentDigest,
      ...(resolved.value.losses === undefined || resolved.value.losses.length === 0
        ? {}
        : { losses: resolved.value.losses }),
    };
    return { ok: true, value };
  };

  return { list, createVersion, restore };
}
