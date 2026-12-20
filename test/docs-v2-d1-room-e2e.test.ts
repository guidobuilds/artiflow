import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import OriginWebSocket from "ws";

import { validateDocV2State, docV2Digest, type DocV2ParagraphNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap } from "@artiflow/domain/doc-v2-operations";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import {
  attachCollabServer,
  COLLAB_CLOSE_FORBIDDEN,
  createSessionAuthorizer,
  type CollabServer,
} from "../apps/api/src/collab/socket.ts";
import { wrapDocV2PersistenceMetadata } from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { publicApiResource, publicResource } from "../apps/api/src/oauth.ts";
import {
  createDocV2SyncClient,
  type DocV2SyncClient,
  type DocV2SyncOutboxStorage,
} from "../apps/dashboard/src/doc-v2-sync-client.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { signInTrustedAccount, seedTrustedAccount } from "./helpers/trusted-accounts.ts";
import { createPkce } from "./helpers/oauth.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, text: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text }],
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const validated = validateDocV2State(input);
  assert.equal(validated.ok, true, validated.ok ? "" : `${validated.error.reason} at ${validated.error.pointer}`);
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { admin: Pool; url: string; name: string; database: Database }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost", "::1"].includes(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the e2e test needs a disposable loopback database",
  );
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    const database = createDatabase(url.toString());
    try {
      await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
      await body({ admin, url: url.toString(), name, database });
    } finally {
      await database.close().catch(() => undefined);
    }
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const seedArtifact = async (
  pool: Pool,
  input: { ownerId: string; editorId: string; state: DocV2State },
): Promise<string> => {
  const artifactId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    artifactId,
    input.ownerId,
    "Synthetic D1 room doc",
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, 'main', 'main', 0)`,
    [artifactId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(input.state), JSON.stringify(buildAnchorMap([]))],
  );
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
    [artifactId, input.editorId, input.ownerId],
  );
  return artifactId;
};

const earnToken = async (input: {
  baseUrl: string;
  origin: string;
  cookie: string;
  scope: string;
  resource: string;
}): Promise<string> => {
  const redirectUri = "http://127.0.0.1:5173/oauth/callback";
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${input.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "D1 room e2e",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [input.resource],
    }),
  });
  if (registration.status !== 201)
    throw new Error(`registration failed: HTTP ${registration.status} ${await registration.text()}`);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: input.scope,
    resource: input.resource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { cookie: input.cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200) throw new Error(`authorize failed: HTTP ${authorized.status}`);
  const { url } = (await authorized.json()) as { url: string };
  assert.ok(url.startsWith("/consent?"));
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: input.origin, cookie: input.cookie },
    body: JSON.stringify({ accept: true, oauth_query: url.slice("/consent?".length) }),
  });
  if (consent.status !== 200) throw new Error(`consent failed: HTTP ${consent.status}`);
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
      resource: input.resource,
    }).toString(),
  });
  if (exchanged.status !== 200) throw new Error(`exchange failed: HTTP ${exchanged.status} ${await exchanged.text()}`);
  return ((await exchanged.json()) as { access_token: string }).access_token;
};

type ToolResult = { isError?: boolean; content?: { type?: string; text?: string }[] };

const callMcp = async (
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { result?: ToolResult; error?: { message?: string } };
  assert.ok(body.result, `MCP call failed: ${body.error?.message ?? "no result"}`);
  return JSON.parse(body.result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
};

const socketFor = (cookie: string, origin: string): unknown =>
  class extends OriginWebSocket {
    constructor(address: string | URL) {
      super(address, undefined, { origin, headers: { cookie } });
    }
  };

class MemoryOutbox implements DocV2SyncOutboxStorage {
  raw: string | null = null;
  load(): string | null {
    return this.raw;
  }
  save(raw: string): void {
    this.raw = raw;
  }
}

const waitFor = async (check: () => boolean | Promise<boolean>, label: string, timeoutMs = 6000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(`timed out waiting for ${label}`);
};

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocV2State }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validated = validateDocV2State(row.state);
  assert.equal(validated.ok, true);
  if (!validated.ok) throw new Error("invalid draft");
  return { seq: row.seq, state: validated.value };
};

const digestOfClient = (client: DocV2SyncClient): string => {
  const read = client.yState();
  return read.ok ? read.value.digest : "pending";
};

const openClients = async (input: {
  baseUrl: string;
  origin: string;
  artifactId: string;
  owner: { id: string; cookie: string; name: string };
  editor: { id: string; cookie: string; name: string };
}): Promise<{ owner: DocV2SyncClient; editor: DocV2SyncClient }> => {
  const owner = createDocV2SyncClient({
    origin: input.baseUrl,
    artifactId: input.artifactId,
    user: { id: input.owner.id, name: input.owner.name },
    sessionId: "d1-owner-session",
    incarnation: "d1-owner-incarnation",
    storage: new MemoryOutbox(),
    websocket: socketFor(input.owner.cookie, input.origin),
    reconnectDelayMs: 20,
  });
  const editor = createDocV2SyncClient({
    origin: input.baseUrl,
    artifactId: input.artifactId,
    user: { id: input.editor.id, name: input.editor.name },
    sessionId: "d1-editor-session",
    incarnation: "d1-editor-incarnation",
    storage: new MemoryOutbox(),
    websocket: socketFor(input.editor.cookie, input.origin),
    reconnectDelayMs: 20,
  });
  owner.connect();
  editor.connect();
  await Promise.all([owner.waitForSync(), editor.waitForSync()]);
  await waitFor(() => owner.online() && editor.online(), "web clients online");
  return { owner, editor };
};

test(
  "D1 MCP and plugin writes flow through the real B5 room, broadcast to authenticated web clients and replay without duplicates",
  { skip: SKIP, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("d1_room", async ({ database }) => {
      const pool = database.pool;
      const baseConfig = loadConfig(process.env);
      const port = await freePort();
      const baseUrl = `http://127.0.0.1:${port}`;
      const config: AppConfig = { ...baseConfig, apiHost: "127.0.0.1", apiPort: port, internalOrigin: baseUrl };
      const workspace = memoryStore();
      const documents = drizzleDocumentStore(database);
      const rawDocV2Store = postgresDocV2Store(database);
      const rooms: Rooms = createRooms({
        store: documents,
        artifactStore: workspace.store,
        docV2Persistence: wrapDocV2PersistenceMetadata(rawDocV2Store),
        debounceMs: 20,
        log: () => undefined,
      });
      const holder = createAuthHolder({ config, database });
      const app = createApiApp({ config, database, store: workspace.store, auth: holder, docV2Rooms: rooms });
      const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
        const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => resolve(started));
        started.once("error", reject);
      });
      let collab: CollabServer | null = null;
      let ownerClient: DocV2SyncClient | null = null;
      let editorClient: DocV2SyncClient | null = null;
      try {
        collab = attachCollabServer({
          server,
          rooms,
          authorize: createSessionAuthorizer({ database, auth: holder.auth }),
          allowedOrigin: config.publicOrigin,
          reauthorizeMs: 60_000,
        });
        const ownerAccount = await seedTrustedAccount(database, { name: "D1 Owner" });
        const editorAccount = await seedTrustedAccount(database, { name: "D1 Editor" });
        const ownerCookie = await signInTrustedAccount(baseUrl, config.publicOrigin, ownerAccount);
        const editorCookie = await signInTrustedAccount(baseUrl, config.publicOrigin, editorAccount);
        const state = okState(
          rawState([paragraph(nodeIdOf(1), "Base paragraph"), paragraph(nodeIdOf(2), "End paragraph")]),
        );
        const artifactId = await seedArtifact(pool, {
          ownerId: ownerAccount.userId,
          editorId: editorAccount.userId,
          state,
        });

        const mcpToken = await earnToken({
          baseUrl,
          origin: config.publicOrigin,
          cookie: ownerCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicResource(config),
        });
        const apiToken = await earnToken({
          baseUrl,
          origin: config.publicOrigin,
          cookie: editorCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicApiResource(config),
        });
        const apiRequest = async (path: string, token: string, init: RequestInit = {}) =>
          fetch(`${baseUrl}${path}`, {
            ...init,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            signal: AbortSignal.timeout(20_000),
          });

        const clients = await openClients({
          baseUrl,
          origin: config.publicOrigin,
          artifactId,
          owner: { id: ownerAccount.userId, cookie: ownerCookie, name: ownerAccount.name },
          editor: { id: editorAccount.userId, cookie: editorCookie, name: editorAccount.name },
        });
        ownerClient = clients.owner;
        editorClient = clients.editor;
        assert.equal(digestOfClient(ownerClient), docV2Digest(state));
        assert.equal(digestOfClient(editorClient), docV2Digest(state));

        await t.test("MCP read and write are real, broadcast to both web clients and keep provenance", async () => {
          const outline = await callMcp(baseUrl, mcpToken, "document_v2_read", { artifactId, mode: "outline" });
          assert.equal(outline.formatVersion, 2);
          assert.equal(outline.blockCount, 2);
          const write = await callMcp(baseUrl, mcpToken, "document_v2_apply", {
            artifactId,
            baseSeq: 0,
            idempotencyKey: "d1-room-mcp-1",
            ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(1) }, markdown: "MCP **paragraph**.\n" }],
          });
          assert.equal(write.replayed, false);
          const afterMcp = await draftState(database, artifactId);
          assert.equal(afterMcp.seq, 1);
          await waitFor(
            () => digestOfClient(ownerClient!) === docV2Digest(afterMcp.state),
            "owner web client receives MCP update",
          );
          await waitFor(
            () => digestOfClient(editorClient!) === docV2Digest(afterMcp.state),
            "editor web client receives MCP update",
          );
          const provenance = await pool.query<{
            authorId: string;
            authorKind: string;
            surface: string;
            sessionId: string;
          }>(
            `select "authorId", "authorKind", "surface", "sessionId" from "documentOperations" where "artifactId" = $1 order by seq`,
            [artifactId],
          );
          assert.equal(provenance.rows.length, 1);
          const row = provenance.rows[0];
          assert.equal(row?.authorId, ownerAccount.userId);
          assert.equal(row?.authorKind, "agent");
          assert.equal(row?.surface, "mcp");
          assert.match(String(row?.sessionId), /^doc2-mcp-/);
        });

        await t.test("plugin API write uses the same room, broadcasts and attributes the API surface", async () => {
          const beforeWrite = await apiRequest(`/api/v1/artifacts/${artifactId}/doc-v2/read?mode=outline`, apiToken);
          assert.equal(beforeWrite.status, 200);
          const beforeBody = (await beforeWrite.json()) as Record<string, unknown>;
          assert.equal(beforeBody.formatVersion, 2);
          assert.equal(beforeBody.seq, 1);
          const response = await apiRequest(`/api/v1/artifacts/${artifactId}/doc-v2/apply`, apiToken, {
            method: "POST",
            body: JSON.stringify({
              baseSeq: 1,
              idempotencyKey: "d1-room-plugin-1",
              ops: [{ op: "insert_markdown", parent: "doc", index: 2, markdown: "Inserted by plugin API.\n" }],
            }),
          });
          assert.equal(response.status, 200);
          const body = (await response.json()) as Record<string, unknown>;
          assert.equal(body.replayed, false);
          const afterPlugin = await draftState(database, artifactId);
          assert.equal(afterPlugin.seq, 2);
          const afterRead = await apiRequest(`/api/v1/artifacts/${artifactId}/doc-v2/read?mode=outline`, apiToken);
          assert.equal(afterRead.status, 200);
          const afterBody = (await afterRead.json()) as Record<string, unknown>;
          assert.equal(afterBody.seq, 2);
          assert.equal(afterBody.digest, docV2Digest(afterPlugin.state));
          await waitFor(
            () => digestOfClient(ownerClient!) === docV2Digest(afterPlugin.state),
            "owner web client receives plugin update",
          );
          await waitFor(
            () => digestOfClient(editorClient!) === docV2Digest(afterPlugin.state),
            "editor web client receives plugin update",
          );
          const provenance = await pool.query<{ authorId: string; authorKind: string; surface: string }>(
            `select "authorId", "authorKind", "surface" from "documentOperations" where "artifactId" = $1 order by seq`,
            [artifactId],
          );
          assert.equal(provenance.rows[1]?.authorId, editorAccount.userId);
          assert.equal(provenance.rows[1]?.authorKind, "agent");
          assert.equal(provenance.rows[1]?.surface, "api");
        });

        await t.test(
          "a lost acknowledgement of a Markdown generation replays without duplicate ids or seq",
          async () => {
            const before = await draftState(database, artifactId);
            const args = {
              artifactId,
              baseSeq: before.seq,
              idempotencyKey: "d1-room-md-replay",
              ops: [
                {
                  op: "insert_markdown",
                  parent: "doc",
                  index: before.state.doc.content.length,
                  markdown: "## Retry markdown\n\nGenerated once.\n",
                },
              ],
            };
            const first = await callMcp(baseUrl, mcpToken, "document_v2_apply", args);
            assert.equal(first.replayed, false);
            assert.equal(first.appliedOps, 1);
            const afterFirst = await draftState(database, artifactId);
            assert.equal(afterFirst.seq, before.seq + 1);
            const nodeIds = new Set<string>();
            for (const node of afterFirst.state.doc.content) {
              const attrs = (node as { attrs?: { nodeId?: string } }).attrs;
              if (attrs?.nodeId !== undefined) {
                assert.equal(nodeIds.has(attrs.nodeId), false, "no duplicate node ids in the draft");
                nodeIds.add(attrs.nodeId);
              }
            }
            const second = await callMcp(baseUrl, mcpToken, "document_v2_apply", args);
            assert.equal(second.replayed, true);
            assert.equal(second.appliedOps, first.appliedOps);
            const afterSecond = await draftState(database, artifactId);
            assert.equal(afterSecond.seq, afterFirst.seq);
            assert.equal(afterSecond.state.doc.content.length, afterFirst.state.doc.content.length);
            const operationCount = await pool.query<{ count: number }>(
              `select count(*)::int as count from "documentOperations" where "artifactId" = $1`,
              [artifactId],
            );
            assert.equal(operationCount.rows[0]?.count, 3);
            await waitFor(
              () => digestOfClient(ownerClient!) === docV2Digest(afterSecond.state),
              "owner sees replayed markdown once",
            );
            await waitFor(
              () => digestOfClient(editorClient!) === docV2Digest(afterSecond.state),
              "editor sees replayed markdown once",
            );
            const changed = await callMcp(baseUrl, mcpToken, "document_v2_apply", {
              ...args,
              ops: [
                {
                  op: "insert_markdown",
                  parent: "doc",
                  index: before.state.doc.content.length,
                  markdown: "## Different payload\n",
                },
              ],
            });
            assert.equal(changed.error, "invalid_operation");
            assert.equal(changed.message, "request_payload_mismatch");
            const afterMismatch = await draftState(database, artifactId);
            assert.equal(afterMismatch.seq, afterSecond.seq);
          },
        );

        await t.test("conflict, offline client queue, revocation and live socket reauthorization hold", async () => {
          const beforeConflict = await draftState(database, artifactId);
          const apiTokenOwner = await earnToken({
            baseUrl,
            origin: config.publicOrigin,
            cookie: ownerCookie,
            scope: "artifacts:read artifacts:write",
            resource: publicApiResource(config),
          });
          const [mcpWrite, apiWrite] = await Promise.all([
            callMcp(baseUrl, mcpToken, "document_v2_apply", {
              artifactId,
              baseSeq: beforeConflict.seq,
              idempotencyKey: "d1-race-mcp",
              ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "MCP wins or loses.\n" }],
            }),
            apiRequest(`/api/v1/artifacts/${artifactId}/doc-v2/apply`, apiTokenOwner, {
              method: "POST",
              body: JSON.stringify({
                baseSeq: beforeConflict.seq,
                idempotencyKey: "d1-race-api",
                ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "API wins or loses.\n" }],
              }),
            }),
          ]);
          if (mcpWrite.error === undefined) {
            assert.equal(apiWrite.status, 409);
            assert.equal(((await apiWrite.json()) as Record<string, unknown>).error, "concurrent_edit");
          } else {
            assert.equal(mcpWrite.error, "concurrent_edit");
            assert.equal(apiWrite.status, 200);
          }
          const afterConflict = await draftState(database, artifactId);
          assert.equal(afterConflict.seq, beforeConflict.seq + 1);
          await waitFor(
            () => digestOfClient(ownerClient!) === docV2Digest(afterConflict.state),
            "owner sees conflict winner",
          );

          ownerClient!.disconnect();
          editorClient!.disconnect();
          await waitFor(
            () => ownerClient!.connection() === "offline" && editorClient!.connection() === "offline",
            "clients offline",
          );
          const offlineKey = editorClient!.enqueueTabOperations([
            {
              op: "insert_nodes",
              parent: "doc",
              index: afterConflict.state.doc.content.length,
              nodes: [paragraph(nodeIdOf(900), "Offline reconnect edit")],
            },
          ]);
          assert.ok(offlineKey.startsWith("sync:"));
          ownerClient!.reconnect();
          editorClient!.reconnect();
          await Promise.all([ownerClient!.waitForSync(), editorClient!.waitForSync()]);
          await waitFor(() => ownerClient!.online() && editorClient!.online(), "clients reconnected");
          await waitFor(
            async () => (await draftState(database, artifactId)).seq === afterConflict.seq + 1,
            "offline edit saved",
          );
          const afterOffline = await draftState(database, artifactId);
          await waitFor(
            () => digestOfClient(ownerClient!) === docV2Digest(afterOffline.state),
            "owner converges after offline edit",
          );
          await waitFor(
            () => digestOfClient(editorClient!) === docV2Digest(afterOffline.state),
            "editor converges after offline edit",
          );

          await pool.query(
            `update "artifactShares" set "role" = 'reader' where "artifactId" = $1 and "sharedWithUserId" = $2`,
            [artifactId, editorAccount.userId],
          );
          const revoked = await apiRequest(`/api/v1/artifacts/${artifactId}/doc-v2/apply`, apiToken, {
            method: "POST",
            body: JSON.stringify({
              baseSeq: afterOffline.seq,
              idempotencyKey: "d1-revoked-write",
              ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "Should not land.\n" }],
            }),
          });
          assert.equal(revoked.status, 403);
          const revokedBody = (await revoked.json()) as Record<string, unknown>;
          assert.equal(revokedBody.error, "forbidden");
          assert.equal(revokedBody.message, "artifact_forbidden");
          const afterRevocation = await draftState(database, artifactId);
          assert.equal(afterRevocation.seq, afterOffline.seq);
          const readAfterRevocation = await apiRequest(
            `/api/v1/artifacts/${artifactId}/doc-v2/read?mode=outline`,
            apiToken,
          );
          assert.equal(readAfterRevocation.status, 200);
          collab!.reauthorize({ artifactId, userId: editorAccount.userId });
          await waitFor(() => editorClient!.connection() === "offline", "editor socket closed after revocation");
          const editorAuthorizer = await createSessionAuthorizer({ database, auth: holder.auth })({
            headers: new Headers({ cookie: editorCookie }),
            artifactId,
          });
          assert.deepEqual(editorAuthorizer, { ok: false, code: COLLAB_CLOSE_FORBIDDEN, reason: "forbidden" });
        });
      } finally {
        ownerClient?.close();
        editorClient?.close();
        if (collab !== null) await collab.close().catch(() => undefined);
        await rooms.closeAll().catch(() => undefined);
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  },
);
