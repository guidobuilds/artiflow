import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { canonicalDocBytes, validateDocState, type DocState } from "@artiflow/domain/doc";
import { createDocIndexBlock } from "@artiflow/domain/doc-navigation";
import { createDisposableBucket, disposeBucket, newDisposableBucketName } from "./helpers/disposable-bucket.ts";
import { canonicalScene, type Scene } from "@artiflow/domain/scene";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { ArtifactStore, newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { createTab } from "../apps/api/src/domain/documents/service.ts";
import { storeArtifactAsset } from "../apps/api/src/adapters/postgres/asset-store.ts";
import { artifactComments } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createGenerationLiveApp } from "../apps/api/src/routes/generation-live.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createAssetsApp } from "../apps/api/src/routes/assets.ts";
import { HtmlPdfError, type HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import { trustedSession } from "./helpers/trusted-accounts.ts";
import { docxXml } from "./helpers/docx-inspect.ts";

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
const DB_PREFIX = "artiflow_e2_delivery_test_";
const ORIGIN = ENV_READY ? loadConfig(process.env).publicOrigin : "";
const MUTATION = { origin: ORIGIN, "content-type": "application/json" };
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const node = (n: number): string => `n_${n.toString(16).padStart(32, "0")}`;

type Owner = { cookie: string; userId: string; email: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };

let admin: Pool;
let database: Database;
let storage: Storage;
let store: ArtifactStore;
let server: ReturnType<typeof serve>;
let baseUrl = "";
let databaseName = "";
let bucketName = "";
let owner: Owner;
let printFailure: HtmlPdfError | null = null;
const printedHtml: string[] = [];
const fakePrinter: HtmlPdfPrinter = {
  print: async (html: string) => {
    if (printFailure !== null) throw printFailure;
    printedHtml.push(html);
    return { pdf: new TextEncoder().encode("%PDF-1.4 synthetic\n"), durationMs: 1 };
  },
  stats: () => ({ active: 0, queued: 0, closed: false }),
  close: async () => undefined,
};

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

const createLink = async (
  artifactId: string,
  body: unknown = {},
): Promise<{ id: string; token: string; tabs?: unknown }> => {
  const created = await read(
    `/api/artifacts/${artifactId}/links`,
    { method: "POST", headers: MUTATION, body: JSON.stringify(body) },
    owner.cookie,
  );
  assert.equal(created.status, 201, created.text);
  return { id: String(created.json?.id), token: String(created.json?.token), tabs: created.json?.tabs };
};

const patchLink = async (artifactId: string, linkId: string, body: unknown): Promise<Reply> =>
  read(
    `/api/artifacts/${artifactId}/links/${linkId}`,
    { method: "PATCH", headers: MUTATION, body: JSON.stringify(body) },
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

type V2Block = Record<string, unknown>;

const paragraph = (id: string, content: unknown[]): V2Block => ({
  type: "paragraph",
  attrs: { nodeId: id },
  content,
});
const textNode = (text: string): unknown => ({ type: "text", text });
const heading = (id: string, level: number, text: string): V2Block => ({
  type: "heading",
  attrs: { nodeId: id, level },
  content: [textNode(text)],
});
const image = (id: string, sha256: string, alt: string): V2Block => ({
  type: "image",
  attrs: { nodeId: id, kind: "asset", sha256, alt, caption: null, width: null, alignment: "left" },
});
const ref = (id: string, targetNodeId: string, label: string): unknown => ({
  type: "internalRef",
  attrs: { nodeId: id, targetNodeId, label },
});
const stateOf = (content: V2Block[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  if (!validated.ok) assert.fail("unreachable");
  return validated.value;
};

const insertV2Revision = async (input: {
  artifactId: string;
  tabId: string;
  title: string;
  state: DocState;
  position: number;
  isCurrentRevision?: boolean;
}) => {
  const bytes = canonicalDocBytes(input.state);
  const digest = sha(bytes);
  const revisionId = randomUUID();
  const storageKey = newRevisionStorageKey();
  const stored = await store.putRevisionAtKey(storageKey, bytes, digest);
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
    [input.artifactId, input.tabId, input.title, input.position, revisionId],
  );
  return { revisionId, bytes, digest };
};

const seedV2Draft = async (artifactId: string, tabId: string, state: DocState): Promise<void> => {
  await database.pool.query(
    `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","anchors","anchorMap","protectedNodes","updatedByUserId")
     values ($1,$2,0,2,$3::jsonb,'[]'::jsonb,'{}'::jsonb,'[]'::jsonb,$4)`,
    [artifactId, tabId, JSON.stringify(state), owner.userId],
  );
};

const pngBytes = (marker: number): Uint8Array =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker, marker, marker, marker]);

const seedPng = async (artifactId: string, marker: number): Promise<string> => {
  const bytes = pngBytes(marker);
  const stored = await storeArtifactAsset({
    db: database.db,
    artifactStore: store,
    artifactId,
    contentType: "image/png",
    bytes,
  });
  assert.equal(stored.ok, true, JSON.stringify(stored));
  if (!stored.ok) assert.fail("unreachable");
  return stored.value.sha256;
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
  const unusedDatabase = await admin.query("select 1 from pg_database where datname = $1", [databaseName]);
  assert.equal(unusedDatabase.rowCount, 0, "the throwaway database name is unused before creation");
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const own = new URL(DATABASE_URL);
  own.pathname = `/${databaseName}`;
  database = createDatabase(own.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  const currentDatabase = await database.pool.query<{ name: string }>("select current_database() as name");
  assert.equal(currentDatabase.rows[0]?.name, databaseName, "the test uses its own database before seed");
  const config = loadConfig(process.env);
  const endpoint = new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "");
  assert.equal(
    ["127.0.0.1", "localhost"].includes(endpoint.hostname) || process.env.ARTIFLOW_TEST_S3 === "1",
    true,
    "test storage must be loopback or ARTIFLOW_TEST_S3=1",
  );
  bucketName = newDisposableBucketName("artiflow-e2");
  storage = createStorage({
    endpoint: endpoint.origin,
    region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
    bucket: bucketName,
    accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
    forcePathStyle: true,
  });
  await createDisposableBucket(storage.client, bucketName);
  store = new ArtifactStore(new S3Driver(storage));
  const auth = createAuth(config, database);
  const app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createSharingApp({ database, auth, publicOrigin: config.publicOrigin }));
  app.route("/", createShareViewerApp({ database, store, printClient: fakePrinter }));
  app.route("/", createAssetsApp({ database, auth, store, publicOrigin: config.publicOrigin }));
  app.route(
    "/",
    createGenerationLiveApp({
      database,
      store,
      auth,
      publicOrigin: config.publicOrigin,
    }),
  );
  app.route("/", createLibraryApp({ database, auth, store, publicOrigin: config.publicOrigin }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const session = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "E2 Delivery Owner", email: `e2-delivery-${randomUUID()}@example.test` },
  );
  owner = { cookie: session.cookie, userId: session.userId, email: session.email };
});

after(async () => {
  if (!ENV_READY) return;
  const failures: unknown[] = [];
  const attempt = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt(async () => {
    await disposeBucket(storage.client, bucketName);
  });
  await attempt(async () => {
    storage.destroy();
  });
  await attempt(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });
  await attempt(async () => {
    await database.close();
  });
  await attempt(async () => {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
    const leftover = await admin.query<{ count: number }>(
      "select count(*)::int as count from pg_database where datname = $1",
      [databaseName],
    );
    assert.equal(leftover.rows[0]?.count, 0, "no throwaway database remains");
  });
  await attempt(async () => {
    await admin.end();
  });
  if (failures.length > 0) throw failures[0];
});

test(
  "explicit tabs isolate pages, comments, downloads and old links never widen",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainState = stateOf([
      heading(node(100), 1, "Main"),
      paragraph(node(101), [textNode("Main public paragraph.")]),
      paragraph(node(102), [textNode("[!pending] SECRET-V1-NOTE")]),
    ]);
    const seeded = await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "Tabs document",
      state: mainState,
      position: 0,
    });
    await seedV2Draft(artifactId, "main", mainState);
    const notasState = stateOf([
      heading(node(200), 1, "Notas"),
      paragraph(node(201), [textNode("Notas secret paragraph.")]),
    ]);
    await insertV2Revision({
      artifactId,
      tabId: "notas",
      title: "Notas",
      state: notasState,
      position: 1,
    });
    await seedV2Draft(artifactId, "notas", notasState);
    await insertComment(artifactId, null, "MAIN-COMMENT");
    await insertComment(artifactId, "notas", "NOTAS-COMMENT");

    const legacy = await createLink(artifactId, {});
    assert.deepEqual(legacy.tabs, ["main"], "new links persist an explicit tab list");
    await database.pool.query(`update "artifactPublicLinks" set "tabs" = null where "id" = $1`, [legacy.id]);
    const legacyPage = await read(`/share/${legacy.token}`);
    assert.equal(legacyPage.status, 200);
    assert.equal(legacyPage.text.includes("Main public paragraph."), true);
    assert.equal(legacyPage.text.includes("SECRET-V1-NOTE"), false, "private pending notes are not public");
    assert.equal(legacyPage.text.includes("Notas secret paragraph."), false);
    assert.equal((await read(`/share/${legacy.token}?tab=notas`)).status, 404, "old links stay on main only");
    const legacyTabs = await patchLink(artifactId, legacy.id, { tabs: ["main", "notas"] });
    assert.deepEqual([legacyTabs.status, legacyTabs.json], [403, { error: "tabs_not_allowed" }]);
    const legacyNarrowed = await patchLink(artifactId, legacy.id, { tabs: ["main"] });
    assert.equal(legacyNarrowed.status, 200);
    const legacyWidenedAfter = await patchLink(artifactId, legacy.id, { tabs: ["main", "notas"] });
    assert.deepEqual([legacyWidenedAfter.status, legacyWidenedAfter.json], [403, { error: "tabs_not_allowed" }]);
    assert.equal((await read(`/share/${legacy.token}?tab=notas`)).status, 404, "a legacy link never widens later");

    const explicit = await createLink(artifactId, { tabs: ["main", "notas"], showComments: true });
    const mainPage = await read(`/share/${explicit.token}`);
    assert.equal(mainPage.status, 200);
    assert.equal(mainPage.text.includes("MAIN-COMMENT"), true);
    assert.equal(mainPage.text.includes("NOTAS-COMMENT"), false, "comments stay scoped to the selected tab");
    assert.equal(mainPage.text.includes("Notas secret paragraph."), false);
    const notasPage = await read(`/share/${explicit.token}?tab=notas`);
    assert.equal(notasPage.status, 200);
    assert.equal(notasPage.text.includes("Notas secret paragraph."), true);
    assert.equal(notasPage.text.includes("NOTAS-COMMENT"), true);
    assert.equal(notasPage.text.includes("MAIN-COMMENT"), false);
    assert.equal(notasPage.text.includes("Main public paragraph."), false);
    assert.equal((await read(`/share/${explicit.token}?tab=other`)).status, 404);

    const mainComments = await read(`/share/${explicit.token}/comments`);
    assert.equal(mainComments.status, 200);
    assert.equal(JSON.stringify(mainComments.json).includes("MAIN-COMMENT"), true);
    assert.equal(JSON.stringify(mainComments.json).includes("NOTAS-COMMENT"), false);
    const notasComments = await read(`/share/${explicit.token}/comments?tab=notas`);
    assert.equal(notasComments.status, 200);
    assert.equal(JSON.stringify(notasComments.json).includes("NOTAS-COMMENT"), true);
    assert.equal(JSON.stringify(notasComments.json).includes("MAIN-COMMENT"), false);
    assert.equal((await read(`/share/${explicit.token}/comments?tab=other`)).status, 404);
    const legacyNotasComments = await read(`/share/${legacy.token}/comments?tab=notas`);
    assert.equal(legacyNotasComments.status, 404);

    const pinned = await createLink(artifactId, {
      tabs: ["main", "notas"],
      showComments: true,
      pinnedRevisions: {
        main: seeded.revisionId,
        notas: (
          await database.pool.query<{ id: string }>(
            `select "currentRevisionId" as id from "documentTabs" where "artifactId" = $1 and "tabId" = 'notas'`,
            [artifactId],
          )
        ).rows[0]?.id as string,
      },
    });
    assert.equal((await read(`/share/${pinned.token}/comments`)).status, 404, "pinned links hide comments");
    const pinnedMain = await read(`/share/${pinned.token}`);
    assert.equal(pinnedMain.status, 200);
    assert.equal(pinnedMain.text.includes("Main public paragraph."), true);
    assert.equal(pinnedMain.text.includes("Notas secret paragraph."), false);
    const pinnedPage = await read(`/share/${pinned.token}?tab=notas`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("Notas secret paragraph."), true, "a multi-tab pin serves each tab revision");
    assert.equal(pinnedPage.text.includes("Main public paragraph."), false, "a pinned tab never serves another tab");
    assert.equal(pinnedPage.text.includes('id="viewer-comments"'), false);

    const downloadsOff = await read(`/api/share/${explicit.token}/export?format=markdown`);
    assert.equal(downloadsOff.status, 404, "public downloads are disabled by default");
    const enabled = await patchLink(artifactId, explicit.id, { downloads: true });
    assert.deepEqual([enabled.status, enabled.json?.downloads], [200, true]);
    const download = await read(`/api/share/${explicit.token}/export?format=markdown`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("cache-control"), "no-store");
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.equal(download.text.includes("Main public paragraph."), true);
    assert.equal(download.text.includes("SECRET-V1-NOTE"), false, "downloads drop private pending notes");
    assert.equal(download.text.includes("Notas secret paragraph."), false, "default tab stays scoped");
    const notasDownload = await read(`/api/share/${explicit.token}/export?format=markdown&tab=notas`);
    assert.equal(notasDownload.status, 200);
    assert.equal(notasDownload.text.includes("Notas secret paragraph."), true);
    assert.equal(notasDownload.text.includes("Main public paragraph."), false);
    assert.equal((await read(`/api/share/${explicit.token}/export?format=markdown&tab=other`)).status, 404);
    printedHtml.length = 0;
    const mainPdf = await read(`/api/share/${explicit.token}/export?format=pdf`);
    assert.equal(mainPdf.status, 200);
    assert.equal(mainPdf.headers.get("content-type"), "application/pdf");
    assert.equal(mainPdf.headers.get("cache-control"), "no-store");
    assert.equal(mainPdf.text.startsWith("%PDF"), true);
    const mainPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(mainPdfHtml.includes("Main public paragraph."), true);
    assert.equal(mainPdfHtml.includes("SECRET-V1-NOTE"), false, "public PDF drops private pending notes");
    assert.equal(mainPdfHtml.includes("Notas secret paragraph."), false, "public PDF stays in the selected tab");
    const notasPdf = await read(`/api/share/${explicit.token}/export?format=pdf&tab=notas`);
    assert.equal(notasPdf.status, 200);
    const notasPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(notasPdfHtml.includes("Notas secret paragraph."), true);
    assert.equal(notasPdfHtml.includes("Main public paragraph."), false);
    assert.equal((await read(`/api/share/${explicit.token}/export?format=pdf&tab=other`)).status, 404);
    printFailure = new HtmlPdfError("unavailable", "synthetic print outage");
    try {
      const unavailablePdf = await read(`/api/share/${explicit.token}/export?format=pdf`);
      assert.equal(unavailablePdf.status, 503);
      assert.deepEqual(unavailablePdf.json, { error: "pdf_unavailable" });
      assert.equal(unavailablePdf.headers.get("cache-control"), "no-store");
    } finally {
      printFailure = null;
    }
  },
);

test(
  "v2 references, images, pending reservations and generation stay inside the authorized tabs",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainNode = node(1);
    const refNode = node(2);
    const imageMainNode = node(3);
    const notasNode = node(4);
    const imageNotasNode = node(5);
    const pendingNode = node(6);
    const mainState = stateOf([
      heading(node(10), 1, "V2 Main"),
      paragraph(mainNode, [textNode("Visible main content.")]),
      image(imageMainNode, "0".repeat(64), "Main image"),
      paragraph(refNode, [ref(node(11), notasNode, "Notas reference")]),
      paragraph(pendingNode, [textNode("[!pending] SECRET-V2-PENDING")]),
    ]);
    const revision = await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "V2 public",
      state: mainState,
      position: 0,
    });
    const mainPng = pngBytes(1);
    const notasPng = pngBytes(2);
    const mainDataUrl = `data:image/png;base64,${Buffer.from(mainPng).toString("base64")}`;
    const notasDataUrl = `data:image/png;base64,${Buffer.from(notasPng).toString("base64")}`;
    assert.notEqual(mainDataUrl, notasDataUrl, "the two image fixtures are distinguishable");
    const shaMain = await seedPng(artifactId, 1);
    const shaNotas = await seedPng(artifactId, 2);
    assert.notEqual(shaMain, shaNotas, "the two image digests are distinguishable");
    const mainDraftState = stateOf([
      heading(node(10), 1, "V2 Main"),
      paragraph(mainNode, [textNode("Visible main content.")]),
      image(imageMainNode, shaMain, "Main image"),
      paragraph(refNode, [ref(node(11), notasNode, "Notas reference")]),
      paragraph(pendingNode, [textNode("[!pending] SECRET-V2-PENDING")]),
    ]);
    const notasState = stateOf([
      heading(node(20), 1, "V2 Notas"),
      paragraph(notasNode, [textNode("SECRET-NOTAS-TARGET")]),
      image(imageNotasNode, shaNotas, "Notas image"),
    ]);
    const notasRevision = await insertV2Revision({
      artifactId,
      tabId: "notas",
      title: "V2 Notas",
      state: notasState,
      position: 1,
    });
    await seedV2Draft(artifactId, "main", mainDraftState);
    await seedV2Draft(artifactId, "notas", notasState);
    await database.pool.query(
      `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","status","activity","currentIntent","plan","progressSeq","shareableSeq","shareable")
       values ($1,$2,$3,'main','doc','active','working',$4::jsonb,$5::jsonb,1,1,$6::jsonb)`,
      [
        randomUUID(),
        artifactId,
        owner.userId,
        JSON.stringify({ label: "NOTA-PRIVADA", reservationId: pendingNode }),
        JSON.stringify([{ id: pendingNode, label: "SECRET-V2-PENDING", state: "pending" }]),
        JSON.stringify({ formatVersion: 2, doc: mainDraftState.doc }),
      ],
    );

    const legacy = await createLink(artifactId, { downloads: true });
    const legacyPage = await read(`/share/${legacy.token}`);
    assert.equal(legacyPage.status, 200);
    assert.equal(legacyPage.text.includes("Visible main content."), true);
    assert.equal(legacyPage.text.includes("SECRET-NOTAS-TARGET"), false, "references never leak an unauthorized tab");
    assert.equal(legacyPage.text.includes(`?tab=notas#${notasNode}`), false);
    assert.equal(legacyPage.text.includes("SECRET-V2-PENDING"), false, "pending reservations stay private");
    assert.equal(legacyPage.text.includes('data-image-state="authorized"'), true, "the authorized image renders");
    const legacyGh = legacyPage.text.includes(shaMain);
    assert.equal(legacyGh, true);
    assert.equal(legacyPage.text.includes(shaNotas), false, "the unauthorized tab image is not referenced");
    const mainAsset = await read(`/artifact/${artifactId}/asset/${shaMain}?token=${legacy.token}`);
    assert.equal(mainAsset.status, 200);
    assert.equal(mainAsset.headers.get("cache-control"), "no-store");
    const notasAssetDenied = await read(`/artifact/${artifactId}/asset/${shaNotas}?token=${legacy.token}`);
    assert.equal(notasAssetDenied.status, 404, "an unauthorized tab image cannot be fetched");
    const legacyExport = await read(`/api/share/${legacy.token}/export?format=html`);
    assert.equal(legacyExport.status, 200);
    assert.equal(legacyExport.text.includes("Visible main content."), true);
    assert.equal(legacyExport.text.includes("SECRET-NOTAS-TARGET"), false);
    assert.equal(legacyExport.text.includes(`#${notasNode}`), false, "downloads do not reveal the hidden target");
    assert.equal(legacyExport.text.includes("SECRET-V2-PENDING"), false);
    assert.equal(legacyExport.text.includes(mainDataUrl), true, "authorized image bytes are in the standalone HTML");
    assert.equal(legacyExport.text.includes(notasDataUrl), false, "unauthorized tab image bytes never enter HTML");
    assert.equal(legacyExport.text.includes(shaNotas), false, "no excluded tab digest appears in HTML export");
    for (const format of ["markdown", "text"]) {
      const shared = await read(`/api/share/${legacy.token}/export?format=${format}`);
      assert.equal(shared.status, 200, `${format}: ${shared.text.slice(0, 120)}`);
      assert.equal(shared.text.includes("Visible main content."), true, `${format} keeps the selected tab`);
      assert.equal(shared.text.includes("SECRET-NOTAS-TARGET"), false, `${format} hides unauthorized tabs`);
      assert.equal(shared.text.includes("SECRET-V2-PENDING"), false, `${format} hides pending reservations`);
      assert.equal(shared.text.includes(notasNode), false, `${format} hides unauthorized reference targets`);
    }
    const legacyDocxResponse = await fetch(`${baseUrl}/api/share/${legacy.token}/export?format=docx`, {
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(legacyDocxResponse.status, 200);
    assert.equal(legacyDocxResponse.headers.get("cache-control"), "no-store");
    const legacyDocx = docxXml(new Uint8Array(await legacyDocxResponse.arrayBuffer()));
    assert.ok(legacyDocx.documentXml.includes("Visible main content."));
    assert.equal(legacyDocx.documentXml.includes("SECRET-NOTAS-TARGET"), false);
    assert.equal(legacyDocx.documentXml.includes("SECRET-V2-PENDING"), false);
    assert.equal(legacyDocx.documentXml.includes(notasNode), false);
    assert.equal((await read(`/api/share/${legacy.token}/export?format=text&tab=notas`)).status, 404);
    assert.equal((await read(`/api/share/${legacy.token}/export?format=docx&tab=notas`)).status, 404);
    printedHtml.length = 0;
    const legacyPdf = await read(`/api/share/${legacy.token}/export?format=pdf`);
    assert.equal(legacyPdf.status, 200);
    assert.equal(legacyPdf.headers.get("content-type"), "application/pdf");
    assert.equal(legacyPdf.text.startsWith("%PDF"), true);
    const legacyPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(legacyPdfHtml.includes("Visible main content."), true);
    assert.equal(legacyPdfHtml.includes("SECRET-NOTAS-TARGET"), false);
    assert.equal(legacyPdfHtml.includes("SECRET-V2-PENDING"), false);
    assert.equal(legacyPdfHtml.includes(mainDataUrl), true, "authorized asset bytes are materialized for print");
    assert.equal(legacyPdfHtml.includes(notasDataUrl), false, "excluded tab asset bytes never enter the public PDF");
    const embeddedPngs = [...legacyPdfHtml.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)].map((match) =>
      Buffer.from(match[1] ?? "", "base64"),
    );
    assert.equal(embeddedPngs.length, 1, "exactly one authorized image data URL is materialized");
    assert.equal(
      embeddedPngs[0]?.equals(Buffer.from(mainPng)),
      true,
      "the embedded data URL carries the authorized main-tab image bytes",
    );
    assert.equal(
      embeddedPngs.some((bytes) => bytes.equals(Buffer.from(notasPng))),
      false,
      "the excluded tab image bytes are never embedded",
    );
    assert.equal(legacyPdfHtml.includes(shaNotas), false, "no excluded tab digest appears in print HTML");
    assert.equal((await read(`/api/share/${legacy.token}/export?format=pdf&tab=notas`)).status, 404);

    const gen = await read(`/api/share/${legacy.token}/generation`);
    assert.equal(gen.status, 200, gen.text);
    assert.equal(gen.text.includes("NOTA-PRIVADA"), false);
    assert.equal(gen.text.includes("SECRET-V2-PENDING"), false);
    assert.equal(gen.text.includes("SECRET-NOTAS-TARGET"), false);
    assert.deepEqual((gen.json?.generation as { reservations?: unknown[] })?.reservations, []);
    assert.equal((gen.json?.generation as { currentIntent?: unknown })?.currentIntent, null);

    const explicit = await createLink(artifactId, { tabs: ["main", "notas"], downloads: true });
    const mainPage = await read(`/share/${explicit.token}`);
    assert.equal(mainPage.status, 200);
    assert.equal(mainPage.text.includes(`?tab=notas#${notasNode}`), true, "an authorized reference links across tabs");
    const notasPage = await read(`/share/${explicit.token}?tab=notas`);
    assert.equal(notasPage.status, 200);
    assert.equal(notasPage.text.includes("SECRET-NOTAS-TARGET"), true);
    const explicitMainText = await read(`/api/share/${explicit.token}/export?format=text`);
    assert.equal(explicitMainText.status, 200);
    assert.equal(explicitMainText.text.includes("Visible main content."), true);
    assert.equal(explicitMainText.text.includes("SECRET-NOTAS-TARGET"), false, "a tab export carries its own tab only");
    const explicitNotasText = await read(`/api/share/${explicit.token}/export?format=text&tab=notas`);
    assert.equal(explicitNotasText.status, 200);
    assert.equal(explicitNotasText.text.includes("SECRET-NOTAS-TARGET"), true);
    assert.equal(explicitNotasText.text.includes("Visible main content."), false);
    assert.equal((await read(`/api/share/${explicit.token}/export?format=docx&tab=other`)).status, 404);
    const notasAsset = await read(`/artifact/${artifactId}/asset/${shaNotas}?token=${explicit.token}`);
    assert.equal(notasAsset.status, 200);
    const reduced = await patchLink(artifactId, explicit.id, { tabs: ["main"] });
    assert.equal(reduced.status, 200);
    assert.equal((await read(`/share/${explicit.token}?tab=notas`)).status, 404);
    const assetAfterReduce = await read(`/artifact/${artifactId}/asset/${shaNotas}?token=${explicit.token}`);
    assert.equal(assetAfterReduce.status, 404, "reducing scope revokes access to the removed tab assets");
    assert.equal((await read(`/artifact/${artifactId}/asset/${shaMain}?token=${explicit.token}`)).status, 200);

    const revoked = await read(
      `/api/artifacts/${artifactId}/links/${explicit.id}`,
      { method: "DELETE", headers: MUTATION, body: "{}" },
      owner.cookie,
    );
    assert.equal(revoked.status, 200);
    assert.equal((await read(`/artifact/${artifactId}/asset/${shaMain}?token=${explicit.token}`)).status, 404);
    assert.equal((await read(`/api/share/${explicit.token}/export?format=html`)).status, 404);
    assert.equal((await read(`/api/share/${explicit.token}/export?format=pdf`)).status, 404);
    assert.equal(notasRevision.revisionId.length > 0, true);
    assert.equal(revision.bytes.length > 0, true);
  },
);

test(
  "a v2 revision without a draft reports the same projected digest to page and meta",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const pendingNode = node(31);
    const revision = await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "V2 digest",
      state: stateOf([
        paragraph(node(30), [textNode("V2 meta content.")]),
        paragraph(pendingNode, [textNode("[!pending] SECRET-META-PENDING")]),
      ]),
      position: 0,
    });
    const link = await createLink(artifactId, { tabs: ["main"] });
    const page = await read(`/share/${link.token}`);
    assert.equal(page.status, 200);
    assert.equal(page.text.includes("V2 meta content."), true);
    assert.equal(page.text.includes("SECRET-META-PENDING"), false);
    assert.equal(page.text.includes("?meta=1?"), false);
    const meta = await read(`/share/${link.token}?meta=1&tab=main`);
    assert.equal(meta.status, 200);
    assert.equal(typeof meta.json?.sha256, "string");
    const refresh = page.text.match(/const refresh = \{metaUrl:"([^"]+)",revisionNumber:(\d+),sha256:"([^"]+)"/);
    assert.ok(refresh, "the page embeds the refresh contract");
    assert.equal(refresh[1], `/share/${link.token}?meta=1&tab=main`);
    assert.equal(refresh[3], meta.json?.sha256, "page and meta agree on the projected digest");
    assert.notEqual(meta.json?.sha256, revision.digest, "meta reports the projection, not the raw revision bytes");
  },
);

test(
  "reducing link tabs closes an open public stream before late generation events",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const documents = drizzleDocumentStore(database);
    const artifactId = randomUUID();
    const streamState = stateOf([
      heading(node(300), 1, "Stream"),
      paragraph(node(301), [textNode("Initial.")]),
    ]);
    await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "Stream document",
      state: streamState,
      position: 0,
    });
    await seedV2Draft(artifactId, "main", streamState);
    const tab = await createTab({ store: documents, artifactId, tabId: "notas", name: "Notas" });
    assert.equal(tab.ok, true);
    const link = await createLink(artifactId, { tabs: ["main", "notas"] });
    await database.pool.query(
      `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","status","activity","plan","progressSeq","shareableSeq","shareable")
       values ($1,$2,$3,'main','doc','active','working','[]'::jsonb,1,1,$4::jsonb)`,
      [
        randomUUID(),
        artifactId,
        owner.userId,
        JSON.stringify({ formatVersion: 2, doc: streamState.doc }),
      ],
    );
    const controller = new AbortController();
    const stream = await fetch(`${baseUrl}/api/share/${link.token}/generation/events?tab=main`, {
      headers: { accept: "text/event-stream" },
      signal: controller.signal,
    });
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let received = "";
    const first = await reader.read();
    assert.equal(first.done, false);
    received += decoder.decode(first.value, { stream: true });
    assert.match(received, /data:/);

    const reduced = await patchLink(artifactId, link.id, { tabs: ["notas"] });
    assert.equal(reduced.status, 200);
    await database.pool.query(
      `update "generationSessions" set "progressSeq" = 2, "shareable" = $1::jsonb where "artifactId" = $2 and "tabId" = 'main'`,
      [
        JSON.stringify({
          formatVersion: 2,
          doc: stateOf([
            heading(node(300), 1, "Stream"),
            paragraph(node(301), [textNode("SECRET-LATE-EVENT")]),
          ]).doc,
        }),
        artifactId,
      ],
    );
    const deadline = Date.now() + 4000;
    let closed = false;
    while (Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: boolean; value?: Uint8Array }>((resolve) =>
          setTimeout(() => resolve({ done: false }), 100),
        ),
      ]);
      if (next.value !== undefined) received += decoder.decode(next.value, { stream: true });
      if (next.done === true) {
        closed = true;
        break;
      }
    }
    assert.equal(closed, true, "the next tick closes the stream after the tab leaves the link");
    assert.equal(received.includes("SECRET-LATE-EVENT"), false, "no late event is delivered");
    const refused = await read(`/api/share/${link.token}/generation?tab=main`);
    assert.equal(refused.status, 404);
    assert.equal((await read(`/share/${link.token}?tab=main`)).status, 404);
    assert.equal((await read(`/share/${link.token}?tab=notas`)).status, 200);
    await reader.cancel().catch(() => undefined);
  },
);

test(
  "MCP document_export embeds only authorized images in HTML and PDF",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainNode = node(40);
    const authorizedImageNode = node(41);
    const excludedImageNode = node(42);
    const pendingNode = node(43);
    await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "MCP export images",
      state: stateOf([paragraph(mainNode, [textNode("Initial content.")])]),
      position: 0,
    });
    const authorizedPng = pngBytes(5);
    const excludedPng = pngBytes(6);
    const authorizedDataUrl = `data:image/png;base64,${Buffer.from(authorizedPng).toString("base64")}`;
    const excludedDataUrl = `data:image/png;base64,${Buffer.from(excludedPng).toString("base64")}`;
    const shaAuthorized = await seedPng(artifactId, 5);
    const otherArtifactId = randomUUID();
    await insertV2Revision({
      artifactId: otherArtifactId,
      tabId: "main",
      title: "Other export images",
      state: stateOf([paragraph(node(50), [textNode("Other content.")])]),
      position: 0,
    });
    const shaExcluded = await seedPng(otherArtifactId, 6);
    assert.notEqual(shaAuthorized, shaExcluded, "the two image fixtures are distinct");
    await seedV2Draft(
      artifactId,
      "main",
      stateOf([
        heading(node(44), 1, "MCP export images"),
        paragraph(mainNode, [textNode("Visible MCP content.")]),
        image(authorizedImageNode, shaAuthorized, "Authorized image"),
        image(excludedImageNode, shaExcluded, "Excluded image"),
        paragraph(pendingNode, [textNode("[!pending] SECRET-MCP-PENDING")]),
      ]),
    );
    const tools = createArtifactTools({
      backend: createMcpBackend(database, store),
      database,
      store,
      publicOrigin: ORIGIN,
      requireScope: "artifacts:write",
      readScope: "artifacts:read",
      printClient: fakePrinter,
    });
    const server = tools({ userId: owner.userId, scopes: ["artifacts:read"] });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "e5-mcp-export", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const exportOf = async (args: Record<string, unknown>) => {
        const result = (await client.callTool({ name: "document_export", arguments: args })) as {
          isError?: boolean;
          content?: { text?: string }[];
        };
        assert.notEqual(result.isError, true, JSON.stringify(result));
        const payload = JSON.parse(result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
        return new TextDecoder().decode(Buffer.from(String(payload.bytesBase64), "base64"));
      };
      const html = await exportOf({ artifactId, tabId: "main", format: "html" });
      assert.ok(html.includes("Visible MCP content."));
      assert.ok(html.includes('data-image-state="authorized"'), "the authorized image is embedded");
      assert.ok(html.includes(authorizedDataUrl), "the authorized image bytes become a data URL");
      assert.equal(html.includes(excludedDataUrl), false, "an image owned by another artifact never leaks");
      assert.equal(html.includes(shaExcluded), false, "the excluded digest never appears");
      assert.ok(html.includes('data-image-state="unavailable"'), "the excluded image is a placeholder");
      assert.equal(html.includes("SECRET-MCP-PENDING"), false, "pending blocks stay out of MCP exports");

      const selected = await exportOf({ artifactId, tabId: "main", format: "html", selection: [mainNode] });
      assert.ok(selected.includes("Visible MCP content."));
      assert.equal(selected.includes(authorizedDataUrl), false, "a selection only embeds its own images");

      printedHtml.length = 0;
      const pdf = await exportOf({ artifactId, tabId: "main", format: "pdf" });
      const pdfHtml = printedHtml[printedHtml.length - 1] ?? "";
      assert.ok(pdf.includes("%PDF"));
      assert.ok(pdfHtml.includes(authorizedDataUrl), "MCP PDF embeds the authorized image");
      assert.equal(pdfHtml.includes(excludedDataUrl), false, "MCP PDF omits the excluded image");
    } finally {
      await client.close();
    }
  },
);

test(
  "pinning a Design captures a stable title while a live link follows renames",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const scene: Scene = {
      formatVersion: 2,
      pages: [{ id: "page-1", name: "Page 1" }],
      frames: [
        {
          id: "f1",
          name: "Home",
          x: 0,
          y: 0,
          w: 300,
          h: 200,
          page: "page-1",
          nodes: [{ id: "n1", type: "text", x: 10, y: 10, w: 200, h: 30, text: "Design content" }],
        },
      ],
    } as unknown as Scene;
    const written = await writeArtifact({
      database,
      artifactStore: store,
      ownerId: owner.userId,
      bytes: textBytes(canonicalScene(scene)),
      title: "Design original",
      kind: "canvas",
    });
    assert.equal(written.ok, true, JSON.stringify(written));
    if (!written.ok) return;
    const pinned = await createLink(written.value.artifactId, { pinnedRevisionId: written.value.revisionId });
    const live = await createLink(written.value.artifactId, {});
    const renamed = await read(
      `/api/artifacts/${written.value.artifactId}/metadata`,
      { method: "PATCH", headers: MUTATION, body: JSON.stringify({ title: "Design renamed" }) },
      owner.cookie,
    );
    assert.equal(renamed.status, 200, renamed.text);
    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("Design original"), true, "the pinned Design keeps its title");
    assert.equal(pinnedPage.text.includes("Design renamed"), false);
    const livePage = await read(`/share/${live.token}`);
    assert.equal(livePage.status, 200);
    assert.equal(livePage.text.includes("Design renamed"), true, "the live Design follows the rename");
  },
);

test(
  "a multi-tab TOC and cross-tab references stay inside authorized tabs across view, snapshot, pinned and export",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainHeading = node(310);
    const mainRefSame = node(311);
    const mainRefCross = node(312);
    const mainRefEmpty = node(313);
    const mainRefSameParagraph = node(316);
    const mainRefCrossParagraph = node(317);
    const mainRefEmptyParagraph = node(318);
    const notesHeading = node(320);
    const notesTarget = node(321);
    const liveHeading = node(330);
    const liveTarget = node(331);
    const indexBlock = createDocIndexBlock({
      nodeId: node(314),
      config: { levels: [1, 2], scope: "document" },
      entries: [
        { nodeId: mainHeading, level: 1, title: "Main section", tabId: "main" },
        { nodeId: notesHeading, level: 1, title: "SECRET-NOTAS-TITLE", tabId: "notas" },
      ],
      mintNodeId: (() => {
        let next = 400;
        return () => node(next++);
      })(),
    });
    const mainState = stateOf([
      heading(mainHeading, 1, "Main section"),
      indexBlock,
      paragraph(node(315), [textNode("Main body paragraph.")]),
      paragraph(mainRefSameParagraph, [ref(mainRefSame, mainHeading, "Jump main")]),
      paragraph(mainRefCrossParagraph, [ref(mainRefCross, notesTarget, "Notas cross ref")]),
      paragraph(mainRefEmptyParagraph, [ref(mainRefEmpty, notesTarget, "")]),
    ]);
    const notesState = stateOf([
      heading(notesHeading, 1, "SECRET-NOTAS-TITLE"),
      paragraph(notesTarget, [textNode("SECRET-NOTAS-BODY")]),
    ]);
    const mainRevision = await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "TOC delivery",
      state: mainState,
      position: 0,
    });
    const notesRevision = await insertV2Revision({
      artifactId,
      tabId: "notas",
      title: "Notas TOC",
      state: notesState,
      position: 1,
    });
    await seedV2Draft(artifactId, "main", mainState);
    await seedV2Draft(artifactId, "notas", notesState);
    await database.pool.query(
      `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","status","activity","currentIntent","plan","progressSeq","shareableSeq","shareable")
       values ($1,$2,$3,'main','doc','active','working',null,'[]'::jsonb,1,1,$4::jsonb)`,
      [randomUUID(), artifactId, owner.userId, JSON.stringify({ formatVersion: 2, doc: mainState.doc })],
    );

    const restricted = await createLink(artifactId, { tabs: ["main"], downloads: true });
    const restrictedPage = await read(`/share/${restricted.token}`);
    assert.equal(restrictedPage.status, 200);
    assert.equal(restrictedPage.text.includes("Main section"), true);
    assert.equal(restrictedPage.text.includes("SECRET-NOTAS-TITLE"), false, "restricted TOC hides the other tab title");
    assert.equal(restrictedPage.text.includes("SECRET-NOTAS-BODY"), false);
    assert.equal(restrictedPage.text.includes(notesHeading), false, "restricted TOC hides the other tab node");
    assert.equal(restrictedPage.text.includes(notesTarget), false, "restricted references hide the other tab target");
    assert.equal(restrictedPage.text.includes('data-ref-state="out-of-scope"'), true);
    assert.equal(restrictedPage.text.includes("Jump main"), true);

    const restrictedSnapshot = await read(`/api/share/${restricted.token}/generation`);
    assert.equal(restrictedSnapshot.status, 200, restrictedSnapshot.text);
    const restrictedSnapshotText = JSON.stringify(restrictedSnapshot.json);
    assert.equal(restrictedSnapshotText.includes("SECRET-NOTAS-TITLE"), false);
    assert.equal(restrictedSnapshotText.includes("SECRET-NOTAS-BODY"), false);
    assert.equal(restrictedSnapshotText.includes(notesHeading), false);
    assert.equal(restrictedSnapshotText.includes(notesTarget), false);
    const restrictedFragment = await read(`/api/share/${restricted.token}/generation/fragment`);
    assert.equal(restrictedFragment.status, 200);
    assert.equal(String(restrictedFragment.json?.html).includes("SECRET-NOTAS-TITLE"), false);
    assert.equal(String(restrictedFragment.json?.html).includes(notesTarget), false);

    const excluded = ["SECRET-NOTAS-TITLE", "SECRET-NOTAS-BODY", notesHeading, notesTarget];
    for (const format of ["html", "markdown", "text"]) {
      const exported = await read(`/api/share/${restricted.token}/export?format=${format}`);
      assert.equal(exported.status, 200, `${format}: ${exported.text.slice(0, 120)}`);
      for (const term of excluded)
        assert.equal(exported.text.includes(term), false, `${format} restricted export hides ${term}`);
      assert.equal(exported.text.includes("Main section"), true);
      assert.equal(exported.text.includes("Notas cross ref"), true);
    }
    const restrictedDocx = docxXml(
      new Uint8Array(
        await (
          await fetch(`${baseUrl}/api/share/${restricted.token}/export?format=docx`, { signal: AbortSignal.timeout(15_000) })
        ).arrayBuffer(),
      ),
    ).documentXml;
    for (const term of excluded) assert.equal(restrictedDocx.includes(term), false, `docx hides ${term}`);
    assert.equal(restrictedDocx.includes("Notas cross ref"), true);
    printedHtml.length = 0;
    const restrictedPdf = await read(`/api/share/${restricted.token}/export?format=pdf`);
    assert.equal(restrictedPdf.status, 200);
    const restrictedPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    for (const term of excluded) assert.equal(restrictedPdfHtml.includes(term), false, `pdf hides ${term}`);

    const explicit = await createLink(artifactId, { tabs: ["main", "notas"], downloads: true });
    const explicitPage = await read(`/share/${explicit.token}`);
    assert.equal(explicitPage.status, 200);
    assert.equal(explicitPage.text.includes("SECRET-NOTAS-TITLE"), true, "an authorized tab contributes to the TOC");
    assert.equal(explicitPage.text.includes(`?tab=notas#${notesHeading}`), true, "the TOC links across authorized tabs");
    assert.equal(explicitPage.text.includes(`?tab=notas#${notesTarget}`), true, "a reference links across authorized tabs");
    assert.equal(explicitPage.text.includes("SECRET-NOTAS-BODY"), false, "the selected tab keeps its own body");
    const explicitNotas = await read(`/share/${explicit.token}?tab=notas`);
    assert.equal(explicitNotas.status, 200);
    assert.equal(explicitNotas.text.includes("SECRET-NOTAS-BODY"), true);
    assert.equal(explicitNotas.text.includes("Main body paragraph."), false);

    for (const format of ["html", "markdown", "text"]) {
      const exported = await read(`/api/share/${explicit.token}/export?format=${format}`);
      assert.equal(exported.status, 200, `${format}: ${exported.text.slice(0, 120)}`);
      assert.equal(exported.text.includes("SECRET-NOTAS-TITLE"), true, `${format} export keeps authorized TOC`);
      assert.equal(exported.text.includes("Notas cross ref"), true, `${format} export keeps cross-tab label`);
      assert.equal(exported.text.includes("SECRET-NOTAS-BODY"), false, `${format} export keeps one tab of body`);
      assert.equal(exported.text.includes("out-of-scope"), false, `${format} export resolves authorized tabs`);
      assert.equal(exported.text.includes(notesHeading), false, `${format} export does not print a cross-tab TOC id`);
      assert.equal(exported.text.includes(notesTarget), false, `${format} export does not print a cross-tab ref id`);
    }
    printedHtml.length = 0;
    const explicitPdf = await read(`/api/share/${explicit.token}/export?format=pdf`);
    assert.equal(explicitPdf.status, 200);
    const explicitPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(explicitPdfHtml.includes("SECRET-NOTAS-TITLE"), true);
    assert.equal(explicitPdfHtml.includes("SECRET-NOTAS-BODY"), false);
    assert.equal(explicitPdfHtml.includes("out-of-scope"), false);
    assert.equal(explicitPdfHtml.includes(notesHeading), false);
    assert.equal(explicitPdfHtml.includes(notesTarget), false);

    const pinned = await createLink(artifactId, {
      tabs: ["main", "notas"],
      downloads: true,
      pinnedRevisions: { main: mainRevision.revisionId, notas: notesRevision.revisionId },
    });
    const liveState = stateOf([
      heading(liveHeading, 1, "SECRET-LIVE-NOTAS-TITLE"),
      paragraph(liveTarget, [textNode("SECRET-LIVE-NOTAS-BODY")]),
    ]);
    await database.pool.query(
      `update "documentDrafts" set state = $3::jsonb where "artifactId" = $1 and "tabId" = $2`,
      [artifactId, "notas", JSON.stringify(liveState)],
    );
    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("SECRET-NOTAS-TITLE"), true, "a pinned TOC uses the pinned tab cut");
    assert.equal(pinnedPage.text.includes("SECRET-LIVE-NOTAS-TITLE"), false, "a pinned TOC never uses a live draft");
    assert.equal(pinnedPage.text.includes(`?tab=notas#${notesHeading}`), true);
    const pinnedNotas = await read(`/share/${pinned.token}?tab=notas`);
    assert.equal(pinnedNotas.status, 200);
    assert.equal(pinnedNotas.text.includes("SECRET-NOTAS-BODY"), true);
    assert.equal(pinnedNotas.text.includes("SECRET-LIVE-NOTAS-BODY"), false);
    const pinnedExport = await read(`/api/share/${pinned.token}/export?format=markdown`);
    assert.equal(pinnedExport.status, 200);
    assert.equal(pinnedExport.text.includes("SECRET-NOTAS-TITLE"), true);
    assert.equal(pinnedExport.text.includes("SECRET-LIVE-NOTAS-TITLE"), false);
    assert.equal(pinnedExport.text.includes(notesHeading), false);
    const livePageAfter = await read(`/share/${explicit.token}`);
    assert.equal(livePageAfter.status, 200);
    assert.equal(livePageAfter.text.includes("SECRET-LIVE-NOTAS-TITLE"), true, "a live TOC follows the live draft");
    assert.equal(livePageAfter.text.includes("SECRET-NOTAS-TITLE"), false);
  },
);

test(
  "a public link limited to one non-main tab renders its own TOC on the page, exports and PDF",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const artifactId = randomUUID();
    const mainHeading = node(500);
    const mainBody = node(501);
    const appendixHeading = node(510);
    const appendixDetail = node(512);
    const appendixBody = node(513);
    const indexNode = node(514);
    const mainState = stateOf([
      heading(mainHeading, 1, "Main cover"),
      paragraph(mainBody, [textNode("Main only body.")]),
    ]);
    const appendixIndex = createDocIndexBlock({
      nodeId: indexNode,
      config: { levels: [1, 2], scope: "tab" },
      entries: [
        { nodeId: appendixHeading, level: 1, title: "Appendix one", tabId: "appendix" },
        { nodeId: appendixDetail, level: 2, title: "Appendix detail", tabId: "appendix" },
      ],
      mintNodeId: (() => {
        let next = 520;
        return () => node(next++);
      })(),
    });
    const appendixState = stateOf([
      heading(appendixHeading, 1, "Appendix one"),
      appendixIndex,
      heading(appendixDetail, 2, "Appendix detail"),
      paragraph(appendixBody, [textNode("Appendix only body.")]),
    ]);
    await insertV2Revision({
      artifactId,
      tabId: "main",
      title: "Appendix TOC",
      state: mainState,
      position: 0,
    });
    const appendixRevision = await insertV2Revision({
      artifactId,
      tabId: "appendix",
      title: "Appendix",
      state: appendixState,
      position: 1,
    });
    await seedV2Draft(artifactId, "main", mainState);
    await seedV2Draft(artifactId, "appendix", appendixState);

    const live = await createLink(artifactId, { tabs: ["appendix"], downloads: true });
    const page = await read(`/share/${live.token}`);
    assert.equal(page.status, 200);
    assert.equal(page.text.includes("Appendix one"), true);
    assert.equal(page.text.includes("Appendix detail"), true);
    assert.equal(page.text.includes("Main only body."), false);
    assert.equal(page.text.includes("doc-index-empty"), false, "the non-main TOC is not rendered empty");
    assert.equal(page.text.includes(`href="#${appendixHeading}"`), true);
    assert.equal(page.text.includes(`href="#${appendixDetail}"`), true);

    const markdown = await read(`/api/share/${live.token}/export?format=markdown`);
    assert.equal(markdown.status, 200);
    assert.ok(markdown.text.includes("- Appendix one"));
    assert.ok(markdown.text.includes("Appendix detail"));
    assert.equal(markdown.text.includes("Main only body."), false);

    const html = await read(`/api/share/${live.token}/export?format=html`);
    assert.equal(html.status, 200);
    assert.equal(html.text.includes("doc-index-empty"), false);
    assert.equal(html.text.includes("Appendix one"), true);
    assert.equal(html.text.includes("Main only body."), false);

    printedHtml.length = 0;
    const pdf = await read(`/api/share/${live.token}/export?format=pdf`);
    assert.equal(pdf.status, 200);
    const pdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(pdfHtml.includes("doc-index-empty"), false, "the non-main PDF TOC is not empty");
    assert.equal(pdfHtml.includes("Appendix one"), true);
    assert.equal(pdfHtml.includes("Appendix detail"), true);
    assert.ok(pdfHtml.includes(`href="#${appendixHeading}"`));
    assert.equal(pdfHtml.includes("Main only body."), false);

    const pinned = await createLink(artifactId, {
      tabs: ["appendix"],
      downloads: true,
      pinnedRevisions: { appendix: appendixRevision.revisionId },
    });
    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("doc-index-empty"), false);
    assert.equal(pinnedPage.text.includes("Appendix one"), true);
    printedHtml.length = 0;
    const pinnedPdf = await read(`/api/share/${pinned.token}/export?format=pdf`);
    assert.equal(pinnedPdf.status, 200);
    const pinnedPdfHtml = printedHtml[printedHtml.length - 1] ?? "";
    assert.equal(pinnedPdfHtml.includes("doc-index-empty"), false);
    assert.equal(pinnedPdfHtml.includes("Appendix one"), true);
  },
);
