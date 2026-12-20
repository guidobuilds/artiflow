import { createHash, randomUUID } from "node:crypto";

import type { DocV2SyncAck } from "@artiflow/contracts/document-sync";
import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import {
  planDocV2Restore,
  type DocV2RestorePlanResult,
  type DocV2RestoreSelection,
} from "@artiflow/domain/doc-v2-history";
import { convertGfmMarkdownToDocV2, type DocV2ConversionLoss } from "@artiflow/domain/doc-v2-markdown";
import { readRevisionBytes } from "@artiflow/domain/doc-readers";
import { documentBlocks } from "@artiflow/domain/document-operations";
import { docV2OperationBases } from "@artiflow/domain/doc-v2-sync";
import type { DocV2DocumentOperation, DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";
import {
  docV2HistoryInput,
  docV2RestoreInput,
  docV2VersionCreateInput,
  type DocV2HistoryEntryWire,
  type DocV2HistoryHandlers,
  type DocV2HistoryListValue,
  type DocV2HistoryOutcome,
  type DocV2HistoryToolInput,
  type DocV2RefusalBody,
  type DocV2RestoreToolInput,
  type DocV2RestoreValue,
  type DocV2ToolCaller,
  type DocV2VersionCreateValue,
  type DocV2VersionDetailValue,
} from "@artiflow/mcp-server/doc-v2-tools";

import {
  deriveApiDocV2Actor,
  deriveMcpDocV2Actor,
  derivePluginDocV2Actor,
  deriveWebDocV2Actor,
  type DocV2IdentityResult,
} from "../../identity/doc-v2-actor.ts";
import type { DocV2SyncExternalInput } from "../../collab/doc-v2-sync.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  createDocV2NamedVersion,
  readDocV2DocumentAuthorized,
  type DocV2Actor,
  type DocV2ConversionMap,
  type DocV2PersistFailure,
  type DocV2PersistenceStore,
  type DocV2VersionRow,
  type DocV2VersionSummaryRow,
} from "./doc-v2-persistence.ts";

export type DocV2HistorySurface = "web" | "mcp" | "plugin" | "api";

export type DocV2HistoryHandlersInput = {
  readonly store: DocV2PersistenceStore;
  readonly artifactStore: ArtifactStore;
  readonly surface: DocV2HistorySurface;
  readonly applyExternal?: (input: DocV2SyncExternalInput) => Promise<DocV2SyncAck>;
  readonly now?: () => Date;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_PREFIX = "revision:";
const CONTEXT_MAX = 200;

const shaPrefix = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);

const sessionIdOf = (surface: DocV2HistorySurface, userId: string): string =>
  `doc2-${surface}-${shaPrefix(userId)}`.slice(0, CONTEXT_MAX);

const incarnationIdOf = (surface: DocV2HistorySurface, userId: string, context: string): string =>
  `doc2-${surface}-${shaPrefix(`${userId}:${context}`)}`.slice(0, CONTEXT_MAX);

const actorFor = (surface: DocV2HistorySurface, caller: DocV2ToolCaller, context: string): DocV2IdentityResult => {
  const sessionId = sessionIdOf(surface, caller.userId);
  const incarnation = incarnationIdOf(surface, caller.userId, context);
  if (surface === "web") return deriveWebDocV2Actor({ userId: caller.userId, sessionId, incarnation });
  if (surface === "mcp")
    return deriveMcpDocV2Actor({
      claims: { userId: caller.userId, scopes: [...caller.scopes] },
      sessionId,
      incarnation,
    });
  if (surface === "plugin")
    return derivePluginDocV2Actor({ userId: caller.userId, scopes: caller.scopes, sessionId, incarnation });
  return deriveApiDocV2Actor({ userId: caller.userId, scopes: caller.scopes, sessionId, incarnation });
};

const identityRefusal = (
  failure: Extract<DocV2IdentityResult, { ok: false }>,
  artifactId: string,
): DocV2RefusalBody => ({
  error: failure.kind,
  message: failure.reason,
  artifactId,
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
});

const persistFailureRefusal = (failure: DocV2PersistFailure, artifactId: string): DocV2RefusalBody => {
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
): DocV2RefusalBody => ({
  error: "validation",
  message,
  artifactId,
  ...extra,
});

const failure = (failureValue: DocV2PersistFailure, artifactId: string) => ({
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
  tabs: { tabId: string; seq: number; state: DocV2State }[];
  losses?: DocV2ConversionLoss[];
};

const resolveStoredVersion = async (input: {
  store: DocV2PersistenceStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocV2RefusalBody }> => {
  if (typeof input.store.getDocV2Version !== "function")
    return {
      ok: false,
      refusal: { error: "error", message: "doc_v2_history_unavailable", artifactId: input.artifactId },
    };
  const rows = await input.store.getDocV2Version({ artifactId: input.artifactId, versionId: input.versionId });
  if (rows.length === 0)
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  const tabs: { tabId: string; seq: number; state: DocV2State }[] = [];
  for (const row of rows) {
    const validated = validateDocV2State(row.state, { tabId: row.tabId });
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
  const first = rows[0] as DocV2VersionRow;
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

const v1BlocksOf = (text: string, blockIndex: unknown): { id: string; kind: string; content: string }[] | undefined => {
  if (!isRecord(blockIndex)) return undefined;
  const byLine = new Map<number, { id: string; kind: string }>();
  for (const [id, meta] of Object.entries(blockIndex)) {
    if (!isRecord(meta) || typeof meta.line !== "number" || typeof meta.kind !== "string") continue;
    byLine.set(meta.line, { id, kind: meta.kind });
  }
  if (byLine.size === 0) return undefined;
  const blocks: { id: string; kind: string; content: string }[] = [];
  for (const block of documentBlocks(text)) {
    const entry = byLine.get(block.line);
    if (entry === undefined) return undefined;
    blocks.push({ id: entry.id, kind: entry.kind, content: block.content });
  }
  return blocks.length > 0 ? blocks : undefined;
};

const resolveRevisionVersion = async (input: {
  store: DocV2PersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocV2RefusalBody }> => {
  const revisionId = input.versionId.slice(REVISION_PREFIX.length);
  if (!UUID_PATTERN.test(revisionId))
    return {
      ok: false,
      refusal: { error: "not_found", message: "version_not_found", artifactId: input.artifactId },
    };
  if (typeof input.store.getDocV2PublishedRevision !== "function")
    return {
      ok: false,
      refusal: { error: "error", message: "doc_v2_history_unavailable", artifactId: input.artifactId },
    };
  const detail = await input.store.getDocV2PublishedRevision({ artifactId: input.artifactId, revisionId });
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
  if (decoded.value.formatVersion === 2) {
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
  }
  const blocks = v1BlocksOf(decoded.value.text, detail.blockIndex);
  const mapReader = (
    input.store as Partial<{ readConversionMap: (call: { artifactId: string }) => Promise<DocV2ConversionMap | null> }>
  ).readConversionMap;
  const existingMap =
    blocks === undefined || typeof mapReader !== "function"
      ? null
      : await mapReader.call(input.store, { artifactId: input.artifactId });
  // SAFETY: the stored conversion map uses the same doc-v2-markdown envelope that convertGfmMarkdownToDocV2 validates before use.
  const map = existingMap === null ? undefined : (existingMap as never);
  const converted = convertGfmMarkdownToDocV2(
    {
      artifactId: input.artifactId,
      tabId: detail.tabId,
      document: { formatVersion: 1, text: decoded.value.text },
      ...(blocks === undefined ? {} : { blocks }),
      sourceSeq: detail.seqFrom,
      boundarySeq: detail.seqTo,
    },
    map === undefined ? {} : { map },
  );
  if (!converted.ok)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: converted.error.reason,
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
      formatVersion: 1,
      createdAt: detail.createdAt,
      actor: null,
      restoredFromVersionId: null,
      tabs: [{ tabId: detail.tabId, seq: detail.seqTo, state: converted.value.state }],
      losses: converted.value.losses,
    },
  };
};

const resolveVersion = async (input: {
  store: DocV2PersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  versionId: string;
}): Promise<{ ok: true; value: ResolvedVersion } | { ok: false; refusal: DocV2RefusalBody }> => {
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

const groupVersionRows = (rows: readonly DocV2VersionSummaryRow[]): VersionGroupMeta[] => {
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

type ParsedDateFilter = { ok: true; date: Date | null } | { ok: false; refusal: DocV2RefusalBody };

const parseDateFilter = (value: string | undefined, field: "from" | "to", artifactId: string): ParsedDateFilter => {
  if (value === undefined || value.length === 0) return { ok: true, date: null };
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed))
    return { ok: false, refusal: validationRefusal("invalid_history_filter", artifactId, { pointer: `/${field}` }) };
  return { ok: true, date: new Date(parsed) };
};

const entryMatches = (entry: DocV2HistoryEntryWire, filters: FilterInput): boolean => {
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

const versionDetailValue = (resolved: ResolvedVersion, artifactId: string): DocV2VersionDetailValue => ({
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
  store: DocV2PersistenceStore;
  artifactStore: ArtifactStore;
  artifactId: string;
  actor: DocV2Actor;
  tool: DocV2HistoryToolInput;
}): Promise<DocV2HistoryOutcome<DocV2HistoryListValue | DocV2VersionDetailValue>> => {
  const authorized = await readDocV2DocumentAuthorized({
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
  const entries: DocV2HistoryEntryWire[] = [];
  const versionRows =
    typeof input.store.listDocV2Versions === "function"
      ? await input.store.listDocV2Versions({ artifactId: input.artifactId, limit: 400 })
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
    typeof input.store.listDocV2PublishedRevisions === "function"
      ? await input.store.listDocV2PublishedRevisions({ artifactId: input.artifactId })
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
    typeof input.store.listDocV2ProtectionEvents === "function"
      ? await input.store.listDocV2ProtectionEvents({ artifactId: input.artifactId, limit: 400 })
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

const restoreSelectionOf = (input: DocV2RestoreToolInput): DocV2RestoreSelection => {
  if (input.scope === "document") return { scope: "document" };
  if (input.scope === "tab") return { scope: "tab", tabId: input.tabId ?? "main" };
  return {
    scope: input.scope,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    nodeId: input.nodeId ?? "",
  };
};

export function createDocV2HistoryHandlers(input: DocV2HistoryHandlersInput): DocV2HistoryHandlers {
  const now = input.now ?? ((): Date => new Date());

  const list: DocV2HistoryHandlers["list"] = async (call) => {
    const parsed = docV2HistoryInput.safeParse(call);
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

  const createVersion: DocV2HistoryHandlers["createVersion"] = async (call) => {
    const parsed = docV2VersionCreateInput.safeParse(call);
    if (!parsed.success) return { ok: false, refusal: validationRefusal("invalid_arguments", call.artifactId) };
    const actorResult = actorFor(input.surface, call.caller, "version");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, parsed.data.artifactId) };
    const created = await createDocV2NamedVersion({
      store: input.store,
      artifactId: parsed.data.artifactId,
      actor: actorResult.actor,
      name: parsed.data.name,
      ...(actorResult.actor.scopes === undefined ? {} : { scopes: actorResult.actor.scopes }),
      now: now(),
    });
    if (!created.ok) return failure(created, parsed.data.artifactId);
    const value: DocV2VersionCreateValue = {
      artifactId: created.value.artifactId,
      versionId: created.value.versionId,
      name: created.value.name,
      createdAt: created.value.createdAt.toISOString(),
      tabs: created.value.tabs,
    };
    return { ok: true, value };
  };

  const restore: DocV2HistoryHandlers["restore"] = async (call) => {
    const parsed = docV2RestoreInput.safeParse(call);
    if (!parsed.success) return { ok: false, refusal: validationRefusal("invalid_arguments", call.artifactId) };
    const tool = parsed.data;
    const actorResult = actorFor(input.surface, call.caller, tool.idempotencyKey ?? "restore");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, tool.artifactId) };
    const actor = actorResult.actor;
    const authorized = await readDocV2DocumentAuthorized({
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
          message: "doc_v2_write_transport_required",
          artifactId: tool.artifactId,
        },
      };
    if (tool.idempotencyKey !== undefined && typeof input.store.readDocV2Request === "function") {
      const existing = await input.store.readDocV2Request(tool.idempotencyKey);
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
          typeof input.store.readDocV2Log === "function"
            ? await input.store.readDocV2Log({ artifactId: tool.artifactId })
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
        const replayValue: DocV2RestoreValue = {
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
    const currentTabs: { tabId: string; state: DocV2State }[] = [];
    const drafts = new Map(authorized.value.drafts.map((draft) => [draft.tabId, draft] as const));
    for (const draft of authorized.value.drafts) {
      if (draft.formatVersion !== 2) continue;
      const validated = validateDocV2State(draft.state, { tabId: draft.tabId });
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
    const plan: DocV2RestorePlanResult = planDocV2Restore({
      sourceTabs: resolved.value.tabs,
      currentTabs,
      selection,
    });
    if (!plan.ok) {
      const failureValue: DocV2PersistFailure = {
        ok: false,
        kind: plan.kind,
        reason: plan.reason,
        ...(plan.tabId === undefined ? {} : { tabId: plan.tabId }),
        ...(plan.nodeId === undefined ? {} : { nodeId: plan.nodeId }),
        ...(plan.detail === undefined ? {} : { detail: plan.detail }),
      };
      return failure(failureValue, tool.artifactId);
    }
    const operations: DocV2DocumentOperation[] = [];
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
      const inner: DocV2TabOperation = {
        op: "restore_state",
        state: tab.state,
        restoredFromVersionId: tool.versionId,
        restoreScope: tool.scope,
        restoreTabId: tab.tabId,
        ...(tool.nodeId === undefined ? {} : { restoreNodeId: tool.nodeId }),
      };
      operations.push({ kind: "tab_batch", tabId: tab.tabId, baseSeq: draft.seq, operations: [inner] });
    }
    const bases = docV2OperationBases(operations);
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
    const value: DocV2RestoreValue = {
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
