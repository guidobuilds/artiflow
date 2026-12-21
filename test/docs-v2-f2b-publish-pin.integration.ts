import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { artifactShares, documentV2Versions } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { createDocV2Artifact, initialDocV2StateForTitle } from "../apps/api/src/domain/documents/doc-v2-create.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createAssetsApp } from "../apps/api/src/routes/assets.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount, trustedSession } from "./helpers/trusted-accounts.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing";
const DB_PREFIX = "artiflow_f2b_pin_test_";
const PREVIEW_SECRET = "artiflow-f2b-pin-preview-secret-for-tests";

type Account = { cookie: string; userId: string; email: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };

let admin: Pool;
let database: Database;
let databaseName = "";
let server: ReturnType<typeof serve> | undefined;
let baseUrl = "";
let owner: Account;
let other: Account;
let origin = "";
let sharedStore: ReturnType<typeof memoryStore>["store"];

const read = async (path: string, init: RequestInit = {}, cookie?: string): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(cookie === undefined ? {} : { cookie }) },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};
const mutation = { origin: "", "content-type": "application/json" };

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const stateOf = (markdown: string[]): DocV2State => {
  const validated = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: nodeId(1), level: 1 },
          content: [{ type: "text", text: "F2b document" }],
        },
        ...markdown.map((text, index) => ({
          type: "paragraph",
          attrs: { nodeId: nodeId(index + 2) },
          content: [{ type: "text", text }],
        })),
      ],
    },
  });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  if (!validated.ok) assert.fail("unreachable");
  return validated.value;
};

const setDraft = async (artifactId: string, state: DocV2State, seq: number): Promise<void> => {
  await database.pool.query(
    `update "documentDrafts" set "seq" = $2, "formatVersion" = 2, "state" = $3::jsonb
     where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId, seq, JSON.stringify(state)],
  );
};

const insertNamedVersion = async (artifactId: string, name: string, state: DocV2State, seq: number) => {
  const versionId = randomUUID();
  await database.db.insert(documentV2Versions).values({
    versionId,
    artifactId,
    kind: "named",
    action: "named",
    name,
    tabId: "main",
    seq,
    state,
    anchors: [],
    anchorMap: {},
    authorId: owner.userId,
    authorKind: "person",
    surface: "web",
    sessionId: "f2b-test",
    incarnation: "f2b-test",
    restoredFromVersionId: null,
    createdAt: new Date(),
  });
  return versionId;
};

const mcpClient = async () => {
  const backend = createMcpBackend(database, sharedStore);
  const serverInstance = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
  })({ userId: owner.userId, scopes: ["artifacts:read", "artifacts:write"] });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await serverInstance.connect(serverTransport);
  const client = new Client({ name: "f2b-pin-test", version: "0.1.0" });
  await client.connect(clientTransport);
  return client;
};

before(async () => {
  if (!READY) return;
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
  const config = loadConfig({
    ...process.env,
    ARTIFLOW_S3_ENDPOINT: process.env.ARTIFLOW_S3_ENDPOINT ?? "http://127.0.0.1:9000",
    ARTIFLOW_S3_BUCKET: process.env.ARTIFLOW_S3_BUCKET ?? "f2b-memory-fixture",
    ARTIFLOW_S3_ACCESS_KEY_ID: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "fixture-access",
    ARTIFLOW_S3_SECRET_ACCESS_KEY: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "fixture-secret",
  });
  origin = config.publicOrigin;
  mutation.origin = origin;
  sharedStore = memoryStore().store;
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  app.route("/", createShareViewerApp({ database, store: sharedStore, auth, previewSecret: PREVIEW_SECRET }));
  app.route(
    "/",
    createAssetsApp({
      database,
      auth,
      store: sharedStore,
      publicOrigin: config.publicOrigin,
      previewSecret: PREVIEW_SECRET,
    }),
  );
  app.route("/", createEditingApp({ database, auth, store: sharedStore, publicOrigin: config.publicOrigin }));
  app.route("/", createLibraryApp({ database, auth, store: sharedStore, publicOrigin: config.publicOrigin }));
  const started = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const instance = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(instance));
    instance.once("error", reject);
  });
  server = started;
  baseUrl = `http://127.0.0.1:${(started.address() as { port: number }).port}`;
  const ownerSession = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "F2b Owner", email: `f2b-owner-${randomUUID()}@example.test` },
  );
  owner = { cookie: ownerSession.cookie, userId: ownerSession.userId, email: ownerSession.email };
  const otherAccount = await seedTrustedAccount(database, { name: "F2b Reader" });
  const otherCookie = await signInTrustedAccount(baseUrl, config.publicOrigin, otherAccount);
  other = { cookie: otherCookie, userId: otherAccount.userId, email: otherAccount.email };
});

after(async () => {
  if (!READY) return;
  if (server !== undefined)
    await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
  await database.close();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  const leftover = await admin.query<{ count: number }>(
    "select count(*)::int as count from pg_database where datname like $1",
    [`${DB_PREFIX}%`],
  );
  assert.equal(leftover.rows[0]?.count, 0);
  await admin.end();
});

test(
  "Docs v2 publish, named snapshots and pinned previews keep real content, title and permissions",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const created = await createDocV2Artifact({
      database,
      artifactStore: sharedStore,
      ownerId: owner.userId,
      title: "F2b pending doc",
      state: initialDocV2StateForTitle("Untitled document"),
    });
    assert.equal(created.ok, true, JSON.stringify(created));
    if (!created.ok) assert.fail("unreachable");
    const artifactId = created.value.artifactId;
    const currentState = stateOf(["Current content for the pin.", "[!pending] SECRET-CURRENT-NOTE"]);
    await setDraft(artifactId, currentState, 1);
    const namedState = stateOf(["Named delivery content.", "[!pending] SECRET-NAMED-NOTE"]);
    const versionId = await insertNamedVersion(artifactId, "Enviado al cliente", namedState, 0);

    const createdLinks: string[] = [];
    try {
      const livePreview = await read(
        `/api/artifacts/${artifactId}/delivery-preview?tabs=main&mode=pinned&docv2Version=${versionId}`,
        {},
        owner.cookie,
      );
      assert.equal(livePreview.status, 200, livePreview.text.slice(0, 300));
      assert.equal(livePreview.text.includes("Named delivery content."), true);
      assert.equal(livePreview.text.includes("Pinned to version"), true);
      assert.equal(livePreview.text.includes("SECRET-NAMED-NOTE"), false, "pending notes stay private in preview");

      const currentPreview = await read(
        `/api/artifacts/${artifactId}/delivery-preview?tabs=main&mode=pinned&docv2Version=current`,
        {},
        owner.cookie,
      );
      assert.equal(currentPreview.status, 200, currentPreview.text.slice(0, 300));
      assert.equal(currentPreview.text.includes("Current content for the pin."), true);
      assert.equal(
        currentPreview.text.includes("Untitled document"),
        false,
        "current pin never shows the stale creation shell",
      );

      const namedSnapshot = await read(
        `/api/artifacts/${artifactId}/doc-v2/snapshots`,
        { method: "POST", headers: mutation, body: JSON.stringify({ tabs: ["main"], versionId }) },
        owner.cookie,
      );
      assert.equal(namedSnapshot.status, 200, namedSnapshot.text);
      const namedRevisions = namedSnapshot.json?.pinnedRevisions as Record<string, string>;
      assert.equal(typeof namedRevisions?.main, "string");
      const namedLink = await read(
        `/api/artifacts/${artifactId}/links`,
        {
          method: "POST",
          headers: mutation,
          body: JSON.stringify({
            name: "Named pinned delivery",
            tabs: ["main"],
            downloads: true,
            pinnedRevisions: namedRevisions,
          }),
        },
        owner.cookie,
      );
      assert.equal(namedLink.status, 201, namedLink.text);
      createdLinks.push(String(namedLink.json?.id));
      const namedToken = String(namedLink.json?.token);
      const namedPage = await read(`/share/${namedToken}`);
      assert.equal(namedPage.status, 200, namedPage.text.slice(0, 300));
      assert.equal(namedPage.text.includes("Pinned to version"), true);
      assert.equal(namedPage.text.includes("Named delivery content."), true);
      assert.equal(namedPage.text.includes("Current content for the pin."), false);
      assert.equal(namedPage.text.includes("SECRET-NAMED-NOTE"), false);
      assert.equal(namedPage.text.includes("SECRET-CURRENT-NOTE"), false);
      assert.equal(namedPage.text.includes("share-downloads"), true);
      assert.equal(namedPage.text.includes("Download formats"), true);
      for (const format of ["markdown", "html", "text", "docx"]) {
        const exported = await read(`/share/${namedToken}/export?format=${format}&tab=main`);
        assert.equal(exported.status, 200, `${format}: ${exported.text.slice(0, 200)}`);
      }

      await database.pool.query(`update "artifacts" set "title" = $2 where "id" = $1`, [artifactId, "Renamed later"]);
      const pinnedAfterRename = await read(`/share/${namedToken}`);
      assert.equal(pinnedAfterRename.status, 200);
      assert.equal(pinnedAfterRename.text.includes("F2b pending doc"), true, "pinned link keeps its captured title");
      assert.equal(pinnedAfterRename.text.includes("Renamed later"), false);

      const currentSnapshot = await read(
        `/api/artifacts/${artifactId}/doc-v2/snapshots`,
        { method: "POST", headers: mutation, body: JSON.stringify({ tabs: ["main"] }) },
        owner.cookie,
      );
      assert.equal(currentSnapshot.status, 200, currentSnapshot.text);
      const currentRevisions = currentSnapshot.json?.pinnedRevisions as Record<string, string>;
      assert.notEqual(currentRevisions?.main, namedRevisions?.main, "current snapshot captures current content");
      const currentLink = await read(
        `/api/artifacts/${artifactId}/links`,
        {
          method: "POST",
          headers: mutation,
          body: JSON.stringify({ tabs: ["main"], pinnedRevisions: currentRevisions }),
        },
        owner.cookie,
      );
      assert.equal(currentLink.status, 201, currentLink.text);
      createdLinks.push(String(currentLink.json?.id));
      const currentPage = await read(`/share/${String(currentLink.json?.token)}`);
      assert.equal(currentPage.status, 200);
      assert.equal(currentPage.text.includes("Current content for the pin."), true);
      assert.equal(currentPage.text.includes("Named delivery content."), false);
      assert.equal(currentPage.text.includes("SECRET-CURRENT-NOTE"), false);

      const lastPreview = await read(
        `/api/artifacts/${artifactId}/delivery-preview?linkId=${String(currentLink.json?.id)}`,
        {},
        owner.cookie,
      );
      assert.equal(lastPreview.status, 200);
      assert.equal(lastPreview.text.includes("Current content for the pin."), true);

      const readerRow = await database.db
        .insert(artifactShares)
        .values({
          artifactId,
          sharedWithUserId: other.userId,
          grantedByUserId: owner.userId,
          role: "reader",
        })
        .returning({ id: artifactShares.id });
      assert.equal(readerRow.length, 1);
      const readerPublish = await read(
        `/api/artifacts/${artifactId}/doc-v2/publish`,
        { method: "POST", headers: mutation, body: JSON.stringify({ tabId: "main" }) },
        other.cookie,
      );
      assert.equal(readerPublish.status, 403);
      const readerSnapshot = await read(
        `/api/artifacts/${artifactId}/doc-v2/snapshots`,
        { method: "POST", headers: mutation, body: JSON.stringify({ tabs: ["main"] }) },
        other.cookie,
      );
      assert.equal(readerSnapshot.status, 403);

      const client = await mcpClient();
      try {
        const secondContent = stateOf(["Second draft for publish."]);
        await setDraft(artifactId, secondContent, 2);
        const published = await client.callTool({ name: "document_publish", arguments: { artifactId } });
        assert.notEqual(published.isError, true, JSON.stringify(published));
        const publishedPayload = jsonPayloadOf(published);
        assert.equal(publishedPayload.revisionNumber, 4, "the next main revision is created");
        assert.equal(publishedPayload.seqFrom, 2);
        assert.equal(publishedPayload.seqTo, 2);
        const again = await client.callTool({ name: "document_publish", arguments: { artifactId } });
        assert.equal(again.isError, true);
        const againPayload = jsonPayloadOf(again);
        assert.equal(againPayload.error, "nothing_to_publish");
        assert.equal(againPayload.message, "no_pending_operations");
        for (const format of ["html", "markdown", "docx"]) {
          const exported = await client.callTool({ name: "document_export", arguments: { artifactId, format } });
          assert.notEqual(exported.isError, true, JSON.stringify(exported));
          assert.ok(String(jsonPayloadOf(exported).bytesBase64 ?? "").length > 0);
        }
      } finally {
        await client.close();
      }
    } finally {
      for (const linkId of createdLinks) {
        await read(
          `/api/artifacts/${artifactId}/links/${linkId}`,
          { method: "DELETE", headers: mutation, body: "{}" },
          owner.cookie,
        );
      }
    }
  },
);

test(
  "Docs v2 snapshot refuses an unknown tab in a named version and an empty selection",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const created = await createDocV2Artifact({
      database,
      artifactStore: sharedStore,
      ownerId: owner.userId,
      title: "F2b tab errors",
      state: initialDocV2StateForTitle("F2b tab errors"),
    });
    assert.equal(created.ok, true, JSON.stringify(created));
    if (!created.ok) assert.fail("unreachable");
    await setDraft(created.value.artifactId, stateOf(["Main body"]), 1);
    const versionId = await insertNamedVersion(created.value.artifactId, "Main only", stateOf(["Main body"]), 1);
    const missingTab = await read(
      `/api/artifacts/${created.value.artifactId}/doc-v2/snapshots`,
      { method: "POST", headers: mutation, body: JSON.stringify({ tabs: ["main", "missing"], versionId }) },
      owner.cookie,
    );
    assert.equal(missingTab.status, 400);
    assert.equal(missingTab.json?.error, "version_tab_missing");
    const emptyTabs = await read(
      `/api/artifacts/${created.value.artifactId}/doc-v2/snapshots`,
      { method: "POST", headers: mutation, body: JSON.stringify({ tabs: [] }) },
      owner.cookie,
    );
    assert.equal(emptyTabs.status, 400);
    assert.equal(emptyTabs.json?.error, "invalid_tabs");
  },
);
