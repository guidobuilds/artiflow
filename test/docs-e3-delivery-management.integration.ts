import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { canonicalDocBytes, validateDocState, type DocState } from "@artiflow/domain/doc";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createAssetsApp } from "../apps/api/src/routes/assets.ts";
import { createPreviewAssetToken } from "../apps/api/src/application/public-links/preview-token.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createTabsApp } from "../apps/api/src/routes/tabs.ts";
import { artifactComments, documentTabs } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { storeArtifactAsset } from "../apps/api/src/adapters/postgres/asset-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount, trustedSession } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing";
const DB_PREFIX = "artiflow_e3_delivery_test_";
const PREVIEW_SECRET = "artiflow-e3-preview-secret-for-tests";
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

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
let sharingAuth: ReturnType<typeof createAuth>;

const rejectedTabRead = () => {
  const failure = new Error("document tabs read failed");
  const chain: {
    where: () => typeof chain;
    orderBy: () => typeof chain;
    limit: () => typeof chain;
    then: (resolve: (value: never) => void, reject: (error: Error) => void) => void;
  } = {
    where: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    then: (_resolve, reject) => reject(failure),
  };
  return chain;
};

const failingTabsDatabase = (base: Database): Database => ({
  ...base,
  db: new Proxy(base.db, {
    get(target, property) {
      if (property === "select") {
        return (...args: unknown[]) => {
          const select = target.select as unknown as (...input: unknown[]) => unknown;
          const builder = select.apply(target, args);
          if (typeof builder !== "object" || builder === null) return builder;
          return new Proxy(builder, {
            get(inner, key) {
              if (key === "from") {
                return (table: unknown) => {
                  if (table === documentTabs) return rejectedTabRead();
                  const from = Reflect.get(inner, key, inner);
                  return typeof from === "function" ? from.call(inner, table) : from;
                };
              }
              const value = Reflect.get(inner, key, inner);
              return typeof value === "function" ? value.bind(inner) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }),
});

const read = async (path: string, init: RequestInit = {}, cookie?: string): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(cookie === undefined ? {} : { cookie }) },
    signal: AbortSignal.timeout(15_000),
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
const createLink = async (artifactId: string, body: Record<string, unknown>, cookie = owner.cookie) => {
  const created = await read(
    `/api/artifacts/${artifactId}/links`,
    { method: "POST", headers: mutation, body: JSON.stringify(body) },
    cookie,
  );
  assert.equal(created.status, 201, created.text);
  return {
    id: String(created.json?.id),
    token: String(created.json?.token),
    json: created.json ?? {},
  };
};
const patchLink = (artifactId: string, linkId: string, body: Record<string, unknown>) =>
  read(
    `/api/artifacts/${artifactId}/links/${linkId}`,
    { method: "PATCH", headers: mutation, body: JSON.stringify(body) },
    owner.cookie,
  );

const insertComment = async (artifactId: string, tabId: string | null, body: string): Promise<void> => {
  await database.db.insert(artifactComments).values({
    artifactId,
    authorId: owner.userId,
    parentId: null,
    tabId,
    anchor: { kind: "doc", tabId: tabId ?? "main", nodeId: node(999), targetKind: "block", quotedText: "x" },
    body,
  });
};

let sharedStore: ReturnType<typeof memoryStore>["store"];

const node = (n: number): string => `n_${n.toString(16).padStart(32, "0")}`;
const paragraph = (id: string, content: unknown[]) => ({ type: "paragraph", attrs: { nodeId: id }, content });
const textNode = (text: string) => ({ type: "text", text });
const heading = (id: string, level: number, text: string) => ({
  type: "heading",
  attrs: { nodeId: id, level },
  content: [textNode(text)],
});
const internalRef = (id: string, targetNodeId: string, label: string) => ({
  type: "internalRef",
  attrs: { nodeId: id, targetNodeId, label },
});
const imageNode = (id: string, sha256: string, alt: string) => ({
  type: "image",
  attrs: { nodeId: id, kind: "asset", sha256, alt, caption: null, width: null, alignment: "left" },
});
const pngBytes = (marker: number): Uint8Array =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker, marker, marker, marker]);
const seedPng = async (artifactId: string, marker: number): Promise<string> => {
  const stored = await storeArtifactAsset({
    db: database.db,
    artifactStore: sharedStore,
    artifactId,
    contentType: "image/png",
    bytes: pngBytes(marker),
  });
  assert.equal(stored.ok, true, JSON.stringify(stored));
  if (!stored.ok) assert.fail("unreachable");
  return stored.value.sha256;
};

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

const insertDocRevision = async (input: {
  artifactId: string;
  tabId: string;
  title: string;
  state: DocState;
  position: number;
}) => {
  const bytes = canonicalDocBytes(input.state);
  const digest = sha(bytes);
  const revisionId = randomUUID();
  const storageKey = `artifacts/${randomUUID()}`;
  const stored = await sharedStore.putRevisionAtKey(storageKey, bytes, digest);
  assert.equal(stored.ok, true, JSON.stringify(stored));
  if (input.position === 0) {
    await database.pool.query(
      `insert into "artifacts" ("id","ownerId","title","kind","observedSizeBytes","publishedSeq")
       values ($1,$2,$3,'doc',$4,1)`,
      [input.artifactId, owner.userId, input.title, bytes.length],
    );
  }
  await database.pool.query(
    `insert into "artifactRevisions" ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey")
     values ($1,$2,$3,1,2,0,0,$4,$5,$6)`,
    [revisionId, input.artifactId, input.tabId, bytes.length, digest, storageKey],
  );
  if (input.position === 0) {
    await database.pool.query(`update "artifacts" set "currentRevisionId" = $1 where "id" = $2`, [
      revisionId,
      input.artifactId,
    ]);
  }
  await database.pool.query(
    `insert into "documentTabs" ("artifactId","tabId","name","position","publishedSeq","currentRevisionId")
     values ($1,$2,$3,$4,1,$5)`,
    [input.artifactId, input.tabId, input.tabId === "main" ? "Main" : input.title, input.position, revisionId],
  );
  return { revisionId, bytes, digest };
};

const seedDocDraft = async (artifactId: string, tabId: string, state: DocState): Promise<void> => {
  await database.pool.query(
    `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","anchors","anchorMap","protectedNodes","updatedByUserId")
     values ($1,$2,0,2,$3::jsonb,'[]'::jsonb,'{}'::jsonb,'[]'::jsonb,$4)`,
    [artifactId, tabId, JSON.stringify(state), owner.userId],
  );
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
  const current = await database.pool.query<{ name: string }>("select current_database() as name");
  assert.equal(current.rows[0]?.name, databaseName);
  const config = loadConfig({
    ...process.env,
    ARTIFLOW_S3_ENDPOINT: process.env.ARTIFLOW_S3_ENDPOINT ?? "http://127.0.0.1:9000",
    ARTIFLOW_S3_BUCKET: process.env.ARTIFLOW_S3_BUCKET ?? "e3-memory-fixture",
    ARTIFLOW_S3_ACCESS_KEY_ID: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "fixture-access",
    ARTIFLOW_S3_SECRET_ACCESS_KEY: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "fixture-secret",
  });
  origin = config.publicOrigin;
  mutation.origin = origin;
  sharedStore = memoryStore().store;
  const auth = createAuth(config, database);
  sharingAuth = auth;
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  app.route(
    "/",
    createShareViewerApp({
      database,
      store: sharedStore,
      auth,
      previewSecret: PREVIEW_SECRET,
    }),
  );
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
  app.route("/", createTabsApp({ database, auth, store: sharedStore, publicOrigin: config.publicOrigin }));
  app.route("/", createLibraryApp({ database, auth, store: sharedStore, publicOrigin: config.publicOrigin }));
  const started = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const instance = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(instance));
    instance.once("error", reject);
  });
  server = started;
  baseUrl = `http://127.0.0.1:${(started.address() as { port: number }).port}`;
  const ownerSession = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "E3 Owner", email: `e3-owner-${randomUUID()}@example.test` },
  );
  owner = { cookie: ownerSession.cookie, userId: ownerSession.userId, email: ownerSession.email };
  const otherAccount = await seedTrustedAccount(database, { name: "E3 Recipient" });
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
  "named deliveries select explicit tabs, keep downloads off, preview as recipient and never widen",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainState = stateOf([
      heading(node(100), 1, "Main delivery"),
      paragraph(node(101), [textNode("Main public paragraph.")]),
      paragraph(node(102), [textNode("[!pending] SECRET-MAIN-NOTE")]),
    ]);
    const seeded = await insertDocRevision({
      artifactId,
      tabId: "main",
      title: "Delivery document",
      state: mainState,
      position: 0,
    });
    await seedDocDraft(artifactId, "main", mainState);
    const notasState = stateOf([
      heading(node(200), 1, "Notas"),
      paragraph(node(201), [textNode("Notas secret paragraph.")]),
    ]);
    const saved = await insertDocRevision({
      artifactId,
      tabId: "notas",
      title: "Notas",
      state: notasState,
      position: 1,
    });
    await seedDocDraft(artifactId, "notas", notasState);
    await insertComment(artifactId, null, "MAIN-COMMENT");
    await insertComment(artifactId, "notas", "NOTAS-COMMENT");

    const first = await createLink(artifactId, { name: "Client proposal", tabs: ["main"] });
    assert.equal(first.json.name, "Client proposal");
    assert.deepEqual(first.json.tabs, ["main"]);
    assert.equal(first.json.downloads, false, "downloads are disabled by default");
    assert.equal(first.json.showGeneration, true);
    const second = await createLink(artifactId, { name: "Technical team", tabs: ["main", "notas"] });
    assert.deepEqual(second.json.tabs, ["main", "notas"]);
    assert.equal(second.json.downloads, false);

    const listed = await read(`/api/artifacts/${artifactId}/links`, {}, owner.cookie);
    assert.equal(listed.status, 200);
    const rows = listed.json?.links as Record<string, unknown>[];
    assert.equal(rows.length, 2, "multiple deliveries coexist");
    assert.deepEqual(rows.map((row) => row.name).sort(), ["Client proposal", "Technical team"]);
    assert.equal(
      rows.every((row) => row.downloads === false),
      true,
    );

    const unknownTab = await read(
      `/api/artifacts/${artifactId}/links`,
      { method: "POST", headers: mutation, body: JSON.stringify({ tabs: ["main", "missing"] }) },
      owner.cookie,
    );
    assert.equal(unknownTab.status, 400);

    const nuevoState = stateOf([heading(node(300), 1, "Nuevo"), paragraph(node(301), [textNode("NUEVO-TAB-SECRET")])]);
    const savedNew = await insertDocRevision({
      artifactId,
      tabId: "nuevo",
      title: "Nuevo",
      state: nuevoState,
      position: 2,
    });
    await seedDocDraft(artifactId, "nuevo", nuevoState);
    assert.equal(typeof savedNew.revisionId, "string");

    const heavy = await createLink(artifactId, { tabs: ["main", "notas"] });
    await database.pool.query(`update "artifactPublicLinks" set "tabs" = null where "id" = $1`, [heavy.id]);
    const legacyWiden = await patchLink(artifactId, heavy.id, { tabs: ["main", "nuevo"] });
    assert.deepEqual([legacyWiden.status, legacyWiden.json], [403, { error: "tabs_not_allowed" }]);
    const legacyPage = await read(`/share/${heavy.token}`);
    assert.equal(legacyPage.status, 200);
    assert.equal(legacyPage.text.includes("NUEVO-TAB-SECRET"), false);
    assert.equal((await read(`/share/${heavy.token}?tab=nuevo`)).status, 404);
    const legacyNarrow = await patchLink(artifactId, heavy.id, { tabs: ["main"] });
    assert.equal(legacyNarrow.status, 200);
    const legacyStillWide = await patchLink(artifactId, heavy.id, { tabs: ["main", "notas"] });
    assert.equal(legacyStillWide.status, 403);

    const firstPage = await read(`/share/${first.token}`);
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.text.includes("Main public paragraph."), true);
    assert.equal(firstPage.text.includes("SECRET-MAIN-NOTE"), false);
    assert.equal(firstPage.text.includes("Notas secret paragraph."), false);
    assert.equal(firstPage.text.includes("NUEVO-TAB-SECRET"), false, "a new tab is not added automatically");
    assert.equal(firstPage.text.includes("Notas"), false, "excluded tab names stay hidden");
    assert.equal(firstPage.text.includes("Live link:"), true, "a live link warns the reader");
    assert.equal(firstPage.text.includes("vnotice"), true);
    assert.equal(firstPage.text.includes("MAIN-COMMENT"), false, "comments are off by default");
    assert.equal(firstPage.text.includes("Main public paragraph."), true);
    assert.equal((await read(`/share/${first.token}?tab=notas`)).status, 404);
    assert.equal((await read(`/share/${first.token}?tab=nuevo`)).status, 404);

    const secondPage = await read(`/share/${second.token}`);
    assert.equal(secondPage.status, 200);
    assert.match(secondPage.text, /share-tabs/);
    assert.match(secondPage.text, /aria-current="page"[^>]*>[Mm]ain</);
    assert.match(secondPage.text, /href="\/share\/[^"]+\?tab=notas"[^>]*>Notas</);
    assert.equal(secondPage.text.includes("NUEVO-TAB-SECRET"), false);
    assert.equal(secondPage.text.includes("Nuevo"), false, "new tab names are never listed until authorized");
    const secondNotas = await read(`/share/${second.token}?tab=notas`);
    assert.equal(secondNotas.status, 200);
    assert.equal(secondNotas.text.includes("Notas secret paragraph."), true);
    assert.equal(secondNotas.text.includes("Main public paragraph."), false);
    assert.match(secondNotas.text, /aria-current="page"[^>]*>Notas</);

    const notasRevisionId = saved.revisionId;
    assert.equal(typeof notasRevisionId, "string");
    const pinnedNotas = await createLink(artifactId, {
      name: "Notas only",
      tabs: ["notas"],
      pinnedRevisions: { notas: notasRevisionId as string },
    });
    assert.equal(pinnedNotas.json.pinnedRevisionId, null);
    const pinnedNotasPage = await read(`/share/${pinnedNotas.token}`);
    assert.equal(pinnedNotasPage.status, 200);
    assert.equal(pinnedNotasPage.text.includes("Pinned to version"), true);
    assert.equal(pinnedNotasPage.text.includes("Notas secret paragraph."), true);
    assert.equal(pinnedNotasPage.text.includes("Main public paragraph."), false);
    const pinnedNotasPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${pinnedNotas.id}`,
      {},
      owner.cookie,
    );
    assert.equal(pinnedNotasPreview.status, 200);
    assert.equal(pinnedNotasPreview.text.includes("Pinned to version"), true);
    assert.equal(pinnedNotasPreview.text.includes("Notas secret paragraph."), true);
    assert.equal(pinnedNotasPreview.text.includes("Main public paragraph."), false);

    const previewOfPinned = (query: string, cookie?: string) =>
      read(`/api/artifacts/${artifactId}/delivery-preview?linkId=${pinnedNotas.id}&${query}`, {}, cookie);
    const addedTab = await previewOfPinned("tabs=notas,main&tab=main", owner.cookie);
    assert.equal(addedTab.status, 200, "an unsaved tab can be previewed on a pinned link");
    assert.equal(addedTab.text.includes("Main public paragraph."), true);
    assert.equal(addedTab.text.includes("Pinned to the current version"), true);
    const keptTab = await previewOfPinned("tabs=notas,main", owner.cookie);
    assert.equal(keptTab.status, 200);
    assert.equal(keptTab.text.includes("Notas secret paragraph."), true);
    assert.equal(keptTab.text.includes("Pinned to version"), true, "a tab that stays keeps its own pin");
    assert.equal((await previewOfPinned("tabs=notas,missing", owner.cookie)).status, 400);
    assert.equal((await previewOfPinned("tabs=notas,main", other.cookie)).status, 404);
    assert.equal((await previewOfPinned("tabs=notas,main")).status, 401);

    const failingViewer = new Hono();
    failingViewer.route(
      "/",
      createShareViewerApp({
        database: failingTabsDatabase(database),
        store: sharedStore,
        auth: sharingAuth,
        previewSecret: PREVIEW_SECRET,
      }),
    );
    const failingServer = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const instance = serve({ fetch: failingViewer.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(instance));
      instance.once("error", reject);
    });
    try {
      const failingBase = `http://127.0.0.1:${(failingServer.address() as { port: number }).port}`;
      const readFrom = async (path: string, cookie?: string): Promise<Reply> => {
        const response = await fetch(`${failingBase}${path}`, {
          headers: cookie === undefined ? {} : { cookie },
          signal: AbortSignal.timeout(15_000),
        });
        const text = await response.text();
        return {
          status: response.status,
          text,
          json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
          headers: response.headers,
        };
      };
      const previewAt = (query: string, cookie?: string) =>
        readFrom(`/api/artifacts/${artifactId}/delivery-preview?${query}`, cookie);
      const linked = `linkId=${pinnedNotas.id}`;
      const beforeFailedPreviews = await read(`/api/artifacts/${artifactId}/links`, {}, owner.cookie);
      assert.equal(beforeFailedPreviews.status, 200);

      const mainWithLink = await previewAt(`${linked}&tabs=main`, owner.cookie);
      assert.equal(mainWithLink.status, 200, mainWithLink.text.slice(0, 200));
      assert.equal(mainWithLink.text.includes("Main public paragraph."), true);
      assert.equal(mainWithLink.text.includes("Notas secret paragraph."), false);
      const badWithLink = await previewAt(`${linked}&tabs=notas,main`, owner.cookie);
      assert.equal(badWithLink.status, 400);
      assert.deepEqual(badWithLink.json, { error: "invalid_tabs" });
      assert.equal(badWithLink.text.includes("Main public paragraph."), false);
      assert.equal(badWithLink.text.includes("Notas secret paragraph."), false);

      const mainWithoutLink = await previewAt("tabs=main", owner.cookie);
      assert.equal(mainWithoutLink.status, 200, mainWithoutLink.text.slice(0, 200));
      assert.equal(mainWithoutLink.text.includes("Main public paragraph."), true);
      assert.equal(mainWithoutLink.text.includes("Notas secret paragraph."), false);
      const badWithoutLink = await previewAt("tabs=notas,main", owner.cookie);
      assert.equal(badWithoutLink.status, 400);
      assert.deepEqual(badWithoutLink.json, { error: "invalid_tabs" });
      assert.equal(badWithoutLink.text.includes("Main public paragraph."), false);
      assert.equal(badWithoutLink.text.includes("Notas secret paragraph."), false);

      assert.equal((await previewAt(`${linked}&tabs=notas,main`, other.cookie)).status, 404);
      assert.equal((await previewAt("tabs=notas,main", other.cookie)).status, 404);
      assert.equal((await previewAt(`${linked}&tabs=notas,main`)).status, 401);
      assert.equal((await previewAt("tabs=notas,main")).status, 401);

      const publicPageAfter = await read(`/share/${pinnedNotas.token}`);
      assert.equal(publicPageAfter.status, 200);
      assert.equal(publicPageAfter.text.includes("Notas secret paragraph."), true);
      assert.equal(publicPageAfter.text.includes("Main public paragraph."), false);
      const afterFailedPreviews = await read(`/api/artifacts/${artifactId}/links`, {}, owner.cookie);
      assert.equal(afterFailedPreviews.status, 200);
      assert.deepEqual(afterFailedPreviews.json?.links, beforeFailedPreviews.json?.links);
    } finally {
      await new Promise<void>((resolve, reject) => failingServer.close((error) => (error ? reject(error) : resolve())));
    }

    const publicAfterPreview = await read(`/share/${pinnedNotas.token}?tab=main`);
    assert.equal(publicAfterPreview.text.includes("Main public paragraph."), false, "a preview changes nothing");

    const beforePreviews = await read(`/api/artifacts/${artifactId}/links`, {}, owner.cookie);
    assert.equal(beforePreviews.status, 200);
    const beforePreviewRows = beforePreviews.json?.links;
    assert.equal(Array.isArray(beforePreviewRows), true);
    const beforePreviewCount = Array.isArray(beforePreviewRows) ? beforePreviewRows.length : -1;
    const previewLive = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main&mode=live`,
      {},
      owner.cookie,
    );
    assert.equal(previewLive.status, 200, previewLive.text.slice(0, 200));
    assert.equal(previewLive.text.includes("Main public paragraph."), true);
    assert.equal(previewLive.text.includes("SECRET-MAIN-NOTE"), false);
    assert.equal(previewLive.text.includes("Notas secret paragraph."), false);
    assert.equal(previewLive.text.includes("MAIN-COMMENT"), false);
    assert.equal(previewLive.text.includes("Live link:"), true);
    const previewComments = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main&mode=live&showComments=1`,
      {},
      owner.cookie,
    );
    assert.equal(previewComments.text.includes("MAIN-COMMENT"), true);
    assert.equal(previewComments.text.includes("NOTAS-COMMENT"), false);
    const previewBoth = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,notas&mode=live&tab=notas`,
      {},
      owner.cookie,
    );
    assert.equal(previewBoth.status, 200);
    assert.equal(previewBoth.text.includes("Notas secret paragraph."), true);
    assert.equal(previewBoth.text.includes("NUEVO-TAB-SECRET"), false);
    const previewNoAuth = await read(`/api/artifacts/${artifactId}/delivery-preview?tabs=main`);
    assert.equal(previewNoAuth.status, 401);
    const previewOther = await read(`/api/artifacts/${artifactId}/delivery-preview?tabs=main`, {}, other.cookie);
    assert.equal(previewOther.status, 404, "preview is reserved to the owner");
    const previewOtherLink = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${first.id}`,
      {},
      other.cookie,
    );
    assert.equal(previewOtherLink.status, 404, "link preview is also reserved to the owner");
    const unknownPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,missing`,
      {},
      owner.cookie,
    );
    assert.equal(unknownPreview.status, 400);
    const explicitNewPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,nuevo`,
      {},
      owner.cookie,
    );
    assert.equal(explicitNewPreview.status, 200);
    assert.equal(explicitNewPreview.text.includes("NUEVO-TAB-SECRET"), false, "live preview omits pending notes");
    const afterPreviews = await read(`/api/artifacts/${artifactId}/links`, {}, owner.cookie);
    assert.equal(afterPreviews.status, 200);
    const afterPreviewsLinks = afterPreviews.json?.links;
    assert.equal(Array.isArray(afterPreviewsLinks), true);
    assert.equal(
      Array.isArray(afterPreviewsLinks) ? afterPreviewsLinks.length : -1,
      beforePreviewCount,
      "preview never creates a link",
    );

    const pinned = await createLink(artifactId, {
      name: "Frozen invoice",
      tabs: ["main"],
      pinnedRevisionId: seeded.revisionId,
    });
    const pinnedCreatedAtTitle = "Delivery document";
    const renamed = await read(
      `/api/artifacts/${artifactId}/metadata`,
      { method: "PATCH", headers: mutation, body: JSON.stringify({ title: "Renamed delivery" }) },
      owner.cookie,
    );
    assert.equal(renamed.status, 200, renamed.text);
    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("Pinned to version"), true);
    assert.equal(pinnedPage.text.includes("Live link:"), false);
    assert.equal(pinnedPage.text.includes(pinnedCreatedAtTitle), true, "pinned link keeps its captured title");
    assert.equal(pinnedPage.text.includes("Renamed delivery"), false);
    assert.equal(pinnedPage.text.includes("SECRET-MAIN-NOTE"), false);
    const pinnedPreviewLink = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${pinned.id}`,
      {},
      owner.cookie,
    );
    assert.equal(pinnedPreviewLink.status, 200);
    assert.equal(pinnedPreviewLink.text.includes("Pinned to version"), true);
    assert.equal(pinnedPreviewLink.text.includes(pinnedCreatedAtTitle), true);
    assert.equal(pinnedPreviewLink.text.includes("Renamed delivery"), false);
    const livePreviewLink = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${first.id}`,
      {},
      owner.cookie,
    );
    assert.equal(livePreviewLink.text.includes("Renamed delivery"), true);

    const newRevisionBytes = canonicalDocBytes(
      stateOf([heading(node(900), 1, "Main delivery"), paragraph(node(901), [textNode("UPDATED-MAIN-VERSION")])]),
    );
    const newDigest = sha(newRevisionBytes);
    const newRevisionId = randomUUID();
    const storageKey = `artifacts/${randomUUID()}`;
    const stored = await sharedStore.putRevisionAtKey(storageKey, newRevisionBytes, newDigest);
    assert.equal(stored.ok, true);
    await database.pool.query(
      `insert into "artifactRevisions" ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey")
       values ($1,$2,'main',2,2,0,0,$3,$4,$5)`,
      [newRevisionId, artifactId, newRevisionBytes.length, newDigest, storageKey],
    );
    await database.pool.query(`update "artifacts" set "currentRevisionId" = $1 where "id" = $2`, [
      newRevisionId,
      artifactId,
    ]);
    const repinned = await patchLink(artifactId, pinned.id, { repinToCurrent: true });
    assert.equal(repinned.status, 200, repinned.text);
    assert.equal(repinned.json?.pinnedRevisionId, newRevisionId);
    const pinnedAfter = await read(`/share/${pinned.token}`);
    assert.equal(pinnedAfter.status, 200);
    assert.equal(pinnedAfter.text.includes("UPDATED-MAIN-VERSION"), true, "explicit repin keeps the URL");
    assert.equal(pinnedAfter.text.includes("Renamed delivery"), true, "repin captures the current title");
    assert.equal(pinnedAfter.text.includes(pinnedCreatedAtTitle), false);

    const downloadOff = await read(`/api/share/${second.token}/export?format=markdown`);
    assert.equal(downloadOff.status, 404, "downloads stay off until enabled");
    const enableDownload = await patchLink(artifactId, second.id, { downloads: true });
    assert.equal(enableDownload.status, 200);
    const downloadOn = await read(`/api/share/${second.token}/export?format=markdown&tab=notas`);
    assert.equal(downloadOn.status, 200);
    assert.equal(downloadOn.headers.get("cache-control"), "no-store");
    assert.equal(downloadOn.text.includes("Notas secret paragraph."), true);
    assert.equal(downloadOn.text.includes("NUEVO-TAB-SECRET"), false);

    const rotated = await read(
      `/api/artifacts/${artifactId}/links/${second.id}/rotate`,
      { method: "POST", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(rotated.status, 201, rotated.text);
    assert.equal(rotated.json?.name, "Technical team");
    assert.equal(rotated.json?.downloads, true);
    assert.deepEqual(rotated.json?.tabs, ["main", "notas"]);
    assert.equal((await read(`/share/${second.token}`)).status, 404, "rotation invalidates the old address");
    const rotatedToken = String(rotated.json?.token);
    assert.equal((await read(`/share/${rotatedToken}?tab=notas`)).status, 200);

    const syncWiden = await patchLink(artifactId, first.id, { tabs: ["main", "notas"] });
    assert.equal(syncWiden.status, 200, syncWiden.text);
    const widened = await read(`/share/${first.token}?tab=notas`);
    assert.equal(widened.status, 200, "the owner can explicitly widen an explicit link");
    assert.equal(widened.text.includes("Notas secret paragraph."), true);
    assert.equal(widened.text.includes("NUEVO-TAB-SECRET"), false);
    const narrow = await patchLink(artifactId, first.id, { tabs: ["main"] });
    assert.equal(narrow.status, 200);
    const narrowedComments = await patchLink(artifactId, first.id, { showComments: true });
    assert.equal(narrowedComments.status, 200);
    const narrowedPage = await read(`/share/${first.token}`);
    assert.equal(narrowedPage.text.includes("MAIN-COMMENT"), true);
    assert.equal(narrowedPage.text.includes("Notas secret paragraph."), false);
    assert.equal((await read(`/share/${first.token}?tab=notas`)).status, 404);
    const revoked = await read(
      `/api/artifacts/${artifactId}/links/${first.id}`,
      { method: "DELETE", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(revoked.status, 200);
    assert.equal((await read(`/share/${first.token}`)).status, 404);
    const revokedPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${first.id}`,
      {},
      owner.cookie,
    );
    assert.equal(revokedPreview.status, 404, "a revoked link has no preview");
  },
);

test(
  "preview honors authorized tabs, private references and pending notes without exposing them",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const targetNode = node(2);
    const mainState = stateOf([
      heading(node(1), 1, "Doc Delivery"),
      paragraph(node(3), [internalRef(node(4), targetNode, "Secret target")]),
      paragraph(node(5), [textNode("[!pending] SECRET-PENDING")]),
    ]);
    const notasState = stateOf([
      heading(node(6), 1, "Notas"),
      paragraph(targetNode, [textNode("SECRET-NOTAS-TARGET")]),
    ]);
    const mainRevision = await insertDocRevision({
      artifactId,
      tabId: "main",
      title: "Doc delivery",
      state: mainState,
      position: 0,
    });
    await insertDocRevision({
      artifactId,
      tabId: "notas",
      title: "Notas",
      state: notasState,
      position: 1,
    });
    await seedDocDraft(artifactId, "main", mainState);
    await seedDocDraft(artifactId, "notas", notasState);

    const scoped = await createLink(artifactId, { tabs: ["main"] });
    const scopedPage = await read(`/share/${scoped.token}`);
    assert.equal(scopedPage.status, 200);
    assert.equal(scopedPage.text.includes("Doc Delivery"), true);
    assert.equal(scopedPage.text.includes("SECRET-NOTAS-TARGET"), false);
    assert.equal(scopedPage.text.includes("SECRET-PENDING"), false);
    assert.equal(scopedPage.text.includes(targetNode), false, "out-of-scope reference target is hidden");
    assert.equal(scopedPage.text.includes('data-ref-state="out-of-scope"'), true);

    const scopedPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main&mode=live`,
      {},
      owner.cookie,
    );
    assert.equal(scopedPreview.status, 200, scopedPreview.text.slice(0, 200));
    assert.equal(scopedPreview.text.includes("Doc Delivery"), true);
    assert.equal(scopedPreview.text.includes("SECRET-NOTAS-TARGET"), false);
    assert.equal(scopedPreview.text.includes("SECRET-PENDING"), false);
    assert.equal(scopedPreview.text.includes(targetNode), false);
    assert.equal(scopedPreview.text.includes('data-ref-state="out-of-scope"'), true);

    const bothPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,notas&mode=live`,
      {},
      owner.cookie,
    );
    assert.equal(bothPreview.status, 200);
    assert.equal(bothPreview.text.includes("share-tabs"), true);
    assert.equal(bothPreview.text.includes("tab=notas"), true);
    assert.equal(
      (
        await read(
          `/api/artifacts/${artifactId}/delivery-preview?tabs=main,notas&mode=live&tab=notas`,
          {},
          owner.cookie,
        )
      ).text.includes("SECRET-NOTAS-TARGET"),
      true,
    );

    const pinned = await createLink(artifactId, {
      name: "Doc pinned",
      tabs: ["main"],
      pinnedRevisionId: mainRevision.revisionId,
    });
    const pinnedPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?linkId=${pinned.id}`,
      {},
      owner.cookie,
    );
    assert.equal(pinnedPreview.status, 200);
    assert.equal(pinnedPreview.text.includes("Pinned to version"), true);
    assert.equal(pinnedPreview.text.includes("SECRET-PENDING"), false);
    assert.equal(pinnedPreview.text.includes("SECRET-NOTAS-TARGET"), false);
  },
);

test(
  "recipient preview fetches only its authorized images through signed same-origin asset urls",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainImageNode = node(2);
    const notasImageNode = node(5);
    const shaMain = sha(pngBytes(41));
    const shaNotas = sha(pngBytes(42));
    assert.notEqual(shaMain, shaNotas);
    const mainState = stateOf([
      heading(node(1), 1, "Preview image main"),
      imageNode(mainImageNode, shaMain, "Main image"),
    ]);
    const notasState = stateOf([
      heading(node(4), 1, "Preview image notas"),
      imageNode(notasImageNode, shaNotas, "Notas image"),
    ]);
    await insertDocRevision({ artifactId, tabId: "main", title: "Preview image", state: mainState, position: 0 });
    await insertDocRevision({ artifactId, tabId: "notas", title: "Notas", state: notasState, position: 1 });
    await seedDocDraft(artifactId, "main", mainState);
    await seedDocDraft(artifactId, "notas", notasState);
    assert.equal(await seedPng(artifactId, 41), shaMain);
    assert.equal(await seedPng(artifactId, 42), shaNotas);

    const preview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,notas&mode=live`,
      {},
      owner.cookie,
    );
    assert.equal(preview.status, 200, preview.text.slice(0, 200));
    assert.equal(preview.text.includes("data:image/"), false, "the preview uses a signed same-origin asset URL");
    assert.equal(preview.text.includes(`/asset/${shaNotas}`), false, "excluded tab images are not referenced");
    const mainSrcMatch = /<img[^>]+src="([^"]+)"/.exec(preview.text);
    assert.ok(mainSrcMatch, "the authorized image is rendered");
    const mainSrc = mainSrcMatch[1] ?? "";
    assert.match(mainSrc, new RegExp(`^/artifact/${artifactId}/asset/${shaMain}\\?preview=`));
    assert.equal(preview.headers.get("content-security-policy")?.includes("img-src 'self'"), true);
    assert.equal(preview.headers.get("content-security-policy")?.includes("data:"), false);

    const direct = await fetch(`${baseUrl}${mainSrc}`, { signal: AbortSignal.timeout(15_000) });
    assert.equal(direct.status, 200, "the signed preview asset loads without a session cookie");
    assert.equal(direct.headers.get("content-type"), "image/png");
    assert.deepEqual(new Uint8Array(await direct.arrayBuffer()), pngBytes(41));

    const token = new URLSearchParams(mainSrc.split("?")[1] ?? "").get("preview") ?? "";
    assert.notEqual(token, "");
    const excluded = await read(`/artifact/${artifactId}/asset/${shaNotas}?preview=${encodeURIComponent(token)}`);
    assert.equal(excluded.status, 404, "the signed preview token never authorizes another tab asset");
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const tamperedReply = await read(
      `/artifact/${artifactId}/asset/${shaMain}?preview=${encodeURIComponent(tampered)}`,
    );
    assert.equal(tamperedReply.status, 404, "a modified preview token is refused");
    const expired = createPreviewAssetToken(
      PREVIEW_SECRET,
      { artifactId, digests: [shaMain] },
      Date.now() - 10 * 60_000,
      60_000,
    );
    const expiredReply = await read(`/artifact/${artifactId}/asset/${shaMain}?preview=${encodeURIComponent(expired)}`);
    assert.equal(expiredReply.status, 404, "an expired preview token is refused");
    const noToken = await read(`/artifact/${artifactId}/asset/${shaMain}`);
    assert.equal(noToken.status, 401, "the preview token does not weaken the normal asset rule");

    const notasPreview = await read(
      `/api/artifacts/${artifactId}/delivery-preview?tabs=main,notas&mode=live&tab=notas`,
      {},
      owner.cookie,
    );
    assert.equal(notasPreview.status, 200);
    assert.equal(notasPreview.text.includes(`/asset/${shaMain}`), false);
    const notasSrcMatch = /<img[^>]+src="([^"]+)"/.exec(notasPreview.text);
    assert.ok(notasSrcMatch, "the authorized Notas image is rendered");
    const notasSrc = notasSrcMatch[1] ?? "";
    assert.match(notasSrc, new RegExp(`^/artifact/${artifactId}/asset/${shaNotas}\\?preview=`));
    const notasAsset = await fetch(`${baseUrl}${notasSrc}`, { signal: AbortSignal.timeout(15_000) });
    assert.equal(notasAsset.status, 200);
    assert.deepEqual(new Uint8Array(await notasAsset.arrayBuffer()), pngBytes(42));
  },
);

test(
  "revoked, rotated and narrowed deliveries immediately stop serving issued preview assets",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const shaMain = sha(pngBytes(51));
    const shaNotas = sha(pngBytes(52));
    const mainState = stateOf([
      heading(node(1), 1, "Revocable preview main"),
      imageNode(node(2), shaMain, "Main image"),
    ]);
    const notasState = stateOf([
      heading(node(3), 1, "Revocable preview notas"),
      imageNode(node(4), shaNotas, "Notas image"),
    ]);
    await insertDocRevision({ artifactId, tabId: "main", title: "Revocable preview", state: mainState, position: 0 });
    await insertDocRevision({ artifactId, tabId: "notas", title: "Notas", state: notasState, position: 1 });
    await seedDocDraft(artifactId, "main", mainState);
    await seedDocDraft(artifactId, "notas", notasState);
    assert.equal(await seedPng(artifactId, 51), shaMain);
    assert.equal(await seedPng(artifactId, 52), shaNotas);

    const imageSrcOf = async (linkId: string, tabId: string): Promise<string> => {
      const preview = await read(
        `/api/artifacts/${artifactId}/delivery-preview?linkId=${linkId}&tab=${tabId}`,
        {},
        owner.cookie,
      );
      assert.equal(preview.status, 200, preview.text.slice(0, 200));
      const match = /<img[^>]+src="([^"]+)"/.exec(preview.text);
      assert.ok(match, `the ${tabId} preview renders its image`);
      return match[1] ?? "";
    };
    const statusOf = async (src: string): Promise<number> =>
      (await fetch(`${baseUrl}${src}`, { signal: AbortSignal.timeout(15_000) })).status;

    const link = await createLink(artifactId, { name: "Revocable", tabs: ["main", "notas"] });
    const mainSrc = await imageSrcOf(link.id, "main");
    const notasSrc = await imageSrcOf(link.id, "notas");
    assert.equal(await statusOf(mainSrc), 200, "the live link preview serves its main image");
    assert.equal(await statusOf(notasSrc), 200, "the live link preview serves its notas image");

    const narrowed = await patchLink(artifactId, link.id, { tabs: ["main"] });
    assert.equal(narrowed.status, 200, narrowed.text);
    assert.equal(await statusOf(notasSrc), 404, "narrowing tabs invalidates the removed tab preview asset");
    assert.equal(await statusOf(mainSrc), 200, "the remaining authorized tab asset keeps loading");

    const active = await createLink(artifactId, { name: "Still active", tabs: ["notas"] });
    const activeSrc = await imageSrcOf(active.id, "notas");
    assert.equal(await statusOf(activeSrc), 200, "another active delivery preview still loads");

    const revoked = await read(
      `/api/artifacts/${artifactId}/links/${link.id}`,
      { method: "DELETE", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(await statusOf(mainSrc), 404, "revoking the link invalidates its issued preview asset token");
    assert.equal(await statusOf(activeSrc), 200, "an unrelated active link preview keeps loading");

    const rotated = await read(
      `/api/artifacts/${artifactId}/links/${active.id}/rotate`,
      { method: "POST", headers: mutation, body: "{}" },
      owner.cookie,
    );
    assert.equal(rotated.status, 201, rotated.text);
    assert.equal(await statusOf(activeSrc), 404, "rotating the link invalidates its old preview asset token");
    const rotatedSrc = await imageSrcOf(String(rotated.json?.id), "notas");
    assert.equal(await statusOf(rotatedSrc), 200, "the rotated delivery preview serves a fresh authorized asset");
  },
);
