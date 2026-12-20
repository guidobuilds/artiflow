import { createHash, randomUUID } from "node:crypto";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";

import {
  MAIN_TAB_ID,
  textAt,
  type ArtifactDocumentState,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type InsertBlocksInput,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import type { ScenePorts } from "../apps/api/src/domain/scene/use-case.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";

export const NOW = new Date("2026-11-21T12:00:00.000Z");
export const DASHBOARD_ORIGIN = "http://127.0.0.1:5173";
export const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
export const HUMAN_ID = "2b3c4d5e-6f7a-8b9c-0d1e-2f3a4b5c6d7e";
export const AGENT_ID = "agent-1";
export const SEED_TEXT = "# Plan\n\noriginal body.\n";
export const MAIN = MAIN_TAB_ID;

export type FakeRevision = SnapshotRecord & { id: string; revision: number };

export type GenerationWorld = {
  artifactId: string;
  kind: string;
  ownerId: string;
  artifact: { publishedSeq: number; currentRevisionId: string | null; kind: string };
  revisions: FakeRevision[];
  drafts: Map<string, DraftRecord>;
  operations: (OperationRecord & { id: string })[];
  documents: DocumentStore;
  store: ReturnType<typeof memoryStore>["store"];
  driver: MemoryDriver;
  bytesOf: (storageKey: string) => Uint8Array;
  publishedBytes: () => Uint8Array;
  readerText: (seq: number) => Promise<string>;
};

const keyOf = (artifactId: string, tabId: string): string => `${artifactId}\u0000${tabId}`;

export const seedSceneOf = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "f1",
        name: "Home",
        x: 40,
        y: 20,
        w: 300,
        h: 200,
        page: "page-1",
        nodes: [
          { id: "n1", type: "rect", x: 10, y: 10, w: 120, h: 60, fill: "#ffffff" },
          { id: "n2", type: "text", x: 10, y: 90, w: 200, h: 24, text: "original body" },
        ],
      },
    ],
  }) as unknown as Scene;

export const sceneTextsOf = (scene: Scene): string[] =>
  scene.frames.flatMap((frame) => frame.nodes.filter((node) => "text" in node).map((node) => node.text as string));

export const createGenerationWorld = (seed: {
  kind: "markdown" | "canvas";
  text?: string;
  scene?: Scene;
  ownerId?: string;
}): GenerationWorld => {
  const artifactId = randomUUID();
  const ownerId = seed.ownerId ?? OWNER_ID;
  const kind = seed.kind;
  const bytes =
    kind === "canvas"
      ? new TextEncoder().encode(canonicalScene(seed.scene ?? seedSceneOf()))
      : new TextEncoder().encode(seed.text ?? SEED_TEXT);
  const formatVersion = kind === "canvas" ? SCENE_FORMAT_VERSION : 1;
  const { store, driver } = memoryStore();
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const artifact = { publishedSeq: 0, currentRevisionId: randomUUID(), kind };
  const revisions: FakeRevision[] = [
    {
      id: artifact.currentRevisionId as string,
      revision: 1,
      artifactId,
      tabId: MAIN,
      formatVersion,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      storageKey,
      blockIndex: null,
      createdAt: NOW,
    },
  ];
  const drafts = new Map<string, DraftRecord>();
  const operations: (OperationRecord & { id: string })[] = [];
  const blocks: BlockRecord[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const documents: DocumentStore = {
    readArtifact: async (id: string): Promise<ArtifactDocumentState | null> => {
      if (id !== artifactId) return null;
      const current = revisions.find((revision) => revision.id === artifact.currentRevisionId);
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: revisions.length,
        latestSnapshot: current
          ? {
              storageKey: current.storageKey,
              sha256: current.sha256,
              formatVersion: current.formatVersion,
              createdAt: current.createdAt,
            }
          : null,
      };
    },
    readDraft: async (id: string, tabId = MAIN) => drafts.get(keyOf(id, tabId)) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      const key = keyOf(record.artifactId, record.tabId ?? MAIN);
      if (!drafts.has(key)) drafts.set(key, record);
      return drafts.get(key) as DraftRecord;
    },
    readOperation: async (id: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === id && row.idempotencyKey === idempotencyKey) ?? null,
    readBlocks: async (id: string) => blocks.filter((row) => row.artifactId === id),
    insertBlocks: async (input: InsertBlocksInput) => {
      if (blocks.length > 0) return { inserted: false };
      blocks.push(...input.blocks);
      return { inserted: true };
    },
    readSuggestions: async () => [],
    readSnapshotAtOrBefore: async (id: string, seq: number, tabId = MAIN) => {
      const row = revisions
        .filter((revision) => revision.artifactId === id && (revision.tabId ?? MAIN) === tabId && revision.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo)[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    readAppliedOperations: async (id: string, afterSeq: number, toSeq: number, tabId = MAIN) =>
      operations
        .filter((row) => row.artifactId === id && (row.tabId ?? MAIN) === tabId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq),
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(keyOf(input.draft.artifactId, input.draft.tabId ?? MAIN), input.draft);
        return { committed: true };
      }),
    commitSnapshot: (input) =>
      serial(async () => {
        if (world.artifact.publishedSeq !== input.expectedPublishedSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        const draft = drafts.get(keyOf(input.revision.artifactId, input.revision.tabId ?? MAIN));
        if ((draft?.seq ?? world.artifact.publishedSeq) !== input.expectedDraftSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if (input.operation && operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey))
          return { committed: false, revisionId: null, revisionNumber: null };
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = randomUUID();
        revisions.push({ ...input.revision, tabId: input.revision.tabId ?? MAIN, id, revision: revisionNumber });
        world.artifact.publishedSeq = input.revision.seqTo;
        world.artifact.currentRevisionId = id;
        if (input.draft) drafts.set(keyOf(input.draft.artifactId, input.draft.tabId ?? MAIN), input.draft);
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };
  const world: GenerationWorld = {
    artifactId,
    kind,
    ownerId,
    artifact,
    revisions,
    drafts,
    operations,
    documents,
    store,
    driver,
    bytesOf: (key: string) => {
      const stored = driver.objects.get(key);
      if (stored === undefined) throw new Error(`missing stored object: ${key}`);
      return stored.bytes;
    },
    publishedBytes: () => {
      const current = revisions.find((revision) => revision.id === artifact.currentRevisionId);
      if (current === undefined) throw new Error("no current revision");
      return world.bytesOf(current.storageKey);
    },
    readerText: async (seq: number) => {
      const opened = await textAt({ store: documents, artifactStore: store, artifactId, seq });
      if (!opened.ok) throw new Error(`textAt refused: ${opened.reason}`);
      if ("doc" in opened.value) throw new Error("expected a text draft");
      return opened.value.text;
    },
  };
  return world;
};

export const decodeUtf8 = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

type Query = Promise<unknown[]> & Record<string, unknown>;

const builder = (results: () => unknown[]) => {
  const chain = (): Query => {
    const methods: Record<string, unknown> = {};
    const query: Query = Object.assign(Promise.resolve().then(results), methods);
    for (const name of [
      "select",
      "from",
      "leftJoin",
      "innerJoin",
      "where",
      "orderBy",
      "limit",
      "for",
      "set",
      "values",
      "returning",
      "insert",
      "update",
    ])
      query[name] = () => query;
    return query;
  };
  return { select: chain, insert: chain, update: chain };
};

export const queuedDatabase = (results: () => unknown[][]): Database => {
  let index = 0;
  const db: Record<string, unknown> = builder(() => results()[index++] ?? []);
  return { db } as unknown as Database;
};

export type DocRowLike = {
  id: string;
  ownerId: string;
  kind: string;
  title: string;
  revisionId: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  publishedSeq: number;
  access: string;
};

export const docRowOf = (world: GenerationWorld, access: string): DocRowLike => {
  const current = world.revisions.find((revision) => revision.id === world.artifact.currentRevisionId);
  return {
    id: world.artifactId,
    ownerId: world.ownerId,
    kind: world.kind,
    title: "Generated",
    revisionId: current?.id ?? null,
    revisionNumber: current?.revision ?? null,
    storageKey: current?.storageKey ?? null,
    sha256: current?.sha256 ?? null,
    publishedSeq: world.artifact.publishedSeq,
    access,
  };
};

export const revisionRowOf = (world: GenerationWorld, revisionId: string) => {
  const row = world.revisions.find((revision) => revision.id === revisionId);
  if (row === undefined) return null;
  return {
    id: row.id,
    revisionNumber: row.revision,
    sizeBytes: row.sizeBytes,
    storageKey: row.storageKey,
    sha256: row.sha256,
    formatVersion: row.formatVersion,
    createdAt: row.createdAt,
  };
};

export const sessionFor = (userId: string) =>
  ({ api: { getSession: async () => ({ user: { id: userId } }) } }) as never;

export const scenePortsOf = (world: GenerationWorld): ScenePorts => ({
  readRevision: async () => null,
  ownedArtifact: async () => ({ ok: true, value: { kind: world.kind, deletedAt: null } }),
  sharedSource: async () => null,
  currentSharedRevision: async () => null,
  storeAsset: async () => ({ ok: false, kind: "conflict", reason: "assets_unused_in_generation_tests" }),
  documents: world.documents,
  artifactStore: world.store,
});
