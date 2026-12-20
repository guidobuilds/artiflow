import { createHash } from "node:crypto";

import { validateDocV2State } from "@artiflow/domain/doc-v2";
import {
  authorizeDocV2Access,
  normalizeDocV2Role,
  type DocV2PermissionFailure,
} from "@artiflow/domain/doc-v2-permissions";
import type {
  DocV2WriteReplayInput,
  DocV2WriteTransport,
  DocV2WriteTransportInput,
  DocV2WriteTransportValue,
} from "@artiflow/mcp-server/doc-v2-tools";
import type { McpDocV2Draft, McpDocV2ReadCall, McpResult } from "@artiflow/mcp-server/ports";

import {
  deriveApiDocV2Actor,
  deriveDocV2ActorFromPayload,
  deriveMcpDocV2Actor,
  derivePluginDocV2Actor,
  type DocV2IdentityResult,
} from "../../identity/doc-v2-actor.ts";
import {
  persistDocV2DocumentBatch,
  readDocV2DocumentAuthorized,
  readDocV2RequestAuthorized,
  type DocV2Access,
  type DocV2Actor,
  type DocV2PersistFailure,
  type DocV2PersistenceStore,
  type DocV2StoredDraft,
} from "./doc-v2-persistence.ts";
import type { DocumentStore } from "./service.ts";

export type DocV2ToolSurface = "mcp" | "plugin" | "api";

export type DocV2RoomSerializer = <T>(room: { artifactId: string; tabId: string }, run: () => Promise<T>) => Promise<T>;

type TabVersionSource = Pick<DocumentStore, "readTabs">;

const sha256Prefix = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 24);

const deterministicSessionId = (surface: DocV2ToolSurface, userId: string): string =>
  `doc2-${surface}-${sha256Prefix(userId)}`;

const deterministicIncarnation = (surface: DocV2ToolSurface, userId: string, context: string): string =>
  `doc2-${surface}-${sha256Prefix(`${userId}:${context}`)}`;

const identityFailureToMcp = (failure: Extract<DocV2IdentityResult, { ok: false }>): McpResult<never> => ({
  ok: false,
  kind: failure.kind === "validation" ? "validation" : "forbidden",
  reason: failure.reason,
  ...(failure.pointer === undefined ? {} : { pointer: failure.pointer }),
});

const deriveActorForCaller = (
  surface: DocV2ToolSurface,
  caller: { userId: string; scopes: readonly string[] },
  context: string,
): DocV2IdentityResult => {
  const sessionId = deterministicSessionId(surface, caller.userId);
  const incarnation = deterministicIncarnation(surface, caller.userId, context);
  if (surface === "mcp")
    return deriveMcpDocV2Actor({
      claims: { userId: caller.userId, scopes: [...caller.scopes] },
      sessionId,
      incarnation,
    });
  if (surface === "plugin")
    return derivePluginDocV2Actor({
      userId: caller.userId,
      scopes: caller.scopes,
      sessionId,
      incarnation,
    });
  return deriveApiDocV2Actor({
    userId: caller.userId,
    scopes: caller.scopes,
    sessionId,
    incarnation,
  });
};

const persistFailureToMcp = <T>(failure: DocV2PersistFailure): McpResult<T> => ({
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

const permissionFailureToMcp = (failure: DocV2PermissionFailure): McpResult<never> => ({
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
  drafts: readonly DocV2StoredDraft[];
  documents: TabVersionSource | undefined;
}): Promise<McpResult<McpDocV2Draft>> => {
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
  const validated = validateDocV2State(draft.state, { tabId });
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
  store: DocV2PersistenceStore;
  documents: TabVersionSource | undefined;
  artifactId: string;
  tabId: string | undefined;
  actor: DocV2Actor;
}): Promise<McpResult<McpDocV2Draft>> => {
  const authorized = await readDocV2DocumentAuthorized({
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

const draftForWriteNow = async (input: {
  store: DocV2PersistenceStore;
  documents: TabVersionSource | undefined;
  artifactId: string;
  tabId: string | undefined;
  actor: DocV2Actor;
}): Promise<McpResult<McpDocV2Draft>> => {
  const access: DocV2Access | null = await input.store.readDocV2Access({
    artifactId: input.artifactId,
    authorId: input.actor.authorId,
  });
  if (access === null || !access.exists) return { ok: false, kind: "not_found", reason: "artifact_not_found" };
  if (access.active === false || !access.canWrite)
    return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
  const role = access.role ?? (access.canWrite ? "owner" : "none");
  const normalized = normalizeDocV2Role(role);
  if (normalized === null) return { ok: false, kind: "validation", reason: "unknown_role" };
  const decision = authorizeDocV2Access({
    actor: input.actor,
    role,
    mode: "write",
    ...(input.actor.scopes === undefined ? {} : { scopes: input.actor.scopes }),
  });
  if (!decision.ok) return permissionFailureToMcp(decision);
  const context = await input.store.readDocV2Drafts({ artifactId: input.artifactId });
  return draftResultOf({
    artifactId: input.artifactId,
    requestedTabId: input.tabId,
    drafts: context.drafts,
    documents: input.documents,
  });
};

export function createDocV2ReadPort(input: {
  store: DocV2PersistenceStore;
  documents?: TabVersionSource;
  surface: DocV2ToolSurface;
}): (call: McpDocV2ReadCall) => Promise<McpResult<McpDocV2Draft>> {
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

export function createDocV2WriteTransport(input: {
  store: DocV2PersistenceStore;
  documents?: TabVersionSource;
  surface: DocV2ToolSurface;
  serialize: DocV2RoomSerializer;
}): DocV2WriteTransport {
  const readForWrite = async (call: McpDocV2ReadCall): Promise<McpResult<McpDocV2Draft>> => {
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
  const replay = async (call: DocV2WriteReplayInput): Promise<McpResult<DocV2WriteTransportValue | null>> => {
    const actor = deriveActorForCaller(input.surface, call.caller, call.requestKey);
    if (!actor.ok) return identityFailureToMcp(actor);
    const access = await input.store.readDocV2Access({
      artifactId: call.artifactId,
      authorId: actor.actor.authorId,
    });
    if (access === null || !access.exists) return { ok: false, kind: "not_found", reason: "artifact_not_found" };
    if (access.active === false || !access.canWrite)
      return { ok: false, kind: "forbidden", reason: "artifact_forbidden" };
    const role = access.role ?? (access.canWrite ? "owner" : "none");
    if (normalizeDocV2Role(role) === null) return { ok: false, kind: "validation", reason: "unknown_role" };
    const decision = authorizeDocV2Access({
      actor: actor.actor,
      role,
      mode: "write",
      ...(actor.actor.scopes === undefined ? {} : { scopes: actor.actor.scopes }),
    });
    if (!decision.ok) return permissionFailureToMcp(decision);
    const existing = await readDocV2RequestAuthorized({
      store: input.store,
      requestKey: call.requestKey,
      actor: actor.actor,
      scopes: actor.actor.scopes,
      mode: "write",
    });
    if (!existing.ok) {
      if (existing.kind === "not_found" && existing.reason === "request_not_found") return { ok: true, value: null };
      return persistFailureToMcp(existing);
    }
    const record = existing.value.record;
    if (record.artifactId !== call.artifactId || record.result.toolInputDigest !== call.inputDigest)
      return {
        ok: false,
        kind: "operation_rejected",
        reason: "request_payload_mismatch",
        detail: { requestKey: call.requestKey },
      };
    return {
      ok: true,
      value: {
        artifactId: call.artifactId,
        requestKey: call.requestKey,
        replayed: true,
        tabs: record.result.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
        affectedTabIds: [...record.result.affectedTabIds],
        documentDigest: record.result.documentDigest,
        ...(record.result.appliedOps === undefined ? {} : { appliedOps: record.result.appliedOps }),
      },
    };
  };
  const write = async (call: DocV2WriteTransportInput): Promise<McpResult<DocV2WriteTransportValue>> => {
    const derived = deriveDocV2ActorFromPayload({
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
    const persisted = await persistDocV2DocumentBatch({
      store: input.store,
      artifactId: call.artifactId,
      requestKey: call.requestKey,
      actor: derived.actor,
      operations: call.operations,
      toolInputDigest: call.inputDigest,
      appliedOps: call.appliedOps,
    });
    if (!persisted.ok) return persistFailureToMcp(persisted);
    return {
      ok: true,
      value: {
        artifactId: call.artifactId,
        requestKey: call.requestKey,
        replayed: persisted.value.replayed,
        tabs: persisted.value.tabs.map((tab) => ({ tabId: tab.tabId, seq: tab.seq, digest: tab.digest })),
        affectedTabIds: [...persisted.value.affectedTabIds],
        documentDigest: persisted.value.documentDigest,
        ...(persisted.value.appliedOps === undefined ? {} : { appliedOps: persisted.value.appliedOps }),
      },
    };
  };
  return {
    surface: input.surface,
    serialize: input.serialize,
    readForWrite,
    replay,
    write,
  };
}
