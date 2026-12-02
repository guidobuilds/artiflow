import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Hono } from "hono";

import { canonicalScene, type Scene } from "@artiflow/domain/scene";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { artifactRevisions, artifacts } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { createLinksV1App } from "../apps/api/src/routes/v1/links.ts";

const CANVAS = "11111111-1111-4111-8111-111111111111";
const PAGE = "22222222-2222-4222-8222-222222222222";
const FOREIGN = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const REV_NEW = "66666666-6666-4666-8666-666666666666";
const REV_OLD = "77777777-7777-4777-8777-777777777777";
const REV_PAGE = "88888888-8888-4888-8888-888888888888";
const NOW = new Date("2026-02-14T10:00:00.000Z");
const origin = "https://artifacts.example";
const READ_PRINCIPAL = JSON.stringify({ userId: OWNER, scopes: ["artifacts:read"] });

const SCENE: Scene = {
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Store" }],
  frames: [
    {
      id: "checkout",
      name: "Checkout",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      page: "page-1",
      nodes: [{ id: "node-live", type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#ffffff" }],
    },
  ],
  nodes: [],
};

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type ArtifactRow = {
  id: string;
  ownerId: string;
  kind: string;
  title: string | null;
  currentRevisionId: string | null;
  deletedAt: Date | null;
  observedSizeBytes: number | null;
  publishedSeq: number;
};

type RevisionRow = {
  id: string;
  artifactId: string;
  revision: number;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  createdAt: Date;
};

type World = {
  artifacts: Map<string, ArtifactRow>;
  revisions: RevisionRow[];
  objects: Map<string, Uint8Array>;
};

const CANVAS_KEY = "artifacts/canvas-1";
const CANVAS_OLD_KEY = "artifacts/canvas-0";
const PAGE_KEY = "artifacts/page-1";

function seed(): World {
  const world: World = { artifacts: new Map(), revisions: [], objects: new Map() };
  const sceneBytes = new TextEncoder().encode(canonicalScene(SCENE));
  const pageBytes = new TextEncoder().encode("<!doctype html><h1>Landing</h1>");
  world.objects.set(CANVAS_KEY, sceneBytes);
  world.objects.set(CANVAS_OLD_KEY, sceneBytes);
  world.objects.set(PAGE_KEY, pageBytes);
  world.revisions.push(
    {
      id: REV_NEW,
      artifactId: CANVAS,
      revision: 2,
      sizeBytes: sceneBytes.length,
      sha256: digestOf(sceneBytes),
      storageKey: CANVAS_KEY,
      createdAt: NOW,
    },
    {
      id: REV_OLD,
      artifactId: CANVAS,
      revision: 1,
      sizeBytes: sceneBytes.length,
      sha256: digestOf(sceneBytes),
      storageKey: CANVAS_OLD_KEY,
      createdAt: NOW,
    },
    {
      id: REV_PAGE,
      artifactId: PAGE,
      revision: 1,
      sizeBytes: pageBytes.length,
      sha256: digestOf(pageBytes),
      storageKey: PAGE_KEY,
      createdAt: NOW,
    },
  );
  world.artifacts.set(CANVAS, {
    id: CANVAS,
    ownerId: OWNER,
    kind: "canvas",
    title: "Store design",
    publishedSeq: 0,
    currentRevisionId: REV_NEW,
    deletedAt: null,
    observedSizeBytes: sceneBytes.length,
  });
  world.artifacts.set(PAGE, {
    id: PAGE,
    ownerId: OWNER,
    kind: "html",
    title: "Landing",
    publishedSeq: 0,
    currentRevisionId: REV_PAGE,
    deletedAt: null,
    observedSizeBytes: pageBytes.length,
  });
  world.artifacts.set(FOREIGN, {
    id: FOREIGN,
    ownerId: OTHER,
    kind: "canvas",
    title: "Theirs",
    publishedSeq: 0,
    currentRevisionId: REV_NEW,
    deletedAt: null,
    observedSizeBytes: sceneBytes.length,
  });
  return world;
}

const dialect = new PgDialect();

class SelectChain<T> extends Promise<T> {
  readonly joins = new Set<unknown>();
  readonly joinExprs: unknown[] = [];
  table: unknown = null;
  compiled: { sql: string; params: unknown[] } = { sql: "", params: [] };

  from(table: unknown): this {
    this.table = table;
    return this;
  }

  leftJoin(table: unknown, expression?: unknown): this {
    this.joins.add(table);
    if (expression !== undefined) this.joinExprs.push(expression);
    return this;
  }

  innerJoin(table: unknown): this {
    this.joins.add(table);
    return this;
  }

  where(expression: unknown): this {
    this.compiled = dialect.sqlToQuery(expression as SQL);
    return this;
  }

  limit(): this {
    return this;
  }

  for(): this {
    return this;
  }
}

const joinParamsOf = (query: SelectChain<unknown[]>): string[] =>
  query.joinExprs.flatMap((expression) => dialect.sqlToQuery(expression as SQL).params.map((value) => String(value)));

function fakeDatabase(world: World): Database {
  const select = (): SelectChain<unknown[]> => {
    let query!: SelectChain<unknown[]>;
    query = new SelectChain<unknown[]>((resolve) => {
      queueMicrotask(() => resolve(rows(query)));
    });
    return query;
  };

  const rows = (query: SelectChain<unknown[]>): unknown[] => {
    const where = query.compiled.params.map((value) => String(value));
    const pinned = joinParamsOf(query).find((value) => value !== "null") ?? "null";
    const artifactId = where[0] ?? "";
    if (query.table === artifacts && query.joins.has(artifactRevisions)) {
      const artifact = world.artifacts.get(artifactId);
      const ownerId = where[1];
      if (!artifact || artifact.ownerId !== ownerId) return [];
      const revisionId = pinned === "null" ? artifact.currentRevisionId : pinned;
      const revision = world.revisions.find((row) => row.id === revisionId);
      return [
        {
          id: revision?.id ?? null,
          revisionNumber: revision?.revision ?? null,
          sha256: revision?.sha256 ?? null,
          sizeBytes: revision?.sizeBytes ?? null,
          storageKey: revision?.storageKey ?? null,
          deletedAt: artifact.deletedAt,
          kind: artifact.kind,
          title: artifact.title,
        },
      ];
    }
    if (query.table === artifactRevisions) {
      if (query.compiled.sql.includes('"storageKey"'))
        return world.revisions.filter((row) => row.storageKey === where[0]).map((row) => ({ sha256: row.sha256 }));
      return world.revisions.filter((row) => where.includes(row.id));
    }
    return [];
  };

  const db = {
    select,
    insert: () => ({
      values: () => ({ onConflictDoNothing: () => ({ returning: async () => [] }) }),
    }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  return { db } as unknown as Database;
}

function fakeStorage(world: World): Storage {
  const providerError = (status: number): Error =>
    Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
      const name = command.constructor.name;
      const key = String(command.input.Key ?? "");
      const stored = world.objects.get(key);
      if (name === "HeadObjectCommand") {
        if (!stored) throw providerError(404);
        return { ContentLength: stored.length };
      }
      if (name === "GetObjectCommand") {
        if (!stored) throw providerError(404);
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield stored;
          })(),
        };
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return {
    client: client as unknown as Storage["client"],
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
  };
}

const appOf = (world: World): Hono => {
  const app = new Hono();
  app.route(
    "/",
    createLinksV1App({ database: fakeDatabase(world), storage: fakeStorage(world), publicOrigin: origin }),
  );
  return app;
};

const call = (app: Hono, link: string, principal = READ_PRINCIPAL): Promise<Response> =>
  Promise.resolve(
    app.request(`/api/links/resolve?link=${encodeURIComponent(link)}`, {
      method: "GET",
      headers: { "x-artiflow-principal": principal },
    }),
  );

const json = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

test("a viewer link resolves its artifact, pinned revision, artboard and page with names", async () => {
  const world = seed();
  const link = `/artifact/${CANVAS}?revision=${REV_OLD}&frame=checkout&page=page-1&view=focus&width=1280`;
  const response = await call(appOf(world), link);
  console.error("BODY", response.status, JSON.stringify(await response.clone().json()));
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.artifactId, CANVAS);
  assert.equal(body.title, "Store design");
  assert.equal(body.kind, "canvas");
  assert.equal(body.revisionId, REV_OLD);
  assert.equal(body.revisionNumber, 1);
  assert.equal(body.pinnedRevision, true);
  assert.equal(body.url, `${origin}/artifact/${CANVAS}`);
  assert.deepEqual(body.target, {
    view: "focus",
    width: 1280,
    frame: { id: "checkout", name: "Checkout" },
    page: { id: "page-1", name: "Store" },
  });
  assert.equal(body.missing, null);
  assert.equal(typeof body.link, "string");
});

test("a link that names an artboard the scene no longer holds answers missing and opens nothing", async () => {
  const world = seed();
  const response = await call(appOf(world), `/artifact/${CANVAS}?frame=gone`);
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.missing, "artboard");
  assert.equal((body.target as { frame: unknown }).frame, null);
  assert.equal(body.revisionId, REV_NEW);
  assert.equal(body.pinnedRevision, false);
});

test("a Page artifact names no artboard, so a frame in its link is a missing artboard", async () => {
  const world = seed();
  const response = await call(appOf(world), `/artifact/${PAGE}?frame=checkout`);
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.target, null);
  assert.equal(body.missing, "artboard");
});

test("a link that is not an /artifact path is invalid_link with its reason and a 400", async () => {
  const response = await call(appOf(seed()), "/s/abc");
  assert.equal(response.status, 400);
  assert.deepEqual(await json(response), { error: "invalid_link", message: "not_an_artifact_link" });
});

test("an artifact someone else owns is not_found and names nothing", async () => {
  const response = await call(appOf(seed()), `/artifact/${FOREIGN}`);
  assert.equal(response.status, 404);
  assert.deepEqual(await json(response), {
    error: "not_found",
    message: "link_target_not_visible",
    artifactId: FOREIGN,
    revisionId: null,
  });
});

test("a pinned revision the artifact lacks is revision_not_found", async () => {
  const missing = "99999999-9999-4999-8999-999999999999";
  const response = await call(appOf(seed()), `/artifact/${CANVAS}?revision=${missing}`);
  assert.equal(response.status, 404);
  assert.deepEqual(await json(response), {
    error: "not_found",
    message: "revision_not_found",
    artifactId: CANVAS,
    revisionId: missing,
  });
});

test("resolving is read-only: no revision and no stored object is written", async () => {
  const world = seed();
  const revisions = world.revisions.length;
  const objects = world.objects.size;
  await call(appOf(world), `/artifact/${CANVAS}?frame=checkout`);
  assert.equal(world.revisions.length, revisions);
  assert.equal(world.objects.size, objects);
});

test("a credential without artifacts:read is refused before anything is read", async () => {
  const response = await call(
    appOf(seed()),
    `/artifact/${CANVAS}`,
    JSON.stringify({ userId: OWNER, scopes: ["comments:write"] }),
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await json(response), { error: "unauthorized" });
});
