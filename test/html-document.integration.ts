import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { artifactStoreFor, newRevisionStorageKey, putRevisionBytes } from "../apps/api/src/adapters/storage/s3.ts";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { markArtifactDeleted, setRevisionCas } from "../apps/api/src/domain/commits.ts";
import { commitUpload } from "../apps/api/src/domain/commit-flow.ts";
import { createUpload, putChunk } from "../apps/api/src/domain/staging.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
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
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing; run with --env-file=.env.local";
const config = ENV_READY ? loadConfig(process.env) : undefined;
const publicOrigin = config?.publicOrigin ?? "";
const MUTATION = { "content-type": "application/json", origin: publicOrigin };
const CURRENT = "<!doctype html><h1>current</h1>";
const OLDER = "<!doctype html><h1>older</h1>";

type User = { cookie: string; userId: string; email: string };
type Doc = { id: string; revisionId: string };

let admin: Pool, pool: Pool, storage: Storage, server: ReturnType<typeof serve>, database: Database;
let baseUrl = "",
  databaseName = "";
let owner: User, reader: User, stranger: User;
let page: Doc,
  olderRevisionId = "",
  canvas: Doc,
  deleted: Doc;

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };
const read = async (path: string, user?: User): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: user ? { cookie: user.cookie } : {},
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

const seedUser = async (label: string): Promise<User> => {
  const user = await trustedSession(
    { database, baseUrl, origin: publicOrigin },
    { name: `Document ${label}`, email: `document-${label}-${randomUUID()}@example.test` },
  );
  return { cookie: user.cookie, userId: user.userId, email: user.email };
};

const seed = async (user: User, text: string, title: string, kind?: string): Promise<Doc> => {
  const bytes = Buffer.from(text, "utf8");
  const uploadId = `upload-${randomUUID()}`;
  const sha256 = digestOf(bytes);
  assert.equal(
    (
      await createUpload(database.db, {
        ownerId: user.userId,
        uploadId,
        declaredSizeBytes: bytes.length,
        declaredSha256: sha256,
      })
    ).ok,
    true,
  );
  assert.equal(
    (await putChunk(database.db, { ownerId: user.userId, uploadId, chunkIndex: 0, sizeBytes: bytes.length, sha256 }))
      .ok,
    true,
  );
  const committed = await commitUpload({ database, artifactStore: artifactStoreFor(storage), ownerId: user.userId, uploadId, bytes, title, kind });
  if (!committed.ok) throw new Error(`seed refused: ${committed.reason}`);
  return { id: committed.value.artifactId, revisionId: committed.value.revisionId };
};

before(async () => {
  if (!config) return;
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_html_document_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const testUrl = new URL(`/${databaseName}`, DATABASE_URL);
  const migratePool = new Pool({ connectionString: testUrl.toString(), max: 1 });
  await migrate(drizzle(migratePool), { migrationsFolder: MIGRATIONS });
  await migratePool.end();
  database = createDatabase(testUrl.toString());
  pool = database.pool;
  storage = createStorage({
    endpoint: new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "").origin,
    region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
    bucket: process.env.ARTIFLOW_S3_BUCKET ?? "",
    accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
    forcePathStyle: true,
  });
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createEditingApp({ database, auth, storage, publicOrigin }));
  app.route("/", createSharingApp({ database, auth, publicOrigin }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  owner = await seedUser("owner");
  reader = await seedUser("reader");
  stranger = await seedUser("stranger");
  page = await seed(owner, OLDER, "Html page");
  olderRevisionId = page.revisionId;
  const nextBytes = Buffer.from(CURRENT, "utf8");
  const sha256 = digestOf(nextBytes);
  const stored = await putRevisionBytes({ storage, storageKey: newRevisionStorageKey(), sha256, bytes: nextBytes });
  if (!stored.ok) throw new Error(`store refused: ${stored.reason}`);
  const advanced = await setRevisionCas(database.db, {
    artifactId: page.id,
    ownerId: owner.userId,
    expectedRevisionId: page.revisionId,
    next: {
      revision: 2,
      sizeBytes: nextBytes.length,
      sha256,
      storageKey: stored.value.storageKey,
      observedSizeBytes: nextBytes.length,
    },
  });
  if (!advanced.ok) throw new Error(`advance refused: ${advanced.reason}`);
  page = { id: page.id, revisionId: advanced.value.revisionId };
  const grant = await fetch(`${baseUrl}/api/artifacts/${page.id}/shares`, {
    method: "POST",
    headers: { ...MUTATION, cookie: owner.cookie },
    body: JSON.stringify({ email: reader.email }),
  });
  assert.equal(grant.status, 201, await grant.text());
  canvas = await seed(
    owner,
    '{"formatVersion":2,"pages":[{"id":"page-1","name":"Page 1"}],"frames":[]}',
    "Canvas",
    "canvas",
  );
  deleted = await seed(owner, "<p>gone</p>", "Deleted page");
  assert.equal((await markArtifactDeleted(database.db, deleted.id, owner.userId)).ok, true);
});

after(async () => {
  if (!ENV_READY) return;
  const rows = await pool.query<{ storageKey: string }>(`select distinct "storageKey" from "artifactRevisions"`);
  for (const { storageKey } of rows.rows) {
    await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: storageKey }));
    const left = await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: storageKey })).then(
      () => true,
      () => false,
    );
    assert.equal(left, false, "every own S3 key was deleted");
  }
  storage.destroy();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await pool.end();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  await admin.end();
});

test(
  "owner and reader receive the html document; a stranger and a deleted artifact do not",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const ownerReply = await read(`/api/artifacts/${page.id}/document`, owner);
    const readerReply = await read(`/api/artifacts/${page.id}/document`, reader);
    assert.equal(ownerReply.status, 200, ownerReply.text);
    assert.equal(readerReply.status, 200, readerReply.text);
    assert.equal(ownerReply.json?.revisionId, page.revisionId);
    assert.equal(readerReply.json?.revisionId, page.revisionId);
    assert.equal(String(ownerReply.json?.html).includes("<h1>current</h1>"), true);
    assert.equal(ownerReply.json?.canComment, true);
    assert.equal(readerReply.json?.canComment, false);
    assert.equal(ownerReply.headers.get("cache-control"), "no-store");
    assert.equal(ownerReply.headers.get("x-content-type-options"), "nosniff");
    const strangerReply = await read(`/api/artifacts/${page.id}/document`, stranger);
    const missing = await read(`/api/artifacts/${randomUUID()}/document`, owner);
    const gone = await read(`/api/artifacts/${deleted.id}/document`, owner);
    assert.deepEqual(
      [strangerReply.status, missing.status, gone.status, strangerReply.json, missing.json, gone.json],
      [404, 404, 404, { error: "not_found" }, { error: "not_found" }, { error: "not_found" }],
    );
  },
);

test(
  "a revision query returns that revision, an unknown revision is not found, and a canvas is refused",
  {
    skip: SKIP,
    timeout: 60_000,
  },
  async () => {
    const pinned = await read(`/api/artifacts/${page.id}/document?revision=${olderRevisionId}`, owner);
    const unknown = await read(`/api/artifacts/${page.id}/document?revision=${randomUUID()}`, owner);
    const canvasReply = await read(`/api/artifacts/${canvas.id}/document`, owner);
    assert.equal(pinned.status, 200, pinned.text);
    assert.equal(pinned.json?.revisionId, olderRevisionId);
    assert.equal(String(pinned.json?.html).includes("<h1>older</h1>"), true);
    assert.equal(String(pinned.json?.html).includes("<h1>current</h1>"), false);
    assert.deepEqual([unknown.status, unknown.json], [404, { error: "revision_not_found" }]);
    assert.deepEqual([canvasReply.status, canvasReply.json], [409, { error: "not_html" }]);
  },
);
