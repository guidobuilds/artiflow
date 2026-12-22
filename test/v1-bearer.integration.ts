import assert from "node:assert/strict";
import net from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { canonicalDocBytes, validateDocState, type DocState } from "@artiflow/domain/doc";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { wrapDocPersistenceMetadata } from "../apps/api/src/application/documents/doc-tool-transport.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createRooms } from "../apps/api/src/collab/rooms.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ARTIFACT_KEY_PREFIX, ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { createApiApp } from "../apps/api/src/app.ts";
import { loadConfig, type AppConfig, type S3StorageConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { publicApiResource, publicIssuer } from "../apps/api/src/oauth.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { v1ArtifactBytesResponseSchema, createArtifactResponseSchema } from "@artiflow/contracts/artifacts";
import { documentResponseSchema } from "@artiflow/contracts/document";
import { createPkce } from "./helpers/oauth.ts";
import { trustedSession } from "./helpers/trusted-accounts.ts";

const s3StorageOf = (config: AppConfig): S3StorageConfig => {
  assert.equal(config.storage.driver, "s3", "the integration suite runs on the s3 driver");
  return config.storage as S3StorageConfig;
};
const config = loadConfig(process.env);
const apiResource = publicApiResource(config);
const issuer = publicIssuer(config);
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const headingText = `Bearer v1 ${randomUUID()}`;
const docStateInput = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      { type: "heading", attrs: { nodeId: nodeIdOf(1), level: 1 }, content: [{ type: "text", text: headingText }] },
      { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [{ type: "text", text: "Body line." }] },
    ],
  },
};
const DOC_STATE: DocState = (() => {
  const validated = validateDocState(docStateInput);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid Doc fixture");
  return validated.value;
})();
const docBytes = Buffer.from(canonicalDocBytes(DOC_STATE));
const digest = createHash("sha256").update(docBytes).digest("hex");

type Session = { cookie: string; id: string };
let admin: Pool, database: Database, storage: Storage, driver: S3Driver, store: ArtifactStore;
let server: ReturnType<typeof serve>;
let owner: Session,
  ownerWide: string,
  ownerRead: string,
  ownerId = "",
  documentId = "",
  documentRevisionId = "",
  databaseName = "";
let baseUrl = "";
const usedKeys: string[] = [];
let baselineKeys = new Set<string>();
const revisionKeyOf = async (revisionId: string): Promise<string> => {
  const row = await database.pool.query<{ storageKey: string }>(
    `select "storageKey" from "artifactRevisions" where "id" = $1`,
    [revisionId],
  );
  const storageKey = row.rows[0]?.storageKey;
  assert.ok(typeof storageKey === "string", "the revision row names its own storage key");
  return storageKey;
};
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
  fetch(`${baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
const postWithOrigin = (path: string, body: unknown, cookie?: string) =>
  request(path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: config.publicOrigin, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const bearer = (token: string): RequestInit => ({ headers: { authorization: `Bearer ${token}` } });

async function earnToken(cookie: string, scope: string, withResource: string): Promise<string> {
  const redirectUri = "http://127.0.0.1:5173/oauth/callback";
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "API v1 integration",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [withResource],
    }),
  });
  if (registration.status !== 201)
    throw new Error(`registration failed: HTTP ${registration.status} — ${await registration.text()}`);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    resource: withResource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { "sec-fetch-mode": "cors", cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200)
    throw new Error(`authorize failed: HTTP ${authorized.status} — ${await authorized.text()}`);
  const { url } = (await authorized.json()) as { url: string };
  assert.ok(url.startsWith("/consent?"));
  const consent = await postWithOrigin(
    "/api/auth/oauth2/consent",
    { accept: true, oauth_query: url.slice("/consent?".length) },
    cookie,
  );
  if (consent.status !== 200) throw new Error(`consent failed: HTTP ${consent.status} — ${await consent.text()}`);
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
      resource: withResource,
    }).toString(),
  });
  if (exchanged.status !== 200)
    throw new Error(`exchange failed: HTTP ${exchanged.status} — ${await exchanged.text()}`);
  return ((await exchanged.json()) as { access_token: string }).access_token;
}

async function seedSession(): Promise<Session> {
  const account = await trustedSession(
    { database, baseUrl, origin: config.publicOrigin },
    { name: "API v1 integration", email: `v1-${randomUUID()}@example.test` },
  );
  return { cookie: account.cookie, id: account.userId };
}

async function seedDocOwnership(ownerIdText: string): Promise<{ artifactId: string; revisionId: string }> {
  const result = await createDocArtifact({
    database,
    artifactStore: store,
    ownerId: ownerIdText,
    title: "Bearer v1",
    state: DOC_STATE,
  });
  if (!result.ok) throw new Error(`seed refused: ${result.reason}`);
  assert.equal(result.value.sha256, digest, "the seeded Doc revision carries the canonical state digest");
  assert.equal(result.value.sizeBytes, docBytes.length, "the seeded Doc revision carries the canonical state size");
  usedKeys.push(await revisionKeyOf(result.value.revisionId));
  return { artifactId: result.value.artifactId, revisionId: result.value.revisionId };
}

before(async () => {
  const url = new URL(config.databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
  admin = new Pool({ connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_v1_test_${randomUUID().replaceAll("-", "")}`;
  assert.match(databaseName, /^artiflow_v1_test_[0-9a-f]{32}$/);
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
  const docStore = postgresDocStore(database);
  const documents = drizzleDocumentStore(database);
  const rooms = createRooms({
    store: documents,
    artifactStore: store,
    docPersistence: wrapDocPersistenceMetadata(docStore),
    log: () => undefined,
  });
  const app = createApiApp({
    config: { ...config, internalOrigin, apiPort: port },
    database,
    store,
    docRooms: rooms,
  });
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${port}`;
  owner = await seedSession();
  ownerId = owner.id;
  const seededDoc = await seedDocOwnership(ownerId);
  documentId = seededDoc.artifactId;
  documentRevisionId = seededDoc.revisionId;
  ownerWide = await earnToken(owner.cookie, "artifacts:read artifacts:write comments:write shares:manage", apiResource);
  ownerRead = await earnToken(owner.cookie, "artifacts:read", apiResource);
});

after(async () => {
  await server?.close();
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
    await database?.close();
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
    await admin?.end();
  }
});

test("reads list, detail and document for the resource-bound token", async () => {
  const empty = await request("/api/v1/artifacts", bearer(ownerRead));
  if (empty.status !== 200) throw new Error(`v1 list failed: HTTP ${empty.status} — ${await empty.text()}`);
  const list = (await empty.json()) as { artifacts: { id: string }[] };
  assert.ok(list.artifacts.some((row) => row.id === documentId));
  const detail = await request(`/api/v1/artifacts/${documentId}`, bearer(ownerRead));
  assert.equal(detail.status, 200);
  const document = await request(`/api/v1/artifacts/${documentId}/document`, bearer(ownerRead));
  assert.equal(document.status, 200);
  const body = documentResponseSchema.parse(await document.json());
  assert.equal(body.artifactId, documentId);
  assert.equal(body.kind, "doc");
  assert.equal(body.formatVersion, 2);
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.revisionId, documentRevisionId);
  assert.equal(body.revisionNumber, 1);
  assert.equal(body.seq, 0);
  assert.deepEqual(body.doc, DOC_STATE.doc);
});

test("document apply under artifacts:write advances the draft sequence and persists the Doc", async () => {
  const read = await request(`/api/v1/artifacts/${documentId}/document`, bearer(ownerWide));
  const before = documentResponseSchema.parse(await read.json());
  assert.equal(before.seq, 0);
  const save = await request(`/api/v1/artifacts/${documentId}/document/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({
      baseSeq: 0,
      idempotencyKey: `v1-doc-apply-${randomUUID()}`,
      ops: [{ op: "insert_markdown", parent: "doc", index: 2, markdown: "Extra line.\n" }],
    }),
  });
  if (save.status !== 200) throw new Error(`document apply failed: HTTP ${save.status} — ${await save.text()}`);
  const saved = (await save.json()) as {
    artifactId: string;
    tabId: string;
    formatVersion: number;
    schemaVersion: number;
    baseSeq: number;
    replayed: boolean;
    appliedOps: number;
    tabs: { tabId: string; seq: number; digest: string }[];
    documentDigest: string;
    losses: unknown[];
  };
  assert.equal(saved.artifactId, documentId);
  assert.equal(saved.tabId, "main");
  assert.equal(saved.formatVersion, 2);
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.baseSeq, 0);
  assert.equal(saved.replayed, false);
  assert.equal(saved.appliedOps, 1);
  assert.equal(saved.tabs.find((tab) => tab.tabId === "main")?.seq, 1);
  assert.match(saved.documentDigest, /^[0-9a-f]{64}$/);
  assert.equal(Array.isArray(saved.losses), true);
  const after = documentResponseSchema.parse(
    await (await request(`/api/v1/artifacts/${documentId}/document`, bearer(ownerWide))).json(),
  );
  assert.equal(after.revisionId, before.revisionId);
  assert.equal(after.revisionNumber, before.revisionNumber);
  assert.equal(after.seq, 1);
  assert.equal(JSON.stringify(after.doc).includes("Extra line."), true);
  const provenance = await database.pool.query<{
    authorId: string;
    authorKind: string;
    surface: string;
    ops: { opFormat?: string; ops?: unknown[] };
  }>(
    `select "authorId", "authorKind", "surface", "ops" from "documentOperations"
     where "artifactId" = $1 and "tabId" = 'main' order by "seq" desc limit 1`,
    [documentId],
  );
  assert.equal(provenance.rows[0]?.authorId, ownerId);
  assert.equal(provenance.rows[0]?.authorKind, "agent");
  assert.equal(provenance.rows[0]?.surface, "api");
  assert.equal(provenance.rows[0]?.ops.opFormat, "doc");
});

test("a read-only token is refused the write with an insufficient-scope challenge", async () => {
  const response = await request(`/api/v1/artifacts/${documentId}/document/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerRead}` },
    body: JSON.stringify({
      baseSeq: 1,
      idempotencyKey: `v1-doc-denied-${randomUUID()}`,
      ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "should not land\n" }],
    }),
  });
  assert.equal(response.status, 403);
  const challenge = response.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /scope="artifacts:write"/);
  assert.match(
    challenge,
    /resource_metadata="http:\/\/127\.0\.0\.1:5173\/\.well-known\/oauth-protected-resource\/api\/v1"/,
  );
  const current = await request(`/api/v1/artifacts/${documentId}/document`, bearer(ownerRead));
  const currentBody = documentResponseSchema.parse(await current.json());
  assert.equal(JSON.stringify(currentBody.doc).includes("should not land"), false);
  assert.equal(currentBody.seq, 1);
});

test("the MCP-audience token is invalid on the API resource and vice versa", async () => {
  const mcpToken = await earnToken(
    owner.cookie,
    "artifacts:read artifacts:write offline_access",
    publicIssuerResource(),
  );
  const response = await request("/api/v1/artifacts", { headers: { authorization: `Bearer ${mcpToken}` } });
  assert.equal(response.status, 401);
  const mcp = await request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${ownerRead}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      origin: config.publicOrigin,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(mcp.status, 401);
  assert.ok((mcp.headers.get("www-authenticate") ?? "").startsWith("Bearer"));
  assert.equal((await mcp.text()).includes('"tools"'), false, "no tool list for a foreign audience");
});
function publicIssuerResource(): string {
  return `${config.publicOrigin}/mcp`;
}

test("comments write under comments:write, resolve and delete included", async () => {
  const current = await request(`/api/v1/artifacts/${documentId}/document`, bearer(ownerWide));
  const { revisionId: currentRevision } = (await current.json()) as { revisionId: string };
  const created = await request(`/api/v1/artifacts/${documentId}/comments`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({
      anchor: {
        kind: "doc",
        tabId: "main",
        nodeId: nodeIdOf(2),
        targetKind: "text",
        start: 0,
        end: 10,
        quotedText: "Body line.",
      },
      body: "Looks good",
      expectedRevisionId: currentRevision,
    }),
  });
  if (created.status !== 201)
    throw new Error(`comment create failed: HTTP ${created.status} — ${await created.text()}`);
  const { id } = (await created.json()) as { id: string };
  assert.ok(id.length > 0);
  const resolved = await request(`/api/v1/artifacts/${documentId}/comments/${id}/resolve`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  if (resolved.status !== 200) throw new Error(`resolve failed: HTTP ${resolved.status} — ${await resolved.text()}`);
  const removed = await request(`/api/v1/artifacts/${documentId}/comments/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  if (removed.status !== 200)
    throw new Error(`comment delete failed: HTTP ${removed.status} — ${await removed.text()}`);
});

test("share management under shares:manage creates and lists a public link", async () => {
  const created = await request(`/api/v1/artifacts/${documentId}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  if (created.status !== 201) throw new Error(`link create failed: HTTP ${created.status} — ${await created.text()}`);
  const revealed = (await created.json()) as { id: string; token: string };
  const links = await request(`/api/v1/artifacts/${documentId}/links`, bearer(ownerWide));
  assert.equal(links.status, 200);
  const rows = (await links.json()) as { links: { id: string }[] };
  assert.ok(rows.links.some((row) => row.id === revealed.id));
  assert.equal(JSON.stringify(rows).includes('"token"'), false, "listed links never carry the raw token");
});

test("PATCH shares needs shares:manage and changes the role through the bearer API", async () => {
  const recipient = await seedSession();
  const email =
    (await database.pool.query<{ email: string }>(`select "email" from "user" where "id" = $1`, [recipient.id])).rows[0]
      ?.email ?? "";
  const created = await request(`/api/v1/artifacts/${documentId}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ email, role: "commenter" }),
  });
  if (created.status !== 201) throw new Error(`share create failed: HTTP ${created.status} — ${await created.text()}`);
  const grant = (await created.json()) as { id: string; role: string };
  assert.equal(grant.role, "commenter");
  const refused = await request(`/api/v1/artifacts/${documentId}/shares/${grant.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerRead}` },
    body: JSON.stringify({ role: "editor" }),
  });
  assert.equal(refused.status, 403);
  assert.match(refused.headers.get("www-authenticate") ?? "", /scope="shares:manage"/);
  const changed = await request(`/api/v1/artifacts/${documentId}/shares/${grant.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ role: "editor" }),
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { id: grant.id, role: "editor" });
  const bad = await request(`/api/v1/artifacts/${documentId}/shares/${grant.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ role: "owner" }),
  });
  assert.deepEqual([bad.status, await bad.json()], [400, { error: "invalid_role" }]);
});

test("creation by HTTP under artifacts:write returns MCP-shaped results and reaches the surface", async () => {
  const text = `<!doctype html><h1>Created by SDK ${randomUUID()}</h1>`;
  const created = await request("/api/v1/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ text }),
  });
  if (created.status !== 201) throw new Error(`create failed: HTTP ${created.status} — ${await created.text()}`);
  const value = (await created.json()) as {
    artifactId: string;
    revisionId: string;
    revisionNumber: number;
    sizeBytes: number;
    observedSizeBytes: number;
    sha256: string;
  };
  assert.equal(value.revisionNumber, 1);
  const detail = await request(`/api/v1/artifacts/${value.artifactId}`, bearer(ownerWide));
  assert.equal(detail.status, 200);
  const viewer = await request(`/artifact/${value.artifactId}`, {
    headers: { cookie: owner.cookie },
    redirect: "manual",
  });
  assert.equal(viewer.status, 302);
  assert.equal(viewer.headers.get("location"), `/view/${value.artifactId}`);
});

test("a canvas is created and replaced over the v1 byte routes", async () => {
  const empty = JSON.stringify({ formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [] });
  const created = await request("/api/v1/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ text: empty, kind: "canvas", title: "Canvas over v1" }),
  });
  if (created.status !== 201) throw new Error(`canvas create failed: HTTP ${created.status} — ${await created.text()}`);
  const value = createArtifactResponseSchema.parse(await created.json());
  const detail = await request(`/api/v1/artifacts/${value.artifactId}`, bearer(ownerWide));
  assert.equal(detail.status, 200);
  assert.equal(((await detail.json()) as { kind: string }).kind, "canvas");

  const next = JSON.stringify({ formatVersion: 2, pages: [{ id: "page-1", name: "Page 1 renamed" }], frames: [] });
  const updated = await request(`/api/v1/artifacts/${value.artifactId}`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ text: next, kind: "canvas", expectedRevisionId: value.revisionId }),
  });
  if (updated.status !== 200) throw new Error(`canvas update failed: HTTP ${updated.status} — ${await updated.text()}`);
  const updatedValue = createArtifactResponseSchema.parse(await updated.json());
  assert.equal(updatedValue.revisionNumber, 2);
});

test("an over-cap creation is refused before any storage write", async () => {
  const text = "x".repeat(17 * 1024 * 1024);
  const response = await request("/api/v1/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ text }),
  });
  assert.equal(response.status, 413);
  const body = (await response.json()) as { error: string; maxBytes: number };
  assert.equal(body.error, "too_large");
});

test("artifact delete under artifacts:write is the soft-delete the cookie surface serves", async () => {
  const { artifactId: id } = await seedDocOwnership(ownerId);
  const removed = await request(`/api/v1/artifacts/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  assert.equal(removed.status, 200);
  const gone = await request(`/api/v1/artifacts/${id}`, bearer(ownerWide));
  assert.equal(gone.status, 404);
});

const bytesPath = (id: string, revisionId?: string): string =>
  `/api/v1/artifacts/${id}/bytes${revisionId === undefined ? "" : `?revisionId=${encodeURIComponent(revisionId)}`}`;

const createHtml = async (text: string): Promise<{ artifactId: string; revisionId: string; sha256: string }> => {
  const created = await request("/api/v1/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ text }),
  });
  if (created.status !== 201) throw new Error(`create failed: HTTP ${created.status} — ${await created.text()}`);
  return (await created.json()) as { artifactId: string; revisionId: string; sha256: string };
};

test("the bytes read returns the current revision, digest-verified and schema-parsed", async () => {
  const text = `<!doctype html><h1>Bytes ${randomUUID()}</h1>`;
  const created = await createHtml(text);
  const response = await request(bytesPath(created.artifactId), bearer(ownerRead));
  if (response.status !== 200) throw new Error(`bytes read failed: HTTP ${response.status} — ${await response.text()}`);
  const bytes = v1ArtifactBytesResponseSchema.parse(await response.json());
  assert.deepEqual(Object.keys(bytes).sort(), [
    "artifactId",
    "contentBase64",
    "kind",
    "revisionId",
    "revisionNumber",
    "sha256",
    "sizeBytes",
  ]);
  assert.deepEqual(
    [bytes.artifactId, bytes.revisionId, bytes.revisionNumber, bytes.kind],
    [created.artifactId, created.revisionId, 1, "html"],
  );
  assert.deepEqual([bytes.sha256, bytes.sizeBytes], [created.sha256, Buffer.byteLength(text)]);
  assert.equal(Buffer.from(bytes.contentBase64, "base64").toString("utf8"), text);
});

test("the pinned revisionId selector reads exactly that revision and never falls back to latest", async () => {
  const docPinned = await request(bytesPath(documentId, documentRevisionId), bearer(ownerRead));
  if (docPinned.status !== 200)
    throw new Error(`Doc pinned read failed: HTTP ${docPinned.status} — ${await docPinned.text()}`);
  const docPinnedBytes = v1ArtifactBytesResponseSchema.parse(await docPinned.json());
  assert.deepEqual(
    [docPinnedBytes.artifactId, docPinnedBytes.revisionId, docPinnedBytes.revisionNumber, docPinnedBytes.kind],
    [documentId, documentRevisionId, 1, "doc"],
  );
  assert.deepEqual([docPinnedBytes.sha256, docPinnedBytes.sizeBytes], [digest, docBytes.length]);
  assert.equal(Buffer.from(docPinnedBytes.contentBase64, "base64").toString("utf8"), docBytes.toString("utf8"));

  const firstText = `<!doctype html><h1>Pinned first ${randomUUID()}</h1>`;
  const first = await createHtml(firstText);
  const firstSha = createHash("sha256").update(firstText).digest("hex");
  const secondText = `<!doctype html><h1>Pinned second ${randomUUID()}</h1>`;
  const saved = await putUpdate(first.artifactId, {
    text: secondText,
    kind: "html",
    expectedRevisionId: first.revisionId,
  });
  if (saved.status !== 200) throw new Error(`save failed: HTTP ${saved.status} — ${await saved.text()}`);
  const second = createArtifactResponseSchema.parse(await saved.json());
  assert.notEqual(second.revisionId, first.revisionId);

  const pinned = await request(bytesPath(first.artifactId, first.revisionId), bearer(ownerRead));
  if (pinned.status !== 200) throw new Error(`pinned read failed: HTTP ${pinned.status} — ${await pinned.text()}`);
  const pinnedBytes = v1ArtifactBytesResponseSchema.parse(await pinned.json());
  assert.deepEqual(
    [pinnedBytes.revisionId, pinnedBytes.revisionNumber, pinnedBytes.sha256, pinnedBytes.kind],
    [first.revisionId, 1, firstSha, "html"],
  );
  assert.equal(Buffer.from(pinnedBytes.contentBase64, "base64").toString("utf8"), firstText);

  const latest = await request(bytesPath(first.artifactId), bearer(ownerRead));
  assert.equal(((await latest.json()) as { revisionId: string }).revisionId, second.revisionId);

  const unknown = await request(bytesPath(first.artifactId, randomUUID()), bearer(ownerRead));
  assert.deepEqual([unknown.status, await unknown.text()], [404, `{"error":"not_found"}`]);
  const other = await createHtml(`<!doctype html><p>Other ${randomUUID()}</p>`);
  const foreignRevision = await request(bytesPath(first.artifactId, other.revisionId), bearer(ownerRead));
  assert.deepEqual([foreignRevision.status, await foreignRevision.text()], [404, `{"error":"not_found"}`]);
  const malformed = await request(bytesPath(first.artifactId, "not-a-revision-id"), bearer(ownerRead));
  assert.deepEqual([malformed.status, await malformed.text()], [404, `{"error":"not_found"}`]);
});

test("tampered stored bytes are a typed refusal that carries no content", async () => {
  const text = `<!doctype html><h1>Tamper ${randomUUID()}</h1>`;
  const created = await createHtml(text);
  const storageKey = await revisionKeyOf(created.revisionId);
  const tampered = Buffer.from(`${text} `, "utf8");
  assert.equal(
    (await driver.put(storageKey, tampered, "text/html; charset=utf-8")).ok,
    true,
    "the tampered bytes landed",
  );
  assert.notEqual(createHash("sha256").update(tampered).digest("hex"), created.sha256);
  const response = await request(bytesPath(created.artifactId), bearer(ownerRead));
  assert.equal(response.status, 500);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(body, { error: "artifact_unavailable", reason: "digest_mismatch" });
  assert.deepEqual(["contentBase64" in body, "sha256" in body], [false, false], "no bytes and no digest claim");
});

test("the bytes read is one 404 for strangers and missing artifacts, and a current grant reads it", async () => {
  const stranger = await seedSession();
  const strangerToken = await earnToken(stranger.cookie, "artifacts:read", apiResource);
  const refused = `{"error":"not_found"}`;
  const foreign = await request(bytesPath(documentId), bearer(strangerToken));
  assert.deepEqual([foreign.status, await foreign.text()], [404, refused], "no grant, no bytes");
  const missing = await request(bytesPath(randomUUID()), bearer(strangerToken));
  assert.deepEqual([missing.status, await missing.text()], [404, refused], "missing reads exactly like foreign");

  const email =
    (await database.pool.query<{ email: string }>(`select "email" from "user" where "id" = $1`, [stranger.id])).rows[0]
      ?.email ?? "";
  assert.ok(email.length > 0);
  const grant = await request(`/api/v1/artifacts/${documentId}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: JSON.stringify({ email }),
  });
  assert.equal(grant.status, 201, "the grant is stored");
  const granted = await request(bytesPath(documentId), bearer(strangerToken));
  if (granted.status !== 200) throw new Error(`granted read failed: HTTP ${granted.status}`);
  assert.equal(v1ArtifactBytesResponseSchema.parse(await granted.json()).artifactId, documentId);
});

test("a soft-deleted artifact has no readable bytes", async () => {
  const { artifactId: id } = await seedDocOwnership(ownerId);
  assert.equal((await request(bytesPath(id), bearer(ownerRead))).status, 200);
  const removed = await request(`/api/v1/artifacts/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  assert.equal(removed.status, 200);
  const gone = await request(bytesPath(id), bearer(ownerRead));
  assert.deepEqual([gone.status, await gone.text()], [404, `{"error":"not_found"}`], "deleted is the same refusal");
});

test("the bytes read is scope-gated by the table before the handler runs", async () => {
  const commentsOnly = await earnToken(owner.cookie, "comments:write", apiResource);
  const refused = await request(bytesPath(documentId), bearer(commentsOnly));
  assert.equal(refused.status, 403);
  assert.match(refused.headers.get("www-authenticate") ?? "", /scope="artifacts:read"/);
});

const putUpdate = (id: string, body: unknown, token = ownerWide) =>
  request(`/api/v1/artifacts/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const currentRevisionOf = async (id: string): Promise<{ count: string; currentRevisionId: string | null }> =>
  (
    await database.pool.query<{ count: string; currentRevisionId: string | null }>(
      `select count(*)::text as count,
              (select "currentRevisionId" from "artifacts" where "id" = $1) as "currentRevisionId"
         from "artifactRevisions" where "artifactId" = $1`,
      [id],
    )
  ).rows[0] as { count: string; currentRevisionId: string | null };

test("an HTML update appends a revision through the same commit flow as creation", async () => {
  const created = await createHtml(`<!doctype html><h1>Before ${randomUUID()}</h1>`);
  const text = `<!doctype html><h1>After ${randomUUID()}</h1>`;
  const updated = await putUpdate(created.artifactId, {
    text,
    kind: "html",
    expectedRevisionId: created.revisionId,
    title: "Renamed by update",
  });
  if (updated.status !== 200) throw new Error(`update failed: HTTP ${updated.status} — ${await updated.text()}`);
  const value = createArtifactResponseSchema.parse(await updated.json());
  assert.deepEqual(
    [value.artifactId, value.revisionNumber, value.sizeBytes, value.observedSizeBytes],
    [created.artifactId, 2, Buffer.byteLength(text), Buffer.byteLength(text)],
  );
  assert.equal(value.sha256, createHash("sha256").update(text).digest("hex"));
  assert.notEqual(value.revisionId, created.revisionId);
  const read = await request(bytesPath(created.artifactId), bearer(ownerRead));
  const bytes = v1ArtifactBytesResponseSchema.parse(await read.json());
  assert.deepEqual([bytes.revisionId, bytes.sha256], [value.revisionId, value.sha256]);
  assert.equal(Buffer.from(bytes.contentBase64, "base64").toString("utf8"), text);
  assert.equal((await currentRevisionOf(created.artifactId)).count, "2");
  const detail = (await (await request(`/api/v1/artifacts/${created.artifactId}`, bearer(ownerRead))).json()) as {
    kind: string;
    title: string | null;
  };
  assert.deepEqual([detail.kind, detail.title], ["html", "Renamed by update"], "the optional title renames");
});

test("a stale expectedRevisionId is a conflict that commits nothing", async () => {
  const created = await createHtml(`<!doctype html><h1>CAS ${randomUUID()}</h1>`);
  const keysBefore = await revisionKeys();
  const response = await putUpdate(created.artifactId, {
    text: "<!doctype html><p>loser</p>",
    kind: "html",
    expectedRevisionId: randomUUID(),
  });
  assert.deepEqual(
    [response.status, await response.json()],
    [409, { error: "concurrent_commit", currentRevisionId: created.revisionId }],
    "the typed refusal carries the pointer a retry must use",
  );
  assert.deepEqual(
    [...(await revisionKeys())].filter((key) => !keysBefore.has(key)),
    [],
    "no bytes written",
  );
  assert.deepEqual(await currentRevisionOf(created.artifactId), { count: "1", currentRevisionId: created.revisionId });
  const bytes = v1ArtifactBytesResponseSchema.parse(
    await (await request(bytesPath(created.artifactId), bearer(ownerRead))).json(),
  );
  assert.deepEqual([bytes.revisionId, bytes.revisionNumber], [created.revisionId, 1]);
});

test("an update of a Doc artifact is wrong_kind, never a converted document", async () => {
  const { artifactId: id } = await seedDocOwnership(ownerId);
  const read = documentResponseSchema.parse(
    await (await request(`/api/v1/artifacts/${id}/document`, bearer(ownerWide))).json(),
  );
  assert.ok(read.revisionId, "the seeded Doc names its revision");
  const response = await putUpdate(id, {
    text: "<!doctype html><p>Not a document</p>",
    kind: "html",
    expectedRevisionId: read.revisionId,
  });
  assert.deepEqual([response.status, await response.json()], [409, { error: "wrong_kind" }]);
  const after = documentResponseSchema.parse(
    await (await request(`/api/v1/artifacts/${id}/document`, bearer(ownerWide))).json(),
  );
  assert.deepEqual([after.revisionId, after.doc], [read.revisionId, read.doc], "the document is untouched");
});

test("an update without expectedRevisionId is refused instead of overwriting", async () => {
  const created = await createHtml(`<!doctype html><h1>Guard ${randomUUID()}</h1>`);
  const missing = await putUpdate(created.artifactId, { text: "<!doctype html><p>blind</p>", kind: "html" });
  assert.deepEqual([missing.status, await missing.json()], [400, { error: "expected_revision_id_required" }]);
  const converted = await putUpdate(created.artifactId, {
    text: "<!doctype html><p>x</p>",
    kind: "doc",
    expectedRevisionId: created.revisionId,
  });
  assert.deepEqual([converted.status, await converted.json()], [400, { error: "invalid_request" }]);
  assert.deepEqual(await currentRevisionOf(created.artifactId), { count: "1", currentRevisionId: created.revisionId });
});

test("a foreign artifact is not_found for the update and a read-only token never reaches it", async () => {
  const stranger = await seedSession();
  const strangerWrite = await earnToken(stranger.cookie, "artifacts:write", apiResource);
  const foreign = await putUpdate(
    documentId,
    { text: "<!doctype html><p>not mine</p>", kind: "html", expectedRevisionId: randomUUID() },
    strangerWrite,
  );
  assert.deepEqual([foreign.status, await foreign.json()], [404, { error: "not_found" }], "no existence leak");
  const readOnly = await putUpdate(
    documentId,
    { text: "<!doctype html><p>x</p>", kind: "html", expectedRevisionId: randomUUID() },
    ownerRead,
  );
  assert.equal(readOnly.status, 403);
  assert.match(readOnly.headers.get("www-authenticate") ?? "", /scope="artifacts:write"/);
});

test("an update of a soft-deleted artifact is gone", async () => {
  const created = await createHtml(`<!doctype html><h1>Deleted ${randomUUID()}</h1>`);
  const removed = await request(`/api/v1/artifacts/${created.artifactId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerWide}` },
    body: "{}",
  });
  assert.equal(removed.status, 200);
  const response = await putUpdate(created.artifactId, {
    text: "<!doctype html><p>after delete</p>",
    kind: "html",
    expectedRevisionId: created.revisionId,
  });
  assert.deepEqual([response.status, await response.json()], [404, { error: "gone" }]);
});

test("an MCP-only client registration stays unlinked from the API resource (opt-in honored)", async () => {
  const response = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "MCP only integration",
      redirect_uris: ["http://127.0.0.1:5173/oauth/callback"],
      application_type: "native",
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(response.status, 201);
  const { client_id: clientId } = (await response.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1:5173/oauth/callback",
    scope: "artifacts:read",
    resource: apiResource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { "sec-fetch-mode": "cors", cookie: owner.cookie },
    redirect: "manual",
  });
  const location = authorized.headers.get("location") ?? (await authorized.text());
  assert.equal(
    authorized.status === 200 && location.includes("consent"),
    false,
    "consent must not start for an unlinked resource",
  );
  assert.match(`${authorized.status} ${location}`, /invalid_target|access_denied/);
});

test("issuer stays the auth server; the api resource identifier is not the issuer", () => {
  assert.equal(issuer, `${config.publicOrigin}/api/auth`);
  assert.equal(apiResource, `${config.publicOrigin}/api/v1`);
});
