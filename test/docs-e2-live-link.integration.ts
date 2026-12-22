import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { canonicalDocBytes, validateDocState, type DocState } from "@artiflow/domain/doc";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { accessPage, NOT_FOUND_PAGE } from "../apps/api/src/viewer/html.ts";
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
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing; run with a disposable loopback environment";
const LINK_PAGE = accessPage({ reason: "link" });
const DB_PREFIX = "artiflow_e2_live_test_";
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const node = (n: number): string => `n_${n.toString(16).padStart(32, "0")}`;
const paragraph = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id },
  content: [{ type: "text", text }],
});
const heading = (id: string, text: string) => ({
  type: "heading",
  attrs: { nodeId: id, level: 1 },
  content: [{ type: "text", text }],
});
const stateOf = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  if (!validated.ok) assert.fail("unreachable");
  return validated.value;
};

type Owner = { cookie: string; userId: string; email: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };

let admin: Pool;
let database: Database;
let storage: Storage;
let store: ArtifactStore;
let server: ReturnType<typeof serve>;
let baseUrl = "";
let databaseName = "";
let owner: Owner;

const read = async (path: string, init: RequestInit = {}, cookie?: string): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(cookie === undefined ? {} : { cookie }) },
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

before(async () => {
  if (!ENV_READY) return;
  const raw = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost", "::1"].includes(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the integration test needs a disposable loopback database",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `${DB_PREFIX}${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const own = new URL(DATABASE_URL);
  own.pathname = `/${databaseName}`;
  database = createDatabase(own.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  const config = loadConfig(process.env);
  const endpoint = new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "");
  assert.equal(
    ["127.0.0.1", "localhost"].includes(endpoint.hostname) || process.env.ARTIFLOW_TEST_S3 === "1",
    true,
    "test storage must be loopback or ARTIFLOW_TEST_S3=1",
  );
  storage = createStorage({
    endpoint: endpoint.origin,
    region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
    bucket: process.env.ARTIFLOW_S3_BUCKET ?? "",
    accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
    forcePathStyle: true,
  });
  store = new ArtifactStore(new S3Driver(storage));
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  app.route("/", createShareViewerApp({ database, store }));
  app.route("/", createLibraryApp({ database, auth, store, publicOrigin: config.publicOrigin }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const session = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "E2 Live Owner", email: `e2-live-${randomUUID()}@example.test` },
  );
  owner = { cookie: session.cookie, userId: session.userId, email: session.email };
});

after(async () => {
  if (!ENV_READY) return;
  storage.destroy();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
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
  "issue 249: live public links show pending document edits, live titles, open-visit changes and stable pins",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const origin = loadConfig(process.env).publicOrigin;
    const mutation = { origin, "content-type": "application/json" };
    const initialState = stateOf([heading(node(1), "Untitled document")]);
    const seeded = await createDocArtifact({
      database,
      artifactStore: store,
      ownerId: owner.userId,
      title: "Untitled document",
      state: initialState,
    });
    assert.equal(seeded.ok, true, JSON.stringify(seeded));
    if (!seeded.ok) return;
    const artifactId = seeded.value.artifactId;
    const revisionId = seeded.value.revisionId;
    const save = async (baseSeq: number, state: DocState) => {
      const nextSeq = baseSeq + 1;
      await database.pool.query(
        `update "documentDrafts" set seq = $2, state = $3::jsonb, "updatedByUserId" = $4, "updatedAt" = now()
         where "artifactId" = $1 and "tabId" = 'main'`,
        [artifactId, nextSeq, JSON.stringify(state), owner.userId],
      );
      return nextSeq;
    };
    const firstState = stateOf([
      heading(node(1), "Untitled document"),
      paragraph(node(2), "First saved draft paragraph."),
    ]);
    const seq = await save(0, firstState);
    const created = await read(
      `/api/artifacts/${artifactId}/links`,
      { method: "POST", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(created.status, 201, created.text);
    const token = String(created.json?.token);
    const linkId = String(created.json?.id);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);

    const page = await read(`/share/${token}`);
    assert.equal(page.status, 200);
    assert.equal(page.text.includes("First saved draft paragraph."), true, "the live link follows the pending draft");
    assert.equal(page.text.includes("Untitled document"), true, "the live title is rendered");
    assert.equal(page.text.includes("> [!pending]"), false);
    assert.equal(page.text.includes("?meta=1?"), false, "the live meta URL keeps one query string");
    assert.equal(page.text.includes("?meta=1\\u0026tab=main"), true, "the live meta URL targets the selected tab");
    const meta = await read(`/share/${token}?meta=1`);
    assert.equal(meta.status, 200);
    assert.deepEqual(Object.keys(meta.json ?? {}).sort(), [
      "comments",
      "kind",
      "revisionNumber",
      "sha256",
      "sizeBytes",
    ]);
    assert.equal(meta.json?.kind, "doc");
    assert.equal(meta.json?.revisionNumber, 1);
    assert.equal(
      meta.json?.sha256,
      sha(canonicalDocBytes(firstState)),
      "meta reports the digest of the rendered draft",
    );
    assert.notEqual(meta.json?.sha256, sha(canonicalDocBytes(initialState)), "not the stale frozen revision digest");

    const secondState = stateOf([
      heading(node(1), "Untitled document"),
      paragraph(node(2), "First saved draft paragraph."),
      paragraph(node(3), "Second saved draft."),
    ]);
    await save(seq, secondState);
    const metaAfter = await read(`/share/${token}?meta=1`);
    assert.notEqual(metaAfter.json?.sha256, meta.json?.sha256, "an already-open visit sees a new change token");
    const pageAfter = await read(`/share/${token}`);
    assert.equal(pageAfter.text.includes("Second saved draft."), true);

    const renamed = await read(
      `/api/artifacts/${artifactId}/metadata`,
      { method: "PATCH", headers: mutation, body: JSON.stringify({ title: "Renamed live title" }) },
      owner.cookie,
    );
    assert.equal(renamed.status, 200, renamed.text);
    const pageRenamed = await read(`/share/${token}`);
    assert.equal(pageRenamed.text.includes("Renamed live title"), true, "a live link shows the renamed title");

    const pinned = await read(
      `/api/artifacts/${artifactId}/links`,
      { method: "POST", headers: mutation, body: JSON.stringify({ pinnedRevisionId: revisionId }) },
      owner.cookie,
    );
    assert.equal(pinned.status, 201, pinned.text);
    const pinnedToken = String(pinned.json?.token);
    const secondRename = await read(
      `/api/artifacts/${artifactId}/metadata`,
      { method: "PATCH", headers: mutation, body: JSON.stringify({ title: "Title after pin" }) },
      owner.cookie,
    );
    assert.equal(secondRename.status, 200, secondRename.text);
    const pinnedPage = await read(`/share/${pinnedToken}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("Renamed live title"), true, "a pinned link keeps its captured title");
    assert.equal(pinnedPage.text.includes("Title after pin"), false, "the pinned title stays stable");
    assert.equal(pinnedPage.text.includes("First saved draft paragraph."), false, "the pin never reads the draft");
    assert.equal(pinnedPage.text.includes("Second saved draft."), false, "the pin keeps its revision");
    const pinnedMeta = await read(`/share/${pinnedToken}?meta=1`);
    assert.equal(pinnedMeta.json?.pinned, true);
    assert.equal(
      pinnedMeta.json?.sha256,
      sha(canonicalDocBytes(initialState)),
      "pinned meta keeps the frozen revision digest",
    );
    const livePage = await read(`/share/${token}`);
    assert.equal(livePage.text.includes("Title after pin"), true, "the live link follows the newest title");

    const revoked = await read(
      `/api/artifacts/${artifactId}/links/${linkId}`,
      { method: "DELETE", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(revoked.status, 200);
    const afterRevoke = await read(`/share/${token}`);
    assert.deepEqual([afterRevoke.status, afterRevoke.text], [404, LINK_PAGE]);
    const metaRevoked = await read(`/share/${token}?meta=1`);
    assert.deepEqual([metaRevoked.status, metaRevoked.text], [404, LINK_PAGE]);
    const unknown = await read(`/share/${"x".repeat(43)}`);
    assert.deepEqual([unknown.status, unknown.text], [404, NOT_FOUND_PAGE]);
  },
);
