import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  artifactComments,
  artifactRevisions,
  artifacts,
  artifactShares,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import {
  applyOperations,
  type BlockRecord,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
} from "../apps/api/src/domain/documents/service.ts";
import {
  blockAnchorRefusalOf,
  blockAnchorUpgradeOf,
  blockAnchorUpgradesOf,
  resolvedBlockAnchorOf,
} from "../apps/api/src/domain/comments/block-anchors.ts";
import {
  anchorShapeIsValid,
  blockAnchorIsCurrent,
  resolveBlockAnchor,
  type BlockAnchor,
  type TextRangeAnchor,
} from "@artiflow/domain/comment-anchors";

const artifactId = "11111111-1111-4111-8111-111111111111";
const caller = "22222222-2222-4222-8222-222222222222";
const threadId = "44444444-4444-4444-8444-444444444444";
const revisionId = "55555555-5555-4555-8555-555555555555";
const origin = "https://app.test";
const now = new Date("2026-11-21T12:00:00.000Z");
const text = "# Doc\n\nAlpha block.\n\nBeta block.\n";
const alpha: BlockAnchor = { kind: "block", blockId: "b_alpha", offset: 0, quotedText: "Alpha" };
const beta: BlockAnchor = { kind: "block", blockId: "b_beta", offset: 5, quotedText: "block" };

const blockRow = (blockId: string, line: number, endLine = line): BlockRecord => ({
  artifactId,
  tabId: "main",
  blockId,
  kind: "paragraph",
  ordinal: line,
  line,
  endLine,
  hash: blockId,
  seq: 1,
  rev: 1,
  deletedAt: null,
});

test("a block anchor needs a block id, a quoted text and a non-negative whole offset", () => {
  assert.equal(anchorShapeIsValid(alpha), true);
  assert.equal(anchorShapeIsValid({ ...alpha, offset: 0 }), true);
  assert.equal(anchorShapeIsValid({ ...alpha, offset: -1 }), false, "a negative offset names no position");
  assert.equal(anchorShapeIsValid({ ...alpha, offset: 1.5 }), false);
  assert.equal(anchorShapeIsValid({ ...alpha, offset: Number.NaN }), false);
  assert.equal(anchorShapeIsValid({ ...alpha, blockId: "" }), false);
  assert.equal(anchorShapeIsValid({ ...alpha, quotedText: "" }), false);
  assert.equal(anchorShapeIsValid({ kind: "block", offset: 0, quotedText: "x" }), false);
});

test("block anchors resolve to block-local coordinates and refuse a moved quote", () => {
  const content = "Beta block.";
  assert.equal(blockAnchorIsCurrent(content, beta), true);
  assert.deepEqual(resolveBlockAnchor(content, beta), { startLine: 1, startCol: 6, endLine: 1, endCol: 11 });
  assert.equal(blockAnchorIsCurrent(content, { ...beta, offset: 1 }), false, "the quote is not at that offset");
  assert.equal(blockAnchorIsCurrent(content, { ...beta, offset: 1_000 }), false, "the offset is past the block");
  assert.equal(resolveBlockAnchor(content, { ...beta, offset: 1 }), null);
});

test("a text range upgrades only when its quote falls inside exactly one live block", () => {
  const blocks = [
    { blockId: "b_alpha", line: 3, endLine: 3 },
    { blockId: "b_beta", line: 5, endLine: 5 },
  ];
  const range = (quotedText: string): TextRangeAnchor => ({
    kind: "text-range",
    startLine: 3,
    startCol: 1,
    endLine: 3,
    endCol: 6,
    quotedText,
  });
  assert.deepEqual(blockAnchorUpgradeOf(text, blocks, range("Alpha")), {
    kind: "block",
    blockId: "b_alpha",
    offset: 0,
    quotedText: "Alpha",
  });
  assert.equal(blockAnchorUpgradeOf(text, blocks, range("Gamma")), null, "a missing quote stays a text range");
  assert.equal(blockAnchorUpgradeOf(text, blocks, range("Doc")), null, "a heading is outside these blocks");
  const repeated = `${text}\nblock\n`;
  assert.equal(
    blockAnchorUpgradeOf(repeated, [...blocks, { blockId: "b_tail", line: 7, endLine: 7 }], range("block")),
    null,
    "an ambiguous quote stays a text range",
  );
  assert.deepEqual(
    blockAnchorUpgradesOf(text, blocks, [
      { id: "c1", anchor: range("Alpha") },
      { id: "c2", anchor: range("Gamma") },
      { id: "c3", anchor: beta },
    ]),
    [{ id: "c1", anchor: { kind: "block", blockId: "b_alpha", offset: 0, quotedText: "Alpha" } }],
  );
});

test("a block anchor resolves to absolute lines and is refused when its block is gone", () => {
  const blocks = [
    { blockId: "b_alpha", line: 3, endLine: 3 },
    { blockId: "b_beta", line: 5, endLine: 5 },
  ];
  assert.deepEqual(resolvedBlockAnchorOf(text, blocks[1]!, beta), {
    startLine: 5,
    startCol: 6,
    endLine: 5,
    endCol: 11,
  });
  assert.equal(blockAnchorRefusalOf(text, blocks, alpha), null);
  assert.equal(blockAnchorRefusalOf(text, blocks, { ...alpha, blockId: "b_gone" }), "unknown_block");
  assert.equal(blockAnchorRefusalOf(text, blocks, { ...alpha, offset: 1 }), "unknown_block");
});

type CommentRow = {
  id: string;
  artifactId: string;
  authorId: string;
  authorName: string | null;
  authorImage: string | null;
  parentId: string | null;
  anchor: unknown;
  revisionId: string | null;
  resolvedBy: string | null;
  body: string;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const threadOf = (anchor: unknown): CommentRow => ({
  id: threadId,
  artifactId,
  authorId: caller,
  authorName: null,
  authorImage: null,
  parentId: null,
  anchor,
  revisionId,
  resolvedBy: null,
  body: "a thread",
  resolvedAt: null,
  createdAt: now,
  updatedAt: now,
});

type World = {
  doc: { id: string; ownerId: string; kind: string; access: string; deletedAt: Date | null };
  revision: { id: string; storageKey: string; sha256: string };
  comments: CommentRow[];
};

const worldOf = (comments: CommentRow[]): World => ({
  doc: { id: artifactId, ownerId: caller, kind: "markdown", access: "owner", deletedAt: null },
  revision: { id: revisionId, storageKey: "revisions/one", sha256: "a".repeat(64) },
  comments,
});

type SelectNode = Promise<unknown[]> & {
  leftJoin: (joined: unknown) => SelectNode;
  innerJoin: (joined: unknown) => SelectNode;
  where: () => SelectNode;
  orderBy: () => SelectNode;
  limit: () => SelectNode;
  for: () => SelectNode;
  $dynamic: () => SelectNode;
};

function fakeDatabase(world: World) {
  const select = () => ({
    from: (table: unknown): SelectNode => {
      const joins = new Set<unknown>();
      const read = (): unknown[] => {
        if (table === artifacts && joins.has(artifactShares)) return [{ ...world.doc }];
        if (table === artifacts && joins.has(artifactRevisions)) return [{ ...world.revision }];
        if (table === artifactComments) return [...world.comments];
        return [];
      };
      const node: SelectNode = Object.assign(Promise.resolve().then(read), {
        leftJoin: (joined: unknown) => {
          joins.add(joined);
          return node;
        },
        innerJoin: (joined: unknown) => {
          joins.add(joined);
          return node;
        },
        where: () => node,
        orderBy: () => node,
        limit: () => node,
        for: () => node,
        $dynamic: () => node,
      });
      return node;
    },
  });
  const insert = () => ({
    values: (values: { anchor: unknown; body: string }) => ({
      returning: (): Promise<unknown[]> => {
        world.comments.push({
          ...threadOf(values.anchor),
          id: "66666666-6666-4666-8666-666666666666",
          body: values.body,
        });
        return Promise.resolve([{ id: world.comments.at(-1)?.id }]);
      },
    }),
  });
  const db = {
    select,
    insert,
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  return db as unknown as Database["db"];
}

type StoreState = { draft: DraftRecord | null; blocks: BlockRecord[]; operations: OperationRecord[] };

function fakeStore(state: StoreState, comments: { id: string; anchor: unknown }[]): DocumentStore {
  return {
    async readArtifact(id) {
      if (id !== artifactId) return null;
      return {
        artifactId,
        kind: "markdown",
        publishedSeq: 0,
        currentRevisionId: null,
        revisionCount: 1,
        latestSnapshot: null,
      };
    },
    async readDraft(id) {
      return id === artifactId ? state.draft : null;
    },
    async insertDraftIfAbsent(record) {
      state.draft = record;
      return record;
    },
    async readOperation(_id, idempotencyKey) {
      return state.operations.find((row) => row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readBlocks() {
      return [...state.blocks];
    },
    async insertBlocks({ blocks }) {
      state.blocks = [...blocks];
      return { inserted: true };
    },
    async readSnapshotAtOrBefore() {
      return null;
    },
    async readAppliedOperations() {
      return [];
    },
    async commitOperation({ operation, draft, blocks }) {
      state.operations.push(operation);
      if (draft !== null) state.draft = draft;
      if (blocks !== undefined) state.blocks = [...blocks];
      return { committed: true };
    },
    async commitSnapshot() {
      return { committed: false, revisionId: null, revisionNumber: null };
    },
    async reanchorComments({ text: current, blocks }) {
      for (const upgrade of blockAnchorUpgradesOf(current, blocks, comments)) {
        const row = comments.find((candidate) => candidate.id === upgrade.id);
        if (row !== undefined) row.anchor = upgrade.anchor;
      }
    },
  };
}

const draftOf = (content: string): DraftRecord => ({
  artifactId,
  tabId: "main",
  seq: 1,
  formatVersion: 1,
  state: { text: content },
  updatedByUserId: caller,
  updatedAt: now,
});

const saveText = async (store: DocumentStore, next: string, key: string): Promise<void> => {
  const base = (await store.readDraft(artifactId))?.seq ?? 1;
  const applied = await applyOperations({
    store,
    storage: {} as never,
    artifactId,
    authorKind: "person",
    authorId: caller,
    baseSeq: base,
    idempotencyKey: key,
    ops: [{ op: "replace_document", text: next }],
  });
  assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
};

test("a save upgrades a text-range anchor that lands inside exactly one live block", async () => {
  const state: StoreState = { draft: draftOf(text), blocks: [], operations: [] };
  const comments: { id: string; anchor: unknown }[] = [
    {
      id: "c_alpha",
      anchor: { kind: "text-range", startLine: 3, startCol: 1, endLine: 3, endCol: 6, quotedText: "Alpha" },
    },
    {
      id: "c_missing",
      anchor: { kind: "text-range", startLine: 3, startCol: 1, endLine: 3, endCol: 6, quotedText: "Gamma" },
    },
  ];
  const store = fakeStore(state, comments);
  await saveText(store, `${text}\nAppended.\n`, "k1");
  const alphaBlock = state.blocks.find((row) => row.line === 3 && row.deletedAt === null);
  assert.equal(comments[0]!.anchor && (comments[0]!.anchor as BlockAnchor).kind, "block");
  assert.deepEqual(comments[0]!.anchor, {
    kind: "block",
    blockId: alphaBlock?.blockId,
    offset: 0,
    quotedText: "Alpha",
  });
  await saveText(store, `${text}\nAppended.\n\nAnother.\n`, "k2");
  assert.equal(
    state.blocks.find((row) => row.line === 3 && row.deletedAt === null)?.blockId,
    alphaBlock?.blockId,
    "the block keeps its id across saves",
  );
  assert.deepEqual(comments[0]!.anchor, {
    kind: "block",
    blockId: alphaBlock?.blockId,
    offset: 0,
    quotedText: "Alpha",
  });
  assert.deepEqual(comments[1]!.anchor, {
    kind: "text-range",
    startLine: 3,
    startCol: 1,
    endLine: 3,
    endCol: 6,
    quotedText: "Gamma",
  });
});

const appFor = (world: World, store: DocumentStore): Hono => {
  const app = new Hono();
  app.route(
    "/",
    createCommentsApp({
      database: { db: fakeDatabase(world) } as unknown as Database,
      auth: { api: { getSession: async () => ({ user: { id: caller } }) } } as never,
      storage: {} as never,
      publicOrigin: origin,
      principal: true,
      documentStore: store,
    }),
  );
  return app;
};

const headers = {
  "x-artiflow-principal": JSON.stringify({ userId: caller, scopes: [] }),
  "content-type": "application/json",
};
const commentsPath = `/api/artifacts/${artifactId}/comments`;
const storeFor = (): DocumentStore =>
  fakeStore({ draft: draftOf(text), blocks: [blockRow("b_alpha", 3), blockRow("b_beta", 5)], operations: [] }, []);

const create = async (world: World, anchor: unknown): Promise<Response> =>
  appFor(world, storeFor()).request(commentsPath, {
    method: "POST",
    headers,
    body: JSON.stringify({ anchor, body: "a note", expectedRevisionId: revisionId }),
  });

test("creating a comment on a live block keeps the block anchor and refuses a stale one", async () => {
  const world = worldOf([]);
  const accepted = await create(world, alpha);
  assert.equal(accepted.status, 201);
  assert.deepEqual(world.comments[0]?.anchor, alpha);
  const gone = await create(worldOf([]), { ...alpha, blockId: "b_gone" });
  assert.equal(gone.status, 400);
  assert.deepEqual(await gone.json(), { error: "unknown_block" });
  const moved = await create(worldOf([]), { ...alpha, offset: 2 });
  assert.equal(moved.status, 400);
  assert.deepEqual(await moved.json(), { error: "unknown_block" });
});

test("listing resolves a block anchor to text coordinates and flags a deleted block", async () => {
  const live = await appFor(worldOf([threadOf(beta)]), storeFor()).request(commentsPath, { headers });
  assert.equal(live.status, 200);
  const listed = (await live.json()) as { comments: { anchor: unknown; orphaned?: boolean }[] };
  assert.deepEqual(listed.comments[0]?.anchor, {
    ...beta,
    startLine: 5,
    startCol: 6,
    endLine: 5,
    endCol: 11,
  });
  assert.equal(listed.comments[0]?.orphaned, false);

  const orphan = await appFor(worldOf([threadOf({ ...beta, blockId: "b_gone" })]), storeFor()).request(commentsPath, {
    headers,
  });
  const orphaned = (await orphan.json()) as { comments: { anchor: unknown; orphaned?: boolean }[] };
  assert.equal(orphaned.comments[0]?.orphaned, true);
  assert.deepEqual(orphaned.comments[0]?.anchor, { ...beta, blockId: "b_gone" });
});

test("a text-range comment on a markdown artifact still lists its own coordinates", async () => {
  const range = { kind: "text-range", startLine: 3, startCol: 1, endLine: 3, endCol: 6, quotedText: "Alpha" };
  const response = await appFor(worldOf([threadOf(range)]), storeFor()).request(commentsPath, { headers });
  const listed = (await response.json()) as { comments: { anchor: unknown; orphaned?: boolean }[] };
  assert.deepEqual(listed.comments[0]?.anchor, range);
  assert.equal(listed.comments[0]?.orphaned, undefined, "a text range is never reported as an unanchored block");
});
