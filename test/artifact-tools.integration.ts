import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { artifactMetadataSchema, type ArtifactMetadata } from "@artiflow/contracts/artifacts";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { ARTIFACT_VIEWER_RESOURCE_URI, createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { markArtifactDeleted } from "../apps/api/src/application/commits.ts";
import { createDocArtifact } from "../apps/api/src/application/documents/doc-create.ts";
import { createDocWriteTransport, wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { drizzleDocGenerationCreate } from "../apps/api/src/adapters/postgres/generation-service.ts";
import { createRooms } from "../apps/api/src/collab/rooms.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ARTIFACT_KEY_PREFIX, ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import {
  MAX_CHUNK_BYTES,
  MAX_COMMENT_BODY,
  MAX_COMMENT_QUOTE,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createMcpApp } from "../apps/api/src/mcp/mount.ts";
import { publicIssuer, publicResource } from "../apps/api/src/oauth.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { countLeftoverTestDatabases, startOAuthHarness, type OAuthHarness } from "./helpers/oauth.ts";
import { docReadHandler, plainDocApply } from "./helpers/doc-handlers.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const S3_VARS = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];
const ENV_READY = Boolean(DATABASE_URL) && S3_VARS.every((name) => process.env[name]);
const config = ENV_READY ? loadConfig(process.env) : undefined;
const RESOURCE = config ? publicResource(config) : "";
const ISSUER = config ? publicIssuer(config) : "";
const ACCEPT_BOTH = "application/json, text/event-stream";
const CHUNK = 4096;
const TOOL_NAMES = [
  "artifact_add_comment",
  "artifact_commit",
  "artifact_edit_announce",
  "artifact_generation_get",
  "artifact_generation_start",
  "artifact_generation_update",
  "artifact_get",
  "artifact_get_scene",
  "artifact_list_comments",
  "artifact_list_notifications",
  "artifact_put_chunk",
  "artifact_reply_comment",
  "artifact_resolve_comment",
  "artifact_resolve_link",
  "artifact_start_upload",
  "artifact_unresolve_comment",
  "artifact_update_metadata",
  "artifact_write",
  "asset_upload",
  "document_apply",
  "document_create",
  "document_decide",
  "document_export",
  "document_history",
  "document_publish",
  "document_read",
  "document_restore",
  "document_suggest",
  "document_suggestions",
  "document_tab_create",
  "document_tab_delete",
  "document_tab_rename",
  "document_tab_reorder",
  "document_tabs",
  "document_version_create",
  "howto",
  "scene_apply",
  "scene_outline",
  "scene_read",
  "scene_system",
];

type ToolResult = {
  isError?: boolean;
  content?: { type?: string; text?: string }[];
  structuredContent?: ToolPayload;
  _meta?: { ui?: { resourceUri?: string }; "ui/resourceUri"?: string };
};
type ToolPayload = Record<string, unknown>;

let harness: OAuthHarness;
let admin: Pool;
let database: Database;
let pool: Pool;
let storage: Storage;
let driver: S3Driver;
let store: ArtifactStore;
let databaseName = "";
let ownerId = "";
let publicOrigin = "";
let writeToken = "";
let readToken = "";
let foreignToken = "";
let foreignWriteToken = "";
const usedKeys: string[] = [];

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const docFixtureValidation = validateDocState({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      { type: "heading", attrs: { nodeId: nodeIdOf(1), level: 1 }, content: [{ type: "text", text: "hello" }] },
      { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [{ type: "text", text: "world" }] },
    ],
  },
});
assert.equal(docFixtureValidation.ok, true, docFixtureValidation.ok ? "" : docFixtureValidation.error.reason);
if (!docFixtureValidation.ok) throw new Error("invalid Doc fixture");
const DOC_FIXTURE: DocState = docFixtureValidation.value;
const DOC_ANCHOR = {
  kind: "doc" as const,
  tabId: "main",
  nodeId: nodeIdOf(1),
  targetKind: "text" as const,
  start: 0,
  end: 5,
  quotedText: "hello",
};
const revisionKeyOf = async (revisionId: unknown): Promise<string> => {
  const row = await pool.query<{ storageKey: string }>(`select "storageKey" from "artifactRevisions" where "id" = $1`, [
    String(revisionId),
  ]);
  const storageKey = row.rows[0]?.storageKey;
  assert.ok(typeof storageKey === "string", "the revision row names its own storage key");
  return storageKey;
};
const recordRevisionKey = async (revisionId: unknown): Promise<void> => {
  usedKeys.push(await revisionKeyOf(revisionId));
};
const revisionObjects = async (): Promise<string[]> => {
  const keys: string[] = [];
  let token: string | undefined;
  for (;;) {
    const page = await driver.list(ARTIFACT_KEY_PREFIX, token, 1000);
    assert.equal(page.ok, true, "the revision listing succeeded");
    if (!page.ok) return keys;
    for (const object of page.value.objects) keys.push(object.key);
    if (page.value.nextCursor === undefined) return keys;
    token = page.value.nextCursor;
  }
};
const payload = (): Uint8Array => randomBytes(3 * CHUNK + 17);
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const payloadOf = (result: ToolResult): ToolPayload => JSON.parse(result.content?.[0]?.text ?? "{}") as ToolPayload;
const viewerUrlOf = (artifactId: unknown): string =>
  `${publicOrigin}/artifact/${encodeURIComponent(String(artifactId))}`;

const rpc = async (token: string, body: unknown) => {
  const response = await harness.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT_BOTH, authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as {
    result?: { tools?: { name?: string; _meta?: Record<string, unknown> }[] };
    error?: { message?: string };
  };
};

const callTool = async (token: string, name: string, args: ToolPayload): Promise<ToolResult> => {
  const body = await rpc(token, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
  assert.equal(typeof body.result, "object", `tools/call failed: ${body.error?.message ?? "no result"}`);
  return body.result as ToolResult;
};

const expectOk = (result: ToolResult): ToolPayload => {
  assert.equal(result.isError ?? false, false, JSON.stringify(payloadOf(result)));
  return payloadOf(result);
};

const expectError = (result: ToolResult, error: string): ToolPayload => {
  assert.equal(result.isError, true, `expected a typed ${error} tool error`);
  const payloadBody = payloadOf(result);
  assert.equal(payloadBody.error, error);
  return payloadBody;
};

const startUpload = (bytes: Uint8Array, extra: ToolPayload = {}): Promise<ToolResult> =>
  callTool(writeToken, "artifact_start_upload", {
    declaredSizeBytes: bytes.length,
    declaredSha256: digestOf(bytes),
    ...extra,
  });

const stageChunks = async (uploadId: string, bytes: Uint8Array, only?: number): Promise<void> => {
  for (let index = 0; index * CHUNK < bytes.length; index += 1) {
    const part = bytes.subarray(index * CHUNK, (index + 1) * CHUNK);
    if (only !== undefined && index !== only) continue;
    const staged = expectOk(
      await callTool(writeToken, "artifact_put_chunk", { uploadId, chunkIndex: index, contentBase64: b64(part) }),
    );
    assert.equal(staged.sha256, digestOf(part));
    usedKeys.push(String(staged.storageKey));
  }
};

const toolTest = (name: string, run: () => Promise<void>) =>
  test(
    name,
    { skip: ENV_READY ? false : "DATABASE_URL or S3 missing; run with --env-file=.env.local", timeout: 60_000 },
    run,
  );

before(async () => {
  if (!config) return;
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  assert.equal(url.pathname, "/artiflow", "owned database name");
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_artifact_test_${randomUUID().replaceAll("-", "")}`;
  assert.equal(/^artiflow_artifact_test_[0-9a-f]{32}$/.test(databaseName), true);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const testUrl = new URL(DATABASE_URL);
  testUrl.pathname = `/${databaseName}`;
  database = createDatabase(testUrl.toString());
  pool = database.pool;
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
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
  driver = new S3Driver(storage);
  store = new ArtifactStore(driver);
  publicOrigin = config.publicOrigin;
  const docStore = postgresDocStore(database);
  const documents = drizzleDocumentStore(database);
  const rooms = createRooms({
    store: documents,
    artifactStore: store,
    docPersistence: wrapDocPersistenceMetadata(docStore),
    log: () => undefined,
  });
  const docWriteTransport = createDocWriteTransport({
    store: docStore,
    documents,
    surface: "mcp",
    applyExternal: (external) => rooms.applyExternalDoc(external),
  });
  const tools = createArtifactTools({
    backend: createMcpBackend(database, store, undefined, {
      docGeneration: {
        createArtifact: drizzleDocGenerationCreate(database, store),
        writeTransport: docWriteTransport,
      },
    }),
    database,
    store,
    docRead: docReadHandler(database, "mcp"),
    docApply: plainDocApply(docWriteTransport),
    publicOrigin,
    readScope: "artifacts:read",
  });
  harness = await startOAuthHarness(config, {
    mount: ({ auth, baseUrl }) =>
      createMcpApp(auth, {
        allowedHosts: [new URL(baseUrl).host, new URL(config.publicOrigin).host],
        allowedOrigins: [config.publicOrigin],
        jwksUrl: `${baseUrl}/api/auth/jwks`,
        resource: RESOURCE,
        issuer: ISSUER,
        challengeScopes: ["artifacts:read", "artifacts:write"],
        mcpServerFactory: tools,
      }),
  });
  const client = await harness.seedPublicClient();
  const cookie = await harness.credentialSessionCookie();
  writeToken = (await harness.authorizeToken(client, cookie, "artifacts:read artifacts:write")).access_token;
  readToken = (await harness.authorizeToken(client, cookie, "artifacts:read")).access_token;
  const foreignCookie = await harness.credentialSessionCookie();
  foreignToken = (await harness.authorizeToken(client, foreignCookie, "artifacts:read")).access_token;
  foreignWriteToken = (await harness.authorizeToken(client, foreignCookie, "artifacts:read artifacts:write"))
    .access_token;
  const claims = JSON.parse(Buffer.from(writeToken.split(".")[1] ?? "", "base64url").toString("utf8")) as {
    sub?: string;
  };
  ownerId = claims.sub ?? "";
  assert.equal(ownerId.length > 0, true, "access token carries a subject claim");
  await pool.query(
    `insert into "user" ("id", "name", "email", "emailVerified") values ($1, 'Artifact Tools Owner', $2, false)`,
    [ownerId, `${ownerId}@example.test`],
  );
});

after(async () => {
  if (!ENV_READY) return;
  let remaining = 0;
  for (const key of usedKeys) {
    await driver.delete(key);
    if ((await driver.head(key)).ok) remaining += 1;
  }
  assert.equal(remaining, 0, "every own S3 key was deleted");
  storage.destroy();
  await harness.close();
  await pool.end();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  await admin.end();
  assert.equal(await countLeftoverTestDatabases(), 0);
});

toolTest("tools/list advertises every artifact and document tool and a read-only token cannot write", async () => {
  const body = await rpc(writeToken, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const listed = body.result?.tools ?? [];
  assert.deepEqual(listed.map((tool) => tool.name).sort(), TOOL_NAMES);
  const startTool = listed.find((tool) => tool.name === "artifact_generation_start");
  assert.ok(startTool);
  assert.equal(startTool._meta?.ui, undefined, "the transport adds no MCP Apps binding to artifact_generation_start");
  assert.equal(startTool._meta?.["ui/resourceUri"], undefined, "no flat UI key is injected either");
  for (const name of ["artifact_write", "artifact_commit"]) {
    const tool = listed.find((candidate) => candidate.name === name);
    assert.ok(tool);
    assert.deepEqual(
      tool._meta?.ui,
      { resourceUri: ARTIFACT_VIEWER_RESOURCE_URI },
      `${name} keeps its MCP Apps viewer binding over HTTP`,
    );
  }
  const bytes = payload();
  const denied = expectError(
    await callTool(readToken, "artifact_start_upload", {
      declaredSizeBytes: bytes.length,
      declaredSha256: digestOf(bytes),
    }),
    "insufficient_scope",
  );
  assert.equal(String(denied.message).includes('error="insufficient_scope"'), true);
  assert.equal(denied.scope, "artifacts:write");
  expectError(
    await callTool(readToken, "artifact_put_chunk", {
      uploadId: "upload-readonly",
      chunkIndex: 0,
      contentBase64: b64(bytes.subarray(0, 8)),
    }),
    "insufficient_scope",
  );
  expectError(await callTool(readToken, "artifact_commit", { uploadId: "upload-readonly" }), "insufficient_scope");
});

toolTest("artifact_generation_start over HTTP preserves identity and url without MCP Apps metadata", async () => {
  const idempotencyKey = `generation-start-${randomUUID()}`;
  const started = await callTool(writeToken, "artifact_generation_start", {
    title: "HTTP generation start",
    kind: "doc",
    idempotencyKey,
  });
  const startPayload = expectOk(started);
  assert.equal(started._meta?.ui, undefined, "no nested ui metadata is added");
  assert.equal(started._meta?.["ui/resourceUri"], undefined, "no flat UI key is added");
  assert.equal(started._meta, undefined, "the start result carries no MCP Apps metadata");
  assert.equal(typeof startPayload.artifactId, "string");
  assert.equal(typeof startPayload.sessionId, "string");
  assert.equal(startPayload.url, viewerUrlOf(startPayload.artifactId), "the start reply carries the viewer url");
  assert.equal(started.structuredContent?.artifactId, startPayload.artifactId);
  assert.equal(started.structuredContent?.sessionId, startPayload.sessionId);
  assert.equal(started.structuredContent?.url, startPayload.url);
  const metadata = expectOk(
    await callTool(readToken, "artifact_get", { artifactId: String(startPayload.artifactId), metadataOnly: true }),
  );
  await recordRevisionKey(metadata.revisionId);
  const repeated = await callTool(writeToken, "artifact_generation_start", {
    title: "HTTP generation start",
    kind: "doc",
    idempotencyKey,
  });
  const repeatedPayload = expectOk(repeated);
  assert.equal(repeated._meta, undefined, "a repeated start still carries no MCP Apps metadata");
  assert.equal(repeatedPayload.artifactId, startPayload.artifactId, "a repeated start returns the same artifact id");
  assert.equal(repeatedPayload.sessionId, startPayload.sessionId, "a repeated start returns the same session id");
  assert.equal(repeatedPayload.url, startPayload.url, "a repeated start returns the same viewer url");
});

toolTest("artifact_start_upload is idempotent per uploadId and refuses a changed declaration", async () => {
  const bytes = payload();
  const uploadId = `upload-${randomUUID()}`;
  const declared = { declaredSizeBytes: bytes.length, declaredSha256: digestOf(bytes) };
  const first = expectOk(await startUpload(bytes, { uploadId, title: "Tool artifact" }));
  assert.equal(first.uploadId, uploadId);
  assert.equal(first.status, "open");
  const again = expectOk(await startUpload(bytes, { uploadId, ...declared }));
  assert.equal(again.uploadId, uploadId);
  expectError(await startUpload(randomBytes(bytes.length), { uploadId }), "conflict");
});

toolTest("artifact_put_chunk digests received bytes, is idempotent and conflicts on different bytes", async () => {
  const bytes = payload();
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(bytes, { uploadId })).uploadId, uploadId);
  await stageChunks(uploadId, bytes, 0);
  const first = bytes.subarray(0, CHUNK);
  const replayed = expectOk(
    await callTool(writeToken, "artifact_put_chunk", { uploadId, chunkIndex: 0, contentBase64: b64(first) }),
  );
  assert.equal(replayed.sha256, digestOf(first));
  const different = randomBytes(CHUNK);
  expectError(
    await callTool(writeToken, "artifact_put_chunk", { uploadId, chunkIndex: 0, contentBase64: b64(different) }),
    "conflict",
  );
  expectError(
    await callTool(writeToken, "artifact_put_chunk", {
      uploadId,
      chunkIndex: 1,
      contentBase64: b64(randomBytes(MAX_CHUNK_BYTES + 1)),
    }),
    "validation",
  );
  expectError(
    await callTool(writeToken, "artifact_put_chunk", { uploadId, chunkIndex: 0, contentBase64: "not base64 !!" }),
    "validation",
  );
});

toolTest("artifact_commit concatenates staged bytes into a byte-exact revision", async () => {
  const bytes = payload();
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(bytes, { uploadId })).uploadId, uploadId);
  await stageChunks(uploadId, bytes);
  const committed = expectOk(await callTool(writeToken, "artifact_commit", { uploadId }));
  assert.equal(committed.sizeBytes, bytes.length);
  assert.equal(committed.observedSizeBytes, bytes.length);
  assert.equal(committed.revisionNumber, 1);
  assert.equal(committed.sha256, digestOf(bytes));
  const structuredUpload = `upload-${randomUUID()}`;
  const structuredBytes = payload();
  assert.equal(expectOk(await startUpload(structuredBytes, { uploadId: structuredUpload })).uploadId, structuredUpload);
  await stageChunks(structuredUpload, structuredBytes);
  const structuredCommit = await callTool(writeToken, "artifact_commit", { uploadId: structuredUpload });
  expectOk(structuredCommit);
  const rawCommit = structuredCommit as unknown as { structuredContent?: ToolPayload };
  assert.deepEqual(rawCommit.structuredContent, {
    artifactId: expectOk(structuredCommit).artifactId,
    revisionId: expectOk(structuredCommit).revisionId,
    revisionNumber: 1,
    sizeBytes: structuredBytes.length,
    observedSizeBytes: structuredBytes.length,
    sha256: digestOf(structuredBytes),
    url: viewerUrlOf(expectOk(structuredCommit).artifactId),
  });
  await recordRevisionKey(expectOk(structuredCommit).revisionId);
  await recordRevisionKey(committed.revisionId);
  const stored = await driver.get(await revisionKeyOf(committed.revisionId), 64 * 1024 * 1024);
  assert.equal(stored.ok, true, "the committed body is readable");
  const storedBytes = Buffer.from(stored.ok ? stored.value.bytes : new Uint8Array());
  assert.equal(storedBytes.equals(Buffer.from(bytes)), true, "stored revision bytes are byte-exact");
  const rows = await pool.query<{ id: string }>(
    `select "currentRevisionId" as id from "artifacts" where "id" = $1 and "ownerId" = $2`,
    [String(committed.artifactId), ownerId],
  );
  assert.deepEqual(
    rows.rows.map((row) => row.id),
    [String(committed.revisionId)],
  );
});

toolTest("artifact_commit refuses a lying declared digest and a stale expected revision", async () => {
  const before = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
  const lying = payload();
  const lyingUpload = `upload-${randomUUID()}`;
  assert.equal(
    expectOk(await startUpload(lying, { uploadId: lyingUpload, declaredSha256: digestOf(randomBytes(8)) })).uploadId,
    lyingUpload,
  );
  await stageChunks(lyingUpload, lying);
  const mismatch = expectError(
    await callTool(writeToken, "artifact_commit", { uploadId: lyingUpload }),
    "digest_mismatch",
  );
  assert.equal(mismatch.observedSha256, digestOf(lying));
  const after = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
  assert.equal(after.rows[0]?.count, before.rows[0]?.count, "a digest mismatch creates no artifact row");
  const bytes = payload();
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(bytes, { uploadId })).uploadId, uploadId);
  await stageChunks(uploadId, bytes);
  const committed = expectOk(await callTool(writeToken, "artifact_commit", { uploadId }));
  await recordRevisionKey(committed.revisionId);
  const stale = payload();
  const staleUpload = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(stale, { uploadId: staleUpload })).uploadId, staleUpload);
  await stageChunks(staleUpload, stale);
  const objectsBefore = await revisionObjects();
  const concurrent = expectError(
    await callTool(writeToken, "artifact_commit", {
      uploadId: staleUpload,
      artifactId: String(committed.artifactId),
      expectedRevisionId: randomUUID(),
    }),
    "concurrent_commit",
  );
  assert.equal(concurrent.currentRevisionId, String(committed.revisionId));
  const orphans = (await revisionObjects()).filter((key) => !objectsBefore.includes(key));
  assert.equal(orphans.length, 1, "a refused commit leaves exactly one unreferenced object");
  usedKeys.push(...orphans);
});

const rowCounts = async (): Promise<Record<string, unknown>> => {
  const result = await pool.query(
    `select (select count(*)::int from "artifacts") as "artifacts", (select count(*)::int from "artifactRevisions") as "revisions", (select count(*)::int from "artifactUploads") as "uploads", (select count(*)::int from "artifactChunks") as "chunks"`,
  );
  return result.rows[0] ?? {};
};

toolTest("artifact_commit rejects an artifact id the dashboard cannot address", async () => {
  const bytes = payload();
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(bytes, { uploadId })).uploadId, uploadId);
  await stageChunks(uploadId, bytes);
  const staged = await rowCounts();
  const objectsBefore = await revisionObjects();
  const refused = expectError(
    await callTool(writeToken, "artifact_commit", { uploadId, artifactId: "i5d-disposable-01" }),
    "invalid_artifact_id",
  );
  assert.equal(String(refused.message).includes("lowercase"), true, "the message states the required shape");
  expectError(
    await callTool(writeToken, "artifact_commit", { uploadId, artifactId: randomUUID().toUpperCase() }),
    "invalid_artifact_id",
  );
  assert.deepEqual(await rowCounts(), staged, "a rejected id writes no artifact, revision, upload or chunk row");
  assert.deepEqual(await revisionObjects(), objectsBefore, "a rejected id writes no revision object");
  const given = randomUUID();
  const committed = expectOk(await callTool(writeToken, "artifact_commit", { uploadId, artifactId: given }));
  await recordRevisionKey(committed.revisionId);
  assert.equal(committed.artifactId, given);
});

const commitBytes = async (bytes: Uint8Array, kind?: "doc" | "canvas" | "deck"): Promise<ToolPayload> => {
  const uploadId = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(bytes, { uploadId })).uploadId, uploadId);
  await stageChunks(uploadId, bytes);
  const committed = expectOk(await callTool(writeToken, "artifact_commit", { uploadId, ...(kind ? { kind } : {}) }));
  await recordRevisionKey(committed.revisionId);
  return committed;
};

type CommentThread = {
  id: string;
  parentId: string | null;
  authorId: string;
  author: { id: string; name: string; image: string | null };
  anchor: unknown;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  replies: CommentThread[];
};
const commentsOf = async (artifactId: unknown): Promise<CommentThread[]> =>
  expectOk(await callTool(readToken, "artifact_list_comments", { artifactId })).comments as CommentThread[];
const COMMENT_ANCHOR = DOC_ANCHOR;
const createDocFixture = async (): Promise<{ artifactId: string; revisionId: string }> => {
  const created = await createDocArtifact({
    database,
    artifactStore: store,
    ownerId,
    title: "Comments test",
    state: DOC_FIXTURE,
  });
  if (!created.ok) throw new Error(`seed refused: ${created.reason}`);
  usedKeys.push(await revisionKeyOf(created.value.revisionId));
  return { artifactId: created.value.artifactId, revisionId: created.value.revisionId };
};

toolTest("artifact_write commits authored text in one call and binds the MCP Apps viewer", async () => {
  const text = `<!doctype html><html><head><meta charset="utf-8"><title>Write tool</title></head><body><h1 id="write-tool">authored inline</h1></body></html>`;
  const bytes = new TextEncoder().encode(text);
  const created = expectOk(await callTool(writeToken, "artifact_write", { text, title: "Write tool page" }));
  assert.equal(created.revisionNumber, 1);
  assert.equal(created.sha256, digestOf(bytes));
  assert.equal(created.sizeBytes, bytes.length);
  assert.equal(created.observedSizeBytes, bytes.length);
  const listed = await rpc(writeToken, { jsonrpc: "2.0", id: 5, method: "tools/list" });
  const writeTool = (listed.result?.tools ?? []).find((tool) => tool.name === "artifact_write") as
    { _meta?: { ui?: { resourceUri?: string } } } | undefined;
  assert.equal(
    writeTool?._meta?.ui?.resourceUri,
    ARTIFACT_VIEWER_RESOURCE_URI,
    "a creation tool binds the viewer like artifact_commit",
  );
  const read = expectOk(await callTool(writeToken, "artifact_get", { artifactId: String(created.artifactId) }));
  assert.equal(
    Buffer.from(String(read.contentBase64), "base64").equals(Buffer.from(bytes)),
    true,
    "write path is byte-exact",
  );
  await recordRevisionKey(created.revisionId);

  const doc = "# Write tool doc\n\nline two";
  const beforeDocAttempt = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
  const docAttempt = await callTool(writeToken, "artifact_write", {
    text: doc,
    kind: "doc",
    title: "Write tool doc",
  });
  assert.equal(docAttempt.isError, true, "artifact_write refuses kind doc by contract");
  assert.match(docAttempt.content?.[0]?.text ?? "", /Invalid arguments for tool artifact_write/);
  const afterDocAttempt = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
  assert.equal(afterDocAttempt.rows[0]?.count, beforeDocAttempt.rows[0]?.count, "a refused Doc write creates nothing");
  expectError(
    await callTool(writeToken, "artifact_write", { text: doc, artifactId: "not-a-uuid" }),
    "invalid_artifact_id",
  );

  const revised = `<!doctype html><html><body><h1>authored inline changed</h1></body></html>`;
  const updated = expectOk(
    await callTool(writeToken, "artifact_write", {
      text: revised,
      artifactId: String(created.artifactId),
      expectedRevisionId: String(created.revisionId),
    }),
  );
  assert.equal(updated.revisionNumber, 2);
  await recordRevisionKey(updated.revisionId);
  const objectsBefore = await revisionObjects();
  expectError(
    await callTool(writeToken, "artifact_write", {
      text: revised,
      artifactId: String(created.artifactId),
      expectedRevisionId: String(created.revisionId),
    }),
    "concurrent_commit",
  );
  const afterConcurrent = await revisionObjects();
  const orphans = afterConcurrent.filter((key) => !objectsBefore.includes(key));
  assert.equal(orphans.length, 1, "a compare-and-set refusal lands after the put, so its bytes wait for cleanup");
  usedKeys.push(...orphans);
  expectError(
    await callTool(writeToken, "artifact_write", {
      text: "<p>x</p>",
      kind: "canvas",
      artifactId: String(created.artifactId),
      expectedRevisionId: String(updated.revisionId),
    }),
    "conflict",
  );
  assert.deepEqual(
    (await revisionObjects()).filter((key) => !afterConcurrent.includes(key)),
    [],
    "a kind conflict is refused before the put and stores nothing",
  );
  expectError(await callTool(writeToken, "artifact_write", { text: "a".repeat(MAX_CHUNK_BYTES + 1) }), "too_large");
  expectError(await callTool(readToken, "artifact_write", { text }), "insufficient_scope");
});

toolTest("MCP comments list, add, reply and resolve roots without creating document revisions", async () => {
  const created = await createDocFixture();
  const artifactId = created.artifactId;
  assert.deepEqual(await commentsOf(artifactId), []);
  const id = expectOk(
    await callTool(writeToken, "artifact_add_comment", {
      artifactId,
      anchor: COMMENT_ANCHOR,
      body: "Root",
    }),
  ).id;
  const roots = await commentsOf(artifactId);
  assert.equal(roots.length, 1);
  assert.deepEqual(roots[0], {
    id,
    parentId: null,
    authorId: ownerId,
    author: { id: ownerId, name: roots[0]!.author.name, image: null },
    anchor: COMMENT_ANCHOR,
    body: "Root",
    resolvedAt: null,
    tabId: "main",
    createdAt: roots[0]!.createdAt,
    replies: [],
  });
  assert.ok(Number.isFinite(Date.parse(roots[0]!.createdAt)));
  const replyId = expectOk(
    await callTool(writeToken, "artifact_reply_comment", { artifactId, commentId: id, body: "Reply" }),
  ).id;
  const replied = await commentsOf(artifactId);
  assert.equal(replied[0]!.replies.length, 1);
  assert.equal(replied[0]!.replies[0]!.id, replyId);
  assert.equal(replied[0]!.replies[0]!.parentId, id);
  assert.equal(replied[0]!.replies[0]!.body, "Reply");
  expectError(
    await callTool(writeToken, "artifact_reply_comment", { artifactId, commentId: replyId, body: "Nested" }),
    "nested_reply",
  );
  for (const name of ["artifact_resolve_comment", "artifact_unresolve_comment"]) {
    const denied = expectError(
      await callTool(writeToken, name, { artifactId, commentId: replyId }),
      "reply_is_not_root",
    );
    assert.equal(denied.status, 400);
  }
  assert.deepEqual(await commentsOf(artifactId), replied);
  expectOk(await callTool(writeToken, "artifact_resolve_comment", { artifactId, commentId: id }));
  assert.ok(Number.isFinite(Date.parse((await commentsOf(artifactId))[0]!.resolvedAt!)));
  expectOk(await callTool(writeToken, "artifact_unresolve_comment", { artifactId, commentId: id }));
  assert.deepEqual(await commentsOf(artifactId), replied);
  const metadata = expectOk(await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true }));
  assert.equal(metadata.revisionId, created.revisionId, "comments create no document revision");
  assert.equal(await revisionCountOf(artifactId), 1, "the Doc keeps its single creation revision");
  const docRead = expectOk(await callTool(readToken, "document_read", { artifactId, mode: "outline" }));
  assert.equal(docRead.blockCount, 2, "the structured Doc still holds its heading and paragraph");
});

toolTest("MCP comment refusals leave threads unchanged: anchors, caps, scopes, ownership and kind", async () => {
  const created = await createDocFixture();
  const artifactId = created.artifactId;
  const args = { artifactId, anchor: COMMENT_ANCHOR, body: "Root" };
  for (const [extra, error] of [
    [{ anchor: { ...COMMENT_ANCHOR, quotedText: "wrong" } }, "anchor_mismatch"],
    [{ anchor: { ...COMMENT_ANCHOR, end: 99 } }, "invalid_anchor"],
    [{ anchor: { ...COMMENT_ANCHOR, nodeId: nodeIdOf(99) } }, "unknown_node"],
    [
      { anchor: { kind: "element", selector: "p", point: { x: 0.5, y: 0.5 }, textHint: "", viewportWidth: 800 } },
      "unsupported_anchor_kind",
    ],
    [{ anchor: { kind: "page-point", x: 0.5, y: 10, viewportWidth: 800 } }, "unsupported_anchor_kind"],
    [{ body: " " }, "validation"],
    [{ body: "x".repeat(MAX_COMMENT_BODY + 1) }, "too_large"],
  ] as const) {
    expectError(await callTool(writeToken, "artifact_add_comment", { ...args, ...extra }), error);
    assert.deepEqual(await commentsOf(artifactId), []);
  }
  for (const anchor of [
    { ...COMMENT_ANCHOR, start: 4, end: 2 },
    { ...COMMENT_ANCHOR, start: 1.5 },
    { ...COMMENT_ANCHOR, quotedText: "" },
    { ...COMMENT_ANCHOR, quotedText: "x".repeat(MAX_COMMENT_QUOTE + 1) },
    { kind: "text-range" },
  ] as const) {
    const rejected = await callTool(writeToken, "artifact_add_comment", { artifactId, anchor, body: "Root" });
    assert.equal(rejected.isError, true, "a malformed anchor never reaches the handler");
    assert.deepEqual(await commentsOf(artifactId), []);
  }
  expectError(await callTool(foreignToken, "artifact_list_comments", { artifactId }), "not_found");
  for (const badId of ["not-a-uuid", randomUUID().toUpperCase()]) {
    expectError(
      await callTool(writeToken, "artifact_add_comment", { ...args, artifactId: badId }),
      "invalid_artifact_id",
    );
  }
  const id = expectOk(await callTool(writeToken, "artifact_add_comment", args)).id;
  const before = await commentsOf(artifactId);
  for (const name of [
    "artifact_add_comment",
    "artifact_reply_comment",
    "artifact_resolve_comment",
    "artifact_unresolve_comment",
  ]) {
    expectError(await callTool(readToken, name, { ...args, commentId: id }), "insufficient_scope");
  }
  for (const body of [" ", "x".repeat(MAX_COMMENT_BODY + 1)]) {
    expectError(
      await callTool(writeToken, "artifact_reply_comment", { artifactId, commentId: id, body }),
      body.trim() ? "too_large" : "validation",
    );
  }
  const other = await createDocFixture();
  for (const name of ["artifact_reply_comment", "artifact_resolve_comment", "artifact_unresolve_comment"]) {
    expectError(
      await callTool(writeToken, name, { artifactId: other.artifactId, commentId: id, body: "Reply" }),
      "comment_not_found",
    );
    expectError(await callTool(writeToken, name, { artifactId, commentId: "bad", body: "Reply" }), "validation");
  }
  const html = await commitBytes(new TextEncoder().encode("<p>html</p>"));
  expectError(
    await callTool(writeToken, "artifact_add_comment", { ...args, artifactId: html.artifactId }),
    "unsupported_anchor_kind",
  );
  const htmlThreads = expectOk(await callTool(readToken, "artifact_list_comments", { artifactId: html.artifactId }))
    .comments as CommentThread[];
  assert.deepEqual(htmlThreads, [], "the refused anchor wrote nothing");
  const htmlComment = expectOk(
    await callTool(writeToken, "artifact_add_comment", {
      artifactId: html.artifactId,
      anchor: { kind: "page-point", x: 0.4, y: 120, viewportWidth: 1000 },
      body: "Positioned note",
    }),
  ).id;
  const positioned = expectOk(await callTool(readToken, "artifact_list_comments", { artifactId: html.artifactId }))
    .comments as CommentThread[];
  assert.deepEqual(positioned[0]!.anchor, { kind: "page-point", x: 0.4, y: 120, viewportWidth: 1000 });
  expectOk(
    await callTool(writeToken, "artifact_resolve_comment", { artifactId: html.artifactId, commentId: htmlComment }),
  );
  assert.deepEqual(await commentsOf(artifactId), before);
  assert.equal(
    expectOk(await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true })).revisionId,
    created.revisionId,
  );
  assert.equal(await revisionCountOf(artifactId), 1);
});

toolTest("a structured Doc persists kind and document_read reads it while commit refuses kind doc", async () => {
  const DOC = ["# Notes", "", "intro", "| a | b |", "| 1 | 2 |", "tail"].join("\n");
  const bytes = new TextEncoder().encode(DOC);
  const uploadId = `upload-${randomUUID()}`;
  expectOk(await startUpload(bytes, { uploadId }));
  await stageChunks(uploadId, bytes);
  const refusedCommit = await callTool(writeToken, "artifact_commit", { uploadId, kind: "doc" });
  assert.equal(refusedCommit.isError, true, "artifact_commit refuses kind doc by contract");
  assert.match(refusedCommit.content?.[0]?.text ?? "", /Invalid arguments for tool artifact_commit/);
  const created = expectOk(await callTool(writeToken, "document_create", { title: "Notes", markdown: DOC }));
  assert.equal(typeof created.artifactId, "string");
  assert.equal(created.tabId, "main");
  await recordRevisionKey(created.revisionId);
  const metadata = expectOk(
    await callTool(readToken, "artifact_get", { artifactId: created.artifactId, metadataOnly: true }),
  );
  assert.equal(metadata.kind, "doc", "artifact_get reports the stored kind");
  const full = expectOk(
    await callTool(readToken, "document_read", { artifactId: created.artifactId, mode: "markdown" }),
  );
  assert.match(String(full.markdown), /# Notes/);
  assert.match(String(full.markdown), /\| a \| b \|/);
  const outline = expectOk(
    await callTool(readToken, "document_read", { artifactId: created.artifactId, mode: "outline" }),
  );
  assert.equal(outline.blockCount, 2, "the imported Doc has its heading and body paragraph blocks");
  const htmlBytes = new TextEncoder().encode("<p>not a document</p>");
  const htmlUpload = `upload-${randomUUID()}`;
  expectOk(await startUpload(htmlBytes, { uploadId: htmlUpload }));
  await stageChunks(htmlUpload, htmlBytes);
  const html = expectOk(await callTool(writeToken, "artifact_commit", { uploadId: htmlUpload }));
  await recordRevisionKey(html.revisionId);
  expectError(
    await callTool(readToken, "document_read", { artifactId: html.artifactId, mode: "outline" }),
    "wrong_kind",
  );
  assert.equal(
    expectOk(await callTool(readToken, "artifact_get", { artifactId: html.artifactId, metadataOnly: true })).kind,
    "html",
    "an html artifact keeps its kind on the read payload too",
  );
  expectError(
    await callTool(writeToken, "document_create", { title: "Broken", markdown: DOC, format: "text" }),
    "validation",
  );
});

toolTest("document_apply applies guarded patches atomically, replays and refuses stale sequences", async () => {
  const DOC = ["# Notes", "", "intro", "tail"].join("\n");
  const created = expectOk(await callTool(writeToken, "document_create", { title: "Notes", markdown: DOC }));
  await recordRevisionKey(created.revisionId);
  const artifactId = String(created.artifactId);
  const key = `apply-${randomUUID()}`;
  const ops = [{ op: "insert_markdown", parent: "doc", index: 2, markdown: "appended\n" }];
  const applied = expectOk(
    await callTool(writeToken, "document_apply", { artifactId, baseSeq: 0, idempotencyKey: key, ops }),
  );
  assert.equal(applied.replayed, false);
  assert.equal(applied.appliedOps, 1);
  assert.equal((applied.tabs as { tabId: string; seq: number }[]).find((tab) => tab.tabId === "main")?.seq, 1);
  const reread = expectOk(await callTool(readToken, "document_read", { artifactId, mode: "markdown" }));
  assert.match(String(reread.markdown), /appended/);
  const replay = expectOk(
    await callTool(writeToken, "document_apply", { artifactId, baseSeq: 0, idempotencyKey: key, ops }),
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.appliedOps, 1);
  const mismatch = expectError(
    await callTool(writeToken, "document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: key,
      ops: [{ op: "insert_markdown", parent: "doc", index: 2, markdown: "different\n" }],
    }),
    "invalid_operation",
  );
  assert.equal(mismatch.message, "request_payload_mismatch");
  const stale = expectError(
    await callTool(writeToken, "document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: `stale-${randomUUID()}`,
      ops,
    }),
    "concurrent_edit",
  );
  assert.equal(stale.currentSeq, 1);
  expectError(
    await callTool(writeToken, "document_apply", {
      artifactId,
      baseSeq: 1,
      idempotencyKey: `missing-${randomUUID()}`,
      ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(99) }, markdown: "x\n" }],
    }),
    "invalid_operation",
  );
  const outline = expectOk(await callTool(readToken, "document_read", { artifactId, mode: "outline" }));
  assert.equal(outline.seq, 1, "refused batches never move the draft sequence");
});

toolTest("artifact_get returns the current revision and pins an earlier revision byte-exactly", async () => {
  const first = payload();
  const second = payload();
  const created = await commitBytes(first);
  const updateUpload = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(second, { uploadId: updateUpload })).uploadId, updateUpload);
  await stageChunks(updateUpload, second);
  const updated = expectOk(
    await callTool(writeToken, "artifact_commit", {
      uploadId: updateUpload,
      artifactId: String(created.artifactId),
      expectedRevisionId: String(created.revisionId),
    }),
  );
  await recordRevisionKey(updated.revisionId);
  assert.equal(updated.revisionNumber, 2);
  const current = expectOk(await callTool(readToken, "artifact_get", { artifactId: String(created.artifactId) }));
  assert.equal(current.revisionId, String(updated.revisionId));
  assert.equal(current.sha256, digestOf(second));
  assert.equal(current.sizeBytes, second.length);
  assert.equal(
    Buffer.from(String(current.contentBase64), "base64").equals(Buffer.from(second)),
    true,
    "current revision bytes are byte-exact",
  );
  const pinned = expectOk(
    await callTool(readToken, "artifact_get", {
      artifactId: String(created.artifactId),
      revisionId: String(created.revisionId),
    }),
  );
  assert.equal(pinned.revisionId, String(created.revisionId));
  assert.equal(
    Buffer.from(String(pinned.contentBase64), "base64").equals(Buffer.from(first)),
    true,
    "pinned revision bytes are byte-exact",
  );
  expectError(await callTool(readToken, "artifact_get", { artifactId: randomUUID() }), "not_found");
  expectError(
    await callTool(readToken, "artifact_get", { artifactId: String(created.artifactId), revisionId: randomUUID() }),
    "not_found",
  );
});

toolTest("artifact_get hides a foreign artifact and reports a deleted one as gone", async () => {
  const committed = await commitBytes(payload());
  const artifactId = String(committed.artifactId);
  expectError(await callTool(foreignToken, "artifact_get", { artifactId }), "not_found");
  const other = await commitBytes(payload());
  expectError(
    await callTool(readToken, "artifact_get", { artifactId, revisionId: String(other.revisionId) }),
    "not_found",
  );
  assert.equal((await markArtifactDeleted(database.db, artifactId, ownerId)).ok, true);
  expectError(await callTool(readToken, "artifact_get", { artifactId }), "gone");
});

toolTest("artifact_get metadataOnly returns exactly the row projection and reads no storage", async () => {
  const bytes = payload();
  const committed = await commitBytes(bytes);
  const artifactId = String(committed.artifactId);
  const result = await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true });
  const metadata = expectOk(result) as ArtifactMetadata;
  assert.deepEqual(artifactMetadataSchema.parse(metadata), metadata, "the reply is exactly the metadata schema");
  assert.deepEqual(Object.keys(metadata).sort(), [
    "artifactId",
    "kind",
    "revisionId",
    "revisionNumber",
    "sha256",
    "sizeBytes",
    "title",
  ]);
  assert.deepEqual(metadata, {
    artifactId,
    revisionId: String(committed.revisionId),
    revisionNumber: 1,
    kind: "html",
    sha256: digestOf(bytes),
    sizeBytes: bytes.length,
    title: null,
  });
  assert.deepEqual(result.structuredContent, metadata, "structuredContent carries the same projection");
  assert.equal(JSON.stringify(result).includes("contentBase64"), false, "the metadata reply carries no bytes");
  await driver.delete(await revisionKeyOf(committed.revisionId));
  expectError(await callTool(readToken, "artifact_get", { artifactId }), "not_found");
  assert.deepEqual(expectOk(await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true })), metadata);
});

toolTest("artifact_update_metadata renames in place and no revision is created", async () => {
  const bytes = payload();
  const committed = await commitBytes(bytes);
  const artifactId = String(committed.artifactId);
  const renamed = expectOk(
    await callTool(writeToken, "artifact_update_metadata", { artifactId, title: "Renamed doc" }),
  );
  assert.deepEqual(renamed, {
    artifactId,
    title: "Renamed doc",
    currentRevisionId: String(committed.revisionId),
    revisionCount: 1,
    provenance: { external: ["title"] },
  });
  const metadata = expectOk(await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true }));
  assert.equal(metadata.title, "Renamed doc");
  assert.equal(metadata.revisionNumber, 1);
  expectOk(await callTool(writeToken, "artifact_update_metadata", { artifactId, title: "Renamed doc" }));
  expectError(await callTool(writeToken, "artifact_update_metadata", { artifactId, title: "   " }), "invalid_title");
  expectError(
    await callTool(readToken, "artifact_update_metadata", { artifactId, title: "Nope" }),
    "insufficient_scope",
  );
  const stale = expectError(
    await callTool(writeToken, "artifact_update_metadata", {
      artifactId,
      title: "Never",
      expectedRevisionId: "stale-" + "0".repeat(24),
    }),
    "concurrent_commit",
  );
  assert.equal(stale.currentRevisionId, String(committed.revisionId));
  const final = expectOk(await callTool(readToken, "artifact_get", { artifactId, metadataOnly: true }));
  assert.equal(final.title, "Renamed doc", "a losing CAS never renames");
  assert.deepEqual(await revisionObjects(), await revisionObjects(), "no storage activity");
});

toolTest("artifact_get keeps the legacy envelope byte-exact when metadataOnly is absent or false", async () => {
  const bytes = payload();
  const committed = await commitBytes(bytes);
  const artifactId = String(committed.artifactId);
  const legacyText = JSON.stringify({
    artifactId,
    revisionId: String(committed.revisionId),
    kind: "html",
    sha256: digestOf(bytes),
    sizeBytes: bytes.length,
    contentBase64: b64(bytes),
  });
  for (const args of [{ artifactId }, { artifactId, metadataOnly: false }]) {
    const result = await callTool(readToken, "artifact_get", args);
    expectOk(result);
    assert.equal(result.content?.[0]?.text, legacyText, `${JSON.stringify(args)} keeps the legacy envelope`);
    assert.equal(result.structuredContent, undefined, "the legacy reply carries no structured content");
  }
});

toolTest("artifact_get metadataOnly pins revisionId and reports the pinned row's own numbers", async () => {
  const first = payload();
  const second = payload();
  const created = await commitBytes(first);
  const updateUpload = `upload-${randomUUID()}`;
  assert.equal(expectOk(await startUpload(second, { uploadId: updateUpload })).uploadId, updateUpload);
  await stageChunks(updateUpload, second);
  const updated = expectOk(
    await callTool(writeToken, "artifact_commit", {
      uploadId: updateUpload,
      artifactId: String(created.artifactId),
      expectedRevisionId: String(created.revisionId),
    }),
  );
  await recordRevisionKey(updated.revisionId);
  const pinned = expectOk(
    await callTool(readToken, "artifact_get", {
      artifactId: String(created.artifactId),
      revisionId: String(created.revisionId),
      metadataOnly: true,
    }),
  );
  assert.deepEqual(pinned, {
    artifactId: String(created.artifactId),
    revisionId: String(created.revisionId),
    revisionNumber: 1,
    kind: "html",
    sha256: digestOf(first),
    sizeBytes: first.length,
    title: null,
  });
  const current = expectOk(
    await callTool(readToken, "artifact_get", { artifactId: String(created.artifactId), metadataOnly: true }),
  );
  assert.deepEqual(current, {
    artifactId: String(created.artifactId),
    revisionId: String(updated.revisionId),
    revisionNumber: 2,
    kind: "html",
    sha256: digestOf(second),
    sizeBytes: second.length,
    title: null,
  });
  expectError(
    await callTool(readToken, "artifact_get", {
      artifactId: String(created.artifactId),
      revisionId: randomUUID(),
      metadataOnly: true,
    }),
    "not_found",
  );
});

toolTest("artifact_get keeps the ownership and deletion refusals for every metadataOnly value", async () => {
  const committed = await commitBytes(payload());
  const artifactId = String(committed.artifactId);
  const other = await commitBytes(payload());
  for (const metadataOnly of [undefined, false, true]) {
    const args = { artifactId, ...(metadataOnly === undefined ? {} : { metadataOnly }) };
    expectError(await callTool(foreignToken, "artifact_get", args), "not_found");
  }
  expectError(
    await callTool(readToken, "artifact_get", {
      artifactId,
      revisionId: String(other.revisionId),
      metadataOnly: true,
    }),
    "not_found",
  );
  assert.equal((await markArtifactDeleted(database.db, artifactId, ownerId)).ok, true);
  for (const args of [{ artifactId }, { artifactId, metadataOnly: false }, { artifactId, metadataOnly: true }]) {
    expectError(await callTool(readToken, "artifact_get", args), "gone");
  }
});

toolTest("artifact_get refuses a non-boolean metadataOnly instead of ignoring it", async () => {
  const committed = await commitBytes(payload());
  const body = await rpc(writeToken, {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "artifact_get", arguments: { artifactId: String(committed.artifactId), metadataOnly: "true" } },
  });
  const result = body.result as ToolResult | undefined;
  assert.equal(result?.isError, true, "a string metadataOnly is refused, never coerced to a legacy read");
  const refused = result?.content?.[0]?.text ?? "";
  assert.match(refused, /Invalid arguments for tool artifact_get/);
  assert.match(refused, /metadataOnly/);
  assert.equal(JSON.stringify(result).includes("contentBase64"), false);
});

toolTest("the official SDK client creates, commits and reads back over the MCP transport", async () => {
  const bytes = payload();
  const transport = new StreamableHTTPClientTransport(new URL(`${harness.baseUrl}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${writeToken}` } },
  });
  const client = new Client({ name: "artiflow-sdk-roundtrip", version: "0.0.0" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), TOOL_NAMES);
    const call = async (name: string, args: ToolPayload): Promise<ToolResult> =>
      (await client.callTool({ name, arguments: args })) as unknown as ToolResult;
    const uploadId = `upload-${randomUUID()}`;
    const started = expectOk(
      await call("artifact_start_upload", {
        uploadId,
        declaredSizeBytes: bytes.length,
        declaredSha256: digestOf(bytes),
      }),
    );
    assert.equal(started.uploadId, uploadId);
    for (let index = 0; index * CHUNK < bytes.length; index += 1) {
      const part = bytes.subarray(index * CHUNK, (index + 1) * CHUNK);
      usedKeys.push(
        String(
          expectOk(await call("artifact_put_chunk", { uploadId, chunkIndex: index, contentBase64: b64(part) }))
            .storageKey,
        ),
      );
    }
    const committed = expectOk(await call("artifact_commit", { uploadId }));
    await recordRevisionKey(committed.revisionId);
    const read = expectOk(
      await call("artifact_get", {
        artifactId: String(committed.artifactId),
        revisionId: String(committed.revisionId),
      }),
    );
    assert.equal(read.sha256, digestOf(bytes));
    assert.equal(
      Buffer.from(String(read.contentBase64), "base64").equals(Buffer.from(bytes)),
      true,
      "SDK roundtrip is byte-exact",
    );
  } finally {
    await client.close();
  }
});

const revisionCountOf = async (artifactId: string): Promise<number> => {
  const rows = await pool.query<{ count: string }>(
    `select count(*)::text as count from "artifactRevisions" where "artifactId" = $1`,
    [artifactId],
  );
  return Number(rows.rows[0]?.count ?? "-1");
};

const GUI_1077_SCENE = {
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "f1",
      page: "page-1",
      name: "Home",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      mode: "fixed",
      html: "<!doctype html><html><body><h1>Home</h1></body></html>",
    },
  ],
};

toolTest("a scene_apply batch publishes at once and the served revision holds its change", async () => {
  const created = expectOk(
    await callTool(writeToken, "artifact_write", {
      kind: "canvas",
      title: "GUI-1077 canvas",
      text: JSON.stringify(GUI_1077_SCENE),
    }),
  );
  await recordRevisionKey(created.revisionId);
  const artifactId = String(created.artifactId);
  const opened = expectOk(await callTool(readToken, "artifact_get", { artifactId }));
  assert.equal(opened.revisionId, String(created.revisionId), "the canvas opens on the revision it was written as");
  const batch = {
    artifactId,
    baseSeq: 0,
    idempotencyKey: `gui-1077-${randomUUID()}`,
    ops: [{ op: "update_frame", id: "f1", props: { name: "Renamed by the batch" } }],
  };
  const applied = expectOk(await callTool(writeToken, "scene_apply", batch));
  await recordRevisionKey(applied.revisionId);
  assert.deepEqual(
    [applied.applied, applied.replayed, applied.published, applied.publish],
    [1, false, true, "published"],
    "one operation applied and published in the same answer",
  );
  assert.equal(applied.publishFailure, null);
  assert.notEqual(applied.revisionId, created.revisionId, "the batch froze a revision of its own");
  assert.equal(applied.publishedSeq, applied.seq, "the published pointer is the sequence the batch stored");
  const served = expectOk(await callTool(readToken, "artifact_get", { artifactId }));
  assert.equal(served.revisionId, applied.revisionId, "what the person opens is the revision the batch froze");
  const servedScene = JSON.parse(Buffer.from(String(served.contentBase64), "base64").toString("utf8")) as {
    frames?: { id?: string; name?: string }[];
  };
  assert.equal(
    servedScene.frames?.find((frame) => frame.id === "f1")?.name,
    "Renamed by the batch",
    "and its scene holds the batch's change",
  );
  const revisionsAfterBatch = await revisionCountOf(artifactId);
  assert.equal(revisionsAfterBatch, 2, "one revision for the creation and one for the batch");
  const replay = expectOk(await callTool(writeToken, "scene_apply", batch));
  assert.deepEqual(
    [replay.replayed, replay.revisionId, replay.publish],
    [true, applied.revisionId, "published"],
    "the replay answers the revision that batch already published",
  );
  assert.equal(await revisionCountOf(artifactId), revisionsAfterBatch, "and freezes no second revision");
  assert.equal(
    expectOk(await callTool(readToken, "artifact_get", { artifactId })).revisionId,
    applied.revisionId,
    "the served revision is still the one the batch published",
  );
});

const MCP_SCENE_ART_HTML = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const mcpDesignScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "home",
        name: "Home",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        page: "page-1",
        nodes: [{ id: "live", type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#ffffff" }],
      },
      {
        id: "art",
        name: "Artboard",
        x: 400,
        y: 0,
        w: 390,
        h: 640,
        page: "page-1",
        html: MCP_SCENE_ART_HTML,
        mode: "fixed",
      },
    ],
  }) as unknown as Scene;
const mcpDeckScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "slide-1",
        name: "Slide 1",
        x: 0,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        nodes: [{ id: "slide-node", type: "text", x: 40, y: 40, w: 320, h: 60, text: "Hello" }],
      },
    ],
  }) as unknown as Scene;
const MCP_BOARD_ANCHOR = { kind: "board-point", boardId: "home", nodeId: "live", x: 0.25, y: 0.5 };
const MCP_ARTBOARD_ANCHOR = {
  kind: "artboard-point",
  boardId: "art",
  htmlDigest: sceneArtboardDigest(MCP_SCENE_ART_HTML),
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};
const MCP_INTERIOR_ANCHOR = {
  kind: "interior-point",
  frameId: "art",
  nodeId: "0/1/0",
  tag: "button",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};
const MCP_SLIDE_ANCHOR = {
  kind: "slide-point",
  slideId: "slide-1",
  nodeId: "slide-node",
  x: 0.25,
  y: 0.5,
};

const MCP_DECK_SLIDE_HTML = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const mcpDeckHtmlScene = (slideHtml = MCP_DECK_SLIDE_HTML): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "slide-html",
        name: "HTML slide",
        x: 0,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        html: slideHtml,
        mode: "fixed",
      },
      {
        id: "slide-plain",
        name: "Plain slide",
        x: 1280,
        y: 0,
        w: 1280,
        h: 720,
        page: "page-1",
        nodes: [{ id: "plain-node", type: "text", x: 40, y: 40, w: 320, h: 60, text: "Hello" }],
      },
    ],
  }) as unknown as Scene;
const MCP_DECK_ARTBOARD_ANCHOR = {
  kind: "artboard-point",
  boardId: "slide-html",
  htmlDigest: sceneArtboardDigest(MCP_DECK_SLIDE_HTML),
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};
const MCP_DECK_BOARD_ANCHOR = { kind: "board-point", boardId: "slide-plain", nodeId: "plain-node", x: 0.25, y: 0.5 };
const MCP_DECK_INTERIOR_ANCHOR = {
  kind: "interior-point",
  frameId: "slide-html",
  nodeId: "0/1/0",
  tag: "button",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};
const draftStateOf = async (artifactId: string): Promise<{ tabs: number; drafts: number }> => {
  const rows = await pool.query<{ tabs: number; drafts: number }>(
    `select (select count(*)::int from "documentTabs" where "artifactId" = $1) as tabs, (select count(*)::int from "documentDrafts" where "artifactId" = $1) as drafts`,
    [artifactId],
  );
  return rows.rows[0]!;
};

toolTest("MCP comments on a never-opened design and presentation save every anchor kind", async () => {
  const design = await commitBytes(new TextEncoder().encode(canonicalScene(mcpDesignScene())), "canvas");
  const deck = await commitBytes(new TextEncoder().encode(canonicalScene(mcpDeckScene())), "deck");
  const designId = String(design.artifactId);
  const deckId = String(deck.artifactId);
  assert.deepEqual(await draftStateOf(designId), { tabs: 0, drafts: 0 });
  assert.deepEqual(await draftStateOf(deckId), { tabs: 0, drafts: 0 });
  for (const anchor of [MCP_BOARD_ANCHOR, MCP_ARTBOARD_ANCHOR, MCP_INTERIOR_ANCHOR]) {
    const added = expectOk(
      await callTool(writeToken, "artifact_add_comment", { artifactId: designId, anchor, body: "Design note" }),
    );
    assert.equal(typeof added.id, "string");
  }
  assert.deepEqual(await draftStateOf(deckId), { tabs: 0, drafts: 0 });
  const slideAdded = expectOk(
    await callTool(writeToken, "artifact_add_comment", {
      artifactId: deckId,
      anchor: MCP_SLIDE_ANCHOR,
      body: "Slide note",
    }),
  );
  assert.equal(typeof slideAdded.id, "string");
  assert.equal((await commentsOf(designId)).length, 3);
  assert.equal((await commentsOf(deckId)).length, 1);
});

toolTest("MCP comments on a deck HTML slide accept artboard-point with replies, resolve and refusals", async () => {
  const deck = await commitBytes(new TextEncoder().encode(canonicalScene(mcpDeckHtmlScene())), "deck");
  const artifactId = String(deck.artifactId);
  const added = expectOk(
    await callTool(writeToken, "artifact_add_comment", {
      artifactId,
      anchor: MCP_DECK_ARTBOARD_ANCHOR,
      body: "HTML slide note",
    }),
  ).id;
  const roots = await commentsOf(artifactId);
  assert.equal(roots.length, 1);
  assert.deepEqual(roots[0]!.anchor, MCP_DECK_ARTBOARD_ANCHOR);
  const replyId = expectOk(
    await callTool(writeToken, "artifact_reply_comment", { artifactId, commentId: added, body: "Slide reply" }),
  ).id;
  const replied = await commentsOf(artifactId);
  assert.deepEqual(
    replied[0]!.replies.map((row) => row.id),
    [replyId],
  );
  expectOk(await callTool(writeToken, "artifact_resolve_comment", { artifactId, commentId: added }));
  assert.ok(Number.isFinite(Date.parse((await commentsOf(artifactId))[0]!.resolvedAt!)));
  expectOk(await callTool(writeToken, "artifact_unresolve_comment", { artifactId, commentId: added }));
  assert.equal((await commentsOf(artifactId))[0]!.resolvedAt, null);
  for (const [anchor, error] of [
    [{ ...MCP_DECK_ARTBOARD_ANCHOR, boardId: "gone" }, "unknown_frame"],
    [{ ...MCP_DECK_ARTBOARD_ANCHOR, boardId: "slide-plain" }, "unknown_source"],
    [{ ...MCP_DECK_ARTBOARD_ANCHOR, htmlDigest: "a".repeat(64) }, "revision_mismatch"],
    [MCP_DECK_BOARD_ANCHOR, "unsupported_anchor_kind"],
    [MCP_DECK_INTERIOR_ANCHOR, "unsupported_anchor_kind"],
  ] as const) {
    expectError(await callTool(writeToken, "artifact_add_comment", { artifactId, anchor, body: "Refused" }), error);
  }
  assert.equal((await commentsOf(artifactId)).length, 1, "refusals add no thread");
});

toolTest("an MCP caller without access to a never-opened design is refused and creates no draft", async () => {
  const design = await commitBytes(new TextEncoder().encode(canonicalScene(mcpDesignScene())), "canvas");
  const artifactId = String(design.artifactId);
  assert.deepEqual(await draftStateOf(artifactId), { tabs: 0, drafts: 0 });
  expectError(
    await callTool(foreignWriteToken, "artifact_add_comment", {
      artifactId,
      anchor: MCP_BOARD_ANCHOR,
      body: "No access",
    }),
    "not_found",
  );
  assert.deepEqual(await draftStateOf(artifactId), { tabs: 0, drafts: 0 });
  expectError(
    await callTool(readToken, "artifact_add_comment", {
      artifactId,
      anchor: MCP_BOARD_ANCHOR,
      body: "Read only",
    }),
    "insufficient_scope",
  );
  assert.deepEqual(await draftStateOf(artifactId), { tabs: 0, drafts: 0 });
});

toolTest("eight concurrent MCP comments on a never-opened design all succeed and a plain call answers", async () => {
  const design = await commitBytes(new TextEncoder().encode(canonicalScene(mcpDesignScene())), "canvas");
  const artifactId = String(design.artifactId);
  assert.deepEqual(await draftStateOf(artifactId), { tabs: 0, drafts: 0 });
  const results = await Promise.all(
    Array.from({ length: 8 }, (_value, index) =>
      callTool(writeToken, "artifact_add_comment", {
        artifactId,
        anchor: MCP_BOARD_ANCHOR,
        body: `Concurrent ${index}`,
      }),
    ),
  );
  results.forEach((result, index) => {
    assert.equal(result.isError ?? false, false, JSON.stringify(payloadOf(result)));
    assert.equal(typeof payloadOf(result).id, "string", `comment ${index} returned an id`);
  });
  expectOk(await callTool(readToken, "artifact_get", { artifactId }));
  assert.equal((await commentsOf(artifactId)).length, 8);
});

toolTest("an MCP Doc comment validates the current draft and refuses an anchor whose node is gone", async () => {
  const created = await createDocFixture();
  const artifactId = created.artifactId;
  assert.deepEqual(await commentsOf(artifactId), []);
  const outline = expectOk(await callTool(readToken, "document_read", { artifactId, mode: "outline" }));
  const blocks = outline.blocks as { nodeId?: string }[];
  assert.equal(
    blocks.some((block) => block.nodeId === nodeIdOf(2)),
    true,
    "the Doc fixture exposes its paragraph node",
  );
  const applied = expectOk(
    await callTool(writeToken, "document_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: `drop-node-${randomUUID()}`,
      ops: [{ op: "delete_node", node: { nodeId: nodeIdOf(2) } }],
    }),
  );
  assert.equal(applied.replayed, false);
  expectError(
    await callTool(writeToken, "artifact_add_comment", {
      artifactId,
      anchor: { kind: "doc", tabId: "main", nodeId: nodeIdOf(2), targetKind: "block", quotedText: "world" },
      body: "Stale anchor",
    }),
    "unknown_node",
  );
  assert.deepEqual(await commentsOf(artifactId), [], "a stale draft anchor never stores a comment");
  const added = expectOk(
    await callTool(writeToken, "artifact_add_comment", { artifactId, anchor: COMMENT_ANCHOR, body: "Fresh anchor" }),
  );
  assert.equal(typeof added.id, "string");
  const listed = await commentsOf(artifactId);
  assert.equal(listed.length, 1);
  const row = await pool.query<{ revisionId: string }>(`select "revisionId" from "artifactComments" where "id" = $1`, [
    String(added.id),
  ]);
  assert.equal(row.rows[0]?.revisionId, created.revisionId, "the comment names the published revision it matched");
});
