import {
  DOC_SYNC_PROTOCOL_VERSION,
  docSyncRequestSchema,
  type DocSyncAck,
  type DocSyncBase,
  type DocSyncRequest,
  type DocSyncTabResult,
} from "@artiflow/contracts/document-sync";
import { docDigest, validateDocState, type DocState } from "@artiflow/domain/doc";
import { docBasesMatch, docOperationBases } from "@artiflow/domain/doc-sync";
import type { DocDocumentOperation } from "@artiflow/domain/doc-operations";

import {
  persistDocDocumentBatch,
  type DocSuggestionDecisionCommit,
  type DocActor,
  type DocPersistFailure,
  type DocPersistValue,
  type DocPersistenceStore,
  type DocRequestRecord,
} from "../domain/documents/doc-persistence.ts";

export type DocSyncTransport = {
  readonly userId: string;
  readonly authorKind: DocActor["authorKind"];
  readonly surface: DocActor["surface"];
  readonly sessionId: string;
  readonly incarnation: string;
  readonly scopes?: readonly string[];
};

export type DocSyncActor = DocActor & { readonly scopes?: readonly string[] };

export type DocSyncAppliedSnapshot = {
  readonly tabId: string;
  readonly state: DocState;
  readonly seq: number;
  readonly digest: string;
};

export type DocSyncAppliedEvent = {
  readonly artifactId: string;
  readonly requestKey: string;
  readonly replayed: boolean;
  readonly recovered: boolean;
  readonly tabs: readonly DocSyncAppliedSnapshot[];
};

export type DocSyncExternalInput = {
  readonly artifactId: string;
  readonly tabId: string;
  readonly requestKey: string;
  readonly actor: DocSyncActor;
  readonly bases: readonly DocSyncBase[];
  readonly operations: readonly DocDocumentOperation[];
  readonly suggestionDecision?: DocSuggestionDecisionCommit;
};

export type DocSyncAuthority = {
  applyRequest(input: { request: DocSyncRequest; transport: DocSyncTransport }): Promise<DocSyncAck>;
  applyExternal(input: DocSyncExternalInput): Promise<DocSyncAck>;
  subscribe(listener: (event: DocSyncAppliedEvent) => void): () => void;
  serialize<T>(artifactId: string, run: () => Promise<T>): Promise<T>;
};

export type DocSyncAuthorityInput = {
  store: DocPersistenceStore;
  now?: () => Date;
  log?: (line: string) => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const reasonText = (caught: unknown): string => {
  if (caught instanceof Error) return caught.name;
  return "unknown_error";
};

const rejectedAck = (
  request: Pick<DocSyncRequest, "requestKey" | "artifactId" | "tabId">,
  kind: string,
  reason: string,
  extra: Partial<Extract<DocSyncAck, { status: "rejected" }>> = {},
): DocSyncAck => ({
  type: "ack",
  protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
  requestKey: request.requestKey,
  artifactId: request.artifactId,
  tabId: request.tabId,
  status: "rejected",
  kind,
  reason,
  ...extra,
});

const conflictAck = (
  request: Pick<DocSyncRequest, "requestKey" | "artifactId" | "tabId">,
  reason: string,
  extra: Partial<Extract<DocSyncAck, { status: "conflict" }>> = {},
): DocSyncAck => ({
  type: "ack",
  protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
  requestKey: request.requestKey,
  artifactId: request.artifactId,
  tabId: request.tabId,
  status: "conflict",
  recoverable: true,
  reason,
  ...extra,
});

const appliedAck = (input: {
  request: Pick<DocSyncRequest, "requestKey" | "artifactId" | "tabId">;
  value: DocPersistValue;
  replayed: boolean;
  recovered: boolean;
  incarnationReplaced: boolean;
}): DocSyncAck => {
  const tabs: DocSyncTabResult[] = input.value.tabs.map((tab) => ({
    tabId: tab.tabId,
    seq: tab.seq,
    digest: tab.digest,
  }));
  return {
    type: "ack",
    protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
    requestKey: input.request.requestKey,
    artifactId: input.request.artifactId,
    tabId: input.request.tabId,
    status: "applied",
    replayed: input.replayed || input.value.replayed,
    recovered: input.recovered,
    incarnationReplaced: input.incarnationReplaced,
    tabs,
    documentDigest: input.value.documentDigest,
    transactionIds: input.value.transactionIds,
  };
};

const failureAck = (
  request: Pick<DocSyncRequest, "requestKey" | "artifactId" | "tabId">,
  failure: DocPersistFailure,
): DocSyncAck => {
  if (failure.kind === "concurrent_edit") {
    return conflictAck(request, "concurrent_edit", {
      ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
      ...(failure.currentSourceSeq === undefined ? {} : { currentSourceSeq: failure.currentSourceSeq }),
      ...(failure.currentTargetSeq === undefined ? {} : { currentTargetSeq: failure.currentTargetSeq }),
      ...(failure.tabId === undefined ? {} : { failedTabId: failure.tabId }),
      ...(failure.detail === undefined ? {} : { detail: failure.detail }),
    });
  }
  return rejectedAck(request, failure.kind, failure.reason, {
    ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
    ...(failure.tabId === undefined ? {} : { failedTabId: failure.tabId }),
    ...(failure.nodeId === undefined ? {} : { nodeId: failure.nodeId }),
    ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  });
};

const actorOfRecord = (record: DocRequestRecord, scopes?: readonly string[]): DocSyncActor => ({
  authorId: record.authorId,
  authorKind: record.authorKind,
  surface: record.surface,
  sessionId: record.sessionId,
  incarnation: record.incarnation,
  ...(scopes === undefined ? {} : { scopes }),
});

export function createDocSyncAuthority(input: DocSyncAuthorityInput): DocSyncAuthority {
  const { store } = input;
  const now = input.now ?? ((): Date => new Date());
  const log = input.log ?? ((line: string): void => console.error(line));
  const listeners = new Set<(event: DocSyncAppliedEvent) => void>();
  const queues = new Map<string, Promise<void>>();

  const serialize = <T>(artifactId: string, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(artifactId) ?? Promise.resolve();
    const next = previous.then(run, run);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(artifactId, tail);
    void tail.finally(() => {
      if (queues.get(artifactId) === tail) queues.delete(artifactId);
    });
    return next;
  };

  const emit = (event: DocSyncAppliedEvent): void => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch (caught) {
        log(`[collab-doc] applied listener failed: ${reasonText(caught)}`);
      }
    }
  };

  const snapshotsOf = async (artifactId: string): Promise<DocSyncAppliedSnapshot[]> => {
    const context = await store.readDocDrafts({ artifactId });
    const snapshots: DocSyncAppliedSnapshot[] = [];
    for (const draft of context.drafts) {
      if (draft.formatVersion !== 2) continue;
      const validation = validateDocState(draft.state);
      if (!validation.ok) continue;
      snapshots.push({
        tabId: draft.tabId,
        state: validation.value,
        seq: draft.seq,
        digest: docDigest(validation.value),
      });
    }
    return snapshots;
  };

  const announceApplied = async (
    request: DocSyncRequest,
    result: { replayed: boolean; recovered: boolean },
  ): Promise<void> => {
    if (listeners.size === 0) return;
    const tabs = await snapshotsOf(request.artifactId).catch((caught) => {
      log(`[collab-doc] state reload failed for ${request.artifactId}: ${reasonText(caught)}`);
      return [] as DocSyncAppliedSnapshot[];
    });
    emit({
      artifactId: request.artifactId,
      requestKey: request.requestKey,
      replayed: result.replayed,
      recovered: result.recovered,
      tabs,
    });
  };

  const applyAuthorized = async (
    request: DocSyncRequest,
    transport: DocSyncTransport,
    suggestionDecision?: DocSuggestionDecisionCommit,
  ): Promise<DocSyncAck> => {
    const access = await store
      .readDocAccess({ artifactId: request.artifactId, authorId: transport.userId })
      .catch(() => null);
    if (access === null || !access.exists) return rejectedAck(request, "not_found", "artifact_not_found");
    if (!access.canWrite) return rejectedAck(request, "forbidden", "artifact_forbidden");

    const existing = await store.readDocRequest(request.requestKey).catch((caught) => {
      log(`[collab-doc] request lookup failed: ${reasonText(caught)}`);
      return null;
    });
    if (existing !== null) {
      if (existing.artifactId !== request.artifactId) {
        return rejectedAck(request, "operation_rejected", "request_payload_mismatch", {
          detail: { requestKey: request.requestKey },
        });
      }
      if (
        existing.authorId !== transport.userId ||
        existing.authorKind !== transport.authorKind ||
        existing.surface !== transport.surface ||
        existing.sessionId !== request.actor.sessionId
      ) {
        return rejectedAck(request, "forbidden", "request_actor_mismatch");
      }
      const originalActor = actorOfRecord(existing, transport.scopes);
      const replayed = await persistDocDocumentBatch({
        store,
        artifactId: request.artifactId,
        requestKey: request.requestKey,
        actor: originalActor,
        operations: request.operations as readonly DocDocumentOperation[],
        now: now(),
      });
      if (!replayed.ok) return failureAck(request, replayed);
      await announceApplied(request, { replayed: true, recovered: true });
      return appliedAck({
        request,
        value: replayed.value,
        replayed: true,
        recovered: true,
        incarnationReplaced:
          transport.incarnation !== existing.incarnation || request.actor.incarnation !== existing.incarnation,
      });
    }

    if (request.actor.sessionId !== transport.sessionId) {
      return conflictAck(request, "session_replaced", {
        detail: { expectedSessionId: request.actor.sessionId, transportSessionId: transport.sessionId },
      });
    }
    if (request.actor.incarnation !== transport.incarnation) {
      return conflictAck(request, "incarnation_replaced", {
        detail: {
          requestIncarnation: request.actor.incarnation,
          transportIncarnation: transport.incarnation,
        },
      });
    }

    const derivedActor: DocSyncActor = {
      authorId: transport.userId,
      authorKind: transport.authorKind,
      surface: transport.surface,
      sessionId: request.actor.sessionId,
      incarnation: request.actor.incarnation,
      ...(transport.scopes === undefined ? {} : { scopes: transport.scopes }),
    };
    const applied = await persistDocDocumentBatch({
      store,
      artifactId: request.artifactId,
      requestKey: request.requestKey,
      actor: derivedActor,
      operations: request.operations as readonly DocDocumentOperation[],
      now: now(),
      ...(suggestionDecision === undefined ? {} : { suggestionDecision }),
    });
    if (!applied.ok) return failureAck(request, applied);
    await announceApplied(request, { replayed: applied.value.replayed, recovered: false });
    return appliedAck({
      request,
      value: applied.value,
      replayed: applied.value.replayed,
      recovered: false,
      incarnationReplaced: false,
    });
  };

  const validateRequestEnvelope = (
    raw: unknown,
  ): { ok: true; request: DocSyncRequest } | { ok: false; ack: DocSyncAck } => {
    const parsed = docSyncRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const record = isRecord(raw) ? raw : {};
      const requestKey = typeof record.requestKey === "string" ? record.requestKey : "invalid";
      const artifactId = typeof record.artifactId === "string" ? record.artifactId : "invalid";
      const tabId = typeof record.tabId === "string" ? record.tabId : "main";
      return {
        ok: false,
        ack: {
          type: "ack",
          protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
          requestKey,
          artifactId,
          tabId,
          status: "rejected",
          kind: "validation",
          reason: "invalid_sync_request",
        },
      };
    }
    const request = parsed.data;
    const derived = docOperationBases(request.operations);
    if (!derived.ok) {
      return {
        ok: false,
        ack: rejectedAck(request, "validation", derived.reason),
      };
    }
    if (!docBasesMatch(request.bases, derived.bases)) {
      return {
        ok: false,
        ack: rejectedAck(request, "validation", "bases_mismatch"),
      };
    }
    return { ok: true, request };
  };

  const validateActorAgainstTransport = (
    request: DocSyncRequest,
    transport: DocSyncTransport,
  ): DocSyncAck | null => {
    if (request.actor.authorId !== transport.userId) {
      return rejectedAck(request, "forbidden", "actor_channel_mismatch");
    }
    if (request.actor.authorKind !== transport.authorKind || request.actor.surface !== transport.surface) {
      return rejectedAck(request, "forbidden", "actor_channel_mismatch");
    }
    return null;
  };

  const requireTransportScopes = (request: DocSyncRequest, transport: DocSyncTransport): DocSyncAck | null => {
    if (transport.surface === "web") return null;
    if (!Array.isArray(transport.scopes) || transport.scopes.length === 0) {
      return rejectedAck(request, "forbidden", "transport_scopes_required", {
        detail: { surface: transport.surface },
      });
    }
    if (transport.scopes.some((scope) => typeof scope !== "string" || scope.length === 0)) {
      return rejectedAck(request, "validation", "transport_scopes_invalid", {
        detail: { surface: transport.surface },
      });
    }
    return null;
  };

  const applyRequest = (apply: { request: DocSyncRequest; transport: DocSyncTransport }): Promise<DocSyncAck> => {
    const validated = validateRequestEnvelope(apply.request);
    if (!validated.ok) return Promise.resolve(validated.ack);
    const mismatch = validateActorAgainstTransport(validated.request, apply.transport);
    if (mismatch !== null) return Promise.resolve(mismatch);
    const scopeFailure = requireTransportScopes(validated.request, apply.transport);
    if (scopeFailure !== null) return Promise.resolve(scopeFailure);
    const request = validated.request;
    return serialize(request.artifactId, () =>
      applyAuthorized(request, apply.transport).catch((caught) => {
        log(`[collab-doc] request failed: ${reasonText(caught)}`);
        return rejectedAck(request, "error", "doc_sync_failed");
      }),
    );
  };

  const applyExternal = (external: DocSyncExternalInput): Promise<DocSyncAck> => {
    const suggestionDecision = external.suggestionDecision;
    const scopes = external.actor.scopes;
    const requestActor: DocSyncRequest["actor"] = {
      authorId: external.actor.authorId,
      authorKind: external.actor.authorKind,
      surface: external.actor.surface,
      sessionId: external.actor.sessionId,
      incarnation: external.actor.incarnation,
    };
    const request: DocSyncRequest = {
      type: "request",
      protocolVersion: DOC_SYNC_PROTOCOL_VERSION,
      requestKey: external.requestKey,
      artifactId: external.artifactId,
      tabId: external.tabId,
      actor: requestActor,
      bases: [...external.bases],
      operations: [...external.operations],
    };
    const transport: DocSyncTransport = {
      userId: external.actor.authorId,
      authorKind: external.actor.authorKind,
      surface: external.actor.surface,
      sessionId: external.actor.sessionId,
      incarnation: external.actor.incarnation,
      ...(scopes === undefined ? {} : { scopes }),
    };
    if (suggestionDecision !== undefined) {
      const validated = validateRequestEnvelope(request);
      if (!validated.ok) return Promise.resolve(validated.ack);
      const mismatch = validateActorAgainstTransport(validated.request, transport);
      if (mismatch !== null) return Promise.resolve(mismatch);
      const scopeFailure = requireTransportScopes(validated.request, transport);
      if (scopeFailure !== null) return Promise.resolve(scopeFailure);
      return serialize(validated.request.artifactId, () =>
        applyAuthorized(validated.request, transport, suggestionDecision).catch((caught) => {
          log(`[collab-doc] request failed: ${reasonText(caught)}`);
          return rejectedAck(validated.request, "error", "doc_sync_failed");
        }),
      );
    }
    return applyRequest({ request, transport });
  };

  return {
    applyRequest,
    applyExternal,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    serialize,
  };
}
