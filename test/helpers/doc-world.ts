import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { buildAnchorMap } from "@artiflow/domain/doc-operations";
import { canonicalDocBytes, validateDocState, type DocState } from "@artiflow/domain/doc";
import { createDocSyncAuthority } from "../../apps/api/src/collab/doc-sync.ts";
import {
  createDocWriteTransport,
  wrapDocPersistenceMetadata,
} from "../../apps/api/src/application/documents/doc-tool-transport.ts";
import type {
  DocCommitInput,
  DocCommitOutcome,
  DocPersistenceStore,
  DocRequestRecord,
  DocStoredDraft,
} from "../../apps/api/src/application/documents/doc-persistence.ts";
import type { DocumentStore, TabRecord } from "../../apps/api/src/application/documents/service.ts";
import type { GenerationDocSupport } from "../../apps/api/src/application/generation/service.ts";
import { MemoryGenerationStore, NOW } from "../generation-fakes.ts";
import { memoryStore } from "./storage-fakes.ts";

export function createDocWorld() {
  const artifacts = new Map<
    string,
    { ownerId: string; title: string; revisionCount: number; publishedSeq: number; currentRevisionId: string | null }
  >();
  const tabs = new Map<string, TabRecord[]>();
  const drafts = new Map<string, DocStoredDraft>();
  const requests = new Map<string, DocRequestRecord>();
  const draftKey = (artifactId: string, tabId: string) => `${artifactId}\u0000${tabId}`;
  const store: DocPersistenceStore = {
    async readDocAccess({ artifactId, authorId }) {
      const artifact = artifacts.get(artifactId);
      return artifact === undefined
        ? { exists: false, canWrite: false, canRead: false }
        : { exists: true, canWrite: artifact.ownerId === authorId, canRead: artifact.ownerId === authorId };
    },
    async readDocRequest(requestKey) {
      return requests.get(requestKey) ?? null;
    },
    async readDocDrafts({ artifactId }) {
      const list = [...drafts.entries()]
        .filter(([key]) => key.startsWith(`${artifactId}\u0000`))
        .map(([, value]) => value);
      return { tabIds: list.map((draft) => draft.tabId), drafts: list };
    },
    async commitDocBatch(input: DocCommitInput): Promise<DocCommitOutcome> {
      const existing = requests.get(input.requestKey);
      if (existing !== undefined) {
        return existing.artifactId === input.artifactId && existing.requestDigest === input.requestDigest
          ? { status: "replayed", record: existing }
          : { status: "payload_mismatch", record: existing };
      }
      const currentSeqs: Record<string, number> = {};
      for (const expected of input.expectedTabs) {
        const row = drafts.get(draftKey(input.artifactId, expected.tabId));
        if (row === undefined) return { status: "not_found" };
        currentSeqs[expected.tabId] = row.seq;
        if (row.seq !== expected.seq || row.formatVersion !== 2) return { status: "concurrent_edit", currentSeqs };
      }
      for (const tab of input.affectedTabs) {
        drafts.set(draftKey(input.artifactId, tab.tabId), {
          tabId: tab.tabId,
          seq: tab.seq,
          formatVersion: 2,
          state: tab.state,
          anchors: tab.anchors,
          anchorMap: tab.anchorMap,
          protectedNodes: [...(tab.protectedNodes ?? [])],
        });
      }
      requests.set(input.requestKey, {
        requestKey: input.requestKey,
        artifactId: input.artifactId,
        requestDigest: input.requestDigest,
        authorId: input.actor.authorId,
        authorKind: input.actor.authorKind,
        surface: input.actor.surface,
        sessionId: input.actor.sessionId,
        incarnation: input.actor.incarnation,
        transactionIds: input.summary.transactionIds,
        result: input.summary,
        createdAt: input.now,
      });
      return { status: "committed" };
    },
    async readDocLog() {
      return [];
    },
  };
  const documents = {
    readArtifact: async (artifactId: string) => {
      const artifact = artifacts.get(artifactId);
      if (artifact === undefined) return null;
      return {
        artifactId,
        kind: "doc",
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: artifact.revisionCount,
        latestSnapshot: null,
      };
    },
    readTabs: async (artifactId: string) => tabs.get(artifactId) ?? [],
    readDraft: async (artifactId: string, tabId = "main") => {
      const draft = drafts.get(draftKey(artifactId, tabId));
      return draft === undefined
        ? null
        : {
            artifactId,
            tabId,
            seq: draft.seq,
            formatVersion: draft.formatVersion,
            state: draft.state,
            updatedByUserId: null,
            updatedAt: NOW,
          };
    },
  };
  const authority = createDocSyncAuthority({
    store: wrapDocPersistenceMetadata(store),
    now: () => NOW,
    log: () => undefined,
  });
  const transport = createDocWriteTransport({
    store,
    documents: documents as never,
    surface: "mcp",
    applyExternal: (external) => authority.applyExternal(external),
  });
  const artifactStore = memoryStore().store;
  const generationStore = new MemoryGenerationStore();
  const createArtifact: GenerationDocSupport["createArtifact"] = async (input) => {
    if (artifacts.has(input.artifactId)) return { ok: false, kind: "conflict", reason: "artifact_already_exists" };
    const bytes = canonicalDocBytes(input.state);
    artifacts.set(input.artifactId, {
      ownerId: input.ownerId,
      title: input.title,
      revisionCount: 1,
      publishedSeq: 0,
      currentRevisionId: "rev-1",
    });
    tabs.set(input.artifactId, [
      {
        artifactId: input.artifactId,
        tabId: input.tabId,
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: "rev-1",
      },
    ]);
    drafts.set(draftKey(input.artifactId, input.tabId), {
      tabId: input.tabId,
      seq: 0,
      formatVersion: 2,
      state: input.state,
      anchors: [],
      anchorMap: buildAnchorMap([]),
      protectedNodes: [],
    });
    return {
      ok: true,
      value: {
        revisionId: "rev-1",
        revisionNumber: 1,
        storageKey: `fake/${input.artifactId}`,
        sizeBytes: bytes.length,
      },
    };
  };
  const ports = {
    store: generationStore,
    documents: documents as unknown as DocumentStore,
    artifactStore,
    artifacts: {
      create: async () => ({ ok: false as const, kind: "error", reason: "unused" }),
      discard: async () => undefined,
    },
    doc: { createArtifact, writeTransport: transport } satisfies GenerationDocSupport,
    now: () => NOW,
    newId: () => randomUUID(),
  };
  return {
    ports,
    drafts,
    draftOf: (artifactId: string): DocState => {
      const draft = drafts.get(draftKey(artifactId, "main"));
      assert(draft);
      const parsed = validateDocState(draft.state);
      assert(parsed.ok);
      return parsed.value;
    },
  };
}
