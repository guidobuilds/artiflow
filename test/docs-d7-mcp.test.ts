import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap, type DocAnchor } from "@artiflow/domain/doc-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createDocSyncAuthority } from "../apps/api/src/collab/doc-sync.ts";
import { createDocHistoryHandlers } from "../apps/api/src/application/documents/doc-history.ts";
import { updateDocProtectedNodes, type DocActor } from "../apps/api/src/application/documents/doc-persistence.ts";
import { createDocWriteTransport } from "../apps/api/src/application/doc/transport.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-history-migrations.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { docReadHandler, plainDocApply } from "./helpers/doc-handlers.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const stateOf = (raw: unknown): DocState => {
  const checked = validateDocState(raw);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid state");
  return checked.value;
};

const okState = (content: unknown[]): DocState => {
  const checked = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { url: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the MCP history test needs a disposable loopback database",
  );
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    await body({ url: url.toString() });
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
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'D7 MCP', 'doc')`, [
    id,
    ownerId,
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
  state: DocState,
  seq: number,
  options: { anchors?: DocAnchor[]; protectedNodes?: string[] } = {},
): Promise<void> => {
  const anchors = options.anchors ?? [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, $2, $3, 2, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb)`,
    [
      artifactId,
      tabId,
      seq,
      JSON.stringify(state),
      JSON.stringify(anchors),
      JSON.stringify(buildAnchorMap(anchors)),
      JSON.stringify(options.protectedNodes ?? []),
    ],
  );
};

type ToolResult = { isError?: boolean; content?: unknown };

const connectMcp = async (input: {
  database: ReturnType<typeof createDatabase>;
  userId: string;
  scopes: string[];
  history: ReturnType<typeof createDocHistoryHandlers>;
  writeTransport: ReturnType<typeof createDocWriteTransport>;
}) => {
  const backend = createMcpBackend(input.database, {} as never);
  const server = createArtifactTools({
    backend: backend as McpBackend,
    database: input.database,
    store: {} as never,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    docRead: docReadHandler(input.database, "mcp"),
    docApply: plainDocApply(input.writeTransport),
    docHistory: input.history,
  })({ userId: input.userId, scopes: input.scopes });
  const client = new Client({ name: "d7-mcp-test", version: "0.0.0" });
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

const webActor = (userId: string): DocActor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId: "web-d7-session",
  incarnation: "web-d7-incarnation",
});

test(
  "MCP Docs history creates named versions, filters, restores scopes with replay and enforces protection and permissions",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7mcp", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(pool), { migrationsFolder: migrations });
          const store = postgresDocStore(database);
          const documents = drizzleDocumentStore(database);
          const workspace = memoryStore();
          const authority = createDocSyncAuthority({ store });
          const applyExternal = (external: Parameters<typeof authority.applyExternal>[0]) =>
            authority.applyExternal(external);
          const history = createDocHistoryHandlers({
            store,
            artifactStore: workspace.store,
            surface: "mcp",
            applyExternal,
          });
          const writeTransport = createDocWriteTransport({
            store,
            documents,
            surface: "mcp",
            applyExternal,
          });

          const owner = await insertUser(pool, "D7 MCP Owner");
          const editor = await insertUser(pool, "D7 MCP Editor");
          const reader = await insertUser(pool, "D7 MCP Reader");
          const artifactId = await insertArtifact(pool, owner);
          await insertTab(pool, artifactId, "main", 0);
          const a = nodeId(1);
          const b = nodeId(2);
          const anchors: DocAnchor[] = [
            { id: "mcp-comment-a", type: "comment", tabId: "main", target: { kind: "node", nodeId: a } },
          ];
          await insertDraft(pool, artifactId, "main", okState([paragraph(a, "Alpha tail"), paragraph(b, "Beta")]), 2, {
            anchors,
            protectedNodes: [b],
          });
          await pool.query(
            `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor'), ($1, $4, $3, 'reader')`,
            [artifactId, editor, owner, reader],
          );

          const ownerMcp = await connectMcp({
            database,
            userId: owner,
            scopes: ["artifacts:read", "artifacts:write"],
            history,
            writeTransport,
          });

          const created = await ownerMcp.ok("document_version_create", { artifactId, name: "Baseline MCP" });
          assert.equal(typeof created.versionId, "string");
          const versionId = created.versionId as string;

          await ownerMcp.ok("document_apply", {
            artifactId,
            baseSeq: 2,
            idempotencyKey: "d7-mcp-edit-a",
            ops: [
              {
                op: "replace_range",
                target: { nodeId: a },
                start: 5,
                end: 10,
                content: [],
              },
            ],
          });
          assert.equal(
            (
              await pool.query(`select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.seq,
            3,
          );

          const unprotect = await updateDocProtectedNodes({
            store,
            artifactId,
            actor: webActor(owner),
            tabId: "main",
            remove: [b],
            add: [a],
          });
          assert.equal(unprotect.ok, true);

          await ownerMcp.ok("document_apply", {
            artifactId,
            baseSeq: 3,
            idempotencyKey: "d7-mcp-edit-b",
            ops: [
              {
                op: "replace_range",
                target: { nodeId: b },
                start: 0,
                end: 4,
                content: [{ type: "text", text: "Beta later" }],
              },
            ],
          });
          assert.equal(
            (
              await pool.query(`select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.seq,
            4,
          );

          const listing = await ownerMcp.ok("document_history", { artifactId });
          const entries = listing.entries as Array<Record<string, unknown>>;
          assert.equal(
            entries.some((entry) => entry.type === "version" && entry.kind === "named"),
            true,
          );
          assert.equal(entries.filter((entry) => entry.type === "protection").length, 2);

          const protectionOnly = await ownerMcp.ok("document_history", {
            artifactId,
            kind: "protection",
            surface: "web",
            tabId: "main",
          });
          const protectionEntries = protectionOnly.entries as Array<Record<string, unknown>>;
          assert.equal(protectionEntries.length, 2);
          assert.equal(
            protectionEntries.every((entry) => entry.type === "protection" && entry.tabId === "main"),
            true,
          );
          const protectionActor = protectionEntries[0]?.actor as { authorId: string; surface: string };
          assert.equal(protectionActor.authorId, owner);
          assert.equal(protectionActor.surface, "web");

          const namedOnly = await ownerMcp.ok("document_history", { artifactId, kind: "named", search: "Baseline" });
          assert.equal((namedOnly.entries as unknown[]).length, 1);

          const detail = await ownerMcp.ok("document_history", { artifactId, versionId });
          const version = detail.version as {
            tabs: { tabId: string; state: DocState }[];
            actor: { authorId: string; surface: string };
          };
          assert.equal(version.tabs.length, 1);
          assert.equal(version.actor.surface, "mcp");

          const restoredB = await ownerMcp.ok("document_restore", {
            artifactId,
            versionId,
            scope: "block",
            tabId: "main",
            nodeId: b,
            idempotencyKey: "d7-mcp-restore-b",
          });
          assert.equal(restoredB.replayed, false);
          const stateAfter = stateOf(
            (
              await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.state,
          );
          const texts = stateAfter.doc.content.map((node) => {
            if (node.type !== "paragraph") return "";
            return node.content.map((child) => (child.type === "text" ? child.text : "")).join("");
          });
          assert.deepEqual(texts, ["Alpha", "Beta"], "restoring block B keeps the later edit to A");
          const protectedAfter = await pool.query(
            `select "protectedNodes", "anchors" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(protectedAfter.rows[0]?.protectedNodes, [a]);
          const protectedAnchors = Array.isArray(protectedAfter.rows[0]?.anchors)
            ? (protectedAfter.rows[0].anchors as DocAnchor[])
            : [];
          assert.equal(
            protectedAnchors.some((anchor) => anchor.id === "mcp-comment-a"),
            true,
          );

          const replay = await ownerMcp.ok("document_restore", {
            artifactId,
            versionId,
            scope: "block",
            tabId: "main",
            nodeId: b,
            idempotencyKey: "d7-mcp-restore-b",
          });
          assert.equal(replay.replayed, true);
          const seqAfterReplay = await pool.query(
            `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.equal(seqAfterReplay.rows[0]?.seq, 5);

          const blocked = await ownerMcp.refused("document_restore", {
            artifactId,
            versionId,
            scope: "block",
            tabId: "main",
            nodeId: a,
          });
          assert.equal(blocked.error, "invalid_operation");
          assert.equal(blocked.message, "block_protected");
          const seqAfterRefusal = await pool.query(
            `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.equal(seqAfterRefusal.rows[0]?.seq, 5);

          await updateDocProtectedNodes({
            store,
            artifactId,
            actor: webActor(owner),
            tabId: "main",
            remove: [a],
          });
          const restoredDoc = await ownerMcp.ok("document_restore", {
            artifactId,
            versionId,
            scope: "document",
            idempotencyKey: "d7-mcp-restore-doc",
          });
          assert.equal(restoredDoc.replayed, false);
          const finalState = stateOf(
            (
              await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.state,
          );
          const finalTexts = finalState.doc.content.map((node) => {
            if (node.type !== "paragraph") return "";
            return node.content.map((child) => (child.type === "text" ? child.text : "")).join("");
          });
          assert.deepEqual(finalTexts, ["Alpha tail", "Beta"]);
          const protectionFinal = await pool.query(
            `select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(protectionFinal.rows[0]?.protectedNodes, [], "unprotected nodes stay unprotected");

          const missing = await ownerMcp.refused("document_history", {
            artifactId,
            versionId: "00000000-0000-4000-8000-000000000000",
          });
          assert.equal(missing.error, "not_found");
          assert.equal(missing.message, "version_not_found");

          const readerMcp = await connectMcp({
            database,
            userId: reader,
            scopes: ["artifacts:read", "artifacts:write"],
            history,
            writeTransport,
          });
          const readerRestore = await readerMcp.refused("document_restore", {
            artifactId,
            versionId,
            scope: "document",
          });
          assert.equal(readerRestore.error, "forbidden");

          const readOnlyMcp = await connectMcp({
            database,
            userId: owner,
            scopes: ["artifacts:read"],
            history,
            writeTransport,
          });
          const insufficient = await readOnlyMcp.refused("document_restore", {
            artifactId,
            versionId,
            scope: "document",
          });
          assert.equal(insufficient.error, "insufficient_scope");
          assert.equal(insufficient.scope, "artifacts:write");

          const editorMcp = await connectMcp({
            database,
            userId: editor,
            scopes: ["artifacts:read", "artifacts:write"],
            history,
            writeTransport,
          });
          const editorRestore = await editorMcp.ok("document_restore", {
            artifactId,
            versionId,
            scope: "tab",
            tabId: "main",
          });
          assert.equal(editorRestore.replayed, false);
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);
