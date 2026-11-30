import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Hono } from "hono";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/adapters/storage/s3.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";

const DESIGN_ID = "design-one";
const VIEWER = "viewer-one";
const HOME_HTML = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const HOME_DIGEST = sceneArtboardDigest(HOME_HTML);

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
      html: HOME_HTML,
      mode: "fixed",
      page: FIXTURE_PAGE.id,
    },
  ],
} as unknown as Scene;

const ANCHOR = {
  kind: "artboard-point",
  boardId: "frame-a",
  htmlDigest: HOME_DIGEST,
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};

const ROW = {
  id: "comment-one",
  artifactId: DESIGN_ID,
  authorId: VIEWER,
  authorName: "Ann",
  authorImage: null,
  parentId: null,
  anchor: ANCHOR,
  body: "Change the label",
  resolvedAt: null,
  resolvedBy: null,
  revisionId: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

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

async function afterListing(
  sourceAccessible: boolean,
  viewerScene: Scene = SCENE,
): Promise<{ canComment: boolean; threads: unknown[] }> {
  const bytes = Buffer.from(canonicalScene(viewerScene), "utf8");
  const artifact = {
    id: DESIGN_ID,
    title: "Shared version picker",
    kind: "canvas",
    storageKey: newRevisionStorageKey(),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    revisionNumber: 1,
  };
  const source = sourceAccessible
    ? [{ id: DESIGN_ID, ownerId: "owner", kind: "canvas", access: "reader", deletedAt: null }]
    : [];
  const database = {
    db: queryBuilder([[artifact], [{ access: "commenter" }], [ROW], source]),
  } as unknown as Database;
  const storage = {
    client: {
      send: async (command: { constructor: { name: string } }): Promise<unknown> => {
        if (command.constructor.name === "HeadObjectCommand") return { ContentLength: bytes.length };
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield bytes;
          })(),
        };
      },
    },
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  } as unknown as Storage;
  const app = new Hono();
  app.route(
    "/",
    createLibraryApp({
      database,
      auth: { api: { getSession: async () => ({ user: { id: VIEWER } }) } } as never,
      storage,
    }),
  );
  const response = await app.request(`/artifact/${DESIGN_ID}/comments`, { headers: { cookie: "session=one" } });
  assert.equal(response.status, 200);
  return (await response.json()) as { canComment: boolean; threads: unknown[] };
}

test("a reader of the design reads the artboard locator raw", async () => {
  const { canComment, threads } = await afterListing(true);
  assert.equal(canComment, true, "the design permission still allows commenting");
  assert.deepEqual((threads[0] as { anchor: unknown }).anchor, ANCHOR);
  assert.equal(
    (threads[0] as { body: string }).body,
    "Change the label",
    "the person's own words travel with the thread",
  );
});

test("the locator keeps the geometry that places the request on the artboard", async () => {
  const { threads } = await afterListing(true);
  const anchor = (threads[0] as { anchor: { x: number; y: number; viewportWidth: number } }).anchor;
  assert.deepEqual([anchor.x, anchor.y, anchor.viewportWidth], [ANCHOR.x, ANCHOR.y, ANCHOR.viewportWidth]);
});

const repinned: Scene = {
  ...SCENE,
  frames: [{ ...SCENE.frames[0]!, html: `${HOME_HTML}<!-- second take -->` } as Scene["frames"][number]],
};

const withoutFrame: Scene = { ...SCENE, frames: [] };

test("a frame whose html changed still shows the locator it captured", async () => {
  const { threads } = await afterListing(true, repinned);
  assert.deepEqual((threads[0] as { anchor: unknown }).anchor, ANCHOR);
});

test("a frame that no longer exists redacts the locator even for a reader with access", async () => {
  const { threads } = await afterListing(true, withoutFrame);
  assert.deepEqual((threads[0] as { anchor: { selector: string } }).anchor, {
    ...ANCHOR,
    selector: "",
    textHint: "(hidden)",
  });
});
