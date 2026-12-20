import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import {
  validateDocV2State,
  type DocV2HeadingNode,
  type DocV2ParagraphNode,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createDocV2V1App } from "../apps/api/src/routes/v1/doc-v2.ts";
import {
  createDocV2ReadPort,
  createDocV2WriteTransport,
  type DocV2RoomSerializer,
} from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, text: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text }],
});

const heading = (nodeId: string, level: number, text: string): DocV2HeadingNode => ({
  type: "heading",
  attrs: { nodeId, level },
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
  body: (input: { pool: Pool; url: string; name: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the integration test needs a disposable loopback database",
  );
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    await body({ pool: admin, url: url.toString(), name });
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
};

const insertUser = async (pool: Pool, label: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    label,
    `${label}-${id}@example.test`,
  ]);
  return id;
};

const insertArtifact = async (pool: Pool, ownerId: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    id,
    ownerId,
    "Synthetic Docs v2",
  ]);
  return id;
};

const insertTab = async (pool: Pool, artifactId: string, tabId: string, position: number): Promise<void> => {
  await pool.query(`insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, $2, $3, $4)`, [
    artifactId,
    tabId,
    tabId,
    position,
  ]);
};

const insertDraft = async (
  pool: Pool,
  artifactId: string,
  tabId: string,
  state: unknown,
  seq: number,
  options: { formatVersion?: number; protectedNodes?: string[] } = {},
): Promise<void> => {
  const anchors: DocV2Anchor[] = [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb)`,
    [
      artifactId,
      tabId,
      seq,
      options.formatVersion ?? 2,
      JSON.stringify(state),
      JSON.stringify(anchors),
      JSON.stringify(buildAnchorMap(anchors)),
      JSON.stringify(options.protectedNodes ?? []),
    ],
  );
};

const insertShare = async (
  pool: Pool,
  artifactId: string,
  ownerId: string,
  userId: string,
  role: string,
): Promise<void> => {
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, $4)`,
    [artifactId, userId, ownerId, role],
  );
};

const serializer = () => {
  const queues = new Map<string, Promise<void>>();
  const active = { current: 0, max: 0 };
  const serialize: DocV2RoomSerializer = async (room, run) => {
    const key = `${room.artifactId}:${room.tabId}`;
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(async () => {
      active.current += 1;
      active.max = Math.max(active.max, active.current);
      try {
        return await run();
      } finally {
        active.current -= 1;
      }
    });
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, tail);
    return next;
  };
  return { serialize, active };
};

type ToolResult = { isError?: boolean; content?: unknown };

const connectMcp = async (input: {
  database: ReturnType<typeof createDatabase>;
  userId: string;
  scopes: string[];
  writeTransport?: ReturnType<typeof createDocV2WriteTransport>;
}) => {
  const backend = createMcpBackend(input.database, {} as never);
  const server = createArtifactTools({
    backend: backend as McpBackend,
    database: input.database,
    store: {} as never,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(input.writeTransport === undefined ? {} : { docV2Write: input.writeTransport }),
  })({ userId: input.userId, scopes: input.scopes });
  const client = new Client({ name: "d1-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<ToolResult>;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError ?? false, false, JSON.stringify(payload));
    return payload;
  };
  const refused = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError, true, `expected refusal, got ${JSON.stringify(payload)}`);
    return payload;
  };
  return { call, ok, refused };
};

test(
  "D1 MCP and plugin Docs v2 tools enforce permissions, revocation, replay, conflicts and preserve data on a disposable postgres",
  { skip: SKIP, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("d1_doc_v2", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      try {
        await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
        const ownerId = await insertUser(pool, "D1 Owner");
        const editorId = await insertUser(pool, "D1 Editor");
        const readerId = await insertUser(pool, "D1 Reader");
        const outsiderId = await insertUser(pool, "D1 Outsider");
        const artifactId = await insertArtifact(pool, ownerId);
        await insertTab(pool, artifactId, "main", 0);
        await insertTab(pool, artifactId, "legacy", 1);
        await insertTab(pool, artifactId, "protected", 2);
        const state = okState(
          rawState([
            heading(nodeIdOf(1), 1, "Intro"),
            paragraph(nodeIdOf(2), "Body"),
            heading(nodeIdOf(3), 2, "Details"),
            paragraph(nodeIdOf(4), "More body"),
          ]),
        );
        await insertDraft(pool, artifactId, "main", state, 0);
        await insertDraft(pool, artifactId, "legacy", { formatVersion: 1, text: "# legacy\n" }, 0, {
          formatVersion: 1,
        });
        const protectedState = okState(
          rawState([heading(nodeIdOf(101), 1, "Protected intro"), paragraph(nodeIdOf(102), "Protected body")]),
        );
        await insertDraft(pool, artifactId, "protected", protectedState, 0, { protectedNodes: [nodeIdOf(101)] });
        await insertShare(pool, artifactId, ownerId, editorId, "editor");
        await insertShare(pool, artifactId, ownerId, readerId, "reader");

        const store = postgresDocV2Store(database);
        const documents = drizzleDocumentStore(database);
        const mcpRoom = serializer();
        const pluginRoom = serializer();
        const writeTransport = createDocV2WriteTransport({
          store,
          documents,
          surface: "mcp",
          serialize: mcpRoom.serialize,
        });
        const pluginWriteTransport = createDocV2WriteTransport({
          store,
          documents,
          surface: "plugin",
          serialize: pluginRoom.serialize,
        });
        const ownerMcp = await connectMcp({
          database,
          userId: ownerId,
          scopes: ["artifacts:read", "artifacts:write"],
          writeTransport,
        });

        await t.test("selective reads dispatch versions and enforce read permissions and scopes", async () => {
          const outline = await ownerMcp.ok("document_v2_read", { artifactId });
          assert.equal(outline.mode, "outline");
          assert.equal(outline.blockCount, 4);
          assert.equal((outline.blocks as Record<string, unknown>[])[0]?.nodeId, nodeIdOf(1));
          const nodes = await ownerMcp.ok("document_v2_read", {
            artifactId,
            mode: "nodes",
            section: "Details",
            includeAttrs: true,
          });
          assert.equal((nodes.entries as Record<string, unknown>[])[0]?.nodeId, nodeIdOf(3));
          const markdown = await ownerMcp.ok("document_v2_read", { artifactId, mode: "markdown" });
          assert.match(String(markdown.markdown), /# Intro/);
          assert.equal(Array.isArray(markdown.losses), true);

          const legacy = await ownerMcp.refused("document_v2_read", { artifactId, tabId: "legacy" });
          assert.equal(legacy.error, "validation");
          assert.equal(legacy.message, "version_mismatch");
          assert.equal(legacy.expectedFormatVersion, 2);
          assert.equal(legacy.actualFormatVersion, 1);
          const reader = await connectMcp({ database, userId: readerId, scopes: ["artifacts:read"] });
          const readByReader = await reader.ok("document_v2_read", { artifactId });
          assert.equal(readByReader.blockCount, 4);
          const writeByReader = await reader.refused("document_v2_apply", {
            artifactId,
            baseSeq: 0,
            idempotencyKey: "reader-write-1",
            ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
          });
          assert.equal(writeByReader.error, "insufficient_scope");

          const outsider = await connectMcp({ database, userId: outsiderId, scopes: ["artifacts:read"] });
          const outsiderRead = await outsider.refused("document_v2_read", { artifactId });
          assert.equal(outsiderRead.error, "forbidden");
          assert.equal(outsiderRead.message, "artifact_forbidden");

          const port = createDocV2ReadPort({ store, documents, surface: "mcp" });
          const emptyScopes = await port({
            artifactId,
            caller: { userId: ownerId, scopes: [] },
          });
          assert.equal(emptyScopes.ok, false);
          if (!emptyScopes.ok) {
            assert.equal(emptyScopes.kind, "forbidden");
            assert.equal(emptyScopes.reason, "insufficient_scope");
          }
          const wrongSurface = createDocV2ReadPort({ store, documents, surface: "plugin" });
          const pluginEmptyScopes = await wrongSurface({
            artifactId,
            caller: { userId: ownerId, scopes: [] },
          });
          assert.equal(pluginEmptyScopes.ok, false);
          if (!pluginEmptyScopes.ok) assert.equal(pluginEmptyScopes.reason, "insufficient_scope");
        });

        await t.test(
          "writes preserve omitted attributes, provenance and replay while rejecting conflicts and revocations",
          async () => {
            const applied = await ownerMcp.ok("document_v2_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d1-partial-1",
              ops: [
                { op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } },
                { op: "insert_markdown", parent: "doc", index: 4, markdown: "## Added\n\nInserted body.\n" },
              ],
            });
            assert.equal(applied.replayed, false);
            assert.equal(applied.appliedOps, 2);
            const rows = await pool.query(
              `select "state", "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(rows.rows[0]?.seq, 1);
            const stored = rows.rows[0]?.state as DocV2State;
            assert.equal((stored.doc.content[0] as DocV2HeadingNode).attrs.nodeId, nodeIdOf(1));
            assert.equal((stored.doc.content[0] as DocV2HeadingNode).attrs.level, 2);
            assert.equal(stored.doc.content[4]?.type, "heading");
            assert.equal(stored.doc.content[5]?.type, "paragraph");

            const provenance = await pool.query(
              `select "authorId", "authorKind", "surface", "sessionId", "incarnation", "result", "ops"
             from "documentOperations" where "artifactId" = $1 and "tabId" = 'main' order by "seq"`,
              [artifactId],
            );
            assert.equal(provenance.rows.length, 1);
            assert.equal(provenance.rows[0]?.authorId, ownerId);
            assert.equal(provenance.rows[0]?.authorKind, "agent");
            assert.equal(provenance.rows[0]?.surface, "mcp");
            assert.match(String(provenance.rows[0]?.sessionId), /^doc2-mcp-/);
            assert.equal(provenance.rows[0]?.ops?.opFormat, "doc-v2");
            const opsPayload = provenance.rows[0]?.ops as { ops: { op: string; attrs?: Record<string, unknown> }[] };
            assert.deepEqual(opsPayload.ops[0]?.attrs, { nodeId: nodeIdOf(1), level: 2 });

            const replay = await ownerMcp.ok("document_v2_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d1-partial-1",
              ops: [
                { op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } },
                { op: "insert_markdown", parent: "doc", index: 4, markdown: "## Added\n\nInserted body.\n" },
              ],
            });
            assert.equal(replay.replayed, true);
            assert.equal(replay.appliedOps, 2);
            const afterReplay = await pool.query(
              `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(afterReplay.rows[0]?.seq, 1);
            const mismatch = await ownerMcp.refused("document_v2_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d1-partial-1",
              ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 3 } }],
            });
            assert.equal(mismatch.error, "invalid_operation");
            assert.equal(mismatch.message, "request_payload_mismatch");

            const stale = await ownerMcp.refused("document_v2_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d1-stale-1",
              ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 2 } }],
            });
            assert.equal(stale.error, "concurrent_edit");
            assert.equal(stale.currentSeq, 1);

            const protectedAttempt = await ownerMcp.refused("document_v2_apply", {
              artifactId,
              tabId: "protected",
              baseSeq: 0,
              idempotencyKey: "d1-protected-1",
              ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(101) }, attrs: { level: 2 } }],
            });
            assert.equal(protectedAttempt.error, "invalid_operation");
            assert.equal(protectedAttempt.message, "block_protected");
            assert.equal(protectedAttempt.nodeId, nodeIdOf(101));

            const editorMcp = await connectMcp({
              database,
              userId: editorId,
              scopes: ["artifacts:read", "artifacts:write"],
              writeTransport,
            });
            const editorApplied = await editorMcp.ok("document_v2_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d1-editor-1",
              ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "Editor body.\n" }],
            });
            assert.equal(editorApplied.replayed, false);
            const editorProvenance = await pool.query(
              `select "authorId", "surface", "seq" from "documentOperations"
             where "artifactId" = $1 and "tabId" = 'main' order by "seq" desc limit 1`,
              [artifactId],
            );
            assert.equal(editorProvenance.rows[0]?.authorId, editorId);
            assert.equal(editorProvenance.rows[0]?.surface, "mcp");
            assert.equal(editorProvenance.rows[0]?.seq, 2);

            await pool.query(
              `update "artifactShares" set "role" = 'reader' where "artifactId" = $1 and "sharedWithUserId" = $2`,
              [artifactId, editorId],
            );
            const revokedRead = await editorMcp.ok("document_v2_read", { artifactId });
            assert.equal(revokedRead.blockCount, 6);
            const revokedWrite = await editorMcp.refused("document_v2_apply", {
              artifactId,
              baseSeq: 2,
              idempotencyKey: "d1-editor-2",
              ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(1) }, attrs: { level: 3 } }],
            });
            assert.equal(revokedWrite.error, "forbidden");
            assert.equal(revokedWrite.message, "artifact_forbidden");
            const revokedReplay = await editorMcp.refused("document_v2_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d1-editor-1",
              ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(2) }, markdown: "Editor body.\n" }],
            });
            assert.equal(revokedReplay.error, "forbidden");
            const preserved = await pool.query(
              `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(preserved.rows[0]?.seq, 2);
          },
        );

        await t.test(
          "plugin REST route reads and writes with plugin provenance and fails closed without a transport",
          async () => {
            const routeWithWrite = createDocV2V1App({
              database,
              store: {} as never,
              docV2WriteTransport: pluginWriteTransport,
            });
            const headers = (userId: string, scopes: string[]) => ({
              "x-artiflow-principal": JSON.stringify({ userId, scopes }),
            });
            const readResponse = await routeWithWrite.request(`/api/artifacts/${artifactId}/doc-v2/read?mode=outline`, {
              headers: headers(ownerId, ["artifacts:read"]),
            });
            assert.equal(readResponse.status, 200);
            const readBody = (await readResponse.json()) as Record<string, unknown>;
            assert.equal(readBody.blockCount, 6);

            const plug = await routeWithWrite.request(
              `/api/artifacts/${artifactId}/doc-v2/read?mode=nodes&section=Details`,
              {
                headers: headers(ownerId, ["artifacts:read"]),
              },
            );
            assert.equal(plug.status, 200);
            const plugBody = (await plug.json()) as Record<string, unknown>;
            assert.equal((plugBody.entries as Record<string, unknown>[])[0]?.nodeId, nodeIdOf(3));

            const applyResponse = await routeWithWrite.request(`/api/artifacts/${artifactId}/doc-v2/apply`, {
              method: "POST",
              headers: {
                ...headers(ownerId, ["artifacts:read", "artifacts:write"]),
                "content-type": "application/json",
              },
              body: JSON.stringify({
                baseSeq: 2,
                idempotencyKey: "d1-plugin-1",
                ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(3) }, attrs: { level: 3 } }],
              }),
            });
            assert.equal(applyResponse.status, 200);
            const applyBody = (await applyResponse.json()) as Record<string, unknown>;
            assert.equal(applyBody.replayed, false);
            assert.equal(applyBody.appliedOps, 1);
            const pluginProvenance = await pool.query(
              `select "authorId", "surface", "seq" from "documentOperations"
             where "artifactId" = $1 and "tabId" = 'main' order by "seq" desc limit 1`,
              [artifactId],
            );
            assert.equal(pluginProvenance.rows[0]?.authorId, ownerId);
            assert.equal(pluginProvenance.rows[0]?.surface, "plugin");
            assert.equal(pluginProvenance.rows[0]?.seq, 3);

            const noTransportRoute = createDocV2V1App({ database, store: {} as never });
            const refusedResponse = await noTransportRoute.request(`/api/artifacts/${artifactId}/doc-v2/apply`, {
              method: "POST",
              headers: {
                ...headers(ownerId, ["artifacts:read", "artifacts:write"]),
                "content-type": "application/json",
              },
              body: JSON.stringify({
                baseSeq: 3,
                idempotencyKey: "d1-plugin-2",
                ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(3) }, attrs: { level: 2 } }],
              }),
            });
            assert.equal(refusedResponse.status, 503);
            const refusedBody = (await refusedResponse.json()) as Record<string, unknown>;
            assert.equal(refusedBody.error, "unavailable");
            assert.equal(refusedBody.message, "doc_v2_write_transport_required");
            assert.equal(refusedBody.guide, "refusal.doc_v2_write_transport_required");

            const versionResponse = await routeWithWrite.request(
              `/api/artifacts/${artifactId}/doc-v2/read?tabId=legacy`,
              {
                headers: headers(ownerId, ["artifacts:read"]),
              },
            );
            assert.equal(versionResponse.status, 409);
            const versionBody = (await versionResponse.json()) as Record<string, unknown>;
            assert.equal(versionBody.error, "validation");
            assert.equal(versionBody.message, "version_mismatch");
            assert.equal(versionBody.expectedFormatVersion, 2);
            assert.equal(versionBody.actualFormatVersion, 1);
          },
        );

        await t.test(
          "the same room serializer serializes MCP and plugin writers and the loser gets concurrent_edit",
          async () => {
            const shared = serializer();
            const sharedMcp = createDocV2WriteTransport({
              store,
              documents,
              surface: "mcp",
              serialize: shared.serialize,
            });
            const sharedPlugin = createDocV2WriteTransport({
              store,
              documents,
              surface: "plugin",
              serialize: shared.serialize,
            });
            const mcp = await connectMcp({
              database,
              userId: ownerId,
              scopes: ["artifacts:read", "artifacts:write"],
              writeTransport: sharedMcp,
            });
            const route = createDocV2V1App({
              database,
              store: {} as never,
              docV2WriteTransport: sharedPlugin,
            });
            const headers = {
              "x-artiflow-principal": JSON.stringify({
                userId: ownerId,
                scopes: ["artifacts:read", "artifacts:write"],
              }),
              "content-type": "application/json",
            };
            const [mcpResult, routeResponse] = await Promise.all([
              mcp.call("document_v2_apply", {
                artifactId,
                baseSeq: 3,
                idempotencyKey: "d1-race-mcp",
                ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(3) }, attrs: { level: 4 } }],
              }),
              route.request(`/api/artifacts/${artifactId}/doc-v2/apply`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  baseSeq: 3,
                  idempotencyKey: "d1-race-plugin",
                  ops: [{ op: "set_attrs", node: { nodeId: nodeIdOf(3) }, attrs: { level: 4 } }],
                }),
              }),
            ]);
            const mcpPayload = jsonPayloadOf(mcpResult);
            const routeBody = (await routeResponse.json()) as Record<string, unknown>;
            const statuses = [
              mcpPayload.error === undefined ? "applied" : String(mcpPayload.error),
              routeResponse.ok ? "applied" : String(routeBody.error),
            ].sort();
            assert.deepEqual(statuses, ["applied", "concurrent_edit"]);
            assert.equal(shared.active.max, 1);
            const finalRow = await pool.query(
              `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(finalRow.rows[0]?.seq, 4);
            const stored = (
              await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.state as DocV2State;
            assert.equal((stored.doc.content[2] as DocV2HeadingNode).attrs.level, 4);
          },
        );
      } finally {
        await database.close().catch(() => undefined);
      }
    });
  },
);
