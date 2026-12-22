import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap, type DocTabOperation } from "@artiflow/domain/doc-operations";
import { createDocSyncAuthority } from "../apps/api/src/collab/doc-sync.ts";
import {
  createDocWriteTransport,
  wrapDocPersistenceMetadata,
} from "../apps/api/src/application/documents/doc-tool-transport.ts";
import {
  persistDocDocumentBatch,
  type DocCommitInput,
  type DocCommitOutcome,
  type DocPersistenceStore,
  type DocRequestRecord,
  type DocStoredDraft,
} from "../apps/api/src/application/documents/doc-persistence.ts";
import type { DocumentStore, TabRecord } from "../apps/api/src/application/documents/service.ts";
import {
  announceArtifactEdit,
  readActiveEditAnnouncement,
} from "../apps/api/src/application/generation/announcement.ts";
import { applyDocWithGeneration } from "../apps/api/src/application/generation/doc-delivery.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/application/generation/live.ts";
import {
  startGeneration,
  updateGeneration,
  type GenerationDocSupport,
} from "../apps/api/src/application/generation/service.ts";
import type { EditAnnouncementStore } from "../apps/api/src/application/generation/store.ts";
import { MemoryAnnouncementStore, MemoryGenerationStore, NOW, OWNER } from "./generation-fakes.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const writer = { userId: OWNER, scopes: ["artifacts:read", "artifacts:write"] };

type Access = { exists: boolean; canWrite: boolean; canRead: boolean; role: string; active: boolean };

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const stateOf = (content: unknown[]): DocState => {
  const checked = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

function createDocApplyWorld() {
  const artifacts = new Map<
    string,
    { ownerId: string; title: string; revisionCount: number; publishedSeq: number; currentRevisionId: string | null }
  >();
  const tabs = new Map<string, TabRecord[]>();
  const drafts = new Map<string, DocStoredDraft>();
  const requests = new Map<string, DocRequestRecord>();
  const logs: {
    artifactId: string;
    tabId: string;
    seq: number;
    baseSeq: number;
    authorId: string;
    authorKind: "person" | "agent";
    surface: "web" | "mcp" | "plugin" | "api";
    transactionId: string;
    sessionId: string;
    incarnation: string;
    payloadDigest: string;
    idempotencyKey: string;
    ops: unknown;
    result: string;
    createdAt: Date;
  }[] = [];
  const access = new Map<string, Access>([
    [OWNER, { exists: true, canWrite: true, canRead: true, role: "owner", active: true }],
  ]);
  const draftKey = (artifactId: string, tabId: string) => `${artifactId}\u0000${tabId}`;

  const store: DocPersistenceStore = {
    async readDocAccess({ artifactId, authorId }) {
      if (!artifacts.has(artifactId)) return { exists: false, canWrite: false, canRead: false };
      return access.get(authorId) ?? { exists: false, canWrite: false, canRead: false };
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
      for (const entry of input.logs) {
        logs.push({
          artifactId: input.artifactId,
          tabId: entry.tabId,
          seq: entry.seq,
          baseSeq: entry.baseSeq,
          authorId: input.actor.authorId,
          authorKind: input.actor.authorKind,
          surface: input.actor.surface,
          transactionId: entry.transactionId,
          sessionId: input.actor.sessionId,
          incarnation: input.actor.incarnation,
          payloadDigest: entry.payloadDigest,
          idempotencyKey: entry.idempotencyKey,
          ops: entry.payload,
          result: "applied",
          createdAt: input.now,
        });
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
    async readDocLog({ artifactId, tabId }) {
      return logs.filter((entry) => entry.artifactId === artifactId && (tabId === undefined || entry.tabId === tabId));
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
      if (draft === undefined) return null;
      return {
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
  const announcements = new MemoryAnnouncementStore();

  const createArtifact: GenerationDocSupport["createArtifact"] = async (input) => {
    if (artifacts.has(input.artifactId)) return { ok: false, kind: "conflict", reason: "artifact_already_exists" };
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
    return { ok: true, value: { revisionId: "rev-1", revisionNumber: 1, storageKey: "fake/key", sizeBytes: 1 } };
  };

  const doc: GenerationDocSupport = { createArtifact, writeTransport: transport };
  const ports = {
    store: generationStore,
    documents: documents as unknown as DocumentStore,
    artifactStore,
    artifacts: {
      create: async () => ({ ok: false as const, kind: "error", reason: "unused" }),
      discard: async () => undefined,
    },
    doc,
    announcements,
    now: () => NOW,
    newId: () => randomUUID(),
  };

  const seedDoc = (state: DocState): string => {
    const artifactId = randomUUID();
    artifacts.set(artifactId, {
      ownerId: OWNER,
      title: "Doc",
      revisionCount: 1,
      publishedSeq: 0,
      currentRevisionId: "rev-1",
    });
    tabs.set(artifactId, [
      {
        artifactId,
        tabId: "main",
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: "rev-1",
      },
    ]);
    drafts.set(draftKey(artifactId, "main"), {
      tabId: "main",
      seq: 0,
      formatVersion: 2,
      state,
      anchors: [],
      anchorMap: buildAnchorMap([]),
      protectedNodes: [],
    });
    return artifactId;
  };

  const seedTab = (artifactId: string, tabId: string, state: DocState): void => {
    const listed = tabs.get(artifactId) ?? [];
    listed.push({
      artifactId,
      tabId,
      name: tabId,
      position: listed.length,
      publishedSeq: 0,
      currentRevisionId: "rev-1",
    });
    tabs.set(artifactId, listed);
    drafts.set(draftKey(artifactId, tabId), {
      tabId,
      seq: 0,
      formatVersion: 2,
      state,
      anchors: [],
      anchorMap: buildAnchorMap([]),
      protectedNodes: [],
    });
  };

  const announce = async (artifactId: string, blockId: string, tabId?: string) => {
    const announced = await announceArtifactEdit(
      { announcements, documents: documents as never, artifactStore, now: () => NOW },
      {
        ownerId: OWNER,
        artifactId,
        kind: "doc",
        ...(tabId === undefined ? {} : { tabId }),
        target: { kind: "replace-block", blockId },
      },
    );
    assert.equal(announced.ok, true, JSON.stringify(announced));
    if (!announced.ok) throw new Error("announce failed");
    return announced.value;
  };

  const deliver = (input: {
    artifactId: string;
    baseSeq: number;
    idempotencyKey: string;
    ops: readonly unknown[];
    tabId?: string;
    generation?: { sessionId: string; nextIntent?: { label: string; reservationId?: string } | null; close?: boolean };
    transportOverride?: typeof transport;
    announcementsOverride?: EditAnnouncementStore;
  }) =>
    applyDocWithGeneration(
      {
        store: generationStore,
        documents,
        transport: input.transportOverride ?? transport,
        announcements: input.announcementsOverride ?? announcements,
        now: () => NOW,
      },
      {
        artifactId: input.artifactId,
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
        caller: writer,
      },
    );

  const live = (artifactId: string, tabId = "main") =>
    readGenerationLiveSnapshot(ports as never, {
      artifactOwnerId: OWNER,
      artifactId,
      tabId,
      includeAnnouncement: true,
    });

  const announcementOf = async (artifactId: string, tabId = "main") =>
    readActiveEditAnnouncement(announcements, { ownerId: OWNER, artifactId, tabId, now: NOW });

  const humanApply = async (artifactId: string, operations: DocTabOperation[], key: string) => {
    const draft = drafts.get(draftKey(artifactId, "main"));
    assert.ok(draft, "draft exists");
    const applied = await persistDocDocumentBatch({
      store: wrapDocPersistenceMetadata(store),
      artifactId,
      requestKey: key,
      actor: {
        authorId: OWNER,
        authorKind: "person",
        surface: "web",
        sessionId: "web-session-1",
        incarnation: "web-incarnation-1",
        scopes: ["artifacts:read", "artifacts:write"],
      },
      operations: [{ kind: "tab_batch", tabId: "main", baseSeq: draft.seq, operations }],
      now: NOW,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
  };

  const start = async (outline: { label: string }[]) => {
    const started = await startGeneration(ports as never, {
      ownerId: OWNER,
      idempotencyKey: "start-announcement-doc",
      kind: "doc",
      title: "Propuesta",
      outline,
    });
    assert.equal(started.ok, true, JSON.stringify(started));
    if (!started.ok) throw new Error("start failed");
    return started.value;
  };

  const draftSeq = (artifactId: string, tabId = "main") => drafts.get(draftKey(artifactId, tabId))?.seq ?? -1;

  return {
    announcements,
    transport,
    deliver,
    live,
    announcementOf,
    humanApply,
    seedDoc,
    seedTab,
    announce,
    start,
    draftSeq,
    ports,
    updateGeneration: (input: Parameters<typeof updateGeneration>[1]) => updateGeneration(ports as never, input),
  };
}

const BLOCK_A = nodeId(1);
const BLOCK_B = nodeId(2);
const BLOCK_C = nodeId(3);
const CHAPTER_A = nodeId(11);
const CHAPTER_B = nodeId(12);
const CHAPTER_C = nodeId(13);

const stateWith = (first: string, second: string, third: string) =>
  stateOf([paragraph(first, "Primero."), paragraph(second, "Segundo."), paragraph(third, "Tercero.")]);

const fixtureState = () => stateWith(BLOCK_A, BLOCK_B, BLOCK_C);

const chapterState = () => stateWith(CHAPTER_A, CHAPTER_B, CHAPTER_C);

test("a successful document_apply clears the announcement of the applied tab and leaves another tab alone", async () => {
  const world = createDocApplyWorld();
  const artifactId = world.seedDoc(fixtureState());
  world.seedTab(artifactId, "chapter", chapterState());

  const mainAnnouncement = await world.announce(artifactId, BLOCK_B);
  const chapterAnnouncement = await world.announce(artifactId, CHAPTER_B, "chapter");

  const mainLive = await world.live(artifactId);
  assert.equal(mainLive.ok, true, JSON.stringify(mainLive));
  if (mainLive.ok) assert.equal(mainLive.value.announcement?.announcementId, mainAnnouncement.announcementId);
  const chapterLive = await world.live(artifactId, "chapter");
  assert.equal(chapterLive.ok, true, JSON.stringify(chapterLive));
  if (chapterLive.ok) assert.equal(chapterLive.value.announcement?.announcementId, chapterAnnouncement.announcementId);

  const applied = await world.deliver({
    artifactId,
    baseSeq: 0,
    idempotencyKey: "apply-main",
    ops: [{ op: "replace_markdown", node: { nodeId: BLOCK_B }, markdown: "Cambiado por el agente.\n" }],
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  if (applied.ok) assert.equal(applied.value.replayed, false);

  assert.equal(await world.announcementOf(artifactId), null);
  assert.equal((await world.announcementOf(artifactId, "chapter"))?.announcementId, chapterAnnouncement.announcementId);
  const mainAfter = await world.live(artifactId);
  assert.equal(mainAfter.ok, false, "the cleared announcement is no longer served");
  if (!mainAfter.ok) assert.equal(mainAfter.reason, "generation_not_found");
  const chapterAfter = await world.live(artifactId, "chapter");
  assert.equal(chapterAfter.ok, true, JSON.stringify(chapterAfter));
  if (chapterAfter.ok)
    assert.equal(chapterAfter.value.announcement?.announcementId, chapterAnnouncement.announcementId);
});

test("a failed document_apply and a human edit leave the announcement in place", async () => {
  const world = createDocApplyWorld();
  const artifactId = world.seedDoc(fixtureState());
  const announced = await world.announce(artifactId, BLOCK_B);

  const failed = await world.deliver({
    artifactId,
    baseSeq: 99,
    idempotencyKey: "stale-apply",
    ops: [{ op: "replace_markdown", node: { nodeId: BLOCK_B }, markdown: "No aplica.\n" }],
  });
  assert.equal(failed.ok, false);
  assert.equal((await world.announcementOf(artifactId))?.announcementId, announced.announcementId);

  await world.humanApply(
    artifactId,
    [
      {
        op: "replace_node",
        node: { nodeId: BLOCK_B },
        replacement: {
          type: "paragraph",
          attrs: { nodeId: BLOCK_B },
          content: [{ type: "text", text: "Edición humana." }],
        },
      },
    ],
    "human-edit",
  );
  assert.equal(world.draftSeq(artifactId), 1);
  assert.equal((await world.announcementOf(artifactId))?.announcementId, announced.announcementId);

  const applied = await world.deliver({
    artifactId,
    baseSeq: 1,
    idempotencyKey: "apply-after-human",
    ops: [{ op: "replace_markdown", node: { nodeId: BLOCK_C }, markdown: "Aplicado.\n" }],
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(await world.announcementOf(artifactId), null);
});

test("a replay does not clear a later announcement and a racing announcement survives the first apply", async () => {
  const world = createDocApplyWorld();
  const artifactId = world.seedDoc(fixtureState());
  const first = await world.announce(artifactId, BLOCK_B);
  const args = {
    artifactId,
    baseSeq: 0,
    idempotencyKey: "apply-once",
    ops: [{ op: "replace_markdown" as const, node: { nodeId: BLOCK_B }, markdown: "Aplicado una vez.\n" }],
  };
  const applied = await world.deliver(args);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(await world.announcementOf(artifactId), null);
  assert.notEqual(first.announcementId, "");

  const later = await world.announce(artifactId, BLOCK_C);
  const replay = await world.deliver(args);
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (replay.ok) assert.equal(replay.value.replayed, true);
  assert.equal((await world.announcementOf(artifactId))?.announcementId, later.announcementId);

  const racing = await world.announce(artifactId, BLOCK_B);
  const raceRecord = {
    announcementId: "ann_race_during_apply",
    artifactId,
    ownerId: OWNER,
    tabId: "main",
    kind: "doc" as const,
    target: { kind: "replace-block" as const, blockId: BLOCK_C },
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 30_000),
  };
  let injected = false;
  const racingTransport = {
    ...world.transport,
    write: async (input: Parameters<typeof world.transport.write>[0]) => {
      const written = await world.transport.write(input);
      if (!injected && written.ok) {
        injected = true;
        await world.announcements.write({ record: raceRecord, now: NOW });
      }
      return written;
    },
  };
  const raceApply = await world.deliver({
    artifactId,
    baseSeq: 1,
    idempotencyKey: "apply-race",
    ops: [{ op: "replace_markdown", node: { nodeId: BLOCK_B }, markdown: "Con carrera.\n" }],
    transportOverride: racingTransport as typeof world.transport,
  });
  assert.equal(raceApply.ok, true, JSON.stringify(raceApply));
  assert.equal(injected, true);
  assert.notEqual(racing.announcementId, raceRecord.announcementId);
  assert.equal((await world.announcementOf(artifactId))?.announcementId, raceRecord.announcementId);
  const live = await world.live(artifactId);
  assert.equal(live.ok, true, JSON.stringify(live));
  if (live.ok) assert.equal(live.value.announcement?.announcementId, raceRecord.announcementId);
});

test("a progressive document_apply clears its announcement and a replay keeps a later one", async () => {
  const world = createDocApplyWorld();
  const started = await world.start([{ label: "Resumen" }, { label: "Riesgos" }]);
  const [summary, risks] = started.reservations;
  assert.ok(summary && risks);

  const announced = await world.announce(started.artifactId, summary.id);
  const liveBefore = await world.live(started.artifactId);
  assert.equal(liveBefore.ok, true, JSON.stringify(liveBefore));
  if (liveBefore.ok) assert.equal(liveBefore.value.announcement?.announcementId, announced.announcementId);

  const deliveryArgs = {
    artifactId: started.artifactId,
    baseSeq: 0,
    idempotencyKey: "deliver-summary",
    ops: [{ op: "replace_markdown" as const, node: { nodeId: summary.id }, markdown: "Resumen entregado.\n" }],
    generation: { sessionId: started.sessionId },
  };
  const delivered = await world.deliver(deliveryArgs);
  assert.equal(delivered.ok, true, JSON.stringify(delivered));
  if (delivered.ok) assert.equal(delivered.value.replayed, false);
  assert.equal(await world.announcementOf(started.artifactId), null);

  const later = await world.announce(started.artifactId, risks.id);
  const replay = await world.deliver(deliveryArgs);
  assert.equal(replay.ok, true, JSON.stringify(replay));
  if (replay.ok) assert.equal(replay.value.replayed, true);
  assert.equal((await world.announcementOf(started.artifactId))?.announcementId, later.announcementId);
  const liveAfter = await world.live(started.artifactId);
  assert.equal(liveAfter.ok, true, JSON.stringify(liveAfter));
  if (liveAfter.ok) assert.equal(liveAfter.value.announcement?.announcementId, later.announcementId);

  const closed = await world.updateGeneration({
    ownerId: OWNER,
    target: { sessionId: started.sessionId },
    idempotencyKey: "close-doc",
    callerScopes: writer.scopes,
    mutation: { kind: "complete" },
  });
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

test("expired announcement cleanup only removes the record it read and keeps a newer one", async () => {
  const announcements = new MemoryAnnouncementStore();
  const artifactId = "artifact-expired-race";
  const expiredAt = new Date(NOW.getTime() - 1);
  await announcements.write({
    record: {
      announcementId: "ann_expired",
      artifactId,
      ownerId: OWNER,
      tabId: "main",
      kind: "doc",
      target: { kind: "replace-block", blockId: BLOCK_B },
      createdAt: new Date(expiredAt.getTime() - 30_000),
      expiresAt: expiredAt,
    },
    now: NOW,
  });
  const newerRecord = {
    announcementId: "ann_newer",
    artifactId,
    ownerId: OWNER,
    tabId: "main",
    kind: "doc" as const,
    target: { kind: "replace-block" as const, blockId: BLOCK_C },
    createdAt: NOW,
    expiresAt: new Date(NOW.getTime() + 30_000),
  };
  let replaced = false;
  const racingStore: EditAnnouncementStore = {
    write: (input) => announcements.write(input),
    read: async (input) => {
      const record = await announcements.read(input);
      if (!replaced && record?.announcementId === "ann_expired") {
        replaced = true;
        await announcements.write({ record: newerRecord, now: NOW });
      }
      return record;
    },
    clear: (input) => announcements.clear(input),
  };
  const read = await readActiveEditAnnouncement(racingStore, {
    ownerId: OWNER,
    artifactId,
    tabId: "main",
    now: NOW,
  });
  assert.equal(read, null);
  assert.equal(replaced, true);
  const kept = await announcements.read({ ownerId: OWNER, artifactId, tabId: "main" });
  assert.equal(kept?.announcementId, "ann_newer");
});

test("a cleanup failure after the committed document_apply still reports success", async () => {
  const world = createDocApplyWorld();
  const artifactId = world.seedDoc(fixtureState());
  const announced = await world.announce(artifactId, BLOCK_B);
  let clearCalls = 0;
  const failingStore: EditAnnouncementStore = {
    write: (input) => world.announcements.write(input),
    read: (input) => world.announcements.read(input),
    clear: async () => {
      clearCalls += 1;
      throw new Error("announcement_clear_failed");
    },
  };
  const applied = await world.deliver({
    artifactId,
    baseSeq: 0,
    idempotencyKey: "apply-with-clear-failure",
    ops: [{ op: "replace_markdown", node: { nodeId: BLOCK_B }, markdown: "Aplicado pese a la limpieza.\n" }],
    announcementsOverride: failingStore,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  if (applied.ok) assert.equal(applied.value.replayed, false);
  assert.equal(clearCalls, 1);
  assert.equal(world.draftSeq(artifactId), 1);
  assert.equal((await world.announcementOf(artifactId))?.announcementId, announced.announcementId);
});
