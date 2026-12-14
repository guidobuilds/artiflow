import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
import { applyOperationsAndFreeze, MAIN_TAB_ID } from "../apps/api/src/domain/documents/service.ts";
import { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import { createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { trustedSession } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const S3_VARS = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];
const ENV_READY = Boolean(DATABASE_URL) && S3_VARS.every((name) => process.env[name]);
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing; run with --env-file=test/integration-config.example";
const DB_PREFIX = "artiflow_genroles_test_";
const PUBLISHED_TEXT = "published-marker-7c41aa";
const DRAFT_FILL = "#31c8a4";
const DRAFT_TEXT = "draft-only-marker-58b2f0";

const s3StorageOf = (config: AppConfig): S3StorageConfig => {
  assert.equal(config.storage.driver, "s3", "the integration suite runs on the s3 driver");
  return config.storage as S3StorageConfig;
};

const rolesScene = (): Scene =>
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
          { id: "n-roles-published", type: "rect", x: 10, y: 10, w: 120, h: 60, fill: "#5a1b9e" },
          { id: "n-roles-text", type: "text", x: 10, y: 90, w: 220, h: 24, text: PUBLISHED_TEXT },
        ],
      },
    ],
  }) as unknown as Scene;

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type User = { cookie: string; userId: string; email: string };
type Seeded = { artifactId: string; revisionId: string; revisionNumber: number; sha256: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };
type Role = "reader" | "commenter" | "editor";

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
let owner: User;
const crew: Record<Role, User | undefined> = { reader: undefined, commenter: undefined, editor: undefined };
let canvas: Seeded;
let documentArtifact: Seeded;

const read = async (path: string, init: RequestInit = {}, user?: User): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(user ? { cookie: user.cookie } : {}) },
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

const seedArtifact = async (input: { bytes: Uint8Array; title: string; kind: string }): Promise<Seeded> => {
  const result = await writeArtifact({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    bytes: input.bytes,
    title: input.title,
    kind: input.kind,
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

const grantRole = async (artifactId: string, user: User, role: Role): Promise<void> => {
  const granted = await read(
    `/api/artifacts/${artifactId}/shares`,
    {
      method: "POST",
      headers: { origin: config.publicOrigin, "content-type": "application/json" },
      body: JSON.stringify({ email: user.email }),
    },
    owner,
  );
  assert.equal(granted.status, 201, granted.text);
  await database.pool.query(
    `update "artifactShares" set "role" = $1 where "artifactId" = $2 and "sharedWithUserId" = $3`,
    [role, artifactId, user.userId],
  );
  const row = await database.pool.query<{ role: string }>(
    `select "role" from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
    [artifactId, user.userId],
  );
  assert.equal(row.rows[0]?.role, role, `the ${role} role is stored in SQL`);
};

const documentsOf = () => drizzleDocumentStore(database);

const pendingCanvasChange = async (artifactId: string, nodeId: string) => {
  const draft = await documentsOf().readDraft(artifactId, MAIN_TAB_ID);
  const applied = await applyOperationsAndFreeze({
    store: documentsOf(),
    artifactStore: store,
    artifactId,
    authorKind: "person",
    authorId: owner.userId,
    baseSeq: draft?.seq ?? 0,
    idempotencyKey: `genroles-draft-${randomUUID()}`,
    ops: [
      {
        op: "add_node",
        frameId: "f1",
        node: { id: nodeId, type: "rect", x: 200, y: 40, w: 80, h: 40, fill: DRAFT_FILL },
      },
    ],
    now: new Date(),
  });
  assert.equal(applied.ok, true, "the canvas draft applied");
  if (!applied.ok) assert.fail("unreachable");
  assert.equal(applied.value.publish, "pending", "the human change is confirmed pending before any GET");
  return { seq: applied.value.seq, nodeId };
};

const pendingDocumentChange = async (artifactId: string): Promise<void> => {
  const documents = documentsOf();
  const draft = await documents.readDraft(artifactId, MAIN_TAB_ID);
  if (draft === null) {
    const applied = await applyOperationsAndFreeze({
      store: documents,
      artifactStore: store,
      artifactId,
      authorKind: "person",
      authorId: owner.userId,
      baseSeq: 0,
      idempotencyKey: `genroles-draft-${randomUUID()}`,
      ops: [{ op: "replace_document", text: `# Borrador\n\n${DRAFT_TEXT}\n` }],
      now: new Date(),
    });
    assert.equal(applied.ok, true, "the document draft applied");
    if (!applied.ok) assert.fail("unreachable");
    assert.equal(applied.value.publish, "pending", "the human change is confirmed pending before any GET");
    return;
  }
  assert.equal(await publishedSeqOf(artifactId), 0, "an existing draft stays pending before any GET");
};

const publishedSeqOf = async (artifactId: string): Promise<number> => {
  const row = await database.pool.query<{ publishedSeq: number }>(
    `select "publishedSeq" from artifacts where id = $1`,
    [artifactId],
  );
  return row.rows[0]?.publishedSeq ?? -1;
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
  assert.match(databaseName, /^artiflow_genroles_test_[0-9a-f]{32}$/);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const ownUrl = new URL(DATABASE_URL);
  ownUrl.pathname = `/${databaseName}`;
  database = createDatabase(ownUrl.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  blobStore = createStorage(s3StorageOf(config));
  driver = new S3Driver(blobStore);
  namespacePrefix = `gen-roles-${randomUUID().replaceAll("-", "")}/`;
  store = new ArtifactStore(namespacedDriver(driver, namespacePrefix));
  assert.deepEqual(await namespaceKeys(), [], "the run-specific storage namespace starts empty");
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createSceneApp({ database, auth, store, publicOrigin: config.publicOrigin }));
  app.route("/", createEditingApp({ database, auth, store, publicOrigin: config.publicOrigin }));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const seedUser = async (label: string, role: Role | "owner"): Promise<User> => {
    const account = await trustedSession(
      { database, baseUrl, origin: config.publicOrigin },
      { name: `Roles ${label}`, email: `genroles-${role}-${randomUUID()}@example.test` },
    );
    return { cookie: account.cookie, userId: account.userId, email: account.email };
  };
  owner = await seedUser("Owner", "owner");
  for (const role of ["reader", "commenter", "editor"] as const) crew[role] = await seedUser(role, role);
  canvas = await seedArtifact({ bytes: bytesOf(canonicalScene(rolesScene())), title: "Roles canvas", kind: "canvas" });
  documentArtifact = await seedArtifact({
    bytes: bytesOf(`# Plan\n\n${PUBLISHED_TEXT}\n`),
    title: "Roles document",
    kind: "markdown",
  });
  const granted = crew as Record<Role, User>;
  await grantRole(canvas.artifactId, granted.reader!, "reader");
  await grantRole(canvas.artifactId, granted.commenter!, "commenter");
  await grantRole(canvas.artifactId, granted.editor!, "editor");
  await grantRole(documentArtifact.artifactId, granted.reader!, "reader");
  await grantRole(documentArtifact.artifactId, granted.commenter!, "commenter");
  await grantRole(documentArtifact.artifactId, granted.editor!, "editor");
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
  "GET scene refuses reader and commenter without content and serves the pending draft to editor and owner",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const pending = await pendingCanvasChange(canvas.artifactId, "n-roles-draft-one");
    assert.equal(await publishedSeqOf(canvas.artifactId), 0, "the pending change never advanced the publication");
    const scenePath = `/api/artifacts/${canvas.artifactId}/scene`;
    for (const role of ["reader", "commenter"] as const) {
      const refused = await read(scenePath, {}, crew[role]!);
      assert.deepEqual([refused.status, refused.json], [403, { error: "forbidden" }], role);
      assert.equal(refused.text.includes(PUBLISHED_TEXT), false, `${role} learns no scene content`);
      assert.equal(refused.text.includes(DRAFT_FILL), false, `${role} learns no draft content`);
    }
    for (const [user, label] of [
      [crew.editor!, "editor"],
      [owner, "owner"],
    ] as const) {
      const draft = await read(scenePath, {}, user);
      assert.equal(draft.status, 200, `${label}: ${draft.text}`);
      const body = draft.json ?? {};
      assert.equal(body.kind, "canvas");
      assert.equal(body.publishedSeq, 0, `${label} reads the draft at the unpublished pointer`);
      const scene = JSON.stringify(body.scene);
      assert.equal(scene.includes(PUBLISHED_TEXT), true, `${label} still sees the published node`);
      assert.equal(scene.includes(pending.nodeId), true, `${label} sees the pending node`);
      assert.equal(scene.includes(DRAFT_FILL), true, `${label} sees the pending fill`);
    }
    const anonymous = await read(scenePath);
    assert.deepEqual([anonymous.status, anonymous.json], [401, { error: "unauthorized" }]);
  },
);

test(
  "GET published serves the published scene to all four roles and never the pending change",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const pending = await pendingCanvasChange(canvas.artifactId, "n-roles-draft-two");
    assert.equal(await publishedSeqOf(canvas.artifactId), 0, "the pending change never advanced the publication");
    const publishedPath = `/api/artifacts/${canvas.artifactId}/published`;
    const expected = [
      [owner, "edit"],
      [crew.editor!, "edit"],
      [crew.commenter!, "comment"],
      [crew.reader!, "view"],
    ] as const;
    for (const [user, access] of expected) {
      const reply = await read(publishedPath, {}, user);
      assert.equal(reply.status, 200, `${access}: ${reply.text}`);
      const body = reply.json ?? {};
      assert.equal(body.access, access, `the ${access} grant names its access`);
      assert.deepEqual([body.revisionId, body.revisionNumber], [canvas.revisionId, canvas.revisionNumber]);
      const scene = JSON.stringify(body.scene);
      assert.equal(scene.includes(PUBLISHED_TEXT), true, `${access} reads the published marker`);
      assert.equal(scene.includes(pending.nodeId), false, `${access} never reads the pending node`);
      assert.equal(scene.includes(DRAFT_FILL), false, `${access} never reads the pending fill`);
    }
    const anonymous = await read(publishedPath);
    assert.deepEqual([anonymous.status, anonymous.json], [401, { error: "unauthorized" }]);
  },
);

test(
  "a document draft is readable as text by every granted role while the publication stays behind",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    await pendingDocumentChange(documentArtifact.artifactId);
    assert.equal(
      await publishedSeqOf(documentArtifact.artifactId),
      0,
      "the pending change never advanced the publication",
    );
    const documentPath = `/api/artifacts/${documentArtifact.artifactId}/document`;
    for (const [user, label] of [
      [owner, "owner"],
      [crew.editor!, "editor"],
      [crew.commenter!, "commenter"],
      [crew.reader!, "reader"],
    ] as const) {
      const reply = await read(documentPath, {}, user);
      assert.equal(reply.status, 200, `${label}: ${reply.text}`);
      const body = reply.json ?? {};
      assert.equal(typeof body.text, "string", `${label} reads text`);
      assert.equal(String(body.text).includes(DRAFT_TEXT), true, `${label} reads the pending draft text`);
      assert.equal(
        String(body.text).includes(PUBLISHED_TEXT),
        false,
        `${label} does not confuse the draft with the publication`,
      );
      assert.equal(body.publishedSeq, 0, `${label} is told the draft is unpublished`);
    }
    assert.equal(await publishedSeqOf(documentArtifact.artifactId), 0, "reading the draft published nothing");
  },
);

test(
  "the document's published revision is delivered read-only and never carries the draft",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    await pendingDocumentChange(documentArtifact.artifactId);
    const pinnedPath = `/api/artifacts/${documentArtifact.artifactId}/document?revision=${documentArtifact.revisionId}`;
    for (const [user, label] of [
      [owner, "owner"],
      [crew.editor!, "editor"],
      [crew.commenter!, "commenter"],
      [crew.reader!, "reader"],
    ] as const) {
      const reply = await read(pinnedPath, {}, user);
      assert.equal(reply.status, 200, `${label}: ${reply.text}`);
      const body = reply.json ?? {};
      assert.equal(body.readOnly, true, `${label} is told the pinned read is read-only`);
      assert.deepEqual(
        [body.revisionId, body.revisionNumber],
        [documentArtifact.revisionId, documentArtifact.revisionNumber],
      );
      assert.equal(String(body.text).includes(PUBLISHED_TEXT), true, `${label} reads the published marker`);
      assert.equal(
        String(body.text).includes(DRAFT_TEXT),
        false,
        `${label} never reads the draft through the pinned read`,
      );
    }
    const stranger = await read(pinnedPath);
    assert.deepEqual([stranger.status, stranger.json], [401, { error: "unauthorized" }]);
  },
);
