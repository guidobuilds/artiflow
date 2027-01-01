import assert from "node:assert/strict";
import net from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { commitUpload, writeArtifact } from "../apps/api/src/application/commit-flow.ts";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { canonicalScene, SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { createApiApp } from "../apps/api/src/app.ts";
import { storeArtifactAsset } from "../apps/api/src/adapters/postgres/asset-store.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import {
  ARTIFACT_KEY_PREFIX,
  ArtifactStore,
  assetStorageKey,
} from "../apps/api/src/application/storage/artifact-store.ts";
import { createUpload, putChunk } from "../apps/api/src/application/staging.ts";
import { loadConfig, type AppConfig, type S3StorageConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { issuePasswordReset } from "../apps/api/src/password-reset/service.ts";
import { publicResource } from "../apps/api/src/oauth.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { createPkce } from "./helpers/oauth.ts";
import { trustedSession } from "./helpers/trusted-accounts.ts";

const s3StorageOf = (config: AppConfig): S3StorageConfig => {
  assert.equal(config.storage.driver, "s3", "the integration suite runs on the s3 driver");
  return config.storage as S3StorageConfig;
};
const config = loadConfig(process.env);
const resource = publicResource(config);
const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const html = `<!doctype html><h1>Embed viewer ${randomUUID()}</h1>`;
const sceneWithImage = (assetId: string): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      nodes: [{ id: "shot", type: "image", x: 10, y: 20, w: 200, h: 120, assetId }],
    },
  ],
});
type Identity = { cookie: string; id: string; email: string };
let admin: Pool, database: Database, storage: Storage, driver: S3Driver, store: ArtifactStore;
let server: ReturnType<typeof serve>;
let databaseName = "",
  baseUrl = "";
let owner: Identity, reader: Identity, stranger: Identity;
let artifactId = "",
  secondArtifactId = "",
  strangerArtifactId = "",
  pageRevisionId = "",
  docId = "",
  docRevisionId = "",
  docSha = "",
  sceneArtifactId = "",
  sceneRevisionId = "",
  sceneSha = "";
let imageArtifactId = "",
  imageSha = "",
  imageBytes = Buffer.alloc(0);
let ownerEmbedValue: string | null = null;
const usedKeys: string[] = [];
let baselineKeys = new Set<string>();
const revisionKeys = async (): Promise<Set<string>> => {
  const keys = new Set<string>();
  let token: string | undefined;
  do {
    const page = await driver.list(ARTIFACT_KEY_PREFIX, token, 1000);
    assert.equal(page.ok, true, "the revision listing succeeded");
    if (!page.ok) return keys;
    for (const object of page.value.objects) keys.add(object.key);
    token = page.value.nextCursor;
  } while (token !== undefined);
  return keys;
};
const request = (path: string, init: RequestInit = {}) =>
  fetch(`${baseUrl}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(10_000) });
const post = (path: string, body: unknown, cookie?: string) =>
  request(path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: config.publicOrigin, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

async function earnToken(cookie: string, scope = "artifacts:read", audience = resource): Promise<string> {
  const redirectUri = "http://127.0.0.1:5173/oauth/callback";
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Embed integration",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      resources: [audience],
    }),
  });
  assert.equal(registration.status, 201);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    resource: audience,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { "sec-fetch-mode": "cors", cookie },
  });
  assert.equal(authorized.status, 200);
  const { url } = (await authorized.json()) as { url: string };
  assert.ok(url.startsWith("/consent?"));
  const consent = await post(
    "/api/auth/oauth2/consent",
    { accept: true, oauth_query: url.slice("/consent?".length) },
    cookie,
  );
  assert.equal(consent.status, 200);
  const callback = (await consent.json()) as { url: string };
  const code = new URL(callback.url).searchParams.get("code") ?? "";
  assert.ok(code.length > 0);
  const exchanged = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier,
      resource: audience,
    }).toString(),
  });
  assert.equal(exchanged.status, 200);
  return ((await exchanged.json()) as { access_token: string }).access_token;
}

async function embedSession(cookie: string): Promise<string> {
  const token = await earnToken(cookie, "artifacts:read", resource);
  const bootstrapped = await request("/api/viewer/bootstrap", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(bootstrapped.status, 200);
  const { code } = (await bootstrapped.json()) as { code: string };
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  const exchanged = await request("/api/viewer/exchange", {
    method: "POST",
    headers: { "content-type": "application/json", origin: config.publicOrigin },
    body: JSON.stringify({ code }),
  });
  assert.equal(exchanged.status, 200);
  const raw = exchanged.headers.getSetCookie().find((value) => value.startsWith("artiflow_embed=")) ?? "";
  assert.ok(raw.startsWith("artiflow_embed="), "the exchange sets the embed cookie");
  const value = raw.split(";")[0] ?? "";
  assert.ok(value.length > "artiflow_embed=".length);
  return value;
}

async function ownerEmbed(): Promise<string> {
  if (ownerEmbedValue === null) ownerEmbedValue = await embedSession(owner.cookie);
  return ownerEmbedValue;
}

async function identity(): Promise<Identity> {
  const account = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "Embed integration", email: `embed-${randomUUID()}@example.test` },
  );
  return { cookie: account.cookie, id: account.userId, email: account.email };
}

async function seed(
  ownerId: string,
  content = html,
  kind = "html",
): Promise<{ artifactId: string; revisionId: string }> {
  const bytes = Buffer.from(content);
  const digest = digestOf(bytes);
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(
    (
      await createUpload(database.db, {
        ownerId,
        uploadId,
        declaredSizeBytes: bytes.length,
        declaredSha256: digest,
      })
    ).ok,
    true,
  );
  assert.equal(
    (
      await putChunk(database.db, {
        ownerId,
        uploadId,
        chunkIndex: 0,
        sizeBytes: bytes.length,
        sha256: digest,
      })
    ).ok,
    true,
  );
  const result = await commitUpload({
    database,
    artifactStore: store,
    ownerId,
    uploadId,
    bytes,
    title: "Embed viewer",
    kind,
  });
  if (!result.ok) throw new Error(`seed refused: ${result.reason}`);
  usedKeys.push(result.value.storageKey);
  return { artifactId: result.value.artifactId, revisionId: result.value.revisionId };
}

const embedView = (id: string, cookie?: string, query = "?embed=1") =>
  request(`/artifact/${id}${query}`, { headers: cookie ? { cookie } : {} });

const shareWith = async (artifactId: string, email: string): Promise<string> => {
  const grant = await post(`/api/artifacts/${artifactId}/shares`, { email }, owner.cookie);
  assert.equal(grant.status, 201);
  return ((await grant.json()) as { id: string }).id;
};

const removeShare = async (artifactId: string, shareId: string): Promise<void> => {
  const removed = await request(`/api/artifacts/${artifactId}/shares/${shareId}`, {
    method: "DELETE",
    headers: { origin: config.publicOrigin, "content-type": "application/json", cookie: owner.cookie },
  });
  assert.equal(removed.status, 200);
};

const signedAssetUrl = (page: string, artifactId: string, sha256: string): string => {
  const match = new RegExp(`/artifact/${artifactId}/asset/${sha256}\\?preview=[A-Za-z0-9._~%-]+`).exec(page);
  assert.ok(match !== null, "the embed page carries the signed asset URL");
  return match[0];
};

before(async () => {
  const url = new URL(config.databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
  assert.equal(url.pathname, "/artiflow");
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(s3StorageOf(config).endpoint).hostname));
  admin = new Pool({ connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_embed_test_${randomUUID().replaceAll("-", "")}`;
  assert.match(databaseName, /^artiflow_embed_test_[0-9a-f]{32}$/);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  url.pathname = `/${databaseName}`;
  database = createDatabase(url.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  storage = createStorage(s3StorageOf(config));
  driver = new S3Driver(storage);
  store = new ArtifactStore(driver);
  baselineKeys = await revisionKeys();
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const value = address && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(value));
    });
    probe.once("error", reject);
  });
  const internalOrigin = `http://127.0.0.1:${port}`;
  const app = createApiApp({
    config: { ...config, internalOrigin, apiPort: port },
    database,
    store,
  });
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = internalOrigin;
  owner = await identity();
  reader = await identity();
  stranger = await identity();
  const firstSeed = await seed(owner.id);
  artifactId = firstSeed.artifactId;
  pageRevisionId = firstSeed.revisionId;
  secondArtifactId = (await seed(owner.id)).artifactId;
  strangerArtifactId = (await seed(stranger.id)).artifactId;
  const imageSeed = await seed(owner.id, `<!doctype html><p>image holder</p>`);
  imageArtifactId = imageSeed.artifactId;
  imageBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(randomUUID()),
    Buffer.alloc(64, 3),
  ]);
  const stored = await storeArtifactAsset({
    db: database.db,
    artifactStore: store,
    artifactId: imageArtifactId,
    contentType: "image/png",
    bytes: imageBytes,
  });
  if (!stored.ok) throw new Error(`asset store refused: ${stored.reason}`);
  imageSha = stored.value.sha256;
  usedKeys.push(assetStorageKey(imageSha));
  const updated = await writeArtifact({
    database,
    artifactStore: store,
    ownerId: owner.id,
    artifactId: imageArtifactId,
    expectedRevisionId: imageSeed.revisionId,
    bytes: Buffer.from(
      `<!doctype html><h1>Image artifact</h1><img src="/artifact/${imageArtifactId}/asset/${imageSha}">`,
    ),
    kind: "html",
  });
  if (!updated.ok) throw new Error(`image revision refused: ${updated.reason}`);
  usedKeys.push(updated.value.storageKey);
  const doc = await createDocArtifact({
    database,
    artifactStore: store,
    ownerId: owner.id,
    title: "Embed document",
  });
  if (!doc.ok) throw new Error(`doc seed refused: ${doc.reason}`);
  docId = doc.value.artifactId;
  docRevisionId = doc.value.revisionId;
  docSha = doc.value.sha256;
  const sceneContent = canonicalScene(sceneWithImage(imageSha));
  const sceneSeed = await seed(owner.id, sceneContent, "canvas");
  sceneArtifactId = sceneSeed.artifactId;
  sceneRevisionId = sceneSeed.revisionId;
  sceneSha = digestOf(Buffer.from(sceneContent));
  const sceneAsset = await storeArtifactAsset({
    db: database.db,
    artifactStore: store,
    artifactId: sceneArtifactId,
    contentType: "image/png",
    bytes: imageBytes,
  });
  if (!sceneAsset.ok) throw new Error(`scene asset refused: ${sceneAsset.reason}`);
  usedKeys.push(assetStorageKey(imageSha));
});

after(async () => {
  if (server)
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  try {
    if (storage && database) {
      const own = new Set([
        ...usedKeys,
        ...(await database.pool.query<{ storageKey: string }>(`select "storageKey" from "artifactRevisions"`)).rows.map(
          (row) => row.storageKey,
        ),
      ]);
      let remaining = 0;
      for (const key of own) {
        assert.equal((await driver.delete(key)).ok, true, "the cleanup removed its own object");
        if ((await driver.head(key)).ok) remaining += 1;
      }
      assert.equal(remaining, 0, "every own S3 key was deleted");
      const leftover = [...(await revisionKeys())].filter((key) => !baselineKeys.has(key));
      assert.deepEqual(leftover, [], "this run left no revision object behind");
      storage.destroy();
    }
  } finally {
    if (database) await database.close();
    if (admin) {
      await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
      const left = await admin.query<{ count: number }>(
        "select count(*)::int as count from pg_database where datname = $1",
        [databaseName],
      );
      assert.equal(left.rows[0]?.count, 0);
      await admin.end();
    }
  }
});

const runExchangePage = (
  script: string,
  options: { embedded: boolean; bridgeAfter?: number; code?: string; artifactId?: string },
) => {
  const code = options.code ?? "C".repeat(43);
  const artifact = options.artifactId ?? artifactId;
  const historyCalls: Array<[null, string, string]> = [];
  const replaces: string[] = [];
  const attributes = new Map<string, string>();
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const location = {
    hash: `#code=${code}&artifactId=${artifact}`,
    pathname: "/api/viewer/exchange",
    search: "",
    replace: (url: string) => {
      replaces.push(url);
    },
  };
  const history = {
    replaceState: (state: null, title: string, url: string) => {
      historyCalls.push([state, title, url]);
    },
  };
  const document = {
    title: "Artiflow viewer",
    documentElement: {
      setAttribute: (name: string, value: string) => {
        attributes.set(name, value);
      },
    },
    body: { textContent: "" },
  };
  const window: Record<string, unknown> = {
    addEventListener: () => {},
    location,
    ...(options.embedded ? { opencode: {} } : {}),
  };
  const fetch = (url: string, init?: RequestInit) => {
    fetchCalls.push({ url, init });
    return Promise.resolve({ ok: true });
  };
  const timers: (() => void)[] = [];
  const setTimeout = (run: () => void) => timers.push(run);
  runInNewContext(script, { window, document, location, history, URL, URLSearchParams, fetch, setTimeout });
  let turns = 0;
  for (let run = timers.shift(); run !== undefined; run = timers.shift()) {
    turns += 1;
    if (turns === options.bridgeAfter) window.opencode = {};
    run();
  }
  return { code, fetchCalls, historyCalls, replaces, attributes, document };
};

test("the exchange page runs only inside OpenCode and never sends a code without it", async () => {
  const response = await request("/api/viewer/exchange");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal(html.includes("window.opencode"), true);
  assert.equal(html.includes("This page only works inside OpenCode."), true);
  const script = html.split("<script>")[1]?.split("</script>")[0] ?? "";
  assert.ok(script.length > 0);
  const outside = runExchangePage(script, { embedded: false });
  assert.equal(outside.fetchCalls.length, 0);
  assert.equal(outside.attributes.get("data-embed-state"), "denied");
  assert.equal(outside.document.title, "Artiflow viewer: denied");
  assert.equal(outside.document.body.textContent, "This page only works inside OpenCode.");
  assert.deepEqual(outside.historyCalls, [[null, "", "/api/viewer/exchange"]]);
  const late = runExchangePage(script, { embedded: false, bridgeAfter: 20 });
  assert.equal(late.fetchCalls.length, 1);
  assert.deepEqual(late.historyCalls, [[null, "", "/api/viewer/exchange"]]);
  const inside = runExchangePage(script, { embedded: true });
  assert.equal(inside.attributes.get("data-embed-state"), "pending");
  assert.equal(inside.fetchCalls.length, 1);
  assert.equal(inside.fetchCalls[0]?.url, "/api/viewer/exchange");
  assert.equal(inside.fetchCalls[0]?.init?.method, "POST");
  assert.equal(inside.fetchCalls[0]?.init?.body, JSON.stringify({ code: inside.code }));
  assert.deepEqual(inside.historyCalls, [[null, "", "/api/viewer/exchange"]]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(inside.replaces, [`/artifact/${artifactId}?embed=1`]);
});

test("bootstrap with an OAuth token exchanges into a cookie that reads the server viewer", async () => {
  const cookie = await ownerEmbed();
  for (const query of ["?embed=1", ""]) {
    const response = await embedView(artifactId, cookie, query);
    assert.equal(response.status, 200, query);
    assert.equal(response.headers.get("location"), null, query);
    assert.equal(response.headers.get("cache-control"), "no-store", query);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer", query);
    assert.equal(response.headers.get("content-type")?.startsWith("text/html"), true, query);
    const page = await response.text();
    assert.match(page, /<!doctype html>/i, query);
    assert.match(page, /sandbox="allow-scripts"/, query);
    assert.ok(page.includes('data-embed-state="ready"'), query);
    assert.ok(page.includes(`data-embed-artifact="${artifactId}"`), query);
  }
});

test("one embed cookie opens two different artifacts of the user", async () => {
  const cookie = await ownerEmbed();
  for (const id of [artifactId, secondArtifactId]) {
    const response = await embedView(id, cookie);
    assert.equal(response.status, 200, id);
    assert.equal(response.headers.get("cache-control"), "no-store", id);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer", id);
  }
});

test("a stranger's artifact answers 403 and an unknown id answers 404, both HTML", async () => {
  const cookie = await ownerEmbed();
  const denied = await embedView(strangerArtifactId, cookie);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("content-type")?.startsWith("text/html"), true);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.equal(denied.headers.get("referrer-policy"), "no-referrer");
  const deniedPage = await denied.text();
  assert.match(deniedPage, /<!doctype html>/i);
  assert.ok(deniedPage.includes('data-embed-state="denied"'));
  const missing = await embedView(randomUUID(), cookie);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type")?.startsWith("text/html"), true);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.equal(missing.headers.get("referrer-policy"), "no-referrer");
  const missingPage = await missing.text();
  assert.match(missingPage, /<!doctype html>/i);
  assert.ok(missingPage.includes('data-embed-state="missing"'));
});

test("revoking a share refuses the next embed read and deactivating the user refuses with 401", async () => {
  const grant = await post(`/api/artifacts/${artifactId}/shares`, { email: reader.email }, owner.cookie);
  assert.equal(grant.status, 201);
  const { id: shareId } = (await grant.json()) as { id: string };
  const readerCookie = await embedSession(reader.cookie);
  const allowed = await embedView(artifactId, readerCookie);
  assert.equal(allowed.status, 200);
  const removed = await request(`/api/artifacts/${artifactId}/shares/${shareId}`, {
    method: "DELETE",
    headers: { origin: config.publicOrigin, "content-type": "application/json", cookie: owner.cookie },
  });
  assert.equal(removed.status, 200);
  const revoked = await embedView(artifactId, readerCookie);
  assert.equal(revoked.status, 403);
  assert.equal(revoked.headers.get("content-type")?.startsWith("text/html"), true);
  await database.pool.query(`update "user" set status = 'deactivated' where id = $1`, [reader.id]);
  const inactive = await embedView(artifactId, readerCookie);
  assert.equal(inactive.status, 401);
});

test("the embed cookie denies every non-viewer surface by default", async () => {
  const cookie = await ownerEmbed();
  const cases: ReadonlyArray<{ method: string; path: string; body?: string }> = [
    { method: "GET", path: "/api/artifacts" },
    { method: "GET", path: "/api/artifacts/shared" },
    { method: "GET", path: `/api/artifacts/${artifactId}` },
    { method: "GET", path: `/api/artifacts/${artifactId}/access` },
    { method: "GET", path: `/artifact/${artifactId}/comments` },
    { method: "GET", path: `/artifact/${artifactId}/compare` },
    { method: "PATCH", path: `/api/artifacts/${artifactId}/metadata`, body: JSON.stringify({ title: "x" }) },
    { method: "DELETE", path: `/api/artifacts/${artifactId}` },
    { method: "POST", path: `/api/artifacts/${artifactId}/comments`, body: JSON.stringify({}) },
    { method: "GET", path: "/api/v1/artifacts" },
    { method: "POST", path: "/mcp", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) },
    { method: "GET", path: "/api/admin/users" },
  ];
  for (const entry of cases) {
    const mutation = entry.method !== "GET";
    const response = await request(entry.path, {
      method: entry.method,
      headers: {
        cookie,
        ...(mutation ? { origin: config.publicOrigin, "content-type": "application/json" } : {}),
      },
      ...(entry.body === undefined ? {} : { body: entry.body }),
    });
    assert.ok(
      [401, 403, 404, 405].includes(response.status),
      `${entry.method} ${entry.path} answered ${response.status}`,
    );
  }
  const session = await request("/api/auth/get-session", { headers: { cookie } });
  assert.equal(session.status, 200);
  const body = (await session.json()) as { user?: unknown } | null;
  assert.equal(body?.user ?? null, null);
});

test("an invalid Authorization header plus a valid embed cookie is 401", async () => {
  const cookie = await ownerEmbed();
  for (const query of ["", "?embed=1"]) {
    const response = await request(`/artifact/${artifactId}${query}`, {
      headers: { authorization: "Bearer not-a-jwt", cookie },
    });
    assert.equal(response.status, 401, query);
    assert.equal(response.headers.get("location"), null, query);
  }
});

test("?embed=1 without any cookie answers 401 with the login state", async () => {
  const response = await request(`/artifact/${artifactId}?embed=1`, {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("content-type")?.startsWith("text/html"), true);
  const page = await response.text();
  assert.match(page, /<!doctype html>/i);
  assert.ok(page.includes('data-embed-state="login"'));
  assert.ok(page.includes(`data-embed-artifact="${artifactId}"`));
});

test("a browser session plus an embed cookie redirects without embed=1 and renders the viewer with it", async () => {
  const cookie = await ownerEmbed();
  const redirected = await request(`/artifact/${artifactId}`, {
    headers: { cookie: `${owner.cookie}; ${cookie}` },
  });
  assert.equal(redirected.status, 302);
  assert.equal(redirected.headers.get("location"), `/view/${artifactId}`);
  const rendered = await request(`/artifact/${artifactId}?embed=1`, {
    headers: { cookie: `${owner.cookie}; ${cookie}` },
  });
  assert.equal(rendered.status, 200);
  assert.equal(rendered.headers.get("location"), null);
  assert.equal(rendered.headers.get("cache-control"), "no-store");
  assert.equal(rendered.headers.get("referrer-policy"), "no-referrer");
  const page = await rendered.text();
  assert.match(page, /<header class="vembed-bar">/);
  assert.match(page, /sandbox="allow-scripts"/);
});

test("the plain session and bearer answers are unchanged", async () => {
  const session = await request(`/artifact/${artifactId}`, { headers: { cookie: owner.cookie } });
  assert.equal(session.status, 302);
  assert.equal(session.headers.get("location"), `/view/${artifactId}`);
  const sessionEmbed = await request(`/artifact/${artifactId}?embed=1`, { headers: { cookie: owner.cookie } });
  assert.equal(sessionEmbed.status, 302);
  assert.equal(sessionEmbed.headers.get("location"), `/view/${artifactId}?embed=1`);
  const token = await earnToken(owner.cookie, "artifacts:read", resource);
  const bearer = await request(`/artifact/${artifactId}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(bearer.status, 200);
  const page = await bearer.text();
  assert.match(page, /sandbox="allow-scripts"/);
  assert.equal(page.includes('<header class="vembed-bar">'), false);
});

test("an embedded image URL is preview-signed and loads without a cookie", async () => {
  const cookie = await ownerEmbed();
  const response = await embedView(imageArtifactId, cookie);
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.ok(page.includes("?preview="), "the embed page signs image URLs with a preview token");
  const match = new RegExp(`/artifact/${imageArtifactId}/asset/${imageSha}\\?preview=[A-Za-z0-9._~%-]+`).exec(page);
  assert.ok(match !== null, "the embed page carries the signed asset URL");
  const asset = await request(match[0]);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.equal(asset.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), imageBytes);
});

test("an embed cookie of another account never replaces the browser session", async () => {
  const planted = await embedSession(stranger.cookie);
  const response = await request(`/artifact/${strangerArtifactId}?embed=1`, {
    headers: { cookie: `${reader.cookie}; ${planted}`, accept: "text/html" },
  });
  assert.equal(response.status, 403);
  assert.ok((await response.text()).includes('data-embed-state="denied"'));
  const own = await request(`/artifact/${artifactId}?embed=1`, { headers: { cookie: `${owner.cookie}; ${planted}` } });
  assert.equal(own.status, 302);
  assert.equal(own.headers.get("location"), `/view/${artifactId}?embed=1`);
});

test("a password reset ends the embed session and an unused code", async () => {
  const account = await identity();
  const own = (await seed(account.id)).artifactId;
  const cookie = await embedSession(account.cookie);
  assert.equal((await embedView(own, cookie)).status, 200);
  const token = await earnToken(account.cookie);
  const pending = await request("/api/viewer/bootstrap", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const { code } = (await pending.json()) as { code: string };
  const issued = await issuePasswordReset(database.db, account.email);
  if (issued.kind !== "issued") throw new Error("the reset was not issued");
  const completed = await post("/api/auth/password-reset/complete", {
    token: issued.token,
    newPassword: `Reset-password-${randomUUID()}`,
  });
  assert.equal(completed.status, 200);
  assert.equal((await embedView(own, cookie)).status, 401);
  assert.equal((await post("/api/viewer/exchange", { code })).status, 401);
});

test("the built-in session revocation endpoints end the embed session", async () => {
  for (const path of ["/api/auth/revoke-other-sessions", "/api/auth/revoke-sessions"]) {
    const account = await identity();
    const own = (await seed(account.id)).artifactId;
    const cookie = await embedSession(account.cookie);
    assert.equal((await embedView(own, cookie)).status, 200, path);
    assert.equal((await post(path, {}, account.cookie)).status, 200, path);
    assert.equal((await embedView(own, cookie)).status, 401, path);
  }
});

test("changing the password ends the embed session", async () => {
  const account = await identity();
  const own = (await seed(account.id)).artifactId;
  const issued = await issuePasswordReset(database.db, account.email);
  if (issued.kind !== "issued") throw new Error("the reset was not issued");
  const currentPassword = `Current-password-${randomUUID()}`;
  await post("/api/auth/password-reset/complete", { token: issued.token, newPassword: currentPassword });
  const signedIn = await post("/api/auth/sign-in/email", { email: account.email, password: currentPassword });
  assert.equal(signedIn.status, 200);
  const session = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0] ?? "")
    .join("; ");
  const cookie = await embedSession(session);
  assert.equal((await embedView(own, cookie)).status, 200);
  const changed = await post(
    "/api/auth/change-password",
    { currentPassword, newPassword: `Changed-password-${randomUUID()}` },
    session,
  );
  assert.equal(changed.status, 200);
  assert.equal((await embedView(own, cookie)).status, 401);
});

test("the built-in administrator endpoint ends the target's embed session, and only when it succeeds", async () => {
  const administrator = await identity();
  await database.pool.query(`UPDATE "user" SET "role" = 'administrator' WHERE "id" = $1`, [administrator.id]);
  const target = await identity();
  const own = (await seed(target.id)).artifactId;
  const cookie = await embedSession(target.cookie);
  const revoke = (actor: string) => post("/api/auth/admin/revoke-user-sessions", { userId: target.id }, actor);
  const password = { userId: target.id, newPassword: `Admin-password-${randomUUID()}` };
  assert.equal((await post("/api/auth/admin/set-user-password", password, administrator.cookie)).status, 403);
  assert.equal((await revoke(stranger.cookie)).status, 403);
  assert.equal((await embedView(own, cookie)).status, 200);
  assert.equal((await revoke(administrator.cookie)).status, 200);
  assert.equal((await embedView(own, cookie)).status, 401);
});

test("a reader's signed image URL loads without a cookie and follows the current share", async () => {
  const readerAccount = await identity();
  const shareId = await shareWith(imageArtifactId, readerAccount.email);
  const cookie = await embedSession(readerAccount.cookie);
  const pageReply = await embedView(imageArtifactId, cookie);
  assert.equal(pageReply.status, 200);
  const url = signedAssetUrl(await pageReply.text(), imageArtifactId, imageSha);
  const first = await request(url);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "image/png");
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), imageBytes);
  const again = await request(url);
  assert.equal(again.status, 200, "the URL stays live while the session and the access remain");
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), imageBytes);
  await removeShare(imageArtifactId, shareId);
  const removed = await request(url);
  assert.equal(removed.status, 404, "the same URL answers missing after the share is removed");
  assert.equal(removed.headers.get("cache-control"), "no-store");
});

test("a signed image URL answers 404 after the embed session is revoked or the reader is deactivated", async () => {
  const revokedAccount = await identity();
  await shareWith(imageArtifactId, revokedAccount.email);
  const revokedCookie = await embedSession(revokedAccount.cookie);
  const revokedPage = await embedView(imageArtifactId, revokedCookie);
  assert.equal(revokedPage.status, 200);
  const revokedUrl = signedAssetUrl(await revokedPage.text(), imageArtifactId, imageSha);
  assert.equal((await request(revokedUrl)).status, 200);
  assert.equal((await post("/api/auth/revoke-sessions", {}, revokedAccount.cookie)).status, 200);
  assert.equal((await request(revokedUrl)).status, 404, "the signed URL dies with the embed session");
  assert.equal((await embedView(imageArtifactId, revokedCookie)).status, 401);

  const deactivatedAccount = await identity();
  await shareWith(imageArtifactId, deactivatedAccount.email);
  const deactivatedCookie = await embedSession(deactivatedAccount.cookie);
  const deactivatedPage = await embedView(imageArtifactId, deactivatedCookie);
  assert.equal(deactivatedPage.status, 200);
  const deactivatedUrl = signedAssetUrl(await deactivatedPage.text(), imageArtifactId, imageSha);
  assert.equal((await request(deactivatedUrl)).status, 200);
  await database.pool.query(`update "user" set status = 'deactivated' where id = $1`, [deactivatedAccount.id]);
  assert.equal((await request(deactivatedUrl)).status, 404, "the signed URL dies with the reader");
  assert.equal((await embedView(imageArtifactId, deactivatedCookie)).status, 401);
});

test("a Design scene's signed image URL loads without a cookie", async () => {
  const sceneReader = await identity();
  const shareId = await shareWith(sceneArtifactId, sceneReader.email);
  const cookie = await embedSession(sceneReader.cookie);
  const pageReply = await embedView(sceneArtifactId, cookie);
  assert.equal(pageReply.status, 200);
  const page = await pageReply.text();
  assert.ok(page.includes(`data-embed-revision="${sceneRevisionId} 1 ${sceneSha}"`));
  const url = signedAssetUrl(page, sceneArtifactId, imageSha);
  const asset = await request(url);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.equal(asset.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), imageBytes);
  await removeShare(sceneArtifactId, shareId);
  assert.equal((await request(url)).status, 404);
});

test("signing out ends the embed cookie and an unused code, and leaves another user's embed session working", async () => {
  const account = await identity();
  const otherAccount = await identity();
  const own = (await seed(account.id)).artifactId;
  const otherOwn = (await seed(otherAccount.id)).artifactId;
  const cookie = await embedSession(account.cookie);
  const otherCookie = await embedSession(otherAccount.cookie);
  assert.equal((await embedView(own, cookie)).status, 200);
  assert.equal((await embedView(otherOwn, otherCookie)).status, 200);
  const token = await earnToken(account.cookie);
  const pending = await request("/api/viewer/bootstrap", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(pending.status, 200);
  const { code } = (await pending.json()) as { code: string };
  const signedOut = await post("/api/auth/sign-out", {}, account.cookie);
  assert.equal(signedOut.status, 200);
  assert.equal((await embedView(own, cookie)).status, 401);
  assert.equal((await post("/api/viewer/exchange", { code })).status, 401);
  assert.equal((await embedView(otherOwn, otherCookie)).status, 200);
});

test("signing out without a usable cookie keeps its answer and revokes nothing", async () => {
  const account = await identity();
  const own = (await seed(account.id)).artifactId;
  const cookie = await embedSession(account.cookie);
  assert.equal((await embedView(own, cookie)).status, 200);
  const anonymous = await post("/api/auth/sign-out", {});
  assert.equal(anonymous.status, 200);
  assert.deepEqual(await anonymous.json(), { success: true });
  const invalid = await request("/api/auth/sign-out", {
    method: "POST",
    headers: {
      origin: config.publicOrigin,
      "content-type": "application/json",
      cookie: account.cookie.replace(/=[^;]*/g, "=not-a-session.tampered"),
    },
    body: JSON.stringify({}),
  });
  assert.equal(invalid.status, 200);
  assert.deepEqual(await invalid.json(), { success: true });
  assert.equal((await embedView(own, cookie)).status, 200);
});

test("ready embed pages carry the viewer title and current revision, and a pinned page omits the revision", async () => {
  const cookie = await ownerEmbed();
  const pageReply = await embedView(artifactId, cookie);
  assert.equal(pageReply.status, 200);
  const page = await pageReply.text();
  assert.ok(page.includes("<title>Artiflow viewer: ready</title>"));
  assert.ok(page.includes(`data-embed-revision="${pageRevisionId} 1 ${digestOf(Buffer.from(html))}"`));
  const pinnedReply = await embedView(artifactId, cookie, `?embed=1&revision=${pageRevisionId}`);
  assert.equal(pinnedReply.status, 200);
  const pinned = await pinnedReply.text();
  assert.ok(pinned.includes("<title>Artiflow viewer: ready</title>"));
  assert.equal(pinned.includes("data-embed-revision"), false);
  const docReply = await embedView(docId, cookie);
  assert.equal(docReply.status, 200);
  const doc = await docReply.text();
  assert.ok(doc.includes("<title>Artiflow viewer: ready</title>"));
  assert.ok(doc.includes(`data-embed-revision="${docRevisionId} 1 ${docSha}"`));
  const pinnedDocReply = await embedView(docId, cookie, `?embed=1&revision=${docRevisionId}`);
  assert.equal(pinnedDocReply.status, 200);
  assert.equal((await pinnedDocReply.text()).includes("data-embed-revision"), false);
});

test("embed login and denied titles name their state, and non-embed titles stay unchanged", async () => {
  const login = await request(`/artifact/${artifactId}?embed=1`, { headers: { accept: "text/html" } });
  assert.equal(login.status, 401);
  assert.ok((await login.text()).includes("<title>Artiflow viewer: login</title>"));
  const cookie = await ownerEmbed();
  const denied = await embedView(strangerArtifactId, cookie);
  assert.equal(denied.status, 403);
  assert.ok((await denied.text()).includes("<title>Artiflow viewer: denied</title>"));
  const token = await earnToken(owner.cookie, "artifacts:read", resource);
  const plainPage = await request(`/artifact/${artifactId}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(plainPage.status, 200);
  const plainPageHtml = await plainPage.text();
  assert.ok(plainPageHtml.includes("<title>Artifact</title>"));
  assert.equal(plainPageHtml.includes("Artiflow viewer"), false);
  const plainDoc = await request(`/artifact/${docId}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(plainDoc.status, 200);
  const plainDocHtml = await plainDoc.text();
  assert.ok(plainDocHtml.includes("<title>Document</title>"));
  assert.equal(plainDocHtml.includes("Artiflow viewer"), false);
});
