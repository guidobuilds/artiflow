import {
  DOC_V2_SYNC_PROTOCOL_VERSION,
  docV2SyncRequestSchema,
  type DocV2SyncAck,
  type DocV2SyncBase,
  type DocV2SyncRequest,
  type DocV2SyncTabResult,
} from "@artiflow/contracts/document-sync";
import { docV2Digest, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { docV2BasesMatch, docV2OperationBases } from "@artiflow/domain/doc-v2-sync";
import type { DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";

import {
  persistDocV2DocumentBatch,
  type DocV2SuggestionDecisionCommit,
  type DocV2Actor,
  type DocV2PersistFailure,
  type DocV2PersistValue,
  type DocV2PersistenceStore,
  type DocV2RequestRecord,
} from "../domain/documents/doc-v2-persistence.ts";

export type DocV2SyncTransport = {
  readonly userId: string;
  readonly authorKind: DocV2Actor["authorKind"];
  readonly surface: DocV2Actor["surface"];
  readonly sessionId: string;
  readonly incarnation: string;
  readonly scopes?: readonly string[];
};

export type DocV2SyncActor = DocV2Actor & { readonly scopes?: readonly string[] };

export type DocV2SyncAppliedSnapshot = {
  readonly tabId: string;
  readonly state: DocV2State;
  readonly seq: number;
  readonly digest: string;
};

export type DocV2SyncAppliedEvent = {
  readonly artifactId: string;
  readonly requestKey: string;
  readonly replayed: boolean;
  readonly recovered: boolean;
  readonly tabs: readonly DocV2SyncAppliedSnapshot[];
};

export type DocV2SyncExternalInput = {
  readonly artifactId: string;
  readonly tabId: string;
  readonly requestKey: string;
  readonly actor: DocV2SyncActor;
  readonly bases: readonly DocV2SyncBase[];
  readonly operations: readonly DocV2DocumentOperation[];
  readonly suggestionDecision?: DocV2SuggestionDecisionCommit;
};

export type DocV2SyncAuthority = {
  applyRequest(input: { request: DocV2SyncRequest; transport: DocV2SyncTransport }): Promise<DocV2SyncAck>;
  applyExternal(input: DocV2SyncExternalInput): Promise<DocV2SyncAck>;
  subscribe(listener: (event: DocV2SyncAppliedEvent) => void): () => void;
  serialize<T>(artifactId: string, run: () => Promise<T>): Promise<T>;
};

export type DocV2SyncAuthorityInput = {
  store: DocV2PersistenceStore;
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
  request: Pick<DocV2SyncRequest, "requestKey" | "artifactId" | "tabId">,
  kind: string,
  reason: string,
  extra: Partial<Extract<DocV2SyncAck, { status: "rejected" }>> = {},
): DocV2SyncAck => ({
  type: "ack",
  protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
  requestKey: request.requestKey,
  artifactId: request.artifactId,
  tabId: request.tabId,
  status: "rejected",
  kind,
  reason,
  ...extra,
});

const conflictAck = (
  request: Pick<DocV2SyncRequest, "requestKey" | "artifactId" | "tabId">,
  reason: string,
  extra: Partial<Extract<DocV2SyncAck, { status: "conflict" }>> = {},
): DocV2SyncAck => ({
  type: "ack",
  protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
  requestKey: request.requestKey,
  artifactId: request.artifactId,
  tabId: request.tabId,
  status: "conflict",
  recoverable: true,
  reason,
  ...extra,
});

const appliedAck = (input: {
  request: Pick<DocV2SyncRequest, "requestKey" | "artifactId" | "tabId">;
  value: DocV2PersistValue;
  replayed: boolean;
  recovered: boolean;
  incarnationReplaced: boolean;
}): DocV2SyncAck => {
  const tabs: DocV2SyncTabResult[] = input.value.tabs.map((tab) => ({
    tabId: tab.tabId,
    seq: tab.seq,
    digest: tab.digest,
  }));
  return {
    type: "ack",
    protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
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
  request: Pick<DocV2SyncRequest, "requestKey" | "artifactId" | "tabId">,
  failure: DocV2PersistFailure,
): DocV2SyncAck => {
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

const actorOfRecord = (record: DocV2RequestRecord, scopes?: readonly string[]): DocV2SyncActor => ({
  authorId: record.authorId,
  authorKind: record.authorKind,
  surface: record.surface,
  sessionId: record.sessionId,
  incarnation: record.incarnation,
  ...(scopes === undefined ? {} : { scopes }),
});

export function createDocV2SyncAuthority(input: DocV2SyncAuthorityInput): DocV2SyncAuthority {
  const { store } = input;
  const now = input.now ?? ((): Date => new Date());
  const log = input.log ?? ((line: string): void => console.error(line));
  const listeners = new Set<(event: DocV2SyncAppliedEvent) => void>();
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

  const emit = (event: DocV2SyncAppliedEvent): void => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch (caught) {
        log(`[collab-v2] applied listener failed: ${reasonText(caught)}`);
      }
    }
  };

  const snapshotsOf = async (artifactId: string): Promise<DocV2SyncAppliedSnapshot[]> => {
    const context = await store.readDocV2Drafts({ artifactId });
    const snapshots: DocV2SyncAppliedSnapshot[] = [];
    for (const draft of context.drafts) {
      if (draft.formatVersion !== 2) continue;
      const validation = validateDocV2State(draft.state);
      if (!validation.ok) continue;
      snapshots.push({
        tabId: draft.tabId,
        state: validation.value,
        seq: draft.seq,
        digest: docV2Digest(validation.value),
      });
    }
    return snapshots;
  };

  const announceApplied = async (
    request: DocV2SyncRequest,
    result: { replayed: boolean; recovered: boolean },
  ): Promise<void> => {
    if (listeners.size === 0) return;
    const tabs = await snapshotsOf(request.artifactId).catch((caught) => {
      log(`[collab-v2] state reload failed for ${request.artifactId}: ${reasonText(caught)}`);
      return [] as DocV2SyncAppliedSnapshot[];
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
    request: DocV2SyncRequest,
    transport: DocV2SyncTransport,
    suggestionDecision?: DocV2SuggestionDecisionCommit,
  ): Promise<DocV2SyncAck> => {
    const access = await store
      .readDocV2Access({ artifactId: request.artifactId, authorId: transport.userId })
      .catch(() => null);
    if (access === null || !access.exists) return rejectedAck(request, "not_found", "artifact_not_found");
    if (!access.canWrite) return rejectedAck(request, "forbidden", "artifact_forbidden");

    const existing = await store.readDocV2Request(request.requestKey).catch((caught) => {
      log(`[collab-v2] request lookup failed: ${reasonText(caught)}`);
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
      const replayed = await persistDocV2DocumentBatch({
        store,
        artifactId: request.artifactId,
        requestKey: request.requestKey,
        actor: originalActor,
        operations: request.operations as readonly DocV2DocumentOperation[],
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

    const derivedActor: DocV2SyncActor = {
      authorId: transport.userId,
      authorKind: transport.authorKind,
      surface: transport.surface,
      sessionId: request.actor.sessionId,
      incarnation: request.actor.incarnation,
      ...(transport.scopes === undefined ? {} : { scopes: transport.scopes }),
    };
    const applied = await persistDocV2DocumentBatch({
      store,
      artifactId: request.artifactId,
      requestKey: request.requestKey,
      actor: derivedActor,
      operations: request.operations as readonly DocV2DocumentOperation[],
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
  ): { ok: true; request: DocV2SyncRequest } | { ok: false; ack: DocV2SyncAck } => {
    const parsed = docV2SyncRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const record = isRecord(raw) ? raw : {};
      const requestKey = typeof record.requestKey === "string" ? record.requestKey : "invalid";
      const artifactId = typeof record.artifactId === "string" ? record.artifactId : "invalid";
      const tabId = typeof record.tabId === "string" ? record.tabId : "main";
      return {
        ok: false,
        ack: {
          type: "ack",
          protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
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
    const derived = docV2OperationBases(request.operations);
    if (!derived.ok) {
      return {
        ok: false,
        ack: rejectedAck(request, "validation", derived.reason),
      };
    }
    if (!docV2BasesMatch(request.bases, derived.bases)) {
      return {
        ok: false,
        ack: rejectedAck(request, "validation", "bases_mismatch"),
      };
    }
    return { ok: true, request };
  };

  const validateActorAgainstTransport = (
    request: DocV2SyncRequest,
    transport: DocV2SyncTransport,
  ): DocV2SyncAck | null => {
    if (request.actor.authorId !== transport.userId) {
      return rejectedAck(request, "forbidden", "actor_channel_mismatch");
    }
    if (request.actor.authorKind !== transport.authorKind || request.actor.surface !== transport.surface) {
      return rejectedAck(request, "forbidden", "actor_channel_mismatch");
    }
    return null;
  };

  const requireTransportScopes = (request: DocV2SyncRequest, transport: DocV2SyncTransport): DocV2SyncAck | null => {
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

  const applyRequest = (apply: { request: DocV2SyncRequest; transport: DocV2SyncTransport }): Promise<DocV2SyncAck> => {
    const validated = validateRequestEnvelope(apply.request);
    if (!validated.ok) return Promise.resolve(validated.ack);
    const mismatch = validateActorAgainstTransport(validated.request, apply.transport);
    if (mismatch !== null) return Promise.resolve(mismatch);
    const scopeFailure = requireTransportScopes(validated.request, apply.transport);
    if (scopeFailure !== null) return Promise.resolve(scopeFailure);
    const request = validated.request;
    return serialize(request.artifactId, () =>
      applyAuthorized(request, apply.transport).catch((caught) => {
        log(`[collab-v2] request failed: ${reasonText(caught)}`);
        return rejectedAck(request, "error", "doc_v2_sync_failed");
      }),
    );
  };

  const applyExternal = (external: DocV2SyncExternalInput): Promise<DocV2SyncAck> => {
    const suggestionDecision = external.suggestionDecision;
    const scopes = external.actor.scopes;
    const requestActor: DocV2SyncRequest["actor"] = {
      authorId: external.actor.authorId,
      authorKind: external.actor.authorKind,
      surface: external.actor.surface,
      sessionId: external.actor.sessionId,
      incarnation: external.actor.incarnation,
    };
    const request: DocV2SyncRequest = {
      type: "request",
      protocolVersion: DOC_V2_SYNC_PROTOCOL_VERSION,
      requestKey: external.requestKey,
      artifactId: external.artifactId,
      tabId: external.tabId,
      actor: requestActor,
      bases: [...external.bases],
      operations: [...external.operations],
    };
    const transport: DocV2SyncTransport = {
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
          log(`[collab-v2] request failed: ${reasonText(caught)}`);
          return rejectedAck(validated.request, "error", "doc_v2_sync_failed");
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
