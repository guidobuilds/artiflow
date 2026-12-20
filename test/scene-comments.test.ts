import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Hono } from "hono";

import {
  McpRollback,
  type McpBackend,
  type McpCommentDocument,
  type McpCommentInsert,
  type McpCommentRow,
} from "@artiflow/mcp-server/ports";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  artifactComments,
  artifactRevisions,
  artifacts,
  artifactShares,
  documentTabs,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import {
  applyOperations,
  ensureBlocks,
  openDraft,
  type ArtifactDocumentState,
  type DocumentStore,
  type BlockRecord,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import { CANVAS_RENDER_VIEW, renderSceneDocument } from "../apps/api/src/viewer/scene.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const CANVAS_ID = "11111111-1111-4111-8111-111111111111";
const HTML_ID = "22222222-2222-4222-8222-222222222222";
const MARKDOWN_ID = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-21T12:00:00.000Z");
const PRINCIPAL = JSON.stringify({ userId: OWNER, scopes: [] });

const FRAME = "frame-home";
const OTHER_FRAME = "frame-away";
const LIVE = "node-live";
const ELSEWHERE = "node-elsewhere";
const ADDED = "node-added";

const SCENE: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: FRAME,
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: LIVE, type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#ffffff" }],
    },
    {
      id: OTHER_FRAME,
      name: "Away",
      x: 400,
      y: 0,
      w: 200,
      h: 200,
      nodes: [{ id: ELSEWHERE, type: "rect", x: 10, y: 10, w: 50, h: 50, fill: "#000000" }],
    },
  ],
};

const MARKDOWN = "# Hello world\n\nThe anchored sentence.\n";
const ANCHOR = { kind: "board-point", boardId: FRAME, nodeId: LIVE, x: 0.25, y: 0.5 };

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function workspace(input: { text: string; kind: string; formatVersion?: number; tabs?: readonly string[] }) {
  const { store: artifactStore, driver } = memoryStore();
  const bytes = new TextEncoder().encode(input.text);
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const revision: SnapshotRecord & { id: string; revision: number } = {
    id: "revision-1",
    revision: 1,
    artifactId: "artifact-one",
    formatVersion: input.formatVersion ?? 1,
    seqFrom: 0,
    seqTo: 1,
    sizeBytes: bytes.length,
    sha256: digestOf(bytes),
    storageKey,
    blockIndex: null,
    createdAt: NOW,
  };
  const drafts = new Map<string, DraftRecord>();
  const blocks = new Map<string, BlockRecord>();
  const operations: OperationRecord[] = [];
  const store: DocumentStore = {
    readArtifact: async (artifactId: string): Promise<ArtifactDocumentState> => ({
      artifactId,
      kind: input.kind,
      publishedSeq: 1,
      currentRevisionId: revision.id,
      revisionCount: 1,
      latestSnapshot: {
        storageKey,
        sha256: revision.sha256,
        formatVersion: revision.formatVersion,
        createdAt: NOW,
      },
    }),
    readTabs: async (artifactId: string) =>
      (input.tabs ?? []).map((tabId, position) => ({
        artifactId,
        tabId,
        name: tabId,
        position,
        publishedSeq: 1,
        currentRevisionId: revision.id,
      })),
    readDraft: async (artifactId: string): Promise<DraftRecord | null> => drafts.get(artifactId) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord): Promise<DraftRecord> => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (_artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> =>
      operations.find((row) => row.idempotencyKey === idempotencyKey) ?? null,
    readBlocks: async (artifactId: string): Promise<BlockRecord[]> =>
      [...blocks.values()].filter((row) => row.artifactId === artifactId),
    insertBlocks: async (input): Promise<{ inserted: boolean }> => {
      if (drafts.get(input.artifactId)?.seq !== input.expectedSeq) return { inserted: false };
      for (const block of input.blocks) blocks.set(block.blockId, block);
      return { inserted: true };
    },
    readSnapshotAtOrBefore: async (_artifactId: string, seq: number) => (seq >= revision.seqTo ? revision : null),
    readAppliedOperations: async (): Promise<OperationRecord[]> => [],
    commitOperation: async ({ operation, draft }): Promise<{ committed: boolean }> => {
      operations.push(operation);
      if (draft) drafts.set(draft.artifactId, draft);
      return { committed: true };
    },
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  return { store, driver, artifactStore, revision, drafts, operations };
}

type CanvasWorld = { store: ReturnType<typeof workspace>; id: string; kind: string };

const canvasWorld = (scene: Scene | SceneV2 = SCENE): CanvasWorld => ({
  store: workspace({ kind: "canvas", text: canonicalScene(scene) }),
  id: CANVAS_ID,
  kind: "canvas",
});

type CommentRecord = McpCommentRow & { artifactId: string };

type CommentWorld = {
  doc: McpCommentDocument;
  revision: { id: string; storageKey: string; sha256: string };
  comments: CommentRecord[];
};

function commentWorld(
  kind: string,
  id: string,
  revision: { id: string; storageKey: string; sha256: string },
): CommentWorld {
  return {
    doc: { id, kind, ownerId: OWNER, access: "owner", deletedAt: null },
    revision: { id: revision.id, storageKey: revision.storageKey, sha256: revision.sha256 },
    comments: [],
  };
}

type SelectChain = Promise<unknown[]> & {
  leftJoin: (joined: unknown) => SelectChain;
  innerJoin: (joined: unknown) => SelectChain;
  where: () => SelectChain;
  orderBy: () => SelectChain;
  limit: () => SelectChain;
  for: () => SelectChain;
  $dynamic: () => SelectChain;
};

function commentsDatabase(world: CommentWorld): Database {
  const select = () => ({
    from: (table: unknown) => {
      const joins = new Set<unknown>();
      const read = (): unknown[] => {
        if (table === artifacts && joins.has(artifactShares)) return [{ ...world.doc }];
        if (table === artifacts && joins.has(artifactRevisions)) return [{ ...world.revision }];
        if (table === documentTabs) return [{ revisionId: world.revision.id }];
        if (table === artifactRevisions) return [{ ...world.revision }];
        if (table === artifactComments) return [...world.comments];
        return [];
      };
      const node: SelectChain = Object.assign(Promise.resolve().then(read), {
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
    values: (values: McpCommentInsert & { revisionId: string | null }) => ({
      returning: (): Promise<unknown[]> => {
        const id = `00000000-0000-4000-8000-${String(world.comments.length + 1).padStart(12, "0")}`;
        world.comments.push({
          id,
          authorId: values.authorId,
          authorName: null,
          authorImage: null,
          anchor: values.anchor,
          body: values.body,
          parentId: values.parentId,
          tabId: values.tabId,
          resolvedAt: null,
          createdAt: NOW,
          artifactId: values.artifactId,
        });
        return Promise.resolve([{ id }]);
      },
    }),
  });
  const update = (table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: (): Promise<unknown[]> => {
        if (table === artifactComments && world.comments.length > 0) {
          const row = world.comments[world.comments.length - 1];
          if (row !== undefined) row.resolvedAt = values.resolvedAt === null ? null : new Date();
        }
        return Promise.resolve([]);
      },
    }),
  });
  const db = {
    select,
    insert,
    update,
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  return db as unknown as Database;
}

const commentsApp = (world: CanvasWorld, state: CommentWorld) => {
  const app = new Hono();
  app.route(
    "/",
    createCommentsApp({
      database: { db: commentsDatabase(state) } as unknown as Database,
      auth: {} as never,
      store: world.store.artifactStore,
      publicOrigin: "https://app.test",
      principal: true,
      documentStore: world.store.store,
    }),
  );
  return app;
};

const pathOf = (id: string) => `/api/artifacts/${id}/comments`;
const call = (app: Hono, id: string, method: "GET" | "POST", body?: unknown): Promise<Response> =>
  Promise.resolve(
    app.request(pathOf(id), {
      method,
      headers: { "x-artiflow-principal": PRINCIPAL, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

type ThreadPayload = {
  anchor: unknown;
  body: string;
  orphaned?: boolean;
  resolvedAt: string | null;
  tabId: string | null;
  replies: unknown[];
};

const listed = async (app: Hono, id: string): Promise<{ canComment: boolean; comments: ThreadPayload[] }> => {
  const response = await call(app, id, "GET");
  assert.equal(response.status, 200, "the comment list answers");
  return (await response.json()) as { canComment: boolean; comments: ThreadPayload[] };
};

const anchorOf = (overrides: Record<string, unknown> = {}) => ({ ...ANCHOR, ...overrides });

test("a board-point anchor names its node and reads back unchanged", async () => {
  const world = canvasWorld();
  const app = commentsApp(world, commentWorld("canvas", CANVAS_ID, world.store.revision));
  const created = await call(app, CANVAS_ID, "POST", {
    anchor: ANCHOR,
    body: "A pin on the live node",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(created.status, 201, await created.text());
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.canComment, true);
  assert.deepEqual(body.comments[0]?.anchor, ANCHOR, "the normalized point and its node survive the round trip");
  assert.equal(body.comments[0]?.orphaned, false, "a node the current scene holds is not orphaned");
});

test("a point outside its node, a blank nodeId and a non-finite coordinate refuse by name", async () => {
  const world = canvasWorld();
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  for (const anchor of [
    anchorOf({ x: 1.5 }),
    anchorOf({ y: -0.1 }),
    anchorOf({ x: null }),
    anchorOf({ nodeId: "" }),
    anchorOf({ boardId: "" }),
  ]) {
    const response = await call(app, CANVAS_ID, "POST", { anchor, body: "Refused" });
    assert.equal(response.status, 400, `${JSON.stringify(anchor)} refuses`);
    assert.deepEqual(await response.json(), { error: "invalid_anchor" }, `${JSON.stringify(anchor)} names its reason`);
  }
  assert.deepEqual(state.comments, [], "a refused anchor writes no row");
});

test("an unknown node, and a frame that does not contain it, refuse by name and write nothing", async () => {
  const world = canvasWorld();
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  for (const anchor of [
    anchorOf({ nodeId: "node-unknown" }),
    anchorOf({ nodeId: ELSEWHERE }),
    anchorOf({ nodeId: "   " }),
  ]) {
    const response = await call(app, CANVAS_ID, "POST", { anchor, body: "Refused" });
    assert.equal(response.status, 400, `${JSON.stringify(anchor)} refuses`);
    assert.deepEqual(await response.json(), { error: "unknown_node" }, `${JSON.stringify(anchor)} names its reason`);
  }
  assert.deepEqual(state.comments, [], "an anchor that points nowhere writes no row");
  assert.deepEqual((await listed(app, CANVAS_ID)).comments, [], "and the thread is not stored");
});

test("the anchor resolves against the draft, not the published snapshot", async () => {
  const world = canvasWorld();
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  const added = await applyOperations({
    store: world.store.store,
    artifactStore: world.store.artifactStore,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "add-node",
    ops: [
      {
        op: "add_node",
        frameId: FRAME,
        node: { id: ADDED, type: "rect", x: 200, y: 100, w: 40, h: 40, fill: "#ff0000" },
      },
    ],
  });
  assert.equal(added.ok, true, "the node is added through the scene service");
  const created = await call(app, CANVAS_ID, "POST", {
    anchor: anchorOf({ nodeId: ADDED }),
    body: "Draft node",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(created.status, 201, "a node the draft holds is a valid target");
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.comments[0]?.orphaned, false);
});

test("a node an operation removed leaves its thread orphaned, not hidden", async () => {
  const world = canvasWorld();
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  const created = await call(app, CANVAS_ID, "POST", {
    anchor: ANCHOR,
    body: "A pin",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(created.status, 201, await created.text());
  assert.equal((await listed(app, CANVAS_ID)).comments[0]?.orphaned, false, "the live node is not orphaned");
  const removed = await applyOperations({
    store: world.store.store,
    artifactStore: world.store.artifactStore,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "remove-live",
    ops: [{ op: "remove_node", id: LIVE }],
  });
  assert.equal(removed.ok, true, "the node is removed through the scene service");
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.comments[0]?.orphaned, true, "the thread says its node is gone");
  assert.deepEqual(body.comments[0]?.anchor, ANCHOR, "the anchor is reported unchanged instead of hidden");
});

const pinPosition = (document: string): { left: number; top: number } | null => {
  const found = /class="scene-pin"[^>]*style="left:(-?[\d.]+)px;top:(-?[\d.]+)px"/.exec(document);
  return found === null ? null : { left: Number(found[1]), top: Number(found[2]) };
};

const draftScene = async (world: ReturnType<typeof workspace>) => {
  const opened = await openDraft({ store: world.store, artifactStore: world.artifactStore, artifactId: CANVAS_ID });
  assert.equal(opened.ok, true, "the canvas draft opens");
  if (!opened.ok) throw new Error("the canvas draft must open");
  const scene = opened.value.scene;
  assert.ok(scene !== null, "the canvas draft carries a scene");
  return scene;
};

test("a pin follows the node move_node moved, and vanishes when the node is gone", async () => {
  const world = canvasWorld();
  const thread = { id: "comment-one", anchor: ANCHOR };
  const start = pinPosition(renderSceneDocument(await draftScene(world.store), undefined, undefined, [thread]));
  assert.deepEqual(start, { left: 65, top: 50 }, "40 + 0.25*100 and 20 + 0.5*60");

  const moved = await applyOperations({
    store: world.store.store,
    artifactStore: world.store.artifactStore,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 1,
    idempotencyKey: "move-live",
    ops: [{ op: "move_node", id: LIVE, x: 140, y: 90 }],
  });
  assert.equal(moved.ok, true, "the node moves through the scene service");
  const end = pinPosition(renderSceneDocument(await draftScene(world.store), undefined, undefined, [thread]));
  assert.deepEqual(end, { left: 165, top: 120 }, "140 + 0.25*100 and 90 + 0.5*60");
  assert.notDeepEqual(end, start, "both numbers moved with the node");

  const removed = await applyOperations({
    store: world.store.store,
    artifactStore: world.store.artifactStore,
    artifactId: CANVAS_ID,
    authorKind: "person",
    authorId: OWNER,
    baseSeq: 2,
    idempotencyKey: "remove-live",
    ops: [{ op: "remove_node", id: LIVE }],
  });
  assert.equal(removed.ok, true, "the node is removed through the scene service");
  const document = renderSceneDocument(await draftScene(world.store), undefined, undefined, [thread]);
  assert.equal(pinPosition(document), null, "no pin is drawn at a stale position");
  assert.ok(document.includes("Thread 1 points at something that no longer exists in this canvas."), document);
});

test("html element anchors and markdown text ranges keep their existing payloads", async () => {
  const html = workspace({ kind: "html", text: "<p>Static</p>" });
  const htmlState = commentWorld("html", HTML_ID, html.revision);
  htmlState.comments.push({
    id: "comment-one",
    authorId: OWNER,
    authorName: "Ann",
    authorImage: null,
    anchor: { kind: "element", selector: "p", point: { x: 0.5, y: 0.5 }, textHint: "Static", viewportWidth: 800 },
    body: "Element note",
    parentId: null,
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
    artifactId: HTML_ID,
  });
  const htmlApp = commentsApp({ store: html, id: HTML_ID, kind: "html" }, htmlState);
  const pinned = (await listed(htmlApp, HTML_ID)).comments[0];
  assert.deepEqual(
    Object.keys(pinned ?? {}).sort(),
    ["anchor", "author", "authorId", "body", "canDelete", "createdAt", "id", "replies", "resolvedAt", "tabId"],
    "the html payload gains no orphan field and names no tab",
  );
  assert.deepEqual(pinned?.anchor, htmlState.comments[0]?.anchor, "the element anchor is unchanged");

  const markdown = workspace({ kind: "markdown", text: MARKDOWN });
  const markdownState = commentWorld("markdown", MARKDOWN_ID, markdown.revision);
  const markdownApp = commentsApp({ store: markdown, id: MARKDOWN_ID, kind: "markdown" }, markdownState);
  const range = {
    kind: "text-range",
    startLine: 3,
    startCol: 5,
    endLine: 3,
    endCol: 22,
    quotedText: "anchored sentence",
  };
  const created = await call(markdownApp, MARKDOWN_ID, "POST", {
    anchor: range,
    body: "Quoted",
    expectedRevisionId: markdown.revision.id,
  });
  assert.equal(created.status, 201, await created.text());
  const mismatched = await call(markdownApp, MARKDOWN_ID, "POST", {
    anchor: { ...range, quotedText: "something else" },
    body: "Wrong quote",
  });
  assert.equal(mismatched.status, 400, "a text range is still verified against the stored source");
  assert.deepEqual(await mismatched.json(), { error: "anchor_mismatch" });
  const thread = (await listed(markdownApp, MARKDOWN_ID)).comments[0];
  assert.equal(thread?.orphaned, undefined, "the markdown payload gains no orphan field");
  assert.deepEqual(thread?.anchor, range);
});

test("a markdown comment belongs to the tab it names and the list answers one tab at a time", async () => {
  const markdown = workspace({ kind: "markdown", text: MARKDOWN, tabs: ["main", "metrics"] });
  const state = commentWorld("markdown", MARKDOWN_ID, markdown.revision);
  const app = commentsApp({ store: markdown, id: MARKDOWN_ID, kind: "markdown" }, state);
  const range = {
    kind: "text-range",
    startLine: 3,
    startCol: 5,
    endLine: 3,
    endCol: 22,
    quotedText: "anchored sentence",
  };
  const listOf = async (query = "") => {
    const response = await app.request(`${pathOf(MARKDOWN_ID)}${query}`, {
      headers: { "x-artiflow-principal": PRINCIPAL, "content-type": "application/json" },
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        comments?: { id: string; tabId: string | null; replies: { id: string }[] }[];
        error?: string;
      },
    };
  };

  const metrics = await call(app, MARKDOWN_ID, "POST", {
    anchor: range,
    body: "On metrics",
    tabId: "metrics",
    expectedRevisionId: markdown.revision.id,
  });
  const metricsCreated = { status: metrics.status, body: (await metrics.json()) as { id?: string } };
  assert.deepEqual(metricsCreated.status, 201, JSON.stringify(metricsCreated.body));
  const metricsId = metricsCreated.body.id ?? "";
  const main = await call(app, MARKDOWN_ID, "POST", {
    anchor: range,
    body: "On main",
    expectedRevisionId: markdown.revision.id,
  });
  assert.equal(main.status, 201, await main.text());
  assert.deepEqual(
    state.comments.map((row) => row.tabId),
    ["metrics", null],
    "a named tab is stored and the main tab keeps no tab at all",
  );
  const reply = await call(app, MARKDOWN_ID, "POST", { parentId: metricsId, body: "A reply" });
  assert.equal(reply.status, 201, JSON.stringify(await reply.json()));

  const one = await listOf("?tab=metrics");
  assert.equal(one.status, 200);
  assert.deepEqual(
    one.body.comments?.map((thread) => [thread.id, thread.tabId, thread.replies.length]),
    [[metricsId, "metrics", 1]],
    "one tab answers its own roots and the replies that hang from them",
  );
  const unfiltered = await listOf();
  assert.deepEqual(
    unfiltered.body.comments?.map((thread) => thread.tabId),
    ["metrics", "main"],
    "with no tab named every root still says which tab it belongs to",
  );
  assert.deepEqual(
    (await listOf("?tab=main")).body.comments?.map((thread) => thread.tabId),
    ["main"],
    "the main tab answers only the roots that name no tab",
  );
  assert.deepEqual(await listOf("?tab=gone"), {
    status: 400,
    body: { error: "unknown_tab" },
  });

  const tabbedReply = await call(app, MARKDOWN_ID, "POST", { parentId: metricsId, body: "A reply", tabId: "main" });
  assert.deepEqual(
    [tabbedReply.status, await tabbedReply.json()],
    [400, { error: "reply_has_no_tab" }],
    "a reply rides with its root, so it names no tab",
  );
  assert.equal(state.comments.length, 3, "a refused reply stores nothing");

  const html = workspace({ kind: "html", text: "<p>Static</p>" });
  const htmlState = commentWorld("html", HTML_ID, html.revision);
  const htmlApp = commentsApp({ store: html, id: HTML_ID, kind: "html" }, htmlState);
  const htmlListing = await htmlApp.request(`${pathOf(HTML_ID)}?tab=main`, {
    headers: { "x-artiflow-principal": PRINCIPAL },
  });
  assert.deepEqual(
    [htmlListing.status, await htmlListing.json()],
    [400, { error: "unknown_tab" }],
    "a page holds no tabs to scope by",
  );
  const htmlRoot = await call(htmlApp, HTML_ID, "POST", {
    anchor: { kind: "element", selector: "p", point: { x: 0.5, y: 0.5 }, textHint: "Static", viewportWidth: 800 },
    body: "A note",
    tabId: "main",
    expectedRevisionId: html.revision.id,
  });
  assert.deepEqual(
    [htmlRoot.status, await htmlRoot.json(), htmlState.comments.length],
    [400, { error: "unknown_tab" }, 0],
    "a page refuses a tab it cannot hold",
  );
});

const mcpComments = (
  world: ReturnType<typeof workspace>,
  artifactId = CANVAS_ID,
  kind = "canvas",
  tabs: Readonly<Record<string, string>> = {},
) => {
  const comments: McpCommentRow[] = [];
  const backend = {
    caps: { maxArtifactBytes: 1_000_000, maxChunkBytes: 262_144, maxCommentBody: 4000, maxCommentQuote: 2000 },
    commentDocument: async (): Promise<McpCommentDocument> => ({
      id: artifactId,
      kind,
      ownerId: OWNER,
      access: "owner",
      deletedAt: null,
    }),
    documentOpen: async (
      _userId: string,
      _artifactId: string,
      tabId?: string,
    ): Promise<
      | { ok: true; value: { artifactId: string; kind: string; seq: number; text: string } }
      | { ok: false; kind: string; reason: string }
    > => {
      const tabText = tabId === undefined ? undefined : tabs[tabId];
      if (tabText !== undefined) return { ok: true, value: { artifactId, kind, seq: 1, text: tabText } };
      if (tabId !== undefined) return { ok: false, kind: "validation", reason: "unknown_tab" };
      const opened = await openDraft({ store: world.store, artifactStore: world.artifactStore, artifactId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      if ("doc" in opened.value) return { ok: false, kind: "validation", reason: "version_mismatch" };
      return { ok: true, value: { artifactId, kind, seq: opened.value.seq, text: opened.value.text } };
    },
    documentBlocks: async () => {
      const rows = await ensureBlocks({ store: world.store, artifactId });
      if (!rows.ok) return { ok: false as const, kind: rows.kind, reason: rows.reason };
      return {
        ok: true as const,
        value: rows.value.map((row) => ({
          blockId: row.blockId,
          kind: row.kind,
          ordinal: row.ordinal,
          line: row.line,
          endLine: row.endLine,
          hash: row.hash,
          seq: row.seq,
          rev: row.rev,
          intent: row.meta?.intent ?? null,
          deleted: row.deletedAt !== null,
        })),
      };
    },
    getRevisionBytes: async (input: { storageKey: string; maxBytes: number }) => {
      const stored = world.driver.objects.get(input.storageKey);
      return stored === undefined
        ? { ok: false as const, kind: "not_found", reason: "revision_not_found" }
        : { ok: true as const, value: { bytes: stored.bytes, sizeBytes: stored.bytes.length } };
    },
    findComment: async () => null,
    insertComment: async (_executor: unknown, input: McpCommentInsert): Promise<{ id: string }> => {
      const id = `comment-${comments.length + 1}`;
      comments.push({
        id,
        authorId: input.authorId,
        authorName: null,
        authorImage: null,
        anchor: input.anchor,
        body: input.body,
        parentId: input.parentId,
        tabId: input.tabId,
        resolvedAt: null,
        createdAt: NOW,
      });
      return { id };
    },
    listComments: async (): Promise<McpCommentRow[]> => [...comments],
    setCommentResolved: async (): Promise<undefined> => undefined,
    currentRevision: async () => ({
      id: world.revision.id,
      storageKey: world.revision.storageKey,
      sha256: world.revision.sha256,
    }),
    commentTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      try {
        return await run(undefined);
      } catch (error) {
        if (error instanceof McpRollback) return error.carried;
        throw error;
      }
    },
    selectReadRevision: async () => ({
      id: world.revision.id,
      revisionNumber: 1,
      storageKey: world.revision.storageKey,
      sha256: world.revision.sha256,
      sizeBytes: world.revision.sizeBytes,
      deletedAt: null,
      kind: "canvas",
      title: null,
    }),
    documentDraft: async () => {
      const opened = await openDraft({ store: world.store, artifactStore: world.artifactStore, artifactId });
      if (!opened.ok) return { ok: false as const, kind: opened.kind, reason: opened.reason };
      return {
        ok: true as const,
        value: { artifactId, kind, seq: opened.value.seq, text: opened.value.text },
      };
    },
  } as unknown as McpBackend;
  return { backend, comments };
};

type ToolResult = { isError?: boolean; content?: unknown };

const connect = async (backend: McpBackend) => {
  const server = createArtifactTools({ backend, requireScope: "artifacts:write", readScope: "artifacts:read" })({
    userId: OWNER,
    scopes: ["artifacts:write", "artifacts:read"],
  });
  const client = new Client({ name: "scene-comments-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return (name: string, args: Record<string, unknown>): Promise<ToolResult> =>
    client.callTool({ name, arguments: args }) as Promise<ToolResult>;
};

const payloadOf = (result: ToolResult): Record<string, unknown> => jsonPayloadOf(result);

test("the agent surface reloads an artboard anchor when the scene revision changes before insertion", async () => {
  const oldHtml = '<!doctype html><button data-testid="cta">Start free</button>';
  const newHtml = "<!doctype html><p>Replacement slide</p>";
  const oldAnchor = {
    kind: "artboard-point",
    boardId: "slide-html",
    htmlDigest: sceneArtboardDigest(oldHtml),
    selector: 'button[data-testid="cta"]',
    textHint: "",
    x: 0.4,
    y: 0.6,
    viewportWidth: 1280,
  };
  const deckScene = (html: string) => ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "slide-html",
        name: "HTML slide",
        x: 0,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        html,
        mode: "fixed",
      },
    ],
  });
  const world = workspace({
    kind: "deck",
    text: canonicalScene(deckScene(oldHtml) as unknown as Scene),
  });
  const deckId = "66666666-6666-4666-8666-666666666666";
  const { backend, comments } = mcpComments(world, deckId, "deck");
  let switched = false;
  const record = backend as unknown as Record<string, unknown>;
  record.selectReadRevision = async () => ({
    id: switched ? "revision-2" : "revision-1",
    revisionNumber: switched ? 2 : 1,
    storageKey: "key",
    sha256: "a".repeat(64),
    sizeBytes: 10,
    deletedAt: null,
    kind: "deck",
    title: null,
  });
  record.documentDraft = async () => {
    const text = canonicalScene(deckScene(switched ? newHtml : oldHtml) as unknown as Scene);
    switched = true;
    return { ok: true, value: { artifactId: deckId, kind: "deck", seq: 1, text } };
  };
  record.currentRevision = async () => ({
    id: switched ? "revision-2" : "revision-1",
    storageKey: "key",
    sha256: "a".repeat(64),
  });
  const callTool = await connect(backend);
  const refused = await callTool("artifact_add_comment", {
    artifactId: deckId,
    anchor: oldAnchor,
    body: "Stale slide anchor",
  });
  assert.equal(refused.isError, true, "the obsolete anchor is refused after reloading");
  assert.equal(payloadOf(refused).error, "revision_mismatch");
  assert.deepEqual(comments, [], "the refused anchor stores no root");
});

test("the agent surface refuses a board-point whose node the scene does not hold", async () => {
  const world = workspace({ kind: "canvas", text: canonicalScene(SCENE) });
  const { backend, comments } = mcpComments(world);
  const callTool = await connect(backend);
  const refused = await callTool("artifact_add_comment", {
    artifactId: CANVAS_ID,
    anchor: anchorOf({ nodeId: "node-unknown" }),
    body: "A pin",
  });
  assert.equal(refused.isError, true, "an anchor that points nowhere is a refusal");
  assert.equal(payloadOf(refused).error, "unknown_node", "the refusal names the reason");
  assert.deepEqual(comments, [], "the refusal stores no threaded row");
});

test("the agent surface accepts a live node and lists it un-orphaned", async () => {
  const world = workspace({ kind: "canvas", text: canonicalScene(SCENE) });
  const { backend, comments } = mcpComments(world);
  const callTool = await connect(backend);
  const accepted = await callTool("artifact_add_comment", { artifactId: CANVAS_ID, anchor: ANCHOR, body: "A pin" });
  assert.equal(accepted.isError ?? false, false, JSON.stringify(payloadOf(accepted)));
  assert.equal(comments.length, 1, "the accepted anchor is stored once");
  comments.push({
    id: "comment-lost",
    authorId: OWNER,
    authorName: null,
    authorImage: null,
    anchor: anchorOf({ nodeId: "node-unknown" }),
    body: "Lost",
    parentId: null,
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
  });
  const listed = payloadOf(await callTool("artifact_list_comments", { artifactId: CANVAS_ID }));
  const threads = listed.comments as ThreadPayload[];
  assert.deepEqual(
    threads.map((thread) => [thread.orphaned, thread.anchor]),
    [
      [false, ANCHOR],
      [true, anchorOf({ nodeId: "node-unknown" })],
    ],
    "each thread says whether its node is still in the current scene",
  );
});

test("the agent surface validates a block anchor against the live block index", async () => {
  const world = workspace({ kind: "markdown", text: MARKDOWN });
  const { backend, comments } = mcpComments(world, MARKDOWN_ID, "markdown");
  const callTool = await connect(backend);
  const opened = await openDraft({ store: world.store, artifactStore: world.artifactStore, artifactId: MARKDOWN_ID });
  assert.equal(opened.ok, true, "the seeded draft opens");
  const rows = await ensureBlocks({ store: world.store, artifactId: MARKDOWN_ID });
  assert.equal(rows.ok, true, JSON.stringify(rows));
  const paragraph = rows.ok ? rows.value.find((row) => row.deletedAt === null && row.kind === "paragraph") : undefined;
  assert.ok(paragraph !== undefined, "the seeded paragraph is one live block");
  const anchor = { kind: "block", blockId: paragraph.blockId, offset: 4, quotedText: "anchored" };
  const accepted = await callTool("artifact_add_comment", { artifactId: MARKDOWN_ID, anchor, body: "A note" });
  assert.equal(accepted.isError ?? false, false, JSON.stringify(payloadOf(accepted)));
  assert.deepEqual(
    comments.map((row) => row.anchor),
    [anchor],
    "the anchor that names a live block is stored once",
  );
  for (const [label, stale] of [
    ["a block the draft does not hold", { ...anchor, blockId: "b_deadbeef" }],
    ["a quote that is not at that offset", { ...anchor, offset: 0 }],
  ] as const) {
    const refused = await callTool("artifact_add_comment", {
      artifactId: MARKDOWN_ID,
      anchor: stale,
      body: "A note",
    });
    assert.equal(refused.isError, true, `${label} is a refusal`);
    assert.equal(payloadOf(refused).error, "unknown_block", `${label} names the reason`);
  }
  assert.equal(comments.length, 1, "a refused anchor stores no row");
});

test("the agent surface keeps a comment on the tab whose draft it quotes", async () => {
  const world = workspace({ kind: "markdown", text: MARKDOWN });
  const { backend, comments } = mcpComments(world, MARKDOWN_ID, "markdown", {
    metrics: "# Metrics\n\nThe counts land here.\n",
  });
  const callTool = await connect(backend);
  const mainAnchor = {
    kind: "text-range",
    startLine: 3,
    startCol: 5,
    endLine: 3,
    endCol: 22,
    quotedText: "anchored sentence",
  };
  const metricsAnchor = {
    kind: "text-range",
    startLine: 3,
    startCol: 5,
    endLine: 3,
    endCol: 21,
    quotedText: "counts land here",
  };
  const accepted = await callTool("artifact_add_comment", {
    artifactId: MARKDOWN_ID,
    anchor: metricsAnchor,
    body: "On metrics",
    tabId: "metrics",
  });
  assert.equal(accepted.isError ?? false, false, JSON.stringify(payloadOf(accepted)));
  assert.deepEqual(
    comments.map((row) => row.tabId),
    ["metrics"],
    "the root is stored on the tab it names",
  );
  const wrongTab = await callTool("artifact_add_comment", {
    artifactId: MARKDOWN_ID,
    anchor: mainAnchor,
    body: "On metrics",
    tabId: "metrics",
  });
  assert.equal(wrongTab.isError, true, "a quote the named tab does not hold is refused");
  assert.equal(payloadOf(wrongTab).error, "anchor_mismatch", "the refusal names the mismatch");
  const mainRoot = await callTool("artifact_add_comment", {
    artifactId: MARKDOWN_ID,
    anchor: mainAnchor,
    body: "On main",
  });
  assert.equal(mainRoot.isError ?? false, false, JSON.stringify(payloadOf(mainRoot)));
  assert.deepEqual(
    comments.map((row) => row.tabId),
    ["metrics", null],
    "a root with no tab is stored on the main tab",
  );

  const tabsOf = async (args: Record<string, unknown>): Promise<{ tabId: string | null }[]> =>
    payloadOf(await callTool("artifact_list_comments", { artifactId: MARKDOWN_ID, ...args })).comments as {
      tabId: string | null;
    }[];
  assert.deepEqual(
    (await tabsOf({ tabId: "metrics" })).map((thread) => thread.tabId),
    ["metrics"],
    "one tab answers only its own roots",
  );
  assert.deepEqual(
    (await tabsOf({ tabId: "main" })).map((thread) => thread.tabId),
    ["main"],
    "the main tab answers the roots that name no tab",
  );
  assert.deepEqual(
    (await tabsOf({})).map((thread) => thread.tabId),
    ["metrics", "main"],
    "with no tab named every root is labelled with its tab",
  );

  const canvas = workspace({ kind: "canvas", text: canonicalScene(SCENE) });
  const canvasTool = await connect(mcpComments(canvas).backend);
  for (const [label, name, args] of [
    ["listing", "artifact_list_comments", { artifactId: CANVAS_ID, tabId: "main" }],
    ["adding", "artifact_add_comment", { artifactId: CANVAS_ID, anchor: ANCHOR, body: "A pin", tabId: "main" }],
  ] as const) {
    const refused = await canvasTool(name, args);
    assert.equal(refused.isError, true, `${label} with a tab on a canvas is a refusal`);
    assert.deepEqual(
      payloadOf(refused),
      {
        error: "unknown_tab",
        message: "document_has_no_tabs",
        artifactId: CANVAS_ID,
        kind: "canvas",
        guide: "refusal.unknown_tab",
      },
      `${label} names the reason`,
    );
  }
});

const INTERIOR_FRAME = "frame-live";
const INTERIOR_SCENE: SceneV2 = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: INTERIOR_FRAME,
      name: "Live",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      mode: "fluid",
      html: "<!doctype html><html><body><h1>Start free</h1></body></html>",
    },
  ],
};
const INTERIOR_ANCHOR = {
  kind: "interior-point",
  frameId: INTERIOR_FRAME,
  nodeId: "0/1/0",
  tag: "h1",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};

const callAt = (app: Hono, path: string, method: "GET" | "POST", body?: unknown): Promise<Response> =>
  Promise.resolve(
    app.request(path, {
      method,
      headers: { "x-artiflow-principal": PRINCIPAL, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

test("an interior anchor names its frame and element, reads back unchanged and gains no orphan list", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const app = commentsApp(world, commentWorld("canvas", CANVAS_ID, world.store.revision));
  const created = await call(app, CANVAS_ID, "POST", {
    anchor: INTERIOR_ANCHOR,
    body: "A pin inside the element",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(created.status, 201, await created.text());
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.canComment, true);
  assert.deepEqual(body.comments[0]?.anchor, INTERIOR_ANCHOR, "the element path, digest and point survive");
  assert.deepEqual(
    Object.keys(body.comments[0] ?? {}).sort(),
    [
      "anchor",
      "author",
      "authorId",
      "body",
      "canDelete",
      "createdAt",
      "id",
      "orphaned",
      "replies",
      "resolvedAt",
      "tabId",
    ],
    "the interior thread is a normal thread",
  );
});

test("an interior anchor without the element tag is refused as malformed", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  const { tag: _tag, ...withoutTag } = INTERIOR_ANCHOR;
  const response = await call(app, CANVAS_ID, "POST", {
    anchor: withoutTag,
    body: "Missing the tag",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid_anchor" });
  assert.deepEqual(state.comments, [], "a malformed anchor writes no row");
});

test("an interior anchor refuses an unknown frame or a frame without an artboard", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  const app = commentsApp(world, state);
  const unknownFrame = await call(app, CANVAS_ID, "POST", {
    anchor: { ...INTERIOR_ANCHOR, frameId: "frame-gone" },
    body: "Refused",
  });
  assert.equal(unknownFrame.status, 400);
  assert.deepEqual(await unknownFrame.json(), { error: "unknown_frame" });
  const withoutArtboard = canvasWorld();
  const plain = commentWorld("canvas", CANVAS_ID, withoutArtboard.store.revision);
  const plainApp = commentsApp(withoutArtboard, plain);
  const noSource = await call(plainApp, CANVAS_ID, "POST", {
    anchor: { ...INTERIOR_ANCHOR, frameId: FRAME },
    body: "Refused",
  });
  assert.equal(noSource.status, 400);
  assert.deepEqual(await noSource.json(), { error: "unknown_source" });
  assert.deepEqual(state.comments, [], "a refused anchor writes no row");
  assert.deepEqual(plain.comments, [], "a refused anchor writes no row");
});

test("two comments on the same element at different points coexist and replies stay in their thread", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const app = commentsApp(world, commentWorld("canvas", CANVAS_ID, world.store.revision));
  const first = await call(app, CANVAS_ID, "POST", {
    anchor: { ...INTERIOR_ANCHOR, point: { x: 0.2, y: 0.3 } },
    body: "Top left",
    expectedRevisionId: world.store.revision.id,
  });
  const second = await call(app, CANVAS_ID, "POST", {
    anchor: { ...INTERIOR_ANCHOR, point: { x: 0.8, y: 0.7 } },
    body: "Bottom right",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  const rootId = ((await second.json()) as { id: string }).id;
  const reply = await call(app, CANVAS_ID, "POST", { body: "A reply", parentId: rootId });
  assert.equal(reply.status, 201, await reply.text());
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.comments.length, 2, "both comments are kept");
  assert.deepEqual(
    body.comments.map((thread) => (thread.anchor as { point: unknown }).point),
    [
      { x: 0.2, y: 0.3 },
      { x: 0.8, y: 0.7 },
    ],
    "each comment keeps its own point",
  );
  assert.deepEqual(
    body.comments.map((thread) => thread.replies.length),
    [0, 1],
    "the reply lands in the thread it answered",
  );
});

test("without comment permission the server refuses creation and hides interior threads", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  state.doc.access = "reader";
  const app = commentsApp(world, state);
  const refused = await call(app, CANVAS_ID, "POST", {
    anchor: INTERIOR_ANCHOR,
    body: "Not allowed",
    expectedRevisionId: world.store.revision.id,
  });
  assert.equal(refused.status, 403, "the reader cannot create an interior comment");
  assert.deepEqual(await refused.json(), { error: "forbidden" });
  state.comments.push({
    id: "comment-one",
    authorId: OWNER,
    authorName: "Ann",
    authorImage: null,
    anchor: INTERIOR_ANCHOR,
    body: "Hidden from the reader",
    parentId: null,
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
    artifactId: CANVAS_ID,
  });
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.canComment, false);
  assert.deepEqual(body.comments, [], "the reader sees no interior pins or threads");
});

test("an interior anchor whose frame is gone is redacted instead of exposed", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const state = commentWorld("canvas", CANVAS_ID, world.store.revision);
  state.comments.push({
    id: "comment-one",
    authorId: OWNER,
    authorName: "Ann",
    authorImage: null,
    anchor: { ...INTERIOR_ANCHOR, frameId: "frame-gone" },
    body: "The frame was removed",
    parentId: null,
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
    artifactId: CANVAS_ID,
  });
  const app = commentsApp(world, state);
  const thread = (await listed(app, CANVAS_ID)).comments[0];
  assert.equal(
    (thread?.anchor as { nodeId?: string } | undefined)?.nodeId,
    "(hidden)",
    "the element locator is redacted",
  );
  assert.deepEqual(
    Object.keys(thread ?? {}).sort(),
    [
      "anchor",
      "author",
      "authorId",
      "body",
      "canDelete",
      "createdAt",
      "id",
      "orphaned",
      "replies",
      "resolvedAt",
      "tabId",
    ],
    "a redacted interior thread is still a normal thread",
  );
});

test("resolving an interior thread is idempotent, keeps the thread as history and touches no publication state", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const app = commentsApp(world, commentWorld("canvas", CANVAS_ID, world.store.revision));
  const created = await call(app, CANVAS_ID, "POST", {
    anchor: INTERIOR_ANCHOR,
    body: "Resolve me",
    expectedRevisionId: world.store.revision.id,
  });
  const id = ((await created.json()) as { id: string }).id;
  const path = `${pathOf(CANVAS_ID)}/${id}/resolve`;
  const first = await callAt(app, path, "POST");
  const second = await callAt(app, path, "POST");
  assert.equal(first.status, 200, await first.text());
  assert.equal(second.status, 200, "resolving an already resolved thread is not an error");
  const body = await listed(app, CANVAS_ID);
  assert.equal(body.comments.length, 1, "the thread is kept as history");
  assert.notEqual(body.comments[0]?.resolvedAt, null, "and it reads as resolved");
  assert.equal(world.store.operations.length, 0, "resolving writes no publication operation");
});

test("the published design draws an interior thread as a node pin and never draws a redacted one", async () => {
  const world = canvasWorld(INTERIOR_SCENE);
  const scene = await draftScene(world.store);
  const request = {
    nonce: "design-request-nonce",
    canComment: true,
    commentsEndpoint: `/api/artifacts/${CANVAS_ID}/comments`,
    expectedRevisionId: world.store.revision.id,
    designId: CANVAS_ID,
    designTitle: "Design",
  };
  const embedded = (document: string): string =>
    [...document.matchAll(/data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)/g)]
      .map((match) => Buffer.from(match[1] ?? "", "base64").toString("utf8"))
      .join("\n");
  const document = embedded(
    renderSceneDocument(
      scene,
      INTERIOR_FRAME,
      undefined,
      [{ id: "comment-one", anchor: INTERIOR_ANCHOR }],
      "canvas",
      {},
      CANVAS_RENDER_VIEW,
      request,
    ),
  );
  assert.ok(document.includes('"nodeId":"0/1/0"'), "the element pin reaches the artboard bridge");
  assert.ok(document.includes('"x":0.4'), "the point inside the element reaches the bridge");
  assert.ok(document.includes('title: "Comment " + pin.number'), "an interior pin is a comment, not a change request");

  const redacted = embedded(
    renderSceneDocument(
      scene,
      INTERIOR_FRAME,
      undefined,
      [{ id: "comment-two", anchor: { ...INTERIOR_ANCHOR, nodeId: "(hidden)" } }],
      "canvas",
      {},
      CANVAS_RENDER_VIEW,
      request,
    ),
  );
  assert.equal(redacted.includes('"nodeId":"(hidden)"'), false, "a redacted anchor never names an element");

  const reader = embedded(
    renderSceneDocument(
      scene,
      INTERIOR_FRAME,
      undefined,
      [{ id: "comment-three", anchor: INTERIOR_ANCHOR }],
      "canvas",
      {},
      CANVAS_RENDER_VIEW,
      { ...request, canComment: false },
    ),
  );
  assert.equal(reader.includes('"nodeId":"0/1/0"'), false, "a reader without comment permission sees no pin");
});

test("the agent surface refuses a comment when the current revision is missing", async () => {
  const world = workspace({ kind: "markdown", text: MARKDOWN });
  const { backend, comments } = mcpComments(world, MARKDOWN_ID, "markdown");
  const withoutRevision: McpBackend = { ...backend, currentRevision: async () => undefined as never };
  const callTool = await connect(withoutRevision);
  const result = await callTool("artifact_add_comment", {
    artifactId: MARKDOWN_ID,
    anchor: { kind: "text-range", startLine: 3, startCol: 5, endLine: 3, endCol: 22, quotedText: "anchored sentence" },
    body: "A note",
  });
  assert.equal(result.isError, true);
  assert.equal(payloadOf(result).error, "not_found");
  assert.equal(payloadOf(result).message, "revision_not_found");
  assert.deepEqual(comments, []);
});
