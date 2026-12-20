import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import {
  persistDocV2DocumentBatch,
  readDocV2DocumentAuthorized,
  readDocV2LogAuthorized,
  readDocV2RequestAuthorized,
  updateDocV2ProtectedNodes,
  type DocV2Actor,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { deriveDocV2ActorFromPayload } from "../apps/api/src/identity/doc-v2-actor.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId },
  content: [{ type: "text" as const, text }],
});

const list = (nodeId: string, itemId: string, childId: string, text: string) => ({
  type: "bulletList" as const,
  attrs: { nodeId },
  content: [
    {
      type: "listItem" as const,
      attrs: { nodeId: itemId },
      content: [paragraph(childId, text)],
    },
  ],
});

const table = (tableId: string, rowId: string, headerId: string, cellId: string) => ({
  type: "table" as const,
  attrs: { nodeId: tableId, columns: [{ key: "c1", label: "C1", type: "text", formula: null }] },
  content: [
    {
      type: "tableRow" as const,
      attrs: { nodeId: rowId },
      content: [{ type: "tableHeader" as const, attrs: { nodeId: headerId }, content: [paragraph(cellId, "H")] }],
    },
  ],
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("invalid fixture");
  return result.value;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string; name: string }) => Promise<void>,
): Promise<void> => {
  const url = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the permissions test needs a disposable loopback database",
  );
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const target = new URL(url.toString());
    target.pathname = `/${name}`;
    await body({ pool: admin, url: target.toString(), name });
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
};

const stagedBeforeProtections = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-b6-migrations-"));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((entry) => entry.idx < 37);
  writeFileSync(journalPath, JSON.stringify(journal));
  rmSync(join(folder, "0037_docs_v2_block_protections.sql"), { force: true });
  rmSync(join(folder, "meta", "0037_snapshot.json"), { force: true });
  return folder;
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
    "B6 permissions",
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
  options: { protectedNodes?: string[]; anchors?: DocV2Anchor[] } = {},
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

const webActor = (userId: string, sessionId = "web-session-1"): DocV2Actor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId,
  incarnation: `${sessionId}-incarnation`,
});

const mcpActor = (userId: string, options: { sessionId?: string; scopes?: string[] } = {}): DocV2Actor => ({
  authorId: userId,
  authorKind: "agent",
  surface: "mcp",
  sessionId: options.sessionId ?? "mcp-session-1",
  incarnation: `${options.sessionId ?? "mcp-session-1"}-incarnation`,
  scopes: options.scopes ?? ["artifacts:read", "artifacts:write"],
});

const insertOp = (nodeId: string, text: string, index = 1, baseSeq = 0): DocV2DocumentOperation => ({
  kind: "tab_batch",
  tabId: "main",
  baseSeq,
  operations: [{ op: "insert_nodes", parent: "doc", index, nodes: [paragraph(nodeId, text)] }],
});

const editNodeOp = (nodeId: string, start: number, end: number, text: string, baseSeq = 0): DocV2DocumentOperation => ({
  kind: "tab_batch",
  tabId: "main",
  baseSeq,
  operations: [
    {
      op: "replace_range",
      target: { nodeId },
      start,
      end,
      content: [{ type: "text", text }],
    },
  ],
});

test(
  "the 0037 migration adds block protection metadata without rewriting v1 or v2 drafts",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b6_migration", async ({ url }) => {
      const staged = stagedBeforeProtections();
      const database = createDatabase(url);
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: staged });
        const ownerId = await insertUser(database.pool, "B6 Migration");
        const artifactId = await insertArtifact(database.pool, ownerId);
        const v1 = { formatVersion: 1, text: "# v1\n" };
        const v2 = okState(rawState([paragraph(nodeIdOf(1), "V2")]));
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'main', 1, 1, $2::jsonb)`,
          [artifactId, JSON.stringify(v1)],
        );
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 't2', 2, 2, $2::jsonb)`,
          [artifactId, JSON.stringify(v2)],
        );
        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
        const rows = await database.pool.query(
          `select "tabId", "state", "protectedNodes" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
          [artifactId],
        );
        assert.deepEqual(rows.rows, [
          { tabId: "main", state: v1, protectedNodes: [] },
          { tabId: "t2", state: v2, protectedNodes: [] },
        ]);
        await assert.rejects(
          database.pool.query(`update "documentDrafts" set "protectedNodes" = '{}'::jsonb where "artifactId" = $1`, [
            artifactId,
          ]),
          (error: { code?: string }) => {
            assert.equal(error.code, "23514");
            return true;
          },
        );
        await database.pool.query(
          `update "documentDrafts" set "protectedNodes" = $2::jsonb where "artifactId" = $1 and "tabId" = 't2'`,
          [artifactId, JSON.stringify([nodeIdOf(1)])],
        );
        const persisted = await database.pool.query(
          `select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 't2'`,
          [artifactId],
        );
        assert.deepEqual(persisted.rows[0]?.protectedNodes, [nodeIdOf(1)]);
      } finally {
        rmSync(staged, { recursive: true, force: true });
        await database.close().catch(() => undefined);
      }
    });
  },
);

test(
  "doc v2 permissions enforce roles, channel scopes, identity, block protections, revocation and provenance on a disposable postgres",
  { skip: SKIP, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("b6_permissions", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      const store = postgresDocV2Store(database);
      try {
        await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });

        await t.test("roles and channel scopes form the real write and read matrix", async () => {
          const ownerId = await insertUser(pool, "B6 Owner Matrix");
          const editorId = await insertUser(pool, "B6 Editor Matrix");
          const readerId = await insertUser(pool, "B6 Reader Matrix");
          const commenterId = await insertUser(pool, "B6 Commenter Matrix");
          const outsiderId = await insertUser(pool, "B6 Outsider Matrix");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          const base = nodeIdOf(1000);
          await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(base, "Base")])), 1);
          await insertShare(pool, artifactId, ownerId, editorId, "editor");
          await insertShare(pool, artifactId, ownerId, readerId, "reader");
          await insertShare(pool, artifactId, ownerId, commenterId, "commenter");

          const ownerNoScope = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-matrix-owner-no-scope",
            actor: mcpActor(ownerId, { scopes: ["artifacts:read"] }),
            operations: [insertOp(nodeIdOf(1001), "No")],
          });
          assert.equal(ownerNoScope.ok, false);
          if (!ownerNoScope.ok) {
            assert.equal(ownerNoScope.kind, "forbidden");
            assert.equal(ownerNoScope.reason, "insufficient_scope");
          }
          for (const [label, actor, kind, reason] of [
            ["reader-web", webActor(readerId), "forbidden", "artifact_forbidden"],
            ["commenter-web", webActor(commenterId), "forbidden", "artifact_forbidden"],
            ["reader-mcp", mcpActor(readerId), "forbidden", "artifact_forbidden"],
            ["outsider-web", webActor(outsiderId), "forbidden", "artifact_forbidden"],
          ] as const) {
            const denied = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: `b6-matrix-${label}`,
              actor,
              operations: [insertOp(nodeIdOf(1002), "No")],
            });
            assert.equal(denied.ok, false, label);
            if (!denied.ok) {
              assert.equal(denied.kind, kind, label);
              assert.equal(denied.reason, reason, label);
            }
          }
          const ownerWeb = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-matrix-owner-web",
            actor: webActor(ownerId, "web-owner"),
            operations: [insertOp(nodeIdOf(1003), "Web", 1, 1)],
          });
          assert.equal(ownerWeb.ok, true, ownerWeb.ok ? "" : `${ownerWeb.kind}/${ownerWeb.reason}`);
          const editorMcp = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-matrix-editor-mcp",
            actor: mcpActor(editorId, { sessionId: "mcp-editor" }),
            operations: [insertOp(nodeIdOf(1004), "MCP", 2, 2)],
          });
          assert.equal(editorMcp.ok, true, editorMcp.ok ? "" : `${editorMcp.kind}/${editorMcp.reason}`);
          const editorApi = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-matrix-editor-api",
            actor: {
              authorId: editorId,
              authorKind: "agent",
              surface: "api",
              sessionId: "api-editor",
              incarnation: "api-editor-inc",
              scopes: ["artifacts:write"],
            },
            operations: [insertOp(nodeIdOf(1005), "API", 3, 3)],
          });
          assert.equal(editorApi.ok, true, editorApi.ok ? "" : `${editorApi.kind}/${editorApi.reason}`);

          for (const [label, actor] of [
            ["owner-web", webActor(ownerId)],
            ["owner-mcp", mcpActor(ownerId)],
            ["editor-api", { ...mcpActor(editorId), surface: "api" as const, scopes: ["artifacts:read"] }],
            ["reader-web", webActor(readerId)],
            ["commenter-web", webActor(commenterId)],
          ] as const) {
            const read = await readDocV2DocumentAuthorized({ store, artifactId, actor });
            assert.equal(read.ok, true, label);
          }
          const noReadScope = await readDocV2DocumentAuthorized({
            store,
            artifactId,
            actor: mcpActor(ownerId, { scopes: ["artifacts:write"] }),
          });
          assert.equal(noReadScope.ok, false);
          if (!noReadScope.ok) assert.equal(noReadScope.reason, "insufficient_scope");
          const outsiderRead = await readDocV2DocumentAuthorized({
            store,
            artifactId,
            actor: webActor(outsiderId),
          });
          assert.equal(outsiderRead.ok, false);
          if (!outsiderRead.ok) assert.equal(outsiderRead.kind, "forbidden");

          const forgedPayload = deriveDocV2ActorFromPayload({
            authenticated: { userId: ownerId, channel: "mcp", scopes: ["artifacts:write"] },
            payload: { artifactId, authorId: editorId, surface: "web" },
          });
          assert.equal(forgedPayload.ok, false);
          if (!forgedPayload.ok) assert.equal(forgedPayload.reason, "client_authorship_not_allowed");
          const forgedPersist = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-matrix-forged",
            actor: mcpActor(ownerId),
            authorId: editorId,
            operations: [insertOp(nodeIdOf(1006), "Forged")],
          } as never);
          assert.equal(forgedPersist.ok, false);
          if (!forgedPersist.ok) {
            assert.equal(forgedPersist.kind, "validation");
            assert.equal(forgedPersist.reason, "client_authorship_not_allowed");
          }
          const counts = await pool.query(
            `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq`,
            [artifactId],
          );
          assert.deepEqual(counts.rows[0], { ops: 3, seq: 4 });
        });

        await t.test(
          "non-web channels with missing, empty or invalid scopes fail closed on writes, reads, replay, protection and transaction revalidation",
          async () => {
            const ownerId = await insertUser(pool, "B6 Scope Owner");
            const artifactId = await insertArtifact(pool, ownerId);
            await insertTab(pool, artifactId, "main", 0);
            const baseNode = nodeIdOf(6001);
            const secondNode = nodeIdOf(6002);
            const thirdNode = nodeIdOf(6003);
            await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(baseNode, "Base")])), 1);
            const actorWithoutScopes = (surface: DocV2Actor["surface"]): DocV2Actor => ({
              authorId: ownerId,
              authorKind: "agent",
              surface,
              sessionId: `no-scope-${surface}`,
              incarnation: `no-scope-${surface}-inc`,
            });
            const actorWithEmptyScopes = (surface: DocV2Actor["surface"]): DocV2Actor => ({
              ...actorWithoutScopes(surface),
              scopes: [],
            });
            const actorWithInvalidScopes = (surface: DocV2Actor["surface"]): DocV2Actor =>
              ({
                ...actorWithoutScopes(surface),
                scopes: "artifacts:write",
              }) as never;
            for (const surface of ["mcp", "plugin", "api"] as const) {
              for (const [label, actor] of [
                ["missing", actorWithoutScopes(surface)],
                ["empty", actorWithEmptyScopes(surface)],
              ] as const) {
                const write = await persistDocV2DocumentBatch({
                  store,
                  artifactId,
                  requestKey: `b6-scope-${surface}-${label}-write`,
                  actor,
                  operations: [insertOp(secondNode, "No", 1, 1)],
                });
                assert.equal(write.ok, false, `${surface}/${label} write`);
                if (!write.ok) {
                  assert.equal(write.kind, "forbidden", `${surface}/${label} write`);
                  assert.equal(write.reason, "insufficient_scope", `${surface}/${label} write`);
                }
                const read = await readDocV2DocumentAuthorized({ store, artifactId, actor });
                assert.equal(read.ok, false, `${surface}/${label} read`);
                if (!read.ok) assert.equal(read.reason, "insufficient_scope", `${surface}/${label} read`);
                const log = await readDocV2LogAuthorized({ store, artifactId, actor });
                assert.equal(log.ok, false, `${surface}/${label} log`);
                if (!log.ok) assert.equal(log.reason, "insufficient_scope", `${surface}/${label} log`);
                const protection = await updateDocV2ProtectedNodes({
                  store,
                  artifactId,
                  actor,
                  tabId: "main",
                  add: [baseNode],
                });
                assert.equal(protection.ok, false, `${surface}/${label} protection`);
                if (!protection.ok)
                  assert.equal(protection.reason, "insufficient_scope", `${surface}/${label} protection`);
              }
              const invalidActor = actorWithInvalidScopes(surface);
              const invalidWrite = await persistDocV2DocumentBatch({
                store,
                artifactId,
                requestKey: `b6-scope-${surface}-invalid-write`,
                actor: invalidActor,
                operations: [insertOp(secondNode, "No", 1, 1)],
              });
              assert.equal(invalidWrite.ok, false, `${surface}/invalid write`);
              if (!invalidWrite.ok) {
                assert.equal(invalidWrite.kind, "validation", `${surface}/invalid write`);
                assert.equal(invalidWrite.reason, "scopes_invalid", `${surface}/invalid write`);
              }
              const invalidRead = await readDocV2DocumentAuthorized({ store, artifactId, actor: invalidActor });
              assert.equal(invalidRead.ok, false, `${surface}/invalid read`);
              if (!invalidRead.ok) assert.equal(invalidRead.reason, "scopes_invalid", `${surface}/invalid read`);
              const invalidProtection = await updateDocV2ProtectedNodes({
                store,
                artifactId,
                actor: invalidActor,
                tabId: "main",
                add: [baseNode],
              });
              assert.equal(invalidProtection.ok, false, `${surface}/invalid protection`);
              if (!invalidProtection.ok)
                assert.equal(invalidProtection.reason, "scopes_invalid", `${surface}/invalid protection`);
            }
            const afterDenied = await pool.query(
              `select
                 (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                 (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
                 (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq,
                 (select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as "protectedNodes"`,
              [artifactId],
            );
            assert.deepEqual(afterDenied.rows[0], { ops: 0, requests: 0, seq: 1, protectedNodes: [] });

            const validActor = mcpActor(ownerId, { sessionId: "mcp-scope-valid" });
            const validWrite = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-scope-valid-request",
              actor: validActor,
              operations: [insertOp(secondNode, "Valid", 1, 1)],
            });
            assert.equal(validWrite.ok, true, validWrite.ok ? "" : `${validWrite.kind}/${validWrite.reason}`);
            const replayMissing = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-scope-valid-request",
              actor: {
                ...actorWithoutScopes("mcp"),
                sessionId: "mcp-scope-valid",
                incarnation: "mcp-scope-valid-incarnation",
              },
              operations: [insertOp(secondNode, "Valid", 1, 1)],
            });
            assert.equal(replayMissing.ok, false);
            if (!replayMissing.ok) {
              assert.equal(replayMissing.kind, "forbidden");
              assert.equal(replayMissing.reason, "insufficient_scope");
            }
            const authorizedReplayMissing = await readDocV2RequestAuthorized({
              store,
              requestKey: "b6-scope-valid-request",
              actor: {
                ...actorWithoutScopes("mcp"),
                sessionId: "mcp-scope-valid",
                incarnation: "mcp-scope-valid-incarnation",
              },
            });
            assert.equal(authorizedReplayMissing.ok, false);
            if (!authorizedReplayMissing.ok) assert.equal(authorizedReplayMissing.reason, "insufficient_scope");

            const withoutScopes = (actor: DocV2Actor): DocV2Actor => {
              const { scopes: _discarded, ...rest } = actor;
              return rest;
            };
            const strippedCommitStore = {
              ...store,
              commitDocV2Batch: (input: Parameters<typeof store.commitDocV2Batch>[0]) =>
                store.commitDocV2Batch({ ...input, actor: withoutScopes(input.actor) }),
            };
            const transactionWrite = await persistDocV2DocumentBatch({
              store: strippedCommitStore,
              artifactId,
              requestKey: "b6-scope-transaction-write",
              actor: validActor,
              operations: [insertOp(thirdNode, "Tx", 2, 2)],
            });
            assert.equal(transactionWrite.ok, false);
            if (!transactionWrite.ok) {
              assert.equal(transactionWrite.kind, "forbidden");
              assert.equal(transactionWrite.reason, "insufficient_scope");
            }
            const directProtection = await store.updateDocV2Protection?.({
              artifactId,
              actor: actorWithoutScopes("mcp"),
              now: new Date("2026-12-20T12:00:00.000Z"),
              tabId: "main",
              add: [baseNode],
              remove: [],
            });
            assert.deepEqual(directProtection, { status: "forbidden", reason: "insufficient_scope" });
            const directEmptyProtection = await store.updateDocV2Protection?.({
              artifactId,
              actor: actorWithEmptyScopes("api"),
              now: new Date("2026-12-20T12:00:00.000Z"),
              tabId: "main",
              add: [baseNode],
              remove: [],
            });
            assert.deepEqual(directEmptyProtection, { status: "forbidden", reason: "insufficient_scope" });
            const directInvalidProtection = await store.updateDocV2Protection?.({
              artifactId,
              actor: actorWithInvalidScopes("plugin"),
              now: new Date("2026-12-20T12:00:00.000Z"),
              tabId: "main",
              add: [baseNode],
              remove: [],
            });
            assert.deepEqual(directInvalidProtection, { status: "forbidden", reason: "scopes_invalid" });
            const invalidStrippedStore = {
              ...store,
              commitDocV2Batch: (input: Parameters<typeof store.commitDocV2Batch>[0]) =>
                store.commitDocV2Batch({
                  ...input,
                  actor: { ...input.actor, scopes: "artifacts:write" } as never,
                }),
            };
            const transactionInvalid = await persistDocV2DocumentBatch({
              store: invalidStrippedStore,
              artifactId,
              requestKey: "b6-scope-transaction-invalid",
              actor: validActor,
              operations: [insertOp(thirdNode, "TxInvalid", 2, 2)],
            });
            assert.equal(transactionInvalid.ok, false);
            if (!transactionInvalid.ok) {
              assert.equal(transactionInvalid.kind, "validation");
              assert.equal(transactionInvalid.reason, "scopes_invalid");
            }
            const finalState = await pool.query(
              `select
                 (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                 (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
                 (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq,
                 (select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as "protectedNodes"`,
              [artifactId],
            );
            assert.deepEqual(finalState.rows[0], { ops: 1, requests: 1, seq: 2, protectedNodes: [] });
          },
        );

        await t.test(
          "protected blocks reject agent direct and indirect changes, including tables and tab moves",
          async () => {
            const ownerId = await insertUser(pool, "B6 Protection Owner");
            const readerId = await insertUser(pool, "B6 Protection Reader");
            const artifactId = await insertArtifact(pool, ownerId);
            await insertTab(pool, artifactId, "main", 0);
            await insertTab(pool, artifactId, "t2", 1);
            await insertShare(pool, artifactId, ownerId, readerId, "reader");
            const protectedNode = nodeIdOf(2001);
            const freeNode = nodeIdOf(2002);
            const listNode = nodeIdOf(2003);
            const itemNode = nodeIdOf(2004);
            const childNode = nodeIdOf(2005);
            const tableNode = nodeIdOf(2006);
            const rowNode = nodeIdOf(2007);
            const headerNode = nodeIdOf(2008);
            const cellNode = nodeIdOf(2009);
            const targetNode = nodeIdOf(2010);
            const mainState = okState(
              rawState([
                paragraph(protectedNode, "Protegido"),
                paragraph(freeNode, "Libre"),
                list(listNode, itemNode, childNode, "Hijo"),
                table(tableNode, rowNode, headerNode, cellNode),
              ]),
            );
            const targetState = okState(rawState([paragraph(targetNode, "Destino")]));
            await insertDraft(pool, artifactId, "main", mainState, 1);
            await insertDraft(pool, artifactId, "t2", targetState, 1);

            const protectedResult = await updateDocV2ProtectedNodes({
              store,
              artifactId,
              actor: webActor(ownerId),
              tabId: "main",
              add: [protectedNode, childNode, cellNode],
              expectedSeq: 1,
            });
            assert.equal(protectedResult.ok, true, protectedResult.ok ? "" : protectedResult.reason);
            if (protectedResult.ok)
              assert.deepEqual(protectedResult.value.protectedNodes, [protectedNode, childNode, cellNode].sort());
            const invalidProtection = await updateDocV2ProtectedNodes({
              store,
              artifactId,
              actor: webActor(ownerId),
              tabId: "main",
              add: [nodeIdOf(2099)],
            });
            assert.equal(invalidProtection.ok, false);
            if (!invalidProtection.ok) assert.equal(invalidProtection.reason, "node_not_found");
            const agentProtection = await updateDocV2ProtectedNodes({
              store,
              artifactId,
              actor: mcpActor(ownerId),
              tabId: "main",
              remove: [protectedNode],
            });
            assert.equal(agentProtection.ok, false);
            if (!agentProtection.ok) {
              assert.equal(agentProtection.kind, "forbidden");
              assert.equal(agentProtection.reason, "agent_cannot_manage_protection");
            }
            const readerProtection = await updateDocV2ProtectedNodes({
              store,
              artifactId,
              actor: webActor(readerId),
              tabId: "main",
              add: [freeNode],
            });
            assert.equal(readerProtection.ok, false);
            if (!readerProtection.ok) assert.equal(readerProtection.reason, "artifact_forbidden");

            const blockedOperations: [string, DocV2DocumentOperation][] = [
              ["direct-edit", editNodeOp(protectedNode, 0, 3, "Cambio")],
              [
                "delete-node",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [{ op: "delete_node", node: { nodeId: protectedNode } }],
                },
              ],
              [
                "replace-node",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [
                    {
                      op: "replace_node",
                      node: { nodeId: protectedNode },
                      replacement: paragraph(protectedNode, "Reemplazo"),
                    },
                  ],
                },
              ],
              [
                "delete-ancestor",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [{ op: "delete_node", node: { nodeId: listNode } }],
                },
              ],
              [
                "set-attrs-ancestor",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [{ op: "set_attrs", node: { nodeId: listNode }, attrs: { nodeId: listNode } }],
                },
              ],
              [
                "table-row-delete",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [{ op: "delete_table_row", table: { nodeId: tableNode }, row: { nodeId: rowNode } }],
                },
              ],
              [
                "table-column-insert",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [
                    {
                      op: "insert_table_column",
                      table: { nodeId: tableNode },
                      index: 1,
                      column: { key: "c2", label: "C2", type: "text", formula: null },
                      cells: [
                        {
                          type: "tableHeader" as const,
                          attrs: { nodeId: nodeIdOf(2020) },
                          content: [paragraph(nodeIdOf(2021), "C2")],
                        },
                      ],
                    },
                  ],
                },
              ],
              [
                "move-protected-node",
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 1,
                  operations: [
                    {
                      op: "move_node",
                      node: { nodeId: protectedNode },
                      destination: { parent: "doc", index: 4 },
                    },
                  ],
                },
              ],
              [
                "move-between-tabs",
                {
                  kind: "move_between_tabs",
                  source: { tabId: "main", baseSeq: 1 },
                  target: { tabId: "t2", baseSeq: 1, destination: { parent: "doc", index: 1 } },
                  nodes: [{ nodeId: protectedNode }],
                },
              ],
            ];
            for (const [label, operation] of blockedOperations) {
              const result = await persistDocV2DocumentBatch({
                store,
                artifactId,
                requestKey: `b6-protected-${label}`,
                actor: mcpActor(ownerId, { sessionId: `mcp-${label}` }),
                operations: [operation],
              });
              assert.equal(result.ok, false, label);
              if (!result.ok) {
                assert.equal(result.kind, "operation_rejected", label);
                assert.equal(result.reason, "block_protected", label);
              }
            }
            const blockedState = await pool.query(
              `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 't2') as target_seq`,
              [artifactId],
            );
            assert.deepEqual(blockedState.rows[0], { ops: 0, requests: 0, seq: 1, target_seq: 1 });

            const freeEdit = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-protected-free-edit",
              actor: mcpActor(ownerId, { sessionId: "mcp-free" }),
              operations: [editNodeOp(freeNode, 0, 4, "Edit", 1)],
            });
            assert.equal(freeEdit.ok, true, freeEdit.ok ? "" : `${freeEdit.kind}/${freeEdit.reason}`);
            const humanEdit = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-protected-human-edit",
              actor: webActor(ownerId, "web-human"),
              operations: [editNodeOp(protectedNode, 0, 3, "Web", 2)],
            });
            assert.equal(humanEdit.ok, true, humanEdit.ok ? "" : `${humanEdit.kind}/${humanEdit.reason}`);
            const humanMove = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-protected-human-move",
              actor: webActor(ownerId, "web-move"),
              operations: [
                {
                  kind: "move_between_tabs",
                  source: { tabId: "main", baseSeq: 3 },
                  target: { tabId: "t2", baseSeq: 1, destination: { parent: "doc", index: 1 } },
                  nodes: [{ nodeId: protectedNode }],
                },
              ],
            });
            assert.equal(humanMove.ok, true, humanMove.ok ? "" : `${humanMove.kind}/${humanMove.reason}`);
            const drafts = await store.readDocV2Drafts({ artifactId });
            assert.deepEqual(
              drafts.drafts.find((draft) => draft.tabId === "main")?.protectedNodes,
              [childNode, cellNode].sort(),
            );
            assert.deepEqual(drafts.drafts.find((draft) => draft.tabId === "t2")?.protectedNodes, [protectedNode]);
          },
        );

        await t.test(
          "revocation inside the commit transaction blocks concurrent writes without side effects",
          async () => {
            const ownerId = await insertUser(pool, "B6 Revocation Owner");
            const editorId = await insertUser(pool, "B6 Revocation Editor");
            const artifactId = await insertArtifact(pool, ownerId);
            await insertTab(pool, artifactId, "main", 0);
            await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(nodeIdOf(3001), "Base")])), 1);
            await insertShare(pool, artifactId, ownerId, editorId, "editor");
            const locker = await pool.connect();
            try {
              await locker.query("BEGIN");
              await locker.query(`select "id" from artifacts where "id" = $1 for update`, [artifactId]);
              const pending = persistDocV2DocumentBatch({
                store,
                artifactId,
                requestKey: "b6-revocation-race",
                actor: mcpActor(editorId, { sessionId: "mcp-revocation" }),
                operations: [insertOp(nodeIdOf(3002), "Race", 1, 1)],
              });
              let waiting = false;
              for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 20));
                const blocked = await pool.query(
                  `select count(*)::int as count from pg_stat_activity
                 where datname = current_database() and wait_event_type = 'Lock' and query ilike '%artifacts%'`,
                );
                waiting = (blocked.rows[0]?.count ?? 0) > 0;
              }
              assert.equal(waiting, true, "the write transaction waits on the artifact lock");
              await locker.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
                artifactId,
                editorId,
              ]);
              await locker.query("COMMIT");
              const result = await pending;
              assert.equal(result.ok, false);
              if (!result.ok) {
                assert.equal(result.kind, "forbidden");
                assert.equal(result.reason, "artifact_forbidden");
              }
            } finally {
              await locker.query("ROLLBACK").catch(() => undefined);
              locker.release();
            }
            const state = await pool.query(
              `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq`,
              [artifactId],
            );
            assert.deepEqual(state.rows[0], { ops: 0, requests: 0, seq: 1 });
            const replay = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-revocation-race",
              actor: mcpActor(editorId, { sessionId: "mcp-revocation" }),
              operations: [insertOp(nodeIdOf(3002), "Race", 1, 1)],
            });
            assert.equal(replay.ok, false);
            if (!replay.ok) assert.equal(replay.reason, "artifact_forbidden");
          },
        );

        await t.test("concurrent protection changes force a retry instead of bypassing a block", async () => {
          const ownerId = await insertUser(pool, "B6 Protection Race");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          const nodeId = nodeIdOf(4001);
          await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(nodeId, "Texto")])), 1);
          const hold = await pool.connect();
          try {
            await hold.query("BEGIN");
            await hold.query(
              `update "documentDrafts" set "protectedNodes" = $2::jsonb where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId, JSON.stringify([nodeId])],
            );
            const pending = persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-protection-race",
              actor: mcpActor(ownerId, { sessionId: "mcp-protection-race" }),
              operations: [editNodeOp(nodeId, 0, 2, "Ed", 1)],
            });
            let waiting = false;
            for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
              await new Promise((resolve) => setTimeout(resolve, 20));
              const blocked = await pool.query(
                `select count(*)::int as count from pg_stat_activity
                 where datname = current_database() and wait_event_type = 'Lock' and query ilike '%documentDrafts%'`,
              );
              waiting = (blocked.rows[0]?.count ?? 0) > 0;
            }
            assert.equal(waiting, true, "the write transaction waits on the locked draft");
            await hold.query("COMMIT");
            const result = await pending;
            assert.equal(result.ok, false);
            if (!result.ok) {
              assert.equal(result.kind, "concurrent_edit");
              assert.equal(result.reason, "concurrent_edit");
            }
          } finally {
            await hold.query("ROLLBACK").catch(() => undefined);
            hold.release();
          }
          const after = await pool.query(
            `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq,
               (select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as "protectedNodes"`,
            [artifactId],
          );
          assert.equal(after.rows[0]?.ops, 0);
          assert.equal(after.rows[0]?.seq, 1);
          assert.deepEqual(after.rows[0]?.protectedNodes, [nodeId]);
          const retried = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "b6-protection-race-retry",
            actor: mcpActor(ownerId, { sessionId: "mcp-protection-race" }),
            operations: [editNodeOp(nodeId, 0, 2, "Ed", 1)],
          });
          assert.equal(retried.ok, false);
          if (!retried.ok) {
            assert.equal(retried.kind, "operation_rejected");
            assert.equal(retried.reason, "block_protected");
          }
        });

        await t.test(
          "simultaneous sessions keep one winner and authorized reads, logs and replays preserve provenance",
          async () => {
            const ownerId = await insertUser(pool, "B6 Sessions Owner");
            const readerId = await insertUser(pool, "B6 Sessions Reader");
            const outsiderId = await insertUser(pool, "B6 Sessions Outsider");
            const artifactId = await insertArtifact(pool, ownerId);
            await insertTab(pool, artifactId, "main", 0);
            await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(nodeIdOf(5001), "Base")])), 1);
            await insertShare(pool, artifactId, ownerId, readerId, "reader");

            const [first, second] = await Promise.all([
              persistDocV2DocumentBatch({
                store,
                artifactId,
                requestKey: "b6-session-web",
                actor: webActor(ownerId, "web-session-a"),
                operations: [insertOp(nodeIdOf(5002), "Web", 1, 1)],
              }),
              persistDocV2DocumentBatch({
                store,
                artifactId,
                requestKey: "b6-session-mcp",
                actor: mcpActor(ownerId, { sessionId: "mcp-session-a" }),
                operations: [insertOp(nodeIdOf(5003), "MCP", 1, 1)],
              }),
            ]);
            const wins = [first, second].filter((result) => result.ok);
            const losses = [first, second].filter((result) => !result.ok);
            assert.equal(wins.length, 1);
            assert.equal(losses.length, 1);
            const loss = losses[0];
            if (loss !== undefined && !loss.ok) assert.equal(loss.kind, "concurrent_edit");
            const winner = wins[0];
            assert.ok(winner !== undefined && winner.ok);
            if (winner === undefined || !winner.ok) return;
            const winningKey = winner.value.requestKey;
            const winnerActor =
              winningKey === "b6-session-web"
                ? webActor(ownerId, "web-session-a")
                : mcpActor(ownerId, { sessionId: "mcp-session-a" });

            const nextBase = 2;
            const webSecond = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-provenance-web",
              actor: webActor(ownerId, "web-session-b"),
              operations: [
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: nextBase,
                  operations: [
                    {
                      op: "insert_nodes",
                      parent: "doc",
                      index: 2,
                      nodes: [paragraph(nodeIdOf(5004), "Segunda persona")],
                    },
                  ],
                },
              ],
            });
            assert.equal(webSecond.ok, true, webSecond.ok ? "" : `${webSecond.kind}/${webSecond.reason}`);
            const mcpSecond = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-provenance-mcp",
              actor: mcpActor(ownerId, { sessionId: "mcp-session-b" }),
              operations: [
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 3,
                  operations: [
                    {
                      op: "insert_nodes",
                      parent: "doc",
                      index: 3,
                      nodes: [paragraph(nodeIdOf(5005), "MCP")],
                    },
                  ],
                },
              ],
            });
            assert.equal(mcpSecond.ok, true, mcpSecond.ok ? "" : `${mcpSecond.kind}/${mcpSecond.reason}`);

            const log = await readDocV2LogAuthorized({
              store,
              artifactId,
              actor: webActor(readerId, "reader-session"),
            });
            assert.equal(log.ok, true, log.ok ? "" : log.reason);
            if (!log.ok) return;
            assert.equal(log.value.entries.length, 3);
            const byKey = new Map(log.value.entries.map((entry) => [entry.idempotencyKey, entry] as const));
            const webEntry = log.value.entries.find(
              (entry) => entry.authorId === ownerId && entry.surface === "web" && entry.sessionId === "web-session-b",
            );
            const mcpEntry = log.value.entries.find(
              (entry) => entry.surface === "mcp" && entry.sessionId === "mcp-session-b",
            );
            assert.ok(webEntry !== undefined && mcpEntry !== undefined);
            assert.equal(webEntry?.authorKind, "person");
            assert.equal(webEntry?.incarnation, "web-session-b-incarnation");
            assert.equal(mcpEntry?.authorKind, "agent");
            assert.equal(mcpEntry?.incarnation, "mcp-session-b-incarnation");
            assert.match(mcpEntry?.idempotencyKey ?? "", /^doc2:/);
            assert.notEqual(webEntry?.transactionId, mcpEntry?.transactionId);
            assert.equal(byKey.size, 3);

            const outsiderLog = await readDocV2LogAuthorized({
              store,
              artifactId,
              actor: webActor(outsiderId),
            });
            assert.equal(outsiderLog.ok, false);
            if (!outsiderLog.ok) assert.equal(outsiderLog.kind, "forbidden");
            const noScopeLog = await readDocV2LogAuthorized({
              store,
              artifactId,
              actor: mcpActor(readerId, { scopes: ["artifacts:write"] }),
            });
            assert.equal(noScopeLog.ok, false);
            if (!noScopeLog.ok) assert.equal(noScopeLog.reason, "insufficient_scope");

            const replayed = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-provenance-mcp",
              actor: mcpActor(ownerId, { sessionId: "mcp-session-b" }),
              operations: [
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 3,
                  operations: [
                    {
                      op: "insert_nodes",
                      parent: "doc",
                      index: 3,
                      nodes: [paragraph(nodeIdOf(5005), "MCP")],
                    },
                  ],
                },
              ],
            });
            assert.equal(replayed.ok, true);
            if (replayed.ok) {
              assert.equal(replayed.value.replayed, true);
              assert.deepEqual({ ...replayed.value, replayed: false }, { ...mcpSecond.value, replayed: false });
            }
            const stored = await readDocV2RequestAuthorized({
              store,
              requestKey: "b6-provenance-mcp",
              actor: mcpActor(ownerId, { sessionId: "mcp-session-b" }),
            });
            assert.equal(stored.ok, true);
            if (stored.ok) {
              assert.equal(stored.value.record.authorId, ownerId);
              assert.equal(stored.value.record.surface, "mcp");
              assert.equal(stored.value.record.authorKind, "agent");
              assert.equal(stored.value.record.sessionId, "mcp-session-b");
              assert.equal(stored.value.record.incarnation, "mcp-session-b-incarnation");
            }
            const wrongChannel = await readDocV2RequestAuthorized({
              store,
              requestKey: "b6-provenance-mcp",
              actor: webActor(ownerId, "web-other"),
            });
            assert.equal(wrongChannel.ok, false);
            if (!wrongChannel.ok) assert.equal(wrongChannel.reason, "request_actor_mismatch");
            const wrongUser = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-provenance-mcp",
              actor: mcpActor(readerId),
              operations: [],
            } as never);
            assert.equal(wrongUser.ok, false);
            if (!wrongUser.ok) assert.equal(wrongUser.kind, "validation");
            const replayByOther = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "b6-provenance-mcp",
              actor: webActor(ownerId, "web-other"),
              operations: [
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 3,
                  operations: [
                    {
                      op: "insert_nodes",
                      parent: "doc",
                      index: 3,
                      nodes: [paragraph(nodeIdOf(5005), "MCP")],
                    },
                  ],
                },
              ],
            });
            assert.equal(replayByOther.ok, false);
            if (!replayByOther.ok) assert.equal(replayByOther.reason, "request_payload_mismatch");
            const counts = await pool.query(
              `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq`,
              [artifactId],
            );
            assert.deepEqual(counts.rows[0], { ops: 3, requests: 3, seq: 4 });
            assert.equal(winnerActor.authorId, ownerId);
          },
        );
      } finally {
        await database.close().catch(() => undefined);
      }
    });
  },
);
