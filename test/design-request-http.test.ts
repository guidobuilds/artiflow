import assert from "node:assert/strict";
import { test } from "node:test";

import { Hono } from "hono";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import type { DocumentStore } from "../apps/api/src/domain/documents/service.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";

const DESIGN_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const VIEWER = "44444444-4444-4444-8444-444444444444";
const DESIGN_REVISION = "55555555-5555-4555-8555-555555555555";
const HTML_A = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const HTML_B = "<!doctype html><html><body><p>Other proposal</p></body></html>";
const DIGEST_A = sceneArtboardDigest(HTML_A);
const STALE_DIGEST = sceneArtboardDigest("<!doctype html><html><body><p>Stale</p></body></html>");

const ARTBOARD_ANCHOR = {
  kind: "artboard-point",
  boardId: "frame-a",
  htmlDigest: DIGEST_A,
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};

const SCENE = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "frame-a",
      name: "Variant A",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      html: HTML_A,
      mode: "fixed",
      page: FIXTURE_PAGE.id,
    },
    {
      id: "frame-b",
      name: "Variant B",
      x: 400,
      y: 0,
      w: 400,
      h: 300,
      html: HTML_B,
      mode: "fixed",
      page: FIXTURE_PAGE.id,
    },
  ],
} as unknown as Scene;

type Query = Promise<unknown> & {
  from: () => Query;
  leftJoin: () => Query;
  innerJoin: () => Query;
  where: () => Query;
  orderBy: () => Query;
  limit: () => Query;
  for: () => Query;
  $dynamic: () => Query;
};

const queryBuilder = (results: readonly unknown[]) => {
  let next = 0;
  const chain = (): Query => {
    const query: Query = Object.assign(
      Promise.resolve().then(() => results[next++]),
      {
        from: () => query,
        leftJoin: () => query,
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        limit: () => query,
        for: () => query,
        $dynamic: () => query,
      },
    );
    return query;
  };
  return { select: chain };
};

const documents = (scene: Scene): DocumentStore =>
  ({
    readArtifact: async () => ({
      artifactId: DESIGN_ID,
      kind: "canvas",
      publishedSeq: 1,
      currentRevisionId: DESIGN_REVISION,
      revisionCount: 1,
      latestSnapshot: null,
    }),
    readDraft: async () => ({
      artifactId: DESIGN_ID,
      seq: 1,
      formatVersion: SCENE_FORMAT_VERSION,
      state: { scene },
      updatedByUserId: VIEWER,
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
  }) as unknown as DocumentStore;

type Outcome = { status: number; body: unknown; inserted: Record<string, unknown>[]; reads: number };

async function post(
  input: {
    access?: string;
    source?: { kind: string } | null;
    anchor?: unknown;
    scene?: Scene;
  } = {},
): Promise<Outcome> {
  const access = input.access ?? "commenter";
  const source = input.source === undefined ? { kind: "html" } : input.source;
  const results: unknown[] = [
    [{ id: DESIGN_ID, ownerId: "owner-1", kind: "canvas", access, deletedAt: null }],
    [{ id: DESIGN_REVISION, storageKey: "key", sha256: "a".repeat(64) }],
    source === null
      ? []
      : [{ id: SOURCE_ID, ownerId: "owner-1", kind: source.kind, access: "reader", deletedAt: null }],
  ];
  const inserted: Record<string, unknown>[] = [];
  const db = {
    ...queryBuilder(results),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          inserted.push(values);
          return [{ id: "new-comment" }];
        },
      }),
    }),
  };
  let reads = 0;
  const storage = {
    client: {
      send: async () => {
        reads += 1;
        throw new Error("the request path must not read artifact bytes");
      },
    },
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  } as unknown as Storage;
  const app = new Hono();
  app.route(
    "/",
    createCommentsApp({
      database: { db } as unknown as Database,
      auth: {} as never,
      storage,
      publicOrigin: "https://app.test",
      principal: true,
      documentStore: documents(input.scene ?? SCENE),
    }),
  );
  const response = await app.request(`/api/artifacts/${DESIGN_ID}/comments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-artiflow-principal": JSON.stringify({ userId: VIEWER, scopes: [] }),
    },
    body: JSON.stringify({
      anchor: input.anchor ?? ARTBOARD_ANCHOR,
      body: "Please change the label",
      expectedRevisionId: DESIGN_REVISION,
    }),
  });
  return { status: response.status, body: await response.json(), inserted, reads };
}

test("a commenter with source access records a request anchored to the artboard and its pinned revision", async () => {
  const outcome = await post();
  assert.equal(outcome.status, 201);
  assert.deepEqual(outcome.body, { id: "new-comment" });
  assert.deepEqual(outcome.inserted[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(outcome.inserted[0]?.revisionId, DESIGN_REVISION);
  assert.equal(outcome.reads, 0, "the request never reads artifact bytes");
});

test("a reader who cannot comment cannot create a request", async () => {
  const outcome = await post({ access: "reader" });
  assert.equal(outcome.status, 403);
  assert.deepEqual(outcome.inserted, []);
});

test("an artboard that lives in the scene anchors a request without any artifact row", async () => {
  const outcome = await post({ source: null });
  assert.equal(outcome.status, 201, "the artboard html travels in the scene, not through a source artifact");
  assert.deepEqual(outcome.inserted[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(outcome.reads, 0, "the request still never reads artifact bytes");
});

test("a request that names a retired source revision is refused by name", async () => {
  const retired = { ...ARTBOARD_ANCHOR, htmlDigest: undefined, revisionId: "33333333-3333-4333-8333-333333333333" };
  const outcome = await post({ anchor: retired });
  assert.equal(outcome.status, 400);
  assert.deepEqual(outcome.body, { error: "unknown_source" });
  assert.deepEqual(outcome.inserted, []);
});

test("a request pinned to another source revision needs a new target", async () => {
  const outcome = await post({ anchor: { ...ARTBOARD_ANCHOR, htmlDigest: STALE_DIGEST } });
  assert.equal(outcome.status, 400);
  assert.deepEqual(outcome.body, { error: "revision_mismatch" });
  assert.deepEqual(outcome.inserted, []);
});

test("a request that names a missing frame or a frame without an artboard is refused", async () => {
  const missing = await post({ anchor: { ...ARTBOARD_ANCHOR, boardId: "frame-missing" } });
  assert.deepEqual(missing.body, { error: "unknown_frame" });
  const plain = await post({
    anchor: { ...ARTBOARD_ANCHOR, boardId: "frame-plain" },
    scene: {
      ...SCENE,
      frames: [...SCENE.frames, { id: "frame-plain", name: "Plain", x: 0, y: 600, w: 200, h: 200, nodes: [] }],
    },
  });
  assert.deepEqual(plain.body, { error: "unknown_source" });
  assert.deepEqual(plain.inserted, []);
});

test("a request with an invalid locator never reaches the database", async () => {
  const outcome = await post({ anchor: { ...ARTBOARD_ANCHOR, x: 1.5 } });
  assert.equal(outcome.status, 400);
  assert.deepEqual(outcome.body, { error: "invalid_anchor" });
  assert.deepEqual(outcome.inserted, []);
});

test("an artboard anchor is only accepted for a canvas", async () => {
  const outcome = await post({ access: "owner" });
  assert.equal(outcome.status, 201, "an owner may request as well");
  assert.equal(outcome.inserted.length, 1);
});

const ROW = {
  id: "thread-artboard",
  artifactId: DESIGN_ID,
  authorId: VIEWER,
  authorName: "Ann",
  authorImage: null,
  parentId: null,
  anchor: ARTBOARD_ANCHOR,
  body: "Please change the label",
  resolvedAt: null,
  resolvedBy: null,
  revisionId: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

async function listThreads(
  sourceAccess: "html" | "markdown" | null,
  viewerScene: Scene = SCENE,
): Promise<{
  status: number;
  body: { canComment: boolean; comments: { anchor: unknown; body: string }[] };
  reads: number;
}> {
  const results: unknown[] = [
    [{ id: DESIGN_ID, ownerId: "owner-1", kind: "canvas", access: "commenter", deletedAt: null }],
    [ROW],
    sourceAccess === null
      ? []
      : [{ id: SOURCE_ID, ownerId: "owner-1", kind: sourceAccess, access: "reader", deletedAt: null }],
  ];
  const db = { ...queryBuilder(results), transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db) };
  let reads = 0;
  const storage = {
    client: {
      send: async () => {
        reads += 1;
        throw new Error("the comments listing must not read artifact bytes");
      },
    },
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  } as unknown as Storage;
  const app = new Hono();
  app.route(
    "/",
    createCommentsApp({
      database: { db } as unknown as Database,
      auth: {} as never,
      storage,
      publicOrigin: "https://app.test",
      principal: true,
      documentStore: documents(viewerScene),
    }),
  );
  const response = await app.request(`/api/artifacts/${DESIGN_ID}/comments`, {
    headers: { "x-artiflow-principal": JSON.stringify({ userId: VIEWER, scopes: [] }) },
  });
  return {
    status: response.status,
    body: (await response.json()) as { canComment: boolean; comments: { anchor: unknown; body: string }[] },
    reads,
  };
}

test("the comments route lists the artboard anchor for a viewer who can read the source", async () => {
  const listed = await listThreads("html");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.canComment, true);
  assert.deepEqual(listed.body.comments[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(listed.reads, 0, "listing an anchor never reads the source bytes");
});

test("the comments route lists the locator the artboard captured without reading any artifact", async () => {
  const listed = await listThreads(null);
  assert.equal(listed.status, 200, "a design reader still reads the thread");
  assert.deepEqual(listed.body.comments[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(listed.body.comments[0]?.body, "Please change the label", "the person's own words stay");
  assert.equal(listed.reads, 0, "the locator lives with the artboard, never in artifact bytes");
});

test("an artifact row of another kind never gates the locator of an inline artboard", async () => {
  const listed = await listThreads("markdown");
  assert.deepEqual(listed.body.comments[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(listed.reads, 0, "no source row is consulted for an inline artboard");
});

const repinnedScene: Scene = {
  ...SCENE,
  frames: [
    {
      ...(SCENE.frames[0] as unknown as { html: string }),
      html: `${HTML_B}<!-- changed -->`,
    } as unknown as Scene["frames"][number],
  ],
};

const framelessScene: Scene = { ...SCENE, frames: [] };

test("a repinned frame lists the locator it captured without any artifact row", async () => {
  const listed = await listThreads(null, repinnedScene);
  assert.deepEqual(listed.body.comments[0]?.anchor, ARTBOARD_ANCHOR);
  assert.equal(listed.reads, 0, "listing an anchor never reads the source bytes");
});

test("a repinned frame with a source row still lists the anchor raw", async () => {
  const listed = await listThreads("html", repinnedScene);
  assert.deepEqual(listed.body.comments[0]?.anchor, ARTBOARD_ANCHOR);
});

test("a frame that no longer exists redacts the locator even for a reader with source access", async () => {
  const listed = await listThreads("html", framelessScene);
  assert.deepEqual(listed.body.comments[0]?.anchor, { ...ARTBOARD_ANCHOR, selector: "", textHint: "(hidden)" });
  assert.equal(listed.reads, 0, "an unresolvable frame never pays for a source read");
});
