import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { importDocument } from "@artiflow/domain/document-import";

import { commitUpload } from "../apps/api/src/application/commit-flow.ts";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { markArtifactDeleted } from "../apps/api/src/application/commits.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ARTIFACT_KEY_PREFIX, ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { createUpload, putChunk } from "../apps/api/src/application/staging.ts";
import { createAuth, createAuthApp } from "../apps/api/src/auth.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { accessPage, NOT_FOUND_PAGE, THEME_BOOTSTRAP, VIEWER_CSP } from "../apps/api/src/viewer/html.ts";
import { shellScript } from "../apps/api/src/viewer/shell-script.ts";
import { scriptTags } from "./helpers/html-scan.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { createDisposableBucket, disposeBucket, newDisposableBucketName } from "./helpers/disposable-bucket.ts";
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
const publicOrigin = ENV_READY ? loadConfig(process.env).publicOrigin : "";
const HTML_A = `<!doctype html><html><body><h1>Share A</h1><script>document.title = "pwn"</script><p>quotes "a" 'b' &amp; more</p></body></html>`;
const HTML_B = `<!doctype html><p>second artifact body</p>`;
const MUTATION = { origin: publicOrigin, "content-type": "application/json" };
const LINK_PAGE = accessPage({ reason: "link" });

type Owner = { cookie: string; userId: string; email: string };
type Artifact = { id: string; revisionId: string };
type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };
type Link = { id: string; token: string };
let admin: Pool, pool: Pool, storage: Storage, driver: S3Driver, store: ArtifactStore;
let server: ReturnType<typeof serve>;
let database: Database;
let baseUrl = "",
  databaseName = "",
  bucketName = "";
let a: Owner, b: Owner, artA: Artifact, artB: Artifact, linkA: Link;
const usedKeys: string[] = [];

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const revisionKeyOf = async (revisionId: string): Promise<string> => {
  const row = await pool.query<{ storageKey: string }>(`select "storageKey" from "artifactRevisions" where "id" = $1`, [
    revisionId,
  ]);
  const storageKey = row.rows[0]?.storageKey;
  assert.ok(typeof storageKey === "string", "the revision row names its own storage key");
  return storageKey;
};
const revisionKeys = async (): Promise<Set<string>> => {
  const keys = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await driver.list(ARTIFACT_KEY_PREFIX, cursor, 1000);
    assert.equal(page.ok, true, "the revision listing succeeded");
    if (!page.ok) return keys;
    for (const object of page.value.objects) keys.add(object.key);
    if (page.value.nextCursor === undefined) return keys;
    cursor = page.value.nextCursor;
  }
};
const read = async (path: string, init: RequestInit = {}, owner?: Owner): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(owner ? { cookie: owner.cookie } : {}) },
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
const srcdocOf = (html: string): string =>
  (/srcdoc="([^"]*)"/.exec(html)?.[1] ?? "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
const seedOwner = async (name: string): Promise<Owner> => {
  const owner = await trustedSession(
    { database, baseUrl, origin: publicOrigin },
    { name, email: `i5b3-${randomUUID()}@example.test` },
  );
  return { cookie: owner.cookie, email: owner.email, userId: owner.userId };
};
const seed = async (owner: Owner, html: string, title: string): Promise<Artifact> => {
  const bytes = Buffer.from(html, "utf8"),
    uploadId = `upload-${randomUUID()}`,
    sha256 = digestOf(bytes);
  assert.equal(
    (
      await createUpload(database.db, {
        ownerId: owner.userId,
        uploadId,
        declaredSizeBytes: bytes.length,
        declaredSha256: sha256,
      })
    ).ok,
    true,
  );
  assert.equal(
    (await putChunk(database.db, { ownerId: owner.userId, uploadId, chunkIndex: 0, sizeBytes: bytes.length, sha256 }))
      .ok,
    true,
  );
  const committed = await commitUpload({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    uploadId,
    bytes,
    title,
  });
  if (!committed.ok) throw new Error(`seed refused: ${committed.reason}`);
  assert.equal(
    await revisionKeyOf(committed.value.revisionId),
    committed.value.storageKey,
    "the committed key is the one persisted on the revision row",
  );
  usedKeys.push(committed.value.storageKey);
  return { id: committed.value.artifactId, revisionId: committed.value.revisionId };
};
const seedDoc = async (owner: Owner, title: string, markdown: string): Promise<Artifact> => {
  const imported = importDocument({ text: markdown, format: "markdown" });
  if (!imported.ok) throw new Error(`import refused: ${imported.error.reason}`);
  const created = await createDocArtifact({
    database,
    artifactStore: store,
    ownerId: owner.userId,
    title,
    state: imported.value.state,
  });
  if (!created.ok) throw new Error(`seed refused: ${created.reason}`);
  usedKeys.push(await revisionKeyOf(created.value.revisionId));
  return { id: created.value.artifactId, revisionId: created.value.revisionId };
};
const currentRevisionOf = async (artifactId: string) => {
  const row = await pool.query<{ revision: number; sha256: string; sizeBytes: number; kind: string }>(
    `select r."revision", r."sha256", r."sizeBytes", a."kind"
       from "artifacts" a join "artifactRevisions" r on r."id" = a."currentRevisionId"
      where a."id" = $1`,
    [artifactId],
  );
  assert.ok(row.rows[0], "the seeded artifact has a current revision row");
  return row.rows[0];
};
const createLink = async (owner: Owner, artifactId: string): Promise<Link> => {
  const created = await read(
    `/api/artifacts/${artifactId}/links`,
    { method: "POST", headers: MUTATION, body: "{}" },
    owner,
  );
  assert.deepEqual([created.status, typeof created.json?.token], [201, "string"]);
  return { id: created.json?.id as string, token: created.json?.token as string };
};

const enableComments = async (owner: Owner, artifactId: string, linkId: string): Promise<void> => {
  const enabled = await read(
    `/api/artifacts/${artifactId}/links/${linkId}`,
    { method: "PATCH", headers: MUTATION, body: JSON.stringify({ showComments: true }) },
    owner,
  );
  assert.deepEqual([enabled.status, enabled.json?.showComments], [200, true], "the link option is on");
};
before(async () => {
  if (!ENV_READY) return;
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  assert.equal(url.pathname, "/artiflow", "owned database name");
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_share_test_${randomUUID().replaceAll("-", "")}`;
  const unusedDatabase = await admin.query("select 1 from pg_database where datname = $1", [databaseName]);
  assert.equal(unusedDatabase.rowCount, 0, "the throwaway database name is unused before creation");
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  database = createDatabase(new URL(`/${databaseName}`, DATABASE_URL).toString());
  pool = database.pool;
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  const currentDatabase = await pool.query<{ name: string }>("select current_database() as name");
  assert.equal(currentDatabase.rows[0]?.name, databaseName, "the test uses its own database before seed");
  const endpoint = new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "");
  assert.equal(
    ["127.0.0.1", "localhost"].includes(endpoint.hostname) || process.env.ARTIFLOW_TEST_S3 === "1",
    true,
    "test storage must be loopback or ARTIFLOW_TEST_S3=1",
  );
  bucketName = newDisposableBucketName("artiflow-i5b3");
  storage = createStorage({
    endpoint: endpoint.origin,
    region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
    bucket: bucketName,
    accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
    forcePathStyle: true,
  });
  await createDisposableBucket(storage.client, bucketName);
  driver = new S3Driver(storage);
  store = new ArtifactStore(driver);
  const config = loadConfig(process.env),
    auth = createAuth(config, database),
    app = new Hono();
  app.route("/", createAuthApp(auth, config));
  app.route("/", createShareViewerApp({ database, store }));
  app.route("/", createSharingApp({ database, auth, publicOrigin }));
  app.route("/", createLibraryApp({ database, auth, store }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  a = await seedOwner("Share Owner A");
  b = await seedOwner("Share Owner B");
  artA = await seed(a, HTML_A, "Public linked artifact");
  artB = await seed(b, HTML_B, "Foreign public artifact");
  linkA = await createLink(a, artA.id);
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
    const own = new Set([
      ...usedKeys,
      ...(await pool.query<{ storageKey: string }>(`select "storageKey" from "artifactRevisions"`)).rows.map(
        (row) => row.storageKey,
      ),
    ]);
    let remaining = 0;
    for (const key of own) {
      assert.equal((await driver.delete(key)).ok, true, "the cleanup removed its own object");
      const left = (await driver.head(key)).ok;
      if (left) remaining += 1;
    }
    assert.equal(remaining, 0, "every own S3 key was deleted");
    assert.deepEqual([...(await revisionKeys())], [], "this run left no revision object behind");
  });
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
    await pool.end();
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
  "a valid token serves the escaped wrapper viewer with exact CSP, nosniff and no-store",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const reply = await read(`/share/${linkA.token}`);
    assert.deepEqual(
      [
        reply.status,
        reply.headers.get("content-type"),
        reply.headers.get("content-security-policy"),
        reply.headers.get("x-content-type-options"),
        reply.headers.get("cache-control"),
      ],
      [200, "text/html; charset=UTF-8", VIEWER_CSP, "nosniff", "no-store"],
    );
    assert.deepEqual(
      [
        reply.text.includes(`sandbox="allow-scripts"`),
        reply.text.includes("allow-same-origin"),
        reply.text.match(/<iframe /g)?.length,
      ],
      [true, false, 1],
      "one opaque-origin sandboxed frame",
    );
    assert.deepEqual(
      ["connect-src *", " ws:", " data:", "'unsafe-eval'", "frame-ancestors"].map((term) =>
        reply.headers.get("content-security-policy")?.includes(term),
      ),
      [false, false, false, false, false],
      "the public page may poll its own origin and nothing else",
    );
    assert.ok(reply.text.includes("/share/" + linkA.token + "?meta=1"), "the poller reads the approved projection");
    const scripts = scriptTags(reply.text);
    assert.deepEqual(
      [scripts.length, scripts.every((script) => script.attributes === ""), reply.text.includes("&lt;script")],
      [3, true, true],
      "the public shell ships the theme bootstrap, the shell script and the refresh poller inline; the artifact's script reaches the page only escaped",
    );
    assert.ok(reply.text.includes(THEME_BOOTSTRAP), "the theme bootstrap is one of the inline scripts");
    assert.ok(
      scripts.some((script) => script.body === `\n${shellScript()}\n`),
      "the public shell script is one of the inline scripts",
    );
    assert.equal(
      scripts.some((script) => script.body.includes('document.title = "pwn"')),
      false,
      "the artifact's own script never becomes an inline script of the page",
    );
    assert.ok(
      srcdocOf(reply.text).startsWith(HTML_A),
      "the escaped attribute carries the stored payload byte for byte",
    );
    assert.equal(
      srcdocOf(reply.text).includes("data-artiflow-bridge"),
      false,
      "a link that hides comments ships no comment bridge inside the payload either",
    );
    const withComments = await createLink(a, artA.id);
    await enableComments(a, artA.id, withComments.id);
    const enabled = await read(`/share/${withComments.token}`);
    assert.ok(
      srcdocOf(enabled.text).includes("data-artiflow-bridge"),
      "the comment bridge rides along the payload when the link shows comments",
    );
    assert.equal(reply.headers.get("x-robots-tag"), "noindex", "an unlisted link is not indexable");
  },
);

test(
  "no cookie is needed, and a forged or foreign cookie changes nothing",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const anonymous = await read(`/share/${linkA.token}`);
    const forged = await read(`/share/${linkA.token}`, { headers: { cookie: "session_token=forged" } });
    const foreign = await read(`/share/${linkA.token}`, {}, b);
    assert.deepEqual(
      [
        anonymous.status,
        forged.status,
        foreign.status,
        forged.text === anonymous.text,
        foreign.text === anonymous.text,
      ],
      [200, 200, 200, true, true],
      "the token alone authorizes; a cookie is never consulted",
    );
  },
);
test(
  "a signed-in page opens in the app, and a public link keeps the server viewer",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const withComments = await createLink(a, artA.id);
    await enableComments(a, artA.id, withComments.id);
    const shared = await read(`/share/${withComments.token}`);
    const sent = await read(`/artifact/${artA.id}`, { redirect: "manual" }, a);
    const embedded = await read(`/artifact/${artA.id}?embed=1`, { redirect: "manual" }, a);
    assert.equal(sent.status, 302);
    assert.equal(sent.headers.get("location"), `/view/${artA.id}`);
    assert.equal(embedded.status, 302);
    assert.equal(embedded.headers.get("location"), `/view/${artA.id}?embed=1`);
    assert.equal(shared.status, 200);
    assert.equal(shared.text.includes("Back to library"), false, "the public page carries no back link");
    assert.equal(shared.text.includes('aria-label="Back to library"'), false, "the public page names no back control");
    assert.equal(shared.text.includes('href="/library"'), false, "the public page links no library route");
    assert.match(shared.text, /const refresh = \{metaUrl:"\/share\//);
    assert.equal(shared.headers.get("cache-control"), "no-store");
  },
);

test(
  "a public Doc link renders the document read-only, without owner chrome",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const doc = await seedDoc(a, "Public Doc", "# Notas\n\np\u00e1rrafo con **negrita**\n");
    const link = await createLink(a, doc.id);
    const reply = await read(`/share/${link.token}`);
    assert.equal(reply.status, 200);
    assert.equal(/<iframe/.test(reply.text), false, "the document renders in the page, not in a second frame");
    assert.equal(
      [...reply.text.matchAll(/<script\b/gi)].length,
      [...reply.text.matchAll(/<\/script\s*>/gi)].length,
      "every script the page opens is closed",
    );
    const islandOf = (page: string): string | undefined =>
      /<script type="application\/json" id="viewer-comments-data">([^]*?)<\/script\s*>/i.exec(page)?.[1];
    assert.equal(islandOf(reply.text), undefined, "a link without the option mounts no comment island");
    assert.equal(reply.text.includes('id="viewer-comments"'), false, "and no margin host");
    assert.equal(/<script type="module"/.test(reply.text), false, "and no comment bundle");
    const withComments = await createLink(a, doc.id);
    await enableComments(a, doc.id, withComments.id);
    const enabled = await read(`/share/${withComments.token}`);
    const island = islandOf(enabled.text);
    assert.notEqual(island, undefined, "the margin mounts with an authorized data island");
    const shared = JSON.parse(island ?? "{}") as { threads?: unknown[]; canComment?: boolean };
    assert.deepEqual(shared.threads ?? [], [], "a link carries no thread the document never had");
    assert.equal(shared.canComment ?? false, false, "the public reader never writes");
    assert.match(reply.text, /<h1[^>]*>Notas<\/h1>/, "the sanitized fragment is inline");
    assert.match(reply.text, /<strong>negrita<\/strong>/, "emphasis survives rendering");
    assert.equal(reply.text.includes('href="/"'), false, "no owner back link on the public page");
    assert.equal(reply.headers.get("x-robots-tag"), "noindex");
  },
);

test("a revoked token stops delivering bytes while its row is retained", { skip: SKIP, timeout: 60_000 }, async () => {
  const link = await createLink(a, artA.id);
  assert.equal((await read(`/share/${link.token}`)).status, 200, "live first");
  assert.equal(
    (await read(`/api/artifacts/${artA.id}/links/${link.id}`, { method: "DELETE", headers: MUTATION, body: "{}" }, a))
      .status,
    200,
  );
  const reply = await read(`/share/${link.token}`);
  assert.deepEqual([reply.status, reply.text], [404, LINK_PAGE]);
  const row = await pool.query<{ revokedAt: Date | null }>(
    `select "revokedAt" from "artifactPublicLinks" where "id" = $1`,
    [link.id],
  );
  assert.equal(row.rows[0]?.revokedAt instanceof Date, true, "revocation is a timestamp, not a delete");
});
test(
  "rotation invalidates the old token in place and the new token serves the viewer",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const original = await createLink(a, artA.id);
    const rotated = await read(
      `/api/artifacts/${artA.id}/links/${original.id}/rotate`,
      { method: "POST", headers: MUTATION, body: "{}" },
      a,
    );
    assert.equal(rotated.status, 201);
    const oldToken = await read(`/share/${original.token}`);
    const newToken = await read(`/share/${rotated.json?.token as string}`);
    assert.deepEqual(
      [oldToken.status, oldToken.text, newToken.status, srcdocOf(newToken.text).startsWith(HTML_A)],
      [404, LINK_PAGE, 200, true],
      "the predecessor is dead, the successor renders",
    );
  },
);

test(
  "a soft-deleted artifact's live link token is 404 on the public path",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const doomed = await seed(a, HTML_B, "Doomed public artifact");
    const link = await createLink(a, doomed.id);
    assert.equal((await read(`/share/${link.token}`)).status, 200, "readable while the artifact is live");
    assert.equal((await markArtifactDeleted(database.db, doomed.id, a.userId)).ok, true);
    const row = await pool.query<{ revokedAt: Date | null }>(
      `select "revokedAt" from "artifactPublicLinks" where "id" = $1`,
      [link.id],
    );
    const reply = await read(`/share/${link.token}`);
    assert.deepEqual(
      [row.rows.length, row.rows[0]?.revokedAt, reply.status, reply.text],
      [1, null, 404, NOT_FOUND_PAGE],
      "the link row is still live, yet the deleted artifact delivers nothing",
    );
  },
);
test(
  "unknown and malformed tokens answer not_found without a server error",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const probes = [
      randomBytes(32).toString("base64url"),
      "short",
      "x".repeat(44),
      `${randomBytes(32).toString("base64url")}!`,
      "a".repeat(42),
    ];
    const replies = await Promise.all(probes.map((token) => read(`/share/${token}`)));
    assert.deepEqual(
      replies.map((reply) => [reply.status, reply.text]),
      Array.from({ length: probes.length }, () => [404, NOT_FOUND_PAGE]),
      "unknown, wrong-length and wrong-charset tokens are one refusal",
    );
  },
);

test(
  "?meta=1 serves exactly the five-field projection and never the viewer",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const reply = await read(`/share/${linkA.token}?meta=1`);
    const revision = await currentRevisionOf(artA.id);
    assert.deepEqual(
      [reply.status, reply.headers.get("content-type")],
      [200, "application/json"],
      "metadata answers JSON, not the wrapper",
    );
    assert.deepEqual(
      Object.keys(reply.json ?? {}).sort(),
      ["comments", "kind", "revisionNumber", "sha256", "sizeBytes"],
      "exactly five keys: no artifactId, revisionId or title in the public projection",
    );
    assert.deepEqual(
      reply.json,
      {
        revisionNumber: revision.revision,
        sha256: revision.sha256,
        sizeBytes: revision.sizeBytes,
        kind: revision.kind,
        comments: false,
      },
      "the row's own numbers, the seeded digest and byte length, and the link's comment option",
    );
    assert.deepEqual(
      [
        reply.headers.get("cache-control"),
        reply.headers.get("x-content-type-options"),
        reply.headers.get("x-robots-tag"),
      ],
      ["no-store", "nosniff", "noindex"],
    );
    assert.deepEqual(
      [reply.text.includes("<iframe"), reply.text.includes(linkA.token), reply.text.includes(artA.id)],
      [false, false, false],
      "no viewer markup, no token and no internal id in the metadata answer",
    );
  },
);

test("?meta=1 on a revoked token is the same 404 as bytes mode", { skip: SKIP, timeout: 60_000 }, async () => {
  const link = await createLink(a, artA.id);
  const live = await read(`/share/${link.token}?meta=1`);
  assert.deepEqual(
    [live.status, live.headers.get("content-type")],
    [200, "application/json"],
    "metadata while the link is live",
  );
  assert.equal(
    (await read(`/api/artifacts/${artA.id}/links/${link.id}`, { method: "DELETE", headers: MUTATION, body: "{}" }, a))
      .status,
    200,
  );
  const meta = await read(`/share/${link.token}?meta=1`);
  const bytes = await read(`/share/${link.token}`);
  const refused = bytes.text;
  assert.deepEqual([bytes.status, refused], [404, LINK_PAGE], "the byte path is refused first");
  assert.deepEqual(
    [meta.status, meta.text],
    [404, refused],
    "revocation is re-checked on every read, metadata included",
  );
});

test("?meta=1 on a soft-deleted artifact's live link is the same 404", { skip: SKIP, timeout: 60_000 }, async () => {
  const doomed = await seed(a, HTML_B, "Doomed public metadata artifact");
  const link = await createLink(a, doomed.id);
  const live = await read(`/share/${link.token}?meta=1`);
  assert.deepEqual(
    [live.status, live.headers.get("content-type")],
    [200, "application/json"],
    "metadata while the artifact is live",
  );
  assert.equal((await markArtifactDeleted(database.db, doomed.id, a.userId)).ok, true);
  const meta = await read(`/share/${link.token}?meta=1`);
  const bytes = await read(`/share/${link.token}`);
  assert.deepEqual([meta.status, meta.text, bytes.status, bytes.text], [404, NOT_FOUND_PAGE, 404, NOT_FOUND_PAGE]);
});

test(
  "?meta=1 never turns a malformed or unknown token into a metadata answer",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const probes = [
      randomBytes(32).toString("base64url"),
      "short",
      "x".repeat(44),
      `${randomBytes(32).toString("base64url")}!`,
      "a".repeat(42),
    ];
    const replies = await Promise.all(probes.map((token) => read(`/share/${token}?meta=1`)));
    assert.deepEqual(
      replies.map((reply) => [reply.status, reply.text, reply.json]),
      probes.map(() => [404, NOT_FOUND_PAGE, null]),
      "one refusal for unknown, wrong-length and wrong-charset tokens, with no JSON body",
    );
  },
);

test(
  "every meta variant other than exactly meta=1 is refused, never the byte viewer",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const variants = [
      "?meta",
      "?meta=0",
      "?meta=true",
      "?meta=2",
      "?meta=",
      "?meta=01",
      "?meta=1&meta=0",
      "?meta=1&meta=1",
    ];
    const replies = await Promise.all(variants.map((query) => read(`/share/${linkA.token}${query}`)));
    assert.deepEqual(
      replies.map((reply) => [reply.status, reply.text, reply.json]),
      variants.map(() => [404, NOT_FOUND_PAGE, null]),
      "a bare key, a non-exact value or a duplicate meta is the route's existing refusal, not bytes and not metadata",
    );
  },
);

test(
  "?meta=1 answers from the row alone: the blob can be gone and metadata still resolves",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const gone = await seed(a, HTML_A, "Metadata-only artifact");
    const link = await createLink(a, gone.id);
    const storageKey = await revisionKeyOf(gone.revisionId);
    assert.equal((await driver.delete(storageKey)).ok, true, "the test removed the revision's own object");
    assert.equal((await driver.head(storageKey)).ok, false, "the revision's own object is gone before either read");
    const revision = await currentRevisionOf(gone.id);
    const meta = await read(`/share/${link.token}?meta=1`);
    assert.deepEqual(
      [meta.status, meta.headers.get("content-type")],
      [200, "application/json"],
      "metadata never calls getRevisionBytes, so a missing blob cannot refuse it",
    );
    assert.deepEqual(
      meta.json,
      {
        revisionNumber: revision.revision,
        sha256: revision.sha256,
        sizeBytes: revision.sizeBytes,
        kind: revision.kind,
        comments: false,
      },
      "the five keys still come from the revision and link rows",
    );
    const bytes = await read(`/share/${link.token}`);
    assert.deepEqual(
      [bytes.status, bytes.text],
      [404, NOT_FOUND_PAGE],
      "the byte path re-reads, finds no blob and is refused",
    );
  },
);

test(
  "PRESERVE: without a meta query the viewer is served byte-exactly as before",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const reply = await read(`/share/${linkA.token}`);
    assert.deepEqual(
      [reply.status, reply.headers.get("content-type"), reply.headers.get("cache-control"), reply.json],
      [200, "text/html; charset=UTF-8", "no-store", null],
    );
    assert.deepEqual(
      [srcdocOf(reply.text).startsWith(HTML_A), reply.text.match(/<iframe /g)?.length],
      [true, 1],
      "the untouched viewer path still delivers the stored payload in one sandboxed frame",
    );
  },
);

test(
  "a token keeps working beside registered shares and never crosses to another artifact",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const grant = await read(
      `/api/artifacts/${artA.id}/shares`,
      { method: "POST", headers: MUTATION, body: JSON.stringify({ email: b.email }) },
      a,
    );
    const linkB = await createLink(b, artB.id);
    const sharedA = await read(`/share/${linkA.token}`);
    const publicB = await read(`/share/${linkB.token}`);
    assert.deepEqual(
      [grant.status, sharedA.status],
      [201, 200],
      "a share grant on the same artifact does not disturb its public token",
    );
    assert.deepEqual(
      [
        srcdocOf(sharedA.text).startsWith(HTML_A),
        sharedA.text.includes("second artifact body"),
        srcdocOf(publicB.text).startsWith(HTML_B),
        publicB.text.includes("Share A"),
      ],
      [true, false, true, false],
      "each token renders only its own artifact",
    );
  },
);
