import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

import type { DocSyncAck } from "@artiflow/contracts/document-sync";
import { validateDocState } from "@artiflow/domain/doc";
import { docOperationBases } from "@artiflow/domain/doc-sync";
import {
  authorizeDocAccess,
  normalizeDocRole,
  type DocPermissionFailure,
} from "@artiflow/domain/doc-permissions";
import type {
  DocWriteReplayInput,
  DocWriteTransport,
  DocWriteTransportInput,
  DocWriteTransportValue,
} from "@artiflow/mcp-server/doc-tools";
import type { McpDocDraft, McpDocReadCall, McpResult } from "@artiflow/mcp-server/ports";

import {
  deriveApiDocActor,
  deriveDocActorFromPayload,
  deriveMcpDocActor,
  derivePluginDocActor,
  type DocIdentityResult,
} from "../../identity/doc-actor.ts";
import type { DocSyncExternalInput } from "../../collab/doc-sync.ts";
import {
  readDocDocumentAuthorized,
  type DocAccess,
  type DocActor,
  type DocPersistFailure,
  type DocPersistenceStore,
  type DocStoredDraft,
} from "./doc-persistence.ts";
import type { DocumentStore } from "./service.ts";

export type DocToolSurface = "mcp" | "plugin" | "api";

export type DocToolMetadata = { toolInputDigest?: string; appliedOps?: number };

const docToolMetadata = new AsyncLocalStorage<DocToolMetadata>();

export function wrapDocPersistenceMetadata(store: DocPersistenceStore): DocPersistenceStore {
  return {
    ...store,
    commitDocBatch: (input) => {
      const metadata = docToolMetadata.getStore();
      if (metadata === undefined) return store.commitDocBatch(input);
      return store.commitDocBatch({
        ...input,
        summary: {
          ...input.summary,
          ...(metadata.toolInputDigest === undefined ? {} : { toolInputDigest: metadata.toolInputDigest }),
          ...(metadata.appliedOps === undefined ? {} : { appliedOps: metadata.appliedOps }),
        },
      });
    },
  };
}

type TabVersionSource = Pick<DocumentStore, "readTabs">;

const sha256Prefix = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);

const deterministicSessionId = (surface: DocToolSurface, userId: string): string =>
  `doc2-${surface}-${sha256Prefix(userId)}`;

const deterministicIncarnation = (surface: DocToolSurface, userId: string, context: string): string =>
  `doc2-${surface}-${sha256Prefix(`${userId}:${context}`)}`;

const identityFailureToMcp = (failure: Extract<DocIdentityResult, { ok: false }>): McpResult<never> => ({
  ok: false,
  kind: failure.kind === "validation" ? "validation" : "forbidden",
  reason: failure.reason,
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
});

const deriveActorForCaller = (
  surface: DocToolSurface,
  caller: { userId: string; scopes: readonly string[] },
  context: string,
): DocIdentityResult => {
  const sessionId = deterministicSessionId(surface, caller.userId);
  const incarnation = deterministicIncarnation(surface, caller.userId, context);
  if (surface === "mcp")
    return deriveMcpDocActor({
      claims: { userId: caller.userId, scopes: [...caller.scopes] },
      sessionId,
      incarnation,
    });
  if (surface === "plugin")
    return derivePluginDocActor({
      userId: caller.userId,
      scopes: caller.scopes,
      sessionId,
      incarnation,
    });
  return deriveApiDocActor({
    userId: caller.userId,
    scopes: caller.scopes,
    sessionId,
    incarnation,
  });
};

const persistFailureToMcp = <T>(failure: DocPersistFailure): McpResult<T> => ({
  ok: false,
  kind: failure.kind,
  reason: failure.reason,
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
  ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
  ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  ...(failure.currentSourceSeq === undefined ? {} : { currentSourceSeq: failure.currentSourceSeq }),
  ...(failure.currentTargetSeq === undefined ? {} : { currentTargetSeq: failure.currentTargetSeq }),
  ...(failure.formatVersion === undefined ? {} : { formatVersion: failure.formatVersion }),
  ...(failure.expectedFormatVersion === undefined ? {} : { expectedFormatVersion: failure.expectedFormatVersion }),
  ...(failure.actualFormatVersion === undefined ? {} : { actualFormatVersion: failure.actualFormatVersion }),
  ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  ...(failure.validation === undefined ? {} : { validation: failure.validation }),
});

const permissionFailureToMcp = (failure: DocPermissionFailure): McpResult<never> => ({
  ok: false,
  kind: failure.kind,
  reason: failure.reason,
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
  ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
  ...(failure.detail === undefined ? {} : { detail: failure.detail }),
});

const versionOfTab = async (
  documents: TabVersionSource | undefined,
  artifactId: string,
  tabId: string,
): Promise<{ publishedSeq: number; revisionId: string | null }> => {
  const tabs = (await documents?.readTabs?.(artifactId)) ?? [];
  const tab = tabs.find((candidate) => candidate.tabId === tabId);
  return { publishedSeq: tab?.publishedSeq ?? 0, revisionId: tab?.currentRevisionId ?? null };
};

const draftResultOf = async (input: {
  artifactId: string;
  requestedTabId: string | undefined;
  drafts: readonly DocStoredDraft[];
  documents: TabVersionSource | undefined;
}): Promise<McpResult<McpDocDraft>> => {
  const tabId = input.requestedTabId ?? "main";
  const draft = input.drafts.find((candidate) => candidate.tabId === tabId);
  if (draft === undefined) return { ok: false, kind: "not_found", reason: "draft_not_found", tabId };
  if (draft.formatVersion === 1)
    return {
      ok: false,
      kind: "validation",
      reason: "version_mismatch",
      tabId,
      expectedFormatVersion: 2,
      actualFormatVersion: 1,
    };
  if (draft.formatVersion !== 2)
    return {
      ok: false,
      kind: "validation",
      reason: "unsupported_document_version",
      tabId,
      formatVersion: draft.formatVersion,
    };
  const validated = validateDocState(draft.state, { tabId });
  if (!validated.ok)
    return {
      ok: false,
      kind: "validation",
      reason: validated.error.reason,
      tabId,
      pointer: validated.error.pointer,
      ...(validated.error.nodeId === undefined ? {} : { nodeId: validated.error.nodeId }),
      ...(validated.error.detail === undefined ? {} : { detail: validated.error.detail }),
      validation: validated.error,
      ...(validated.error.detail?.formatVersion === undefined
        ? {}
        : { formatVersion: validated.error.detail.formatVersion }),
    };
  const version = await versionOfTab(input.documents, input.artifactId, tabId);
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId,
      seq: draft.seq,
      publishedSeq: version.publishedSeq,
      revisionId: version.revisionId,
      state: validated.value,
      protectedNodes: draft.protectedNodes ?? [],
    },
  };
};

const readDraftNow = async (input: {
  store: DocPersistenceStore;
  documents: TabVersionSource | undefined;
  artifactId: string;
  tabId: string | undefined;
  actor: DocActor;
}): Promise<McpResult<McpDocDraft>> => {
  const authorized = await readDocDocumentAuthorized({
    store: input.store,
    artifactId: input.artifactId,
    actor: input.actor,
    scopes: input.actor.scopes,
  });
  if (!authorized.ok) return persistFailureToMcp(authorized);
  return draftResultOf({
    artifactId: input.artifactId,
    requestedTabId: input.tabId,
    drafts: authorized.value.drafts,
    documents: input.documents,
  });
};

const unsupportedKindOf = (access: DocAccess | null): McpResult<never> | null =>
  access !== null && access.kind !== undefined && access.kind !== "doc"
    ? { ok: false, kind: "wrong_kind", reason: "artifact_kind_not_supported" }
    : null;

const draftForWriteNow = async (input: {
  store: DocPersistenceStore;
  documents: TabVersionSource | undefined;
  artifactId: string;
  tabId: string | undefined;
  actor: DocActor;
}): Promise<McpResult<McpDocDraft>> => {
  const access: DocAccess | null = await input.store.readDocAccess({
    artifactId: input.artifactId,
    authorId: input.actor.authorId,
  });
  if (access === null || !access.exists) return { ok: false, kind: "not_found", reason: "artifact_not_found" };
  const unsupported = unsupportedKindOf(access);
  if (unsupported !== null) return unsupported;
  if (access.active === false || !access.canWrite)
    return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  const role = access.role ?? (access.canWrite ? "owner" : "none");
  const normalized = normalizeDocRole(role);
  if (normalized === null) return { ok: false, kind: "validation", reason: "unknown_role" };
  const decision = authorizeDocAccess({
    actor: input.actor,
    role,
    mode: "write",
    ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
  });
  if (!decision.ok) return permissionFailureToMcp(decision);
  const context = await input.store.readDocDrafts({ artifactId: input.artifactId });
  return draftResultOf({
    artifactId: input.artifactId,
    requestedTabId: input.tabId,
    drafts: context.drafts,
    documents: input.documents,
  });
};

export function createDocReadPort(input: {
  store: DocPersistenceStore;
  documents?: TabVersionSource;
  surface: DocToolSurface;
}): (call: McpDocReadCall) => Promise<McpResult<McpDocDraft>> {
  return async (call) => {
    const actor = deriveActorForCaller(input.surface, call.caller, "read");
    if (!actor.ok) return identityFailureToMcp(actor);
    return readDraftNow({
      store: input.store,
      documents: input.documents,
      artifactId: call.artifactId,
      tabId: call.tabId,
      actor: actor.actor,
    });
  };
}

const authorizeWriteActor = async (input: {
  store: DocPersistenceStore;
  artifactId: string;
  actor: DocActor;
}): Promise<McpResult<never> | null> => {
  const access = await input.store.readDocAccess({
    artifactId: input.artifactId,
    authorId: input.actor.authorId,
  });
  if (access === null || !access.exists) return { ok: false, kind: "not_found", reason: "artifact_not_found" };
  const unsupported = unsupportedKindOf(access);
  if (unsupported !== null) return unsupported;
  if (access.active === false || !access.canWrite)
    return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  const role = access.role ?? (access.canWrite ? "owner" : "none");
  if (normalizeDocRole(role) === null) return { ok: false, kind: "validation", reason: "unknown_role" };
  const decision = authorizeDocAccess({
    actor: input.actor,
    role,
    mode: "write",
    ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
  });
  if (!decision.ok) return permissionFailureToMcp(decision);
  return null;
};

export function createDocWriteTransport(input: {
  store: DocPersistenceStore;
  documents?: TabVersionSource;
  surface: DocToolSurface;
  applyExternal: (external: DocSyncExternalInput) => Promise<DocSyncAck>;
}): DocWriteTransport {
  const readForWrite = async (call: McpDocReadCall): Promise<McpResult<McpDocDraft>> => {
    const actor = deriveActorForCaller(input.surface, call.caller, "write");
    if (!actor.ok) return identityFailureToMcp(actor);
    return draftForWriteNow({
      store: input.store,
      documents: input.documents,
      artifactId: call.artifactId,
      tabId: call.tabId,
      actor: actor.actor,
    });
  };
  const ackValue = (
    ack: Extract<DocSyncAck, { status: "applied" }>,
    call: DocWriteTransportInput,
  ): DocWriteTransportValue => ({
    artifactId: call.artifactId,
    requestKey: call.requestKey,
    replayed: ack.replayed,
    tabs: ack.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
    affectedTabIds: [call.tabId],
    documentDigest: ack.documentDigest,
    appliedOps: call.appliedOps,
  });
  const ackFailure = (
    ack: Exclude<DocSyncAck, { status: "applied" }>,
    call: DocWriteTransportInput,
  ): McpResult<DocWriteTransportValue> => {
    if (ack.status === "conflict") {
      if (ack.reason === "concurrent_edit")
        return {
          ok: false,
          kind: "concurrent_edit",
          reason: "concurrent_edit",
          tabId: ack.failedTabId ?? call.tabId,
          ...(ack.currentSeq === undefined ? {} : { currentSeq: ack.currentSeq }),
          ...(ack.currentSourceSeq === undefined ? {} : { currentSourceSeq: ack.currentSourceSeq }),
          ...(ack.currentTargetSeq === undefined ? {} : { currentTargetSeq: ack.currentTargetSeq }),
          ...(ack.detail === undefined ? {} : { detail: ack.detail }),
        };
      return {
        ok: false,
        kind: "operation_rejected",
        reason: ack.reason,
        tabId: ack.failedTabId ?? call.tabId,
        ...(ack.detail === undefined ? {} : { detail: ack.detail }),
      };
    }
    return {
      ok: false,
      kind: ack.kind,
      reason: ack.reason,
      tabId: ack.failedTabId ?? call.tabId,
      ...(ack.opIndex === undefined ? {} : { opIndex: ack.opIndex }),
      ...(ack.nodeId === undefined ? {} : { nodeId: ack.nodeId }),
      ...(ack.pointer === undefined ? {} : { pointer: ack.pointer }),
      ...(ack.detail === undefined ? {} : { detail: ack.detail }),
    };
  };
  const replay = async (call: DocWriteReplayInput): Promise<McpResult<DocWriteTransportValue | null>> => {
    const actor = deriveActorForCaller(input.surface, call.caller, call.requestKey);
    if (!actor.ok) return identityFailureToMcp(actor);
    const denied = await authorizeWriteActor({
      store: input.store,
      artifactId: call.artifactId,
      actor: actor.actor,
    });
    if (denied !== null) return denied;
    const record = await input.store.readDocRequest(call.requestKey);
    if (record === null) return { ok: true, value: null };
    if (record.artifactId !== call.artifactId)
      return {
        ok: false,
        kind: "operation_rejected",
        reason: "request_payload_mismatch",
        detail: { requestKey: call.requestKey },
      };
    if (
      record.authorId !== actor.actor.authorId ||
      record.authorKind !== actor.actor.authorKind ||
      record.surface !== actor.actor.surface ||
      record.sessionId !== actor.actor.sessionId
    )
      return { ok: false, kind: "forbidden", reason: "request_actor_mismatch" };
    if (record.result.toolInputDigest !== undefined && record.result.toolInputDigest !== call.toolInputDigest)
      return {
        ok: false,
        kind: "operation_rejected",
        reason: "request_payload_mismatch",
        detail: { requestKey: call.requestKey },
      };
    if (record.result.toolInputDigest === undefined) return { ok: true, value: null };
    const logs = (await input.store.readDocLog?.({ artifactId: call.artifactId })) ?? [];
    const resultLog = record.result.logs.find((entry) => entry.tabId === call.tabId) ?? record.result.logs[0];
    const logEntry =
      resultLog === undefined
        ? undefined
        : logs.find(
            (entry) =>
              entry.tabId === resultLog.tabId &&
              entry.idempotencyKey === resultLog.idempotencyKey &&
              record.transactionIds.includes(entry.transactionId),
          );
    if (logEntry === undefined || typeof logEntry.ops !== "object" || logEntry.ops === null)
      return { ok: true, value: null };
    const payload = logEntry.ops as { opFormat?: unknown; schemaVersion?: unknown; ops?: unknown };
    if (payload.opFormat !== "doc" || payload.schemaVersion !== 1 || !Array.isArray(payload.ops))
      return { ok: true, value: null };
    const operations = [
      {
        kind: "tab_batch" as const,
        tabId: logEntry.tabId,
        baseSeq: logEntry.baseSeq,
        operations: payload.ops as never[],
      },
    ];
    const bases = docOperationBases(operations);
    if (!bases.ok) return { ok: false, kind: "validation", reason: bases.reason };
    const replayActor = {
      authorId: record.authorId,
      authorKind: record.authorKind,
      surface: record.surface,
      sessionId: record.sessionId,
      incarnation: record.incarnation,
      ...(actor.actor.scopes === undefined ? {} : { scopes: actor.actor.scopes }),
    };
    const ack = await docToolMetadata.run(
      {
        toolInputDigest: call.toolInputDigest,
        ...(record.result.appliedOps === undefined ? {} : { appliedOps: record.result.appliedOps }),
      },
      () =>
        input.applyExternal({
          artifactId: call.artifactId,
          tabId: call.tabId,
          requestKey: call.requestKey,
          actor: replayActor,
          bases: bases.bases,
          operations,
        }),
    );
    if (ack.status !== "applied")
      return ackFailure(ack, {
        artifactId: call.artifactId,
        tabId: call.tabId,
        baseSeq: call.baseSeq,
        requestKey: call.requestKey,
        toolInputDigest: call.toolInputDigest,
        appliedOps: record.result.appliedOps ?? 0,
        operations: [],
        caller: call.caller,
      });
    return {
      ok: true,
      value: {
        artifactId: call.artifactId,
        requestKey: call.requestKey,
        replayed: true,
        tabs: ack.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
        affectedTabIds: [call.tabId],
        documentDigest: ack.documentDigest,
        ...(record.result.appliedOps === undefined ? {} : { appliedOps: record.result.appliedOps }),
      },
    };
  };
  const write = async (call: DocWriteTransportInput): Promise<McpResult<DocWriteTransportValue>> => {
    const derived = deriveDocActorFromPayload({
      authenticated: {
        userId: call.caller.userId,
        channel: input.surface,
        scopes: call.caller.scopes,
        sessionId: deterministicSessionId(input.surface, call.caller.userId),
        incarnation: deterministicIncarnation(input.surface, call.caller.userId, call.requestKey),
      },
      payload: {
        artifactId: call.artifactId,
        tabId: call.tabId,
        baseSeq: call.baseSeq,
        requestKey: call.requestKey,
        operations: call.operations,
      },
    });
    if (!derived.ok) return identityFailureToMcp(derived);
    const bases = docOperationBases(call.operations);
    if (!bases.ok) return { ok: false, kind: "validation", reason: bases.reason };
    const ack = await docToolMetadata.run(
      { toolInputDigest: call.toolInputDigest, appliedOps: call.appliedOps },
      () =>
        input.applyExternal({
          artifactId: call.artifactId,
          tabId: call.tabId,
          requestKey: call.requestKey,
          actor: derived.actor,
          bases: bases.bases,
          operations: call.operations,
        }),
    );
    if (ack.status !== "applied") return ackFailure(ack, call);
    return { ok: true, value: ackValue(ack, call) };
  };
  return {
    surface: input.surface,
    readForWrite,
    replay,
    write,
  };
}
