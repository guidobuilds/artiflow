import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { canonicalScene, SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ok, type StorageDriver } from "../apps/api/src/adapters/storage/driver.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { loadConfig, type AppConfig, type S3StorageConfig } from "../apps/api/src/config.ts";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import { markArtifactDeleted } from "../apps/api/src/domain/commits.ts";
import { applyOperationsAndFreeze } from "../apps/api/src/domain/documents/service.ts";
import { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { accessPage, NOT_FOUND_PAGE } from "../apps/api/src/viewer/html.ts";
import { trustedSession } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const LINK_PAGE = accessPage({ reason: "link" });
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const S3_VARS = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];
const ENV_READY = Boolean(DATABASE_URL) && S3_VARS.every((name) => process.env[name]);
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing; run with --env-file=test/integration-config.example";
const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const DB_PREFIX = "artiflow_genpub_test_";
const PUBLISHED_TEXT = "published-marker-9d2f7a";
const SECOND_TEXT = "second-published-marker-41c8";
const DRAFT_TEXT = "draft-only-marker-2e51";
const DRAFT_FILL = "#d1a3f5";
const PUBLISHED_FILL = "#5a1b9e";

const s3StorageOf = (config: AppConfig): S3StorageConfig => {
  assert.equal(config.storage.driver, "s3", "the integration suite runs on the s3 driver");
  return config.storage as S3StorageConfig;
};

const publishedScene = (): Scene =>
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
          { id: "n-published", type: "rect", x: 10, y: 10, w: 120, h: 60, fill: PUBLISHED_FILL },
          { id: "n-published-text", type: "text", x: 10, y: 90, w: 220, h: 24, text: PUBLISHED_TEXT },
        ],
      },
    ],
  }) as unknown as Scene;

const sceneWithNode = (base: Scene, node: Record<string, unknown>): Scene => {
  const clone = structuredClone(base) as unknown as { frames: { nodes: unknown[] }[] };
  const frame = clone.frames[0];
  if (frame === undefined) assert.fail("the scene fixture has a frame");
  frame.nodes.push(node);
  return clone as unknown as Scene;
};

const secondScene = (): Scene =>
  sceneWithNode(publishedScene(), { id: "n-second", type: "text", x: 10, y: 120, w: 220, h: 24, text: SECOND_TEXT });

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Owner = { cookie: string; userId: string; email: string };
type Seeded = { artifactId: string; revisionId: string; revisionNumber: number; sha256: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };

let config: AppConfig;
let admin: Pool;
let database: Database;
let blobStore: Storage;
let driver: S3Driver;
let store: ArtifactStore;
let server: ReturnType<typeof serve>;
let baseUrl = "";
let databaseName = "";
let namespacePrefix = "";
let owner: Owner;
let canvas: Seeded;
let documentArtifact: Seeded;
let baselineCanvasSeeded = false;

const read = async (path: string, init: RequestInit = {}): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: init.headers,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};

const mutate = (method: "POST" | "DELETE", path: string, body: unknown = {}): Promise<Reply> =>
  read(path, {
    method,
    headers: {
      cookie: owner.cookie,
      origin: config.publicOrigin,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const seedArtifact = async (input: {
  bytes: Uint8Array;
  title: string;
  kind: string;
  artifactId?: string;
  expectedRevisionId?: string;
}): Promise<Seeded> => {
  const result = await writeArtifact({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    bytes: input.bytes,
    title: input.title,
    kind: input.kind,
    artifactId: input.artifactId,
    expectedRevisionId: input.expectedRevisionId,
  });
  assert.equal(result.ok, true, "the synthetic artifact committed");
  if (!result.ok) assert.fail("unreachable");
  return {
    artifactId: result.value.artifactId,
    revisionId: result.value.revisionId,
    revisionNumber: result.value.revisionNumber,
    sha256: sha256Of(input.bytes),
  };
};

const createLink = async (
  artifactId: string,
  pinnedRevisionId?: string,
): Promise<{ id: string; token: string; reveal: Record<string, unknown> }> => {
  const created = await mutate(
    "POST",
    `/api/artifacts/${artifactId}/links`,
    pinnedRevisionId === undefined ? {} : { pinnedRevisionId },
  );
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const reveal = created.json ?? {};
  assert.match(String(reveal.token), LINK_TOKEN_RE);
  assert.equal(reveal.url, `${config.publicOrigin}/share/${String(reveal.token)}`);
  return { id: String(reveal.id), token: String(reveal.token), reveal };
};

const publishedContent = async (token: string): Promise<Reply> => read(`/api/share/${token}/published`);

const publicPage = async (token: string): Promise<Reply> => read(`/share/${token}`);

const publicMeta = async (token: string): Promise<Reply> => read(`/share/${token}?meta=1`);

const namespacedDriver = (base: StorageDriver, prefix: string): StorageDriver => ({
  put: (key, bytes, contentType) => base.put(`${prefix}${key}`, bytes, contentType),
  get: (key, maxBytes) => base.get(`${prefix}${key}`, maxBytes),
  head: (key) => base.head(`${prefix}${key}`),
  delete: (key) => base.delete(`${prefix}${key}`),
  list: async (listPrefix, cursor, limit) => {
    const page = await base.list(`${prefix}${listPrefix}`, cursor, limit);
    if (!page.ok) return page;
    return ok({
      objects: page.value.objects.map((object) => ({ ...object, key: object.key.slice(prefix.length) })),
      nextCursor: page.value.nextCursor,
    });
  },
  health: () => base.health(),
  close: () => base.close(),
});

const namespaceKeys = async (): Promise<string[]> => {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await driver.list(namespacePrefix, cursor, 1000);
    assert.equal(page.ok, true, "the run-owned storage listing succeeded");
    if (!page.ok) return keys;
    for (const object of page.value.objects) keys.push(object.key);
    if (page.value.nextCursor === undefined) return keys;
    cursor = page.value.nextCursor;
  }
};

const canvasDraft = async (artifactId: string) => {
  const applied = await applyOperationsAndFreeze({
    store: drizzleDocumentStore(database),
    artifactStore: store,
    artifactId,
    authorKind: "person",
    authorId: owner.userId,
    baseSeq: 0,
    idempotencyKey: `genpub-draft-${randomUUID()}`,
    ops: [
      {
        op: "add_node",
        frameId: "f1",
        node: { id: "n-draft", type: "rect", x: 200, y: 40, w: 80, h: 40, fill: DRAFT_FILL },
      },
    ],
    now: new Date(),
  });
  assert.equal(applied.ok, true, "the canvas draft applied");
  if (!applied.ok) assert.fail("unreachable");
  assert.equal(applied.value.publish, "pending", "a single operation stays below the freeze threshold");
  return applied.value;
};

const documentDraft = async (artifactId: string) => {
  const applied = await applyOperationsAndFreeze({
    store: drizzleDocumentStore(database),
    artifactStore: store,
    artifactId,
    authorKind: "person",
    authorId: owner.userId,
    baseSeq: 0,
    idempotencyKey: `genpub-draft-${randomUUID()}`,
    ops: [{ op: "replace_document", text: `# Borrador\n\n${DRAFT_TEXT}\n` }],
    now: new Date(),
  });
  assert.equal(applied.ok, true, "the document draft applied");
  if (!applied.ok) assert.fail("unreachable");
  assert.equal(applied.value.publish, "pending", "a single operation stays below the freeze threshold");
  return applied.value;
};

before(async () => {
  if (!ENV_READY) return;
  config = loadConfig(process.env);
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  assert.equal(url.pathname, "/artiflow", "owned database name");
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `${DB_PREFIX}${randomUUID().replaceAll("-", "")}`;
  assert.match(databaseName, /^artiflow_genpub_test_[0-9a-f]{32}$/);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const ownUrl = new URL(DATABASE_URL);
  ownUrl.pathname = `/${databaseName}`;
  database = createDatabase(ownUrl.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  blobStore = createStorage(s3StorageOf(config));
  driver = new S3Driver(blobStore);
  namespacePrefix = `gen-public-${randomUUID().replaceAll("-", "")}/`;
  store = new ArtifactStore(namespacedDriver(driver, namespacePrefix));
  assert.deepEqual(await namespaceKeys(), [], "the run-specific storage namespace starts empty");
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createShareViewerApp({ database, store }));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const session = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "Generation Public Owner", email: `genpub-${randomUUID()}@example.test` },
  );
  owner = { cookie: session.cookie, userId: session.userId, email: session.email };
  canvas = await seedArtifact({
    bytes: bytesOf(canonicalScene(publishedScene())),
    title: "Canvas public generation",
    kind: "canvas",
  });
  documentArtifact = await seedArtifact({
    bytes: bytesOf(`# Plan\n\n${PUBLISHED_TEXT}\n`),
    title: "Document public generation",
    kind: "markdown",
  });
  baselineCanvasSeeded = true;
});

after(async () => {
  if (!ENV_READY) return;
  const keys = await namespaceKeys();
  for (const key of keys) {
    assert.equal((await driver.delete(key)).ok, true, "the cleanup deleted its own object");
    assert.equal((await driver.head(key)).ok, false, "the cleanup removed the object");
  }
  blobStore.destroy();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await database.close();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  const leftover = await admin.query<{ count: number }>(
    "select count(*)::int as count from pg_database where datname like $1",
    [`${DB_PREFIX}%`],
  );
  assert.equal(leftover.rows[0]?.count, 0, "no throwaway database remains");
  await admin.end();
});

test(
  "a well-formed unknown token serves one refusal on page, meta and published content",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did not seed");
    const unknown = randomBytes(32).toString("base64url");
    assert.match(unknown, LINK_TOKEN_RE, "the probe is indistinguishable in shape from a real token");
    const page = await publicPage(unknown);
    assert.deepEqual([page.status, page.text], [404, NOT_FOUND_PAGE]);
    const meta = await publicMeta(unknown);
    assert.deepEqual(
      [meta.status, meta.text],
      [404, NOT_FOUND_PAGE],
      "an unknown token answers the page refusal in meta mode too",
    );
    const content = await publishedContent(unknown);
    assert.deepEqual([content.status, content.json], [404, { error: "not_found" }]);
  },
);

test(
  "the public canvas page and the content endpoint deliver the published scene, never the pending draft",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did not seed");
    const draft = await canvasDraft(canvas.artifactId);
    assert.equal(draft.publishedSeq, 0, "the human draft stays unpublished");
    const link = await createLink(canvas.artifactId);
    assert.equal(link.reveal.pinnedRevisionId, null, "a link created without a revision follows the publication");
    const page = await publicPage(link.token);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("x-robots-tag"), "noindex");
    assert.equal(page.text.includes(PUBLISHED_TEXT), true, "the page carries the published node text");
    assert.equal(page.text.includes(PUBLISHED_FILL), true, "the page paints the published fill");
    assert.equal(page.text.includes(DRAFT_TEXT), false, "the page never carries draft text");
    assert.equal(page.text.includes("n-draft"), false, "the page never renders the draft node");
    assert.equal(page.text.includes(DRAFT_FILL), false, "the page never paints the draft fill");
    const meta = await publicMeta(link.token);
    assert.equal(meta.status, 200);
    const metaBody = meta.json ?? {};
    assert.deepEqual(Object.keys(metaBody).sort(), ["comments", "kind", "revisionNumber", "sha256", "sizeBytes"]);
    assert.deepEqual([metaBody.kind, metaBody.revisionNumber, metaBody.sha256], ["canvas", 1, canvas.sha256]);
    const content = await publishedContent(link.token);
    assert.equal(content.status, 200);
    assert.equal(content.headers.get("cache-control"), "no-store");
    const body = content.json ?? {};
    assert.equal(body.access, "view", "the public reader is a viewer");
    assert.deepEqual([body.revisionId, body.revisionNumber], [canvas.revisionId, 1]);
    const sceneText = JSON.stringify(body.scene);
    assert.equal(sceneText.includes(PUBLISHED_TEXT), true, "the content endpoint serves the published scene");
    assert.equal(sceneText.includes(DRAFT_TEXT), false, "the content endpoint never serves the draft");
    assert.equal(sceneText.includes("n-draft"), false, "the content endpoint never serves the draft node");
  },
);

test(
  "revoking the link stops page, meta and published content while the row is retained",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did seed");
    const link = await createLink(canvas.artifactId);
    assert.equal((await publicPage(link.token)).status, 200, "the page is live before revocation");
    assert.equal((await publicMeta(link.token)).status, 200, "the meta is live before revocation");
    assert.equal((await publishedContent(link.token)).status, 200, "the content is live before revocation");
    const revoked = await mutate("DELETE", `/api/artifacts/${canvas.artifactId}/links/${link.id}`);
    assert.deepEqual([revoked.status, revoked.json], [200, { ok: true }]);
    const page = await publicPage(link.token);
    assert.deepEqual([page.status, page.text], [404, LINK_PAGE]);
    assert.equal((await publicMeta(link.token)).status, 404, "the meta mode answers the same refusal after revocation");
    assert.deepEqual((await publishedContent(link.token)).json, { error: "not_found" });
    const row = await database.pool.query<{ revokedAt: Date | null }>(
      `select "revokedAt" from "artifactPublicLinks" where "id" = $1`,
      [link.id],
    );
    assert.equal(row.rows[0]?.revokedAt instanceof Date, true, "revocation is a timestamp, not a delete");
    const unknown = (await publicPage(randomBytes(32).toString("base64url"))).text;
    assert.equal(page.text, LINK_PAGE, "a revoked link names itself as turned off");
    assert.equal(unknown, NOT_FOUND_PAGE, "an unknown token stays the missing page");
  },
);

test(
  "a pinned public link keeps serving the pinned revision after a later publication",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did seed");
    const unpinned = await createLink(canvas.artifactId);
    const pinned = await createLink(canvas.artifactId, canvas.revisionId);
    assert.equal(pinned.reveal.pinnedRevisionId, canvas.revisionId, "the link pins the requested revision");
    assert.equal(pinned.reveal.pinnedRevisionNumber, 1);
    const second = await seedArtifact({
      bytes: bytesOf(canonicalScene(secondScene())),
      title: "Canvas public generation",
      kind: "canvas",
      artifactId: canvas.artifactId,
      expectedRevisionId: canvas.revisionId,
    });
    assert.equal(second.revisionNumber, 2, "the second publication advanced the revision");
    const following = await publishedContent(unpinned.token);
    assert.equal(following.status, 200);
    const followingBody = following.json ?? {};
    assert.deepEqual([followingBody.revisionId, followingBody.revisionNumber], [second.revisionId, 2]);
    assert.equal(
      JSON.stringify(followingBody.scene).includes(SECOND_TEXT),
      true,
      "the unpinned link follows the new publication",
    );
    const held = await publishedContent(pinned.token);
    assert.equal(held.status, 200);
    const heldBody = held.json ?? {};
    assert.deepEqual([heldBody.revisionId, heldBody.revisionNumber], [canvas.revisionId, 1]);
    assert.equal(
      JSON.stringify(heldBody.scene).includes(SECOND_TEXT),
      false,
      "the pinned link never serves the second revision",
    );
    const pinnedPage = await publicPage(pinned.token);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes(PUBLISHED_TEXT), true, "the pinned page renders the pinned scene");
    assert.equal(pinnedPage.text.includes(SECOND_TEXT), false, "the pinned page never renders the second revision");
    const meta = await publicMeta(pinned.token);
    const metaBody = meta.json ?? {};
    assert.equal(metaBody.pinned, true, "the meta names the pin");
    assert.deepEqual([metaBody.revisionNumber, metaBody.sha256], [1, canvas.sha256]);
  },
);

test(
  "rotating a canvas link kills the old token and the successor serves the published content",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did seed");
    const original = await createLink(canvas.artifactId);
    const rotated = await mutate("POST", `/api/artifacts/${canvas.artifactId}/links/${original.id}/rotate`);
    assert.equal(rotated.status, 201, JSON.stringify(rotated.json));
    const reveal = rotated.json ?? {};
    assert.match(String(reveal.token), LINK_TOKEN_RE);
    assert.notEqual(reveal.token, original.token);
    assert.equal(reveal.pinnedRevisionId, null, "the successor keeps following the publication");
    const oldPage = await publicPage(original.token);
    assert.deepEqual([oldPage.status, oldPage.text], [404, LINK_PAGE]);
    assert.deepEqual((await publishedContent(original.token)).json, { error: "not_found" });
    const newPage = await publicPage(String(reveal.token));
    assert.equal(newPage.status, 200);
    assert.equal(newPage.text.includes(PUBLISHED_TEXT), true, "the successor serves the published scene");
    const newContent = await publishedContent(String(reveal.token));
    assert.equal(newContent.status, 200);
    const newBody = newContent.json ?? {};
    assert.equal(newBody.access, "view", "the successor content stays a viewer grant");
  },
);

test(
  "a live public markdown link delivers the latest saved draft below the freeze threshold",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!baselineCanvasSeeded) assert.fail("the fixtures did seed");
    const draft = await documentDraft(documentArtifact.artifactId);
    assert.equal(draft.publishedSeq, 0, "the document draft stays unpublished");
    const link = await createLink(documentArtifact.artifactId);
    const page = await publicPage(link.token);
    assert.equal(page.status, 200);
    assert.equal(page.text.includes(DRAFT_TEXT), true, "the live link follows the saved draft below the threshold");
    assert.equal(page.text.includes(PUBLISHED_TEXT), false, "and no longer serves only the stale revision");
    const meta = await publicMeta(link.token);
    const metaBody = meta.json ?? {};
    assert.equal(metaBody.kind, "markdown");
    assert.equal(metaBody.revisionNumber, 1, "the displayed revision stays the last published one");
    assert.notEqual(metaBody.sha256, documentArtifact.sha256, "meta exposes a content token for the rendered draft");
    assert.equal(metaBody.sizeBytes, Buffer.byteLength(`# Borrador\n\n${DRAFT_TEXT}\n`));
    const content = await publishedContent(link.token);
    assert.deepEqual(
      [content.status, content.json],
      [409, { error: "wrong_kind" }],
      "a non-scene link gets no published content delivery",
    );
    const revoked = await mutate("DELETE", `/api/artifacts/${documentArtifact.artifactId}/links/${link.id}`);
    assert.equal(revoked.status, 200);
    const after = await publicPage(link.token);
    assert.deepEqual([after.status, after.text], [404, LINK_PAGE]);
    assert.equal(after.text.includes(DRAFT_TEXT), false, "revocation stops the public document delivery");
  },
);

test("a soft-deleted canvas artifact serves nothing through a live link", { skip: SKIP, timeout: 60_000 }, async () => {
  if (!baselineCanvasSeeded) assert.fail("the fixtures did seed");
  const doomed = await seedArtifact({
    bytes: bytesOf(canonicalScene(secondScene())),
    title: "Doomed canvas public artifact",
    kind: "canvas",
  });
  const link = await createLink(doomed.artifactId);
  assert.equal((await publicPage(link.token)).status, 200, "readable while the artifact is live");
  assert.equal(
    (await publishedContent(link.token)).status,
    200,
    "the content endpoint is live while the artifact is live",
  );
  assert.equal((await markArtifactDeleted(database.db, doomed.artifactId, owner.userId)).ok, true);
  const row = await database.pool.query<{ revokedAt: Date | null }>(
    `select "revokedAt" from "artifactPublicLinks" where "id" = $1`,
    [link.id],
  );
  assert.equal(row.rows[0]?.revokedAt, null, "the link row is still live");
  const page = await publicPage(link.token);
  assert.deepEqual([page.status, page.text], [404, NOT_FOUND_PAGE]);
  assert.equal(
    (await publicMeta(link.token)).status,
    404,
    "the meta mode answers the same refusal for a deleted artifact",
  );
  assert.deepEqual((await publishedContent(link.token)).json, { error: "not_found" });
});
