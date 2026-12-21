import { createHash, randomUUID } from "node:crypto";

import type { DocV2SyncAck } from "@artiflow/contracts/document-sync";
import { canonicalJsonValue, DOC_V2_LIMITS, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { authorizeDocV2SuggestionCreate, authorizeDocV2SuggestionDecision } from "@artiflow/domain/doc-v2-permissions";
import {
  docV2SuggestionAsOf,
  docV2SuggestionDiverged,
  docV2SuggestionPreviews,
  docV2SuggestionSectionOf,
  groupDocV2Suggestions,
  normalizeDocV2SuggestionOperations,
  validateDocV2SuggestionIntervention,
  type DocV2SuggestionGroupInput,
  type DocV2SuggestionPreview,
} from "@artiflow/domain/doc-v2-suggestions";
import {
  docV2DecideInput,
  docV2SuggestInput,
  docV2SuggestionsInput,
  type DocV2DecideToolInput,
  type DocV2RefusalBody,
  type DocV2SuggestionsToolInput,
  type DocV2SuggestionDecisionEntryWire,
  type DocV2SuggestionDecisionValue,
  type DocV2SuggestionEntryWire,
  type DocV2SuggestionHandlers,
  type DocV2SuggestionListValue,
  type DocV2ToolCaller,
} from "@artiflow/mcp-server/doc-v2-tools";

import {
  deriveApiDocV2Actor,
  deriveMcpDocV2Actor,
  derivePluginDocV2Actor,
  deriveWebDocV2Actor,
  findClientAuthorshipField,
  type DocV2IdentityResult,
} from "../../identity/doc-v2-actor.ts";
import type { DocV2SuggestionNotifier } from "../notifications/notifications.ts";
import type { DocV2SyncExternalInput } from "../../collab/doc-v2-sync.ts";
import {
  readDocV2DocumentAuthorized,
  type DocV2PersistFailure,
  type DocV2PersistenceStore,
  type DocV2SuggestionDecisionRecord,
  type DocV2SuggestionRecord,
} from "./doc-v2-persistence.ts";

export type DocV2SuggestionSurface = "web" | "mcp" | "plugin" | "api";

export type DocV2SuggestionHandlersInput = {
  readonly store: DocV2PersistenceStore;
  readonly surface: DocV2SuggestionSurface;
  readonly applyExternal?: (input: DocV2SyncExternalInput) => Promise<DocV2SyncAck>;
  readonly notifications?: DocV2SuggestionNotifier;
  readonly now?: () => Date;
};

const shaPrefix = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);

const sessionIdOf = (surface: DocV2SuggestionSurface, userId: string): string =>
  `doc2-${surface}-${shaPrefix(userId)}`.slice(0, 200);

const incarnationIdOf = (surface: DocV2SuggestionSurface, userId: string, context: string): string =>
  `doc2-${surface}-${shaPrefix(`${userId}:${context}`)}`.slice(0, 200);

const actorFor = (surface: DocV2SuggestionSurface, caller: DocV2ToolCaller, context: string): DocV2IdentityResult => {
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
  error: failure.kind === "unauthorized" ? "invalid_token" : "validation",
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

const refusals = {
  validation: (message: string, artifactId: string, extra: Record<string, unknown> = {}): DocV2RefusalBody => ({
    error: "validation",
    message,
    artifactId,
    ...extra,
  }),
  notFound: (message: string, artifactId: string, extra: Record<string, unknown> = {}): DocV2RefusalBody => ({
    error: "not_found",
    message,
    artifactId,
    ...extra,
  }),
  forbidden: (message: string, artifactId: string, extra: Record<string, unknown> = {}): DocV2RefusalBody => ({
    error: "forbidden",
    message,
    artifactId,
    ...extra,
  }),
  concurrent: (message: string, artifactId: string, extra: Record<string, unknown> = {}): DocV2RefusalBody => ({
    error: "concurrent_edit",
    message,
    artifactId,
    ...extra,
  }),
  invalidOperation: (message: string, artifactId: string, extra: Record<string, unknown> = {}): DocV2RefusalBody => ({
    error: "invalid_operation",
    message,
    artifactId,
    ...extra,
  }),
};

const suggestionIdOf = (): string => `sgv_${createHash("sha256").update(randomUUID()).digest("hex").slice(0, 12)}`;

const requestDigestOf = (input: {
  artifactId: string;
  tabId: string;
  verdict: string;
  suggestionIds: readonly string[];
  asOf: string | null;
}): string =>
  createHash("sha256")
    .update(
      canonicalJsonValue({
        artifactId: input.artifactId,
        tabId: input.tabId,
        verdict: input.verdict,
        suggestionIds: [...input.suggestionIds].sort(),
        asOf: input.asOf,
      }),
      "utf8",
    )
    .digest("hex");

const previewWire = (previews: readonly DocV2SuggestionPreview[]) =>
  previews.map((entry) => ({
    nodeId: entry.nodeId,
    exists: entry.exists,
    kind: entry.kind,
    text: entry.text,
  }));

const actorWire = (row: {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName?: string | null;
}) => ({
  authorId: row.authorId,
  authorKind: row.authorKind,
  surface: row.surface,
  authorName: row.authorName ?? null,
});

const decidedActorWire = (row: DocV2SuggestionRecord) =>
  row.decidedBy === null || row.decidedKind === null || row.decidedSurface === null
    ? null
    : {
        authorId: row.decidedBy,
        authorKind: row.decidedKind,
        surface: row.decidedSurface,
        authorName: null,
      };

const suggestionEntryOf = (row: DocV2SuggestionRecord, state: DocV2State | null): DocV2SuggestionEntryWire => {
  const current = state === null ? row.original : docV2SuggestionPreviews(state, row.members);
  const primary = row.members[0] ?? null;
  const sectionNodeId =
    state !== null && primary !== null
      ? (docV2SuggestionSectionOf(state, primary) ?? row.sectionNodeId)
      : row.sectionNodeId;
  const diverged = row.status === "open" ? docV2SuggestionDiverged(row.original, current) : false;
  return {
    id: row.id,
    artifactId: row.artifactId,
    tabId: row.tabId,
    status: row.status,
    category: row.category,
    intervention: row.intervention,
    author: actorWire(row),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decidedBy: row.decidedBy,
    decidedAuthor: decidedActorWire(row),
    baseSeq: row.baseSeq,
    baseDigest: row.baseDigest,
    asOf: row.asOf,
    members: [...row.members],
    sectionNodeId,
    operations: JSON.parse(JSON.stringify(row.operations)) as Record<string, unknown>[],
    original: previewWire(row.original),
    proposed: previewWire(row.proposed),
    current: previewWire(current),
    diverged,
  };
};

const groupInputOf = (row: DocV2SuggestionRecord, entry: DocV2SuggestionEntryWire): DocV2SuggestionGroupInput => ({
  id: row.id,
  tabId: row.tabId,
  status: row.status,
  category: row.category,
  authorId: row.authorId,
  authorKind: row.authorKind,
  surface: row.surface,
  authorName: row.authorName ?? null,
  intervention: row.intervention,
  members: row.members,
  sectionNodeId: entry.sectionNodeId,
  original: row.original,
});

const decisionEntryOf = (row: DocV2SuggestionRecord): DocV2SuggestionDecisionEntryWire => ({
  id: row.id,
  tabId: row.tabId,
  status: row.status,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  decidedBy: row.decidedBy,
  decidedAuthor: decidedActorWire(row),
});

const roleOfAccess = (access: { role?: string; canWrite: boolean }): string =>
  access.role ?? (access.canWrite ? "owner" : "none");

const validDraftState = (
  state: unknown,
  tabId: string,
  artifactId: string,
): { ok: true; state: DocV2State } | { ok: false; refusal: DocV2RefusalBody } => {
  const validated = validateDocV2State(state, { tabId });
  if (!validated.ok) {
    return {
      ok: false,
      refusal: refusals.validation(validated.error.reason, artifactId, {
        tabId,
        pointer: validated.error.pointer,
        ...(validated.error.nodeId === undefined ? {} : { nodeId: validated.error.nodeId }),
      }),
    };
  }
  return { ok: true, state: validated.value };
};

const suggestionRowsByIds = async (
  store: DocV2PersistenceStore,
  ids: readonly string[],
): Promise<DocV2SuggestionRecord[]> => {
  if (typeof store.readDocV2Suggestion !== "function") return [];
  const rows: DocV2SuggestionRecord[] = [];
  for (const id of [...new Set(ids)].sort()) {
    const row = await store.readDocV2Suggestion(id);
    if (row !== null) rows.push(row);
  }
  return rows;
};

const appliedFromSummary = (
  record: DocV2SuggestionDecisionRecord,
  decisionKey: string,
  tabId: string,
): DocV2SuggestionDecisionValue["applied"] => {
  const summary = record.result.summary;
  if (record.verdict !== "accept" || summary === null) return null;
  const tab = summary.tabs.find((entry) => entry.tabId === tabId) ?? summary.tabs[0];
  return {
    requestKey: `sugreq:${decisionKey}`,
    seq: tab?.seq ?? 0,
    tabs: summary.tabs.map((entry) => ({ tabId: entry.tabId, seq: entry.seq, digest: entry.digest })),
    affectedTabIds: [...summary.affectedTabIds],
    documentDigest: summary.documentDigest,
    appliedOps: summary.appliedOps ?? 0,
  };
};

export function createDocV2SuggestionHandlers(input: DocV2SuggestionHandlersInput): DocV2SuggestionHandlers {
  const now = input.now ?? ((): Date => new Date());
  const store = input.store;

  const requireSuggestionStore = (artifactId: string): DocV2RefusalBody | null => {
    if (
      typeof store.listDocV2Suggestions !== "function" ||
      typeof store.createDocV2Suggestion !== "function" ||
      typeof store.readDocV2Suggestion !== "function" ||
      typeof store.readDocV2SuggestionDecision !== "function" ||
      typeof store.commitDocV2SuggestionDecision !== "function"
    )
      return refusals.validation("doc_v2_suggestions_unavailable", artifactId);
    return null;
  };

  const listEntries = async (
    call: DocV2SuggestionsToolInput,
    actorResult: Extract<DocV2IdentityResult, { ok: true }>,
  ): Promise<
    | {
        ok: true;
        artifactId: string;
        tabId: string;
        state: DocV2State;
        rows: DocV2SuggestionRecord[];
        entries: DocV2SuggestionEntryWire[];
      }
    | { ok: false; refusal: DocV2RefusalBody }
  > => {
    const artifactId = call.artifactId;
    const unavailable = requireSuggestionStore(artifactId);
    if (unavailable !== null) return { ok: false, refusal: unavailable };
    const authorized = await readDocV2DocumentAuthorized({
      store,
      artifactId,
      actor: actorResult.actor,
      ...(actorResult.actor.scopes === undefined ? {} : { scopes: actorResult.actor.scopes }),
    });
    if (!authorized.ok) return { ok: false, refusal: persistFailureRefusal(authorized, artifactId) };
    const tabId = call.tabId ?? "main";
    const draft = authorized.value.drafts.find((candidate) => candidate.tabId === tabId);
    if (draft === undefined) return { ok: false, refusal: refusals.notFound("unknown_tab", artifactId, { tabId }) };
    if (draft.formatVersion !== 2)
      return {
        ok: false,
        refusal: refusals.validation("version_mismatch", artifactId, {
          tabId,
          expectedFormatVersion: 2,
          actualFormatVersion: draft.formatVersion,
        }),
      };
    const validated = validDraftState(draft.state, tabId, artifactId);
    if (!validated.ok) return { ok: false, refusal: validated.refusal };
    const rows = await store.listDocV2Suggestions!({
      artifactId,
      tabId,
      ...(call.status === undefined ? {} : { status: call.status }),
    });
    const entries = rows.map((row) => suggestionEntryOf(row, validated.state));
    return { ok: true, artifactId, tabId, state: validated.state, rows, entries };
  };

  const artifactIdOfCall = (call: unknown): string => {
    if (call === null || typeof call !== "object") return "";
    const value = (call as { artifactId?: unknown }).artifactId;
    return typeof value === "string" ? value : "";
  };

  const list: DocV2SuggestionHandlers["list"] = async (call) => {
    if (findClientAuthorshipField(call).ok === false)
      return { ok: false, refusal: refusals.validation("payload_depth_exceeded", artifactIdOfCall(call)) };
    const parsed = docV2SuggestionsInput.safeParse(call);
    if (!parsed.success)
      return { ok: false, refusal: refusals.validation("invalid_arguments", artifactIdOfCall(call)) };
    const actorResult = actorFor(input.surface, call.caller, "suggestions");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, parsed.data.artifactId) };
    const loaded = await listEntries(parsed.data, actorResult);
    if (!loaded.ok) return { ok: false, refusal: loaded.refusal };
    const value: DocV2SuggestionListValue = {
      artifactId: loaded.artifactId,
      tabId: loaded.tabId,
      suggestions: loaded.entries,
    };
    if (parsed.data.groupBy !== undefined) {
      const groupInputs = loaded.rows.map((row, index) =>
        groupInputOf(row, loaded.entries[index] as DocV2SuggestionEntryWire),
      );
      value.groups = groupDocV2Suggestions(groupInputs, parsed.data.groupBy).map((group) => ({ ...group }));
    }
    return { ok: true, value };
  };

  const create: DocV2SuggestionHandlers["create"] = async (call) => {
    const clientAuthorship = findClientAuthorshipField(call);
    if (!clientAuthorship.ok || clientAuthorship.field !== null)
      return {
        ok: false,
        refusal: refusals.validation("client_authorship_not_allowed", artifactIdOfCall(call), {
          pointer: clientAuthorship.ok ? (clientAuthorship.field?.pointer ?? "") : clientAuthorship.pointer,
        }),
      };
    const parsed = docV2SuggestInput.safeParse(call);
    if (!parsed.success)
      return { ok: false, refusal: refusals.validation("invalid_arguments", artifactIdOfCall(call)) };
    const tool = parsed.data;
    const intervention = validateDocV2SuggestionIntervention(tool.intervention);
    if (tool.intervention !== undefined && intervention === undefined)
      return {
        ok: false,
        refusal: refusals.validation("intervention_invalid", tool.artifactId, { pointer: "/intervention" }),
      };
    const actorResult = actorFor(input.surface, call.caller, intervention ?? "suggestion");
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, tool.artifactId) };
    const unavailable = requireSuggestionStore(tool.artifactId);
    if (unavailable !== null) return { ok: false, refusal: unavailable };
    const actor = actorResult.actor;
    const access = await store.readDocV2Access({ artifactId: tool.artifactId, authorId: actor.authorId });
    if (access === null || !access.exists)
      return { ok: false, refusal: refusals.notFound("artifact_not_found", tool.artifactId) };
    if (access.active === false)
      return { ok: false, refusal: refusals.forbidden("artifact_forbidden", tool.artifactId) };
    const permission = authorizeDocV2SuggestionCreate({
      actor,
      role: roleOfAccess(access),
      ...(actor.scopes === undefined ? {} : { scopes: actor.scopes }),
    });
    if (!permission.ok)
      return {
        ok: false,
        refusal: refusals.forbidden(
          permission.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
          tool.artifactId,
        ),
      };
    const context = await store.readDocV2Drafts({ artifactId: tool.artifactId });
    const tabId = tool.tabId ?? "main";
    const draft = context.drafts.find((candidate) => candidate.tabId === tabId);
    if (draft === undefined)
      return { ok: false, refusal: refusals.notFound("unknown_tab", tool.artifactId, { tabId }) };
    if (draft.formatVersion !== 2)
      return {
        ok: false,
        refusal: refusals.validation("version_mismatch", tool.artifactId, {
          tabId,
          expectedFormatVersion: 2,
          actualFormatVersion: draft.formatVersion,
        }),
      };
    if (tool.baseSeq !== undefined && tool.baseSeq !== draft.seq)
      return {
        ok: false,
        refusal: refusals.concurrent("concurrent_edit", tool.artifactId, {
          tabId,
          currentSeq: draft.seq,
          baseSeq: tool.baseSeq,
        }),
      };
    const validated = validDraftState(draft.state, tabId, tool.artifactId);
    if (!validated.ok) return { ok: false, refusal: validated.refusal };
    const normalized = normalizeDocV2SuggestionOperations({
      state: validated.state,
      tabId,
      ops: tool.ops,
      maxOps: DOC_V2_LIMITS.maxOpsPerBatch,
    });
    if (!normalized.ok)
      return {
        ok: false,
        refusal: refusals.invalidOperation(normalized.reason, tool.artifactId, {
          tabId,
          ...(normalized.opIndex === undefined ? {} : { opIndex: normalized.opIndex }),
          ...(normalized.pointer === undefined ? {} : { pointer: normalized.pointer }),
          ...(normalized.nodeId === undefined ? {} : { nodeId: normalized.nodeId }),
          ...(normalized.detail === undefined ? {} : { detail: normalized.detail }),
        }),
      };
    const baseDigest = normalized.value.baseDigest;
    const asOf = docV2SuggestionAsOf({
      artifactId: tool.artifactId,
      tabId,
      baseSeq: draft.seq,
      baseDigest,
      intervention: intervention ?? null,
      operations: normalized.value.operations,
      members: normalized.value.members,
      category: normalized.value.category,
    });
    const createdAt = now();
    const id = suggestionIdOf();
    const suggestion: DocV2SuggestionRecord = {
      id,
      artifactId: tool.artifactId,
      tabId,
      status: "open",
      authorId: actor.authorId,
      authorKind: actor.authorKind,
      surface: actor.surface,
      sessionId: actor.sessionId,
      incarnation: actor.incarnation,
      baseSeq: draft.seq,
      baseDigest,
      category: normalized.value.category,
      intervention: intervention ?? null,
      members: normalized.value.members,
      operations: normalized.value.operations,
      original: normalized.value.original,
      proposed: normalized.value.proposed,
      sectionNodeId: normalized.value.sectionNodeId,
      anchorNodeId: normalized.value.anchorNodeId,
      asOf,
      createdAt,
      decidedAt: null,
      decidedBy: null,
      decidedKind: null,
      decidedSurface: null,
      decidedSessionId: null,
      decidedIncarnation: null,
      authorName: null,
    };
    const created = await store.createDocV2Suggestion!({ suggestion, actor, now: createdAt });
    if (created.status === "concurrent_edit")
      return {
        ok: false,
        refusal: refusals.concurrent("concurrent_edit", tool.artifactId, {
          tabId,
          ...(created.currentSeq === undefined ? {} : { currentSeq: created.currentSeq }),
        }),
      };
    if (created.status === "forbidden")
      return {
        ok: false,
        refusal: refusals.forbidden(
          created.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
          tool.artifactId,
        ),
      };
    if (created.status === "not_found")
      return { ok: false, refusal: refusals.notFound("unknown_tab", tool.artifactId, { tabId }) };
    if (created.status !== "created")
      return { ok: false, refusal: refusals.validation("doc_v2_suggestion_create_failed", tool.artifactId) };
    const stored = (await store.readDocV2Suggestion?.(id)) ?? suggestion;
    await input.notifications?.({
      kind: "created",
      artifactId: tool.artifactId,
      tabId,
      suggestionId: stored.id,
      intervention: stored.intervention,
      authorId: stored.authorId,
      authorKind: stored.authorKind,
      surface: stored.surface,
    });
    return { ok: true, value: suggestionEntryOf(stored, validated.state) };
  };

  const decide: DocV2SuggestionHandlers["decide"] = async (call) => {
    const clientAuthorship = findClientAuthorshipField(call);
    if (!clientAuthorship.ok || clientAuthorship.field !== null)
      return {
        ok: false,
        refusal: refusals.validation("client_authorship_not_allowed", artifactIdOfCall(call), {
          pointer: clientAuthorship.ok ? (clientAuthorship.field?.pointer ?? "") : clientAuthorship.pointer,
        }),
      };
    const parsed = docV2DecideInput.safeParse(call);
    if (!parsed.success)
      return { ok: false, refusal: refusals.validation("invalid_arguments", artifactIdOfCall(call)) };
    const tool = parsed.data;
    const individual = tool.suggestionId !== undefined;
    const grouped = tool.groupBy !== undefined || tool.groupKey !== undefined;
    if (individual === grouped)
      return {
        ok: false,
        refusal: refusals.validation("suggestion_target_required", tool.artifactId, { pointer: "/suggestionId" }),
      };
    if (grouped && (tool.groupBy === undefined || tool.groupKey === undefined))
      return {
        ok: false,
        refusal: refusals.validation("group_target_incomplete", tool.artifactId, { pointer: "/groupKey" }),
      };
    const decisionKey = tool.idempotencyKey ?? `sug-${randomUUID()}`;
    const actorResult = actorFor(input.surface, call.caller, decisionKey);
    if (!actorResult.ok) return { ok: false, refusal: identityRefusal(actorResult, tool.artifactId) };
    const unavailable = requireSuggestionStore(tool.artifactId);
    if (unavailable !== null) return { ok: false, refusal: unavailable };
    const actor = actorResult.actor;
    const access = await store.readDocV2Access({ artifactId: tool.artifactId, authorId: actor.authorId });
    if (access === null || !access.exists)
      return { ok: false, refusal: refusals.notFound("artifact_not_found", tool.artifactId) };
    if (access.active === false)
      return { ok: false, refusal: refusals.forbidden("artifact_forbidden", tool.artifactId) };
    const permission = authorizeDocV2SuggestionDecision({
      actor,
      role: roleOfAccess(access),
      verdict: tool.verdict,
      ...(actor.scopes === undefined ? {} : { scopes: actor.scopes }),
    });
    if (!permission.ok)
      return {
        ok: false,
        refusal: refusals.forbidden(
          permission.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
          tool.artifactId,
        ),
      };
    const existingDecision = await store.readDocV2SuggestionDecision!(decisionKey);
    if (existingDecision !== null) {
      if (existingDecision.artifactId !== tool.artifactId)
        return {
          ok: false,
          refusal: refusals.invalidOperation("request_payload_mismatch", tool.artifactId, {
            detail: { requestKey: decisionKey },
          }),
        };
      if (
        existingDecision.authorId !== actor.authorId ||
        existingDecision.authorKind !== actor.authorKind ||
        existingDecision.surface !== actor.surface
      )
        return { ok: false, refusal: refusals.forbidden("request_actor_mismatch", tool.artifactId) };
      const decidedRows = await suggestionRowsByIds(store, existingDecision.suggestionIds);
      const replayTabId = tool.tabId ?? decidedRows[0]?.tabId ?? "main";
      const expectedDigest = requestDigestOf({
        artifactId: tool.artifactId,
        tabId: replayTabId,
        verdict: existingDecision.verdict,
        suggestionIds: existingDecision.suggestionIds,
        asOf: tool.asOf ?? null,
      });
      if (
        existingDecision.requestDigest !== expectedDigest ||
        existingDecision.verdict !== tool.verdict ||
        (tool.suggestionId !== undefined &&
          (existingDecision.suggestionIds.length !== 1 || existingDecision.suggestionIds[0] !== tool.suggestionId))
      )
        return {
          ok: false,
          refusal: refusals.invalidOperation("request_payload_mismatch", tool.artifactId, {
            detail: { requestKey: decisionKey },
          }),
        };
      return {
        ok: true,
        value: {
          artifactId: tool.artifactId,
          tabId: replayTabId,
          verdict: existingDecision.verdict,
          replayed: true,
          suggestions: decidedRows.map(decisionEntryOf),
          applied: appliedFromSummary(existingDecision, decisionKey, replayTabId),
        },
      };
    }

    let targetRows: DocV2SuggestionRecord[];
    if (individual) {
      const row = await store.readDocV2Suggestion!(tool.suggestionId as string);
      if (row === null || row.artifactId !== tool.artifactId)
        return {
          ok: false,
          refusal: refusals.notFound("suggestion_not_found", tool.artifactId, { suggestionId: tool.suggestionId }),
        };
      if (tool.tabId !== undefined && tool.tabId !== row.tabId)
        return {
          ok: false,
          refusal: refusals.notFound("suggestion_not_found", tool.artifactId, {
            suggestionId: tool.suggestionId,
            tabId: tool.tabId,
          }),
        };
      targetRows = [row];
    } else {
      const tabId = tool.tabId ?? "main";
      const loaded = await listEntries(
        { artifactId: tool.artifactId, tabId, ...(tool.groupBy === undefined ? {} : { groupBy: tool.groupBy }) },
        actorResult,
      );
      if (!loaded.ok) return { ok: false, refusal: loaded.refusal };
      const groups = groupDocV2Suggestions(
        loaded.rows.map((row, index) => groupInputOf(row, loaded.entries[index] as DocV2SuggestionEntryWire)),
        tool.groupBy as NonNullable<DocV2DecideToolInput["groupBy"]>,
      );
      const group = groups.find((candidate) => candidate.groupKey === tool.groupKey);
      if (group === undefined)
        return {
          ok: false,
          refusal: refusals.notFound("group_not_found", tool.artifactId, {
            groupBy: tool.groupBy,
            groupKey: tool.groupKey,
          }),
        };
      targetRows = group.openSuggestionIds
        .map((id) => loaded.rows.find((row) => row.id === id))
        .filter((row): row is DocV2SuggestionRecord => row !== undefined);
      if (targetRows.length === 0)
        return {
          ok: false,
          refusal: refusals.validation("suggestion_is_not_open", tool.artifactId, {
            groupBy: tool.groupBy,
            groupKey: tool.groupKey,
          }),
        };
    }
    const tabId = tool.tabId ?? targetRows[0]?.tabId ?? "main";
    const nonOpen = targetRows.filter((row) => row.status !== "open");
    if (nonOpen.length > 0)
      return {
        ok: false,
        refusal: refusals.validation("suggestion_is_not_open", tool.artifactId, {
          suggestionId: nonOpen[0]?.id,
          suggestionIds: nonOpen.map((row) => row.id),
        }),
      };
    if (tool.verdict === "withdraw") {
      const foreign = targetRows.filter((row) => row.authorId !== actor.authorId);
      if (foreign.length > 0)
        return {
          ok: false,
          refusal: refusals.forbidden("suggestion_author_required", tool.artifactId, {
            suggestionId: foreign[0]?.id,
          }),
        };
    }
    if (tool.asOf !== undefined) {
      const stale = targetRows.find((row) => row.asOf !== tool.asOf);
      if (stale !== undefined)
        return {
          ok: false,
          refusal: refusals.concurrent("stale_suggestion", tool.artifactId, {
            tabId,
            suggestionId: stale.id,
            currentAsOf: stale.asOf,
          }),
        };
    }
    const suggestionIds = targetRows.map((row) => row.id).sort();
    const requestDigest = requestDigestOf({
      artifactId: tool.artifactId,
      tabId,
      verdict: tool.verdict,
      suggestionIds,
      asOf: tool.asOf ?? null,
    });
    const decidedAt = now();

    if (tool.verdict !== "accept") {
      const outcome = await store.commitDocV2SuggestionDecision!({
        artifactId: tool.artifactId,
        requestKey: decisionKey,
        requestDigest,
        verdict: tool.verdict,
        suggestionIds,
        actor,
        now: decidedAt,
      });
      if (outcome.status === "replayed") {
        const rows = await suggestionRowsByIds(store, outcome.record.suggestionIds);
        return {
          ok: true,
          value: {
            artifactId: tool.artifactId,
            tabId,
            verdict: outcome.record.verdict,
            replayed: true,
            suggestions: rows.map(decisionEntryOf),
            applied: appliedFromSummary(outcome.record, decisionKey, tabId),
          },
        };
      }
      if (outcome.status === "payload_mismatch")
        return {
          ok: false,
          refusal: refusals.invalidOperation("request_payload_mismatch", tool.artifactId, {
            detail: { requestKey: decisionKey },
          }),
        };
      if (outcome.status === "conflict")
        return {
          ok: false,
          refusal: refusals.validation("suggestion_is_not_open", tool.artifactId, {
            suggestionIds: outcome.suggestionIds ?? [],
          }),
        };
      if (outcome.status === "forbidden")
        return {
          ok: false,
          refusal: refusals.forbidden(
            outcome.reason === "insufficient_scope"
              ? "insufficient_scope"
              : outcome.reason === "request_actor_mismatch"
                ? "request_actor_mismatch"
                : "artifact_forbidden",
            tool.artifactId,
          ),
        };
      if (outcome.status === "not_found")
        return {
          ok: false,
          refusal:
            outcome.reason === "suggestion_not_found"
              ? refusals.notFound("suggestion_not_found", tool.artifactId)
              : refusals.notFound("artifact_not_found", tool.artifactId),
        };
      if (outcome.status !== "committed")
        return { ok: false, refusal: refusals.validation("doc_v2_suggestion_commit_failed", tool.artifactId) };
      const rows = await suggestionRowsByIds(store, suggestionIds);
      await input.notifications?.({
        kind: "decided",
        artifactId: tool.artifactId,
        verdict: tool.verdict,
        suggestions: rows.map((row) => ({
          id: row.id,
          tabId: row.tabId,
          intervention: row.intervention,
          authorId: row.authorId,
        })),
        deciderId: actor.authorId,
        deciderKind: actor.authorKind,
        deciderSurface: actor.surface,
      });
      return {
        ok: true,
        value: {
          artifactId: tool.artifactId,
          tabId,
          verdict: tool.verdict,
          replayed: false,
          suggestions: rows.map(decisionEntryOf),
          applied: null,
        },
      };
    }

    if (input.applyExternal === undefined)
      return {
        ok: false,
        refusal: {
          error: "unavailable",
          message: "doc_v2_write_transport_required",
          artifactId: tool.artifactId,
          tabId,
        },
      };
    const trust = await store.readDocV2Drafts({ artifactId: tool.artifactId });
    const draft = trust.drafts.find((candidate) => candidate.tabId === tabId);
    if (draft === undefined)
      return { ok: false, refusal: refusals.notFound("unknown_tab", tool.artifactId, { tabId }) };
    if (draft.formatVersion !== 2)
      return {
        ok: false,
        refusal: refusals.validation("version_mismatch", tool.artifactId, {
          tabId,
          expectedFormatVersion: 2,
          actualFormatVersion: draft.formatVersion,
        }),
      };
    if (tool.expectedSeq !== undefined && tool.expectedSeq !== draft.seq)
      return {
        ok: false,
        refusal: refusals.concurrent("concurrent_edit", tool.artifactId, {
          tabId,
          currentSeq: draft.seq,
          expectedSeq: tool.expectedSeq,
        }),
      };
    const validated = validDraftState(draft.state, tabId, tool.artifactId);
    if (!validated.ok) return { ok: false, refusal: validated.refusal };
    const diverged = targetRows
      .map((row) => {
        const current = docV2SuggestionPreviews(validated.state, row.members);
        return { row, current, diverged: docV2SuggestionDiverged(row.original, current) };
      })
      .filter((entry) => entry.diverged);
    if (diverged.length > 0) {
      const first = diverged[0]!;
      return {
        ok: false,
        refusal: refusals.invalidOperation("suggestion_diverged", tool.artifactId, {
          tabId,
          suggestionId: first.row.id,
          currentSeq: draft.seq,
          original: previewWire(first.row.original),
          proposed: previewWire(first.row.proposed),
          current: previewWire(first.current),
          suggestions: diverged.map((entry) => ({
            suggestionId: entry.row.id,
            original: previewWire(entry.row.original),
            proposed: previewWire(entry.row.proposed),
            current: previewWire(entry.current),
          })),
        }),
      };
    }
    const combinedOps = targetRows.flatMap((row) => row.operations);
    if (combinedOps.length > DOC_V2_LIMITS.maxOpsPerBatch)
      return {
        ok: false,
        refusal: refusals.validation("group_too_large", tool.artifactId, {
          maxOps: DOC_V2_LIMITS.maxOpsPerBatch,
          actualOps: combinedOps.length,
        }),
      };
    const operations = [
      {
        kind: "tab_batch" as const,
        tabId,
        baseSeq: draft.seq,
        operations: combinedOps,
      },
    ];
    const docRequestKey = `sugreq:${decisionKey}`;
    const ack = await input.applyExternal({
      artifactId: tool.artifactId,
      tabId,
      requestKey: docRequestKey,
      actor: { ...actor },
      bases: [{ tabId, seq: draft.seq }],
      operations,
      suggestionDecision: { requestKey: decisionKey, requestDigest, verdict: "accept", suggestionIds },
    });
    const currentRefusal = async (message: string): Promise<DocV2RefusalBody> => {
      const latest = await store.readDocV2Drafts({ artifactId: tool.artifactId }).catch(() => null);
      const latestDraft = latest?.drafts.find((candidate) => candidate.tabId === tabId);
      const latestState =
        latestDraft !== undefined && latestDraft.formatVersion === 2
          ? validateDocV2State(latestDraft.state, { tabId })
          : null;
      const state = latestState?.ok ? latestState.value : validated.state;
      const first = targetRows[0];
      const current = first === undefined ? [] : docV2SuggestionPreviews(state, first.members);
      return refusals.invalidOperation("suggestion_diverged", tool.artifactId, {
        tabId,
        ...(first === undefined ? {} : { suggestionId: first.id }),
        ...(latestDraft === undefined ? {} : { currentSeq: latestDraft.seq }),
        ...(first === undefined
          ? {}
          : {
              original: previewWire(first.original),
              proposed: previewWire(first.proposed),
              current: previewWire(current),
            }),
        detail: { reason: message },
      });
    };
    if (ack.status === "conflict") {
      if (ack.reason === "concurrent_edit")
        return {
          ok: false,
          refusal: refusals.concurrent("concurrent_edit", tool.artifactId, {
            tabId,
            ...(ack.currentSeq === undefined ? {} : { currentSeq: ack.currentSeq }),
          }),
        };
      if (ack.reason === "session_replaced" || ack.reason === "incarnation_replaced")
        return {
          ok: false,
          refusal: refusals.concurrent("session_replaced", tool.artifactId, {
            tabId,
            ...(ack.currentSeq === undefined ? {} : { currentSeq: ack.currentSeq }),
          }),
        };
      return { ok: false, refusal: await currentRefusal(ack.reason) };
    }
    if (ack.status === "rejected") {
      if (ack.reason === "suggestion_is_not_open")
        return {
          ok: false,
          refusal: refusals.validation("suggestion_is_not_open", tool.artifactId, {
            tabId,
            ...(ack.detail === undefined ? {} : { detail: ack.detail }),
          }),
        };
      if (ack.reason === "suggestion_not_found")
        return { ok: false, refusal: refusals.notFound("suggestion_not_found", tool.artifactId, { tabId }) };
      if (ack.reason === "guard_mismatch" || ack.reason === "guard_not_found")
        return { ok: false, refusal: await currentRefusal(ack.reason) };
      if (ack.kind === "forbidden" || ack.kind === "insufficient_scope")
        return {
          ok: false,
          refusal: refusals.forbidden(
            ack.reason === "insufficient_scope" ? "insufficient_scope" : "artifact_forbidden",
            tool.artifactId,
            { tabId },
          ),
        };
      if (ack.kind === "concurrent_edit" || ack.kind === "concurrent_commit")
        return {
          ok: false,
          refusal: refusals.concurrent("concurrent_edit", tool.artifactId, { tabId }),
        };
      if (ack.reason === "request_payload_mismatch" || ack.reason === "request_actor_mismatch")
        return {
          ok: false,
          refusal: refusals.invalidOperation(ack.reason, tool.artifactId, { tabId }),
        };
      return {
        ok: false,
        refusal: refusals.invalidOperation(ack.reason, tool.artifactId, {
          tabId,
          ...(ack.opIndex === undefined ? {} : { opIndex: ack.opIndex }),
          ...(ack.pointer === undefined ? {} : { pointer: ack.pointer }),
          ...(ack.nodeId === undefined ? {} : { nodeId: ack.nodeId }),
          ...(ack.detail === undefined ? {} : { detail: ack.detail }),
        }),
      };
    }
    const appliedTab = ack.tabs.find((tab) => tab.tabId === tabId);
    const rows = await suggestionRowsByIds(store, suggestionIds);
    if (!ack.replayed)
      await input.notifications?.({
        kind: "decided",
        artifactId: tool.artifactId,
        verdict: "accept",
        suggestions: rows.map((row) => ({
          id: row.id,
          tabId: row.tabId,
          intervention: row.intervention,
          authorId: row.authorId,
        })),
        deciderId: actor.authorId,
        deciderKind: actor.authorKind,
        deciderSurface: actor.surface,
      });
    return {
      ok: true,
      value: {
        artifactId: tool.artifactId,
        tabId,
        verdict: "accept",
        replayed: ack.replayed,
        suggestions: rows.map(decisionEntryOf),
        applied: {
          requestKey: docRequestKey,
          seq: appliedTab?.seq ?? draft.seq,
          tabs: ack.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
          affectedTabIds: [tabId],
          documentDigest: ack.documentDigest,
          appliedOps: combinedOps.length,
        },
      },
    };
  };

  return { list, create, decide };
}
