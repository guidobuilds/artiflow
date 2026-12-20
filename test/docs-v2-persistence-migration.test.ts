import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { validateDocV2State, type DocV2ParagraphNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";
import { readDocStructured } from "@artiflow/domain/doc-readers";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import {
  createDocV2OperationApplier,
  persistDocV2DocumentBatch,
  type DocV2Actor,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { applyOperations, openDraft, restoreDocument, textAt } from "../apps/api/src/domain/documents/service.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const rawState = (content: unknown[], formatVersion = 2): Record<string, unknown> => ({
  formatVersion,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const paragraph = (nodeId: string, value: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text: value }],
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const nodeAnchor = (id: string, tabId: string, nodeId: string): DocV2Anchor => ({
  id,
  type: "comment",
  tabId,
  target: { kind: "node", nodeId },
});

const stagedBeforePersistence = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-b4-migrations-"));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((entry) => entry.idx < 35);
  writeFileSync(journalPath, JSON.stringify(journal));
  for (const [sqlName, snapshotName] of [
    ["0035_docs_v2_persistence.sql", "0035_snapshot.json"],
    ["0036_docs_v2_constraints_hardening.sql", "0036_snapshot.json"],
  ] as const) {
    rmSync(join(folder, sqlName), { force: true });
    rmSync(join(folder, "meta", snapshotName), { force: true });
  }
  return folder;
};

const expectSqlState = (query: Promise<unknown>, code: string): Promise<void> =>
  assert.rejects(query, (error: { code?: string }) => {
    assert.equal(error.code, code, `expected SQLSTATE ${code}`);
    return true;
  });

const assertLoopback = (): URL => {
  const url = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the persistence test needs a disposable loopback database",
  );
  return url;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string; name: string }) => Promise<void>,
): Promise<void> => {
  const raw = assertLoopback();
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
    "B4 persistence",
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
  options: { formatVersion?: number; anchors?: DocV2Anchor[] } = {},
): Promise<void> => {
  const anchors = options.anchors ?? [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap")
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)`,
    [
      artifactId,
      tabId,
      seq,
      options.formatVersion ?? 2,
      JSON.stringify(state),
      JSON.stringify(anchors),
      JSON.stringify(buildAnchorMap(anchors)),
    ],
  );
};

const seedRevision = async (
  pool: Pool,
  artifactId: string,
  tabId: string,
  seq: number,
  state?: DocV2State,
): Promise<string> => {
  const id = randomUUID();
  const bytes = Buffer.from(state === undefined ? `# ${tabId}\n` : JSON.stringify(state), "utf8");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const storageKey = `artifacts/${randomUUID()}`;
  await pool.query(
    `insert into "artifactRevisions"
       ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey")
     values ($1, $2, $3, 1, $4, 0, $5, $6, $7, $8)`,
    [id, artifactId, tabId, state === undefined ? 1 : 2, seq, bytes.length, sha, storageKey],
  );
  if (state !== undefined) {
    await pool.query(
      `update "documentTabs" set "publishedSeq" = $3, "currentRevisionId" = $4 where "artifactId" = $1 and "tabId" = $2`,
      [artifactId, tabId, seq, id],
    );
  }
  return id;
};

const actorOf = (authorId: string, overrides: Partial<DocV2Actor> = {}): DocV2Actor => ({
  authorId,
  authorKind: "agent",
  surface: "mcp",
  sessionId: "session-mcp-1",
  incarnation: "incarnation-1",
  scopes: ["artifacts:read", "artifacts:write"],
  ...overrides,
});

const moveOperation = (
  sourceTab: string,
  targetTab: string,
  sourceBase: number,
  targetBase: number,
  nodeId: string,
  index = 0,
): DocV2DocumentOperation => ({
  kind: "move_between_tabs",
  source: { tabId: sourceTab, baseSeq: sourceBase },
  target: { tabId: targetTab, baseSeq: targetBase, destination: { parent: "doc", index } },
  nodes: [{ nodeId }],
});

const pointersOf = async (pool: Pool, artifactId: string) => {
  const artifact = await pool.query(`select "currentRevisionId", "publishedSeq" from artifacts where "id" = $1`, [
    artifactId,
  ]);
  const tabs = await pool.query(
    `select "tabId", "currentRevisionId", "publishedSeq" from "documentTabs" where "artifactId" = $1 order by "tabId"`,
    [artifactId],
  );
  return { artifact: artifact.rows[0], tabs: tabs.rows };
};

test(
  "the 0035 migration applies over v1 and v2 rows and enforces persistence constraints",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b4_migration", async ({ url }) => {
      const staged = stagedBeforePersistence();
      const database = createDatabase(url);
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: staged });
        const ownerId = await insertUser(database.pool, "B4 Migration");
        const artifactId = await insertArtifact(database.pool, ownerId);
        const v1State = { formatVersion: 1, text: "# Documento v1\n" };
        const v2State = okState(rawState([paragraph(nodeIdOf(1), "V2")]));
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'main', 1, 1, $2::jsonb)`,
          [artifactId, JSON.stringify(v1State)],
        );
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 't2', 2, 2, $2::jsonb)`,
          [artifactId, JSON.stringify(v2State)],
        );
        await database.pool.query(
          `insert into "documentOperations"
             ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
           values ($1, 'main', 1, 0, 'person', $2, $3::jsonb, 'applied', 'b4-v1-op')`,
          [artifactId, ownerId, JSON.stringify([{ op: "replace_document", text: "# Documento v1\n" }])],
        );
        await database.pool.query(
          `insert into "documentBlocks"
             ("artifactId", "tabId", "blockId", "kind", "ordinal", "line", "endLine", "hash", "seq", "rev")
           values ($1, 'main', 'b_12345678', 'paragraph', 0, 1, 1, '0123456789abcdef', 1, 1)`,
          [artifactId],
        );

        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });

        const drafts = await database.pool.query(
          `select "tabId", "formatVersion", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
          [artifactId],
        );
        assert.equal(drafts.rows.length, 2);
        assert.deepEqual(drafts.rows[0]?.state, v1State);
        assert.deepEqual(drafts.rows[0]?.anchors, []);
        assert.deepEqual(drafts.rows[0]?.anchorMap, {});
        assert.deepEqual(drafts.rows[1]?.state, v2State);
        assert.deepEqual(drafts.rows[1]?.anchors, []);
        assert.deepEqual(drafts.rows[1]?.anchorMap, {});

        const operations = await database.pool.query(
          `select "idempotencyKey", "ops", "surface", "transactionId", "sessionId", "incarnation"
           from "documentOperations" where "artifactId" = $1 order by "idempotencyKey"`,
          [artifactId],
        );
        assert.equal(operations.rows.length, 1);
        assert.deepEqual(operations.rows[0]?.ops, [{ op: "replace_document", text: "# Documento v1\n" }]);
        assert.equal(operations.rows[0]?.surface, null);
        assert.equal(operations.rows[0]?.transactionId, null);
        const block = await database.pool.query(
          `select "blockId", "hash" from "documentBlocks" where "artifactId" = $1`,
          [artifactId],
        );
        assert.deepEqual(block.rows, [{ blockId: "b_12345678", hash: "0123456789abcdef" }]);

        await expectSqlState(
          database.pool.query(
            `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors")
             values ($1, 'bad-anchors', 0, 2, $2::jsonb, '{}'::jsonb)`,
            [artifactId, JSON.stringify(v2State)],
          ),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchorMap")
             values ($1, 'bad-map', 0, 2, $2::jsonb, '[]'::jsonb)`,
            [artifactId, JSON.stringify(v2State)],
          ),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentOperations"
               ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey", "surface")
             values ($1, 'main', 9, 1, 'person', $2, '[]'::jsonb, 'applied', 'b4-bad-surface', 'cli')`,
            [artifactId, ownerId],
          ),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentOperations"
               ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
             values ($1, 't2', 2, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b4-v2-missing-provenance')`,
            [artifactId, ownerId],
          ),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentOperations"
               ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey",
                "surface", "transactionId", "sessionId", "incarnation")
             values ($1, 't2', 3, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b4-v2-missing-digest',
                     'mcp', 'doc2-tx:x', 'sess', 'inc')`,
            [artifactId, ownerId],
          ),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentOperations"
               ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey",
                "payloadDigest", "surface", "transactionId", "sessionId", "incarnation")
             values ($1, 't2', 4, 1, 'agent', $2, '{"schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b4-missing-format',
                     $3, 'mcp', 'doc2-tx:y', 'sess', 'inc')`,
            [artifactId, ownerId, "c".repeat(64)],
          ),
          "23514",
        );
        await database.pool.query(
          `insert into "documentOperations"
             ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey",
              "payloadDigest", "surface", "transactionId", "sessionId", "incarnation")
           values ($1, 't2', 2, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b4-v2-valid',
                   $3, 'mcp', 'doc2-tx:valid', 'sess', 'inc')`,
          [artifactId, ownerId, "d".repeat(64)],
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
             values ($1, 'missing-kind', 0, 2, '{"formatVersion":2,"doc":{"type":"doc","attrs":{"schemaVersion":1},"content":[]}}'::jsonb)`,
            [artifactId],
          ),
          "23514",
        );
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'design-v2', 0, 2, '{"formatVersion":2,"scene":{"formatVersion":2,"pages":[],"frames":[]}}'::jsonb)`,
          [artifactId],
        );
        await database.pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'v1-extra', 0, 1, '{"text":"v1"}'::jsonb)`,
          [artifactId],
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentV2Requests"
               ("requestKey", "artifactId", "requestDigest", "authorId", "authorKind", "surface", "sessionId", "incarnation", "transactionIds", "result")
             values ('bad-digest', $1, 'not-hex', $2, 'person', 'web', 'sess', 'inc', '[]'::jsonb, '{}'::jsonb)`,
            [artifactId, ownerId],
          ),
          "23514",
        );
        const conversionMap = {
          formatVersion: 1,
          kind: "doc-v2-conversion-map",
          schemaVersion: 1,
          artifactId,
          tabs: {
            main: {
              origin: "gfm-markdown",
              source: {
                encoding: "base64",
                bytesBase64: Buffer.from("# v1\n").toString("base64"),
                sha256: createHash("sha256").update("# v1\n").digest("hex"),
                byteLength: 5,
              },
              boundary: { sourceSeq: 1, boundarySeq: 1 },
              legacy: { bToN: { b_12345678: nodeIdOf(1) }, nToB: { [nodeIdOf(1)]: "b_12345678" }, nodeIds: [] },
            },
          },
        };
        await expectSqlState(
          database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, '{}'::jsonb)`, [
            artifactId,
          ]),
          "23514",
        );
        await expectSqlState(
          database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, $2::jsonb)`, [
            artifactId,
            JSON.stringify({ ...conversionMap, artifactId: undefined }),
          ]),
          "23514",
        );
        await expectSqlState(
          database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, $2::jsonb)`, [
            artifactId,
            JSON.stringify({ ...conversionMap, tabs: undefined }),
          ]),
          "23514",
        );
        await expectSqlState(
          database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, $2::jsonb)`, [
            artifactId,
            JSON.stringify({ ...conversionMap, artifactId: "other-artifact" }),
          ]),
          "23514",
        );
        await expectSqlState(
          database.pool.query(
            `insert into "documentConversionMaps" ("artifactId", "formatVersion", "map") values ($1, 2, $2::jsonb)`,
            [artifactId, JSON.stringify(conversionMap)],
          ),
          "23514",
        );
        await database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, $2::jsonb)`, [
          artifactId,
          JSON.stringify(conversionMap),
        ]);
        await expectSqlState(
          database.pool.query(`insert into "documentConversionMaps" ("artifactId", "map") values ($1, $2::jsonb)`, [
            artifactId,
            JSON.stringify(conversionMap),
          ]),
          "23505",
        );
      } finally {
        rmSync(staged, { recursive: true, force: true });
        await database.close().catch(() => undefined);
      }
    });
  },
);

test(
  "doc v2 persistence stores batches atomically with durable replay, locks, permissions and readers on a disposable postgres",
  { skip: SKIP, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("b4_persistence", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      const store = postgresDocV2Store(database);
      try {
        await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });

        await t.test("move writes both drafts, anchors, indices, logs, request and provenance atomically", async () => {
          const ownerId = await insertUser(pool, "B4 Owner Move");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          await insertTab(pool, artifactId, "t2", 1);
          const mainId = nodeIdOf(1);
          const movedId = nodeIdOf(2);
          const targetId = nodeIdOf(50);
          const mainState = okState(rawState([paragraph(mainId, "Uno"), paragraph(movedId, "Mover")]));
          const targetState = okState(rawState([paragraph(targetId, "Destino")]));
          const mainAnchors = [nodeAnchor("moved-node", "main", movedId), nodeAnchor("stay-node", "main", mainId)];
          const targetAnchors = [nodeAnchor("target-node", "t2", targetId)];
          await insertDraft(pool, artifactId, "main", mainState, 7, { anchors: mainAnchors });
          await insertDraft(pool, artifactId, "t2", targetState, 3, { anchors: targetAnchors });
          const mainRevision = await seedRevision(pool, artifactId, "main", 1);
          const targetRevision = await seedRevision(pool, artifactId, "t2", 1);
          await pool.query(
            `update "documentTabs" set "publishedSeq" = 1, "currentRevisionId" = $2 where "artifactId" = $1 and "tabId" = 't2'`,
            [artifactId, targetRevision],
          );
          await pool.query(`update artifacts set "currentRevisionId" = $2, "publishedSeq" = 1 where "id" = $1`, [
            artifactId,
            mainRevision,
          ]);
          const pointersBefore = await pointersOf(pool, artifactId);
          const actor = actorOf(ownerId, {
            surface: "mcp",
            authorKind: "agent",
            sessionId: "mcp-session-9",
            incarnation: "inc-9",
          });

          const result = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-move-1",
            actor,
            operations: [moveOperation("main", "t2", 7, 3, movedId)],
            now: new Date("2026-12-20T10:00:00.000Z"),
          });
          assert.equal(result.ok, true, result.ok ? "" : `${result.kind}/${result.reason}`);
          if (!result.ok) return;
          assert.equal(result.value.replayed, false);
          assert.deepEqual(result.value.affectedTabIds, ["main", "t2"]);
          assert.equal(result.value.logs.length, 2);
          const sourceLog = result.value.logs.find((entry) => entry.tabId === "main");
          const targetLog = result.value.logs.find((entry) => entry.tabId === "t2");
          assert.ok(sourceLog !== undefined && targetLog !== undefined);
          assert.notEqual(sourceLog.idempotencyKey, targetLog.idempotencyKey);
          assert.equal(sourceLog.transactionId, targetLog.transactionId);
          assert.equal(sourceLog.seq, 8);
          assert.equal(targetLog.seq, 4);

          const drafts = await pool.query(
            `select "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "updatedByUserId"
             from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
            [artifactId],
          );
          assert.equal(drafts.rows.length, 2);
          assert.equal(drafts.rows[0]?.seq, 8);
          assert.equal(drafts.rows[0]?.formatVersion, 2);
          assert.equal(drafts.rows[0]?.updatedByUserId, ownerId);
          assert.deepEqual(drafts.rows[0]?.anchors, [nodeAnchor("stay-node", "main", mainId)]);
          assert.deepEqual(drafts.rows[0]?.anchorMap, buildAnchorMap([nodeAnchor("stay-node", "main", mainId)]));
          assert.equal(drafts.rows[1]?.seq, 4);
          assert.equal(drafts.rows[1]?.updatedByUserId, ownerId);
          assert.ok(drafts.rows[1] !== undefined);
          assert.deepEqual((drafts.rows[1].anchors as DocV2Anchor[]).map((anchor) => anchor.id).sort(), [
            "moved-node",
            "target-node",
          ]);
          assert.deepEqual(
            drafts.rows[1]?.anchorMap,
            buildAnchorMap([nodeAnchor("moved-node", "t2", movedId), nodeAnchor("target-node", "t2", targetId)]),
          );
          const sourceRow = result.value.tabs.find((tab) => tab.tabId === "main");
          assert.deepEqual(drafts.rows[0]?.state, (await store.readDocV2Drafts({ artifactId })).drafts[0]?.state);
          assert.equal(sourceRow?.digest, result.value.tabs.find((tab) => tab.tabId === "main")?.digest);

          const operations = await pool.query(
            `select "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "payloadDigest", "result",
                    "idempotencyKey", "surface", "transactionId", "sessionId", "incarnation"
             from "documentOperations" where "artifactId" = $1 order by "tabId", "seq"`,
            [artifactId],
          );
          assert.equal(operations.rows.length, 2);
          const sourceRowOp = operations.rows.find((row) => row.tabId === "main");
          const targetRowOp = operations.rows.find((row) => row.tabId === "t2");
          assert.ok(sourceRowOp !== undefined && targetRowOp !== undefined);
          assert.equal(sourceRowOp.authorKind, "agent");
          assert.equal(sourceRowOp.authorId, ownerId);
          assert.equal(sourceRowOp.surface, "mcp");
          assert.equal(sourceRowOp.sessionId, "mcp-session-9");
          assert.equal(sourceRowOp.incarnation, "inc-9");
          assert.equal(sourceRowOp.result, "applied");
          assert.equal(sourceRowOp.transactionId, targetRowOp.transactionId);
          assert.notEqual(sourceRowOp.idempotencyKey, targetRowOp.idempotencyKey);
          assert.equal(sourceRowOp.ops.opFormat, "doc-v2");
          assert.equal(sourceRowOp.ops.schemaVersion, 1);
          assert.equal(sourceRowOp.ops.ops[0]?.op, "delete_node");
          assert.equal(targetRowOp.ops.ops[0]?.op, "insert_nodes");

          const requests = await pool.query(
            `select "requestKey", "requestDigest", "authorId", "authorKind", "surface", "sessionId", "incarnation", "transactionIds", "result"
             from "documentV2Requests" where "requestKey" = 'req-b4-move-1'`,
          );
          assert.equal(requests.rows.length, 1);
          assert.equal(requests.rows[0]?.authorId, ownerId);
          assert.equal(requests.rows[0]?.authorKind, "agent");
          assert.equal(requests.rows[0]?.surface, "mcp");
          assert.equal(requests.rows[0]?.sessionId, "mcp-session-9");
          assert.equal(requests.rows[0]?.incarnation, "inc-9");
          assert.deepEqual(requests.rows[0]?.transactionIds, result.value.transactionIds);
          assert.deepEqual(requests.rows[0]?.result, {
            tabs: result.value.tabs,
            affectedTabIds: result.value.affectedTabIds,
            logs: result.value.logs,
            transactionIds: result.value.transactionIds,
            documentDigest: result.value.documentDigest,
          });
          assert.deepEqual(await pointersOf(pool, artifactId), pointersBefore);
          const v1Counts = await pool.query(
            `select (select count(*)::int from "documentBlocks" where "artifactId" = $1) as blocks,
                    (select count(*)::int from "documentSuggestionOps" s join "documentSuggestions" d on d.id = s."suggestionId" where d."artifactId" = $1) as suggestions`,
            [artifactId],
          );
          assert.deepEqual(v1Counts.rows[0], { blocks: 0, suggestions: 0 });

          const replay = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-move-1",
            actor,
            operations: [moveOperation("main", "t2", 7, 3, movedId)],
            now: new Date("2026-12-20T10:01:00.000Z"),
          });
          assert.equal(replay.ok, true, replay.ok ? "" : `${replay.kind}/${replay.reason}`);
          if (!replay.ok) return;
          assert.equal(replay.value.replayed, true);
          assert.deepEqual({ ...replay.value, replayed: false }, result.value);
          const countsAfterReplay = await pool.query(
            `select (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                    (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests`,
            [artifactId],
          );
          assert.deepEqual(countsAfterReplay.rows[0], { ops: 2, requests: 1 });
          assert.equal(
            (
              await pool.query(`select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`, [
                artifactId,
              ])
            ).rows[0]?.seq,
            8,
          );

          const changedPayload = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-move-1",
            actor,
            operations: [moveOperation("main", "t2", 7, 3, movedId, 1)],
          });
          assert.equal(changedPayload.ok, false);
          if (!changedPayload.ok) {
            assert.equal(changedPayload.kind, "operation_rejected");
            assert.equal(changedPayload.reason, "request_payload_mismatch");
          }
          const changedActor = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-move-1",
            actor: { ...actor, surface: "web" },
            operations: [moveOperation("main", "t2", 7, 3, movedId)],
          });
          assert.equal(changedActor.ok, false);
          if (!changedActor.ok) {
            assert.equal(changedActor.kind, "operation_rejected");
            assert.equal(changedActor.reason, "request_payload_mismatch");
          }
          const stale = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-move-stale",
            actor,
            operations: [moveOperation("main", "t2", 7, 3, movedId)],
          });
          assert.equal(stale.ok, false);
          if (!stale.ok) {
            assert.equal(stale.kind, "concurrent_edit");
            assert.equal(stale.reason, "concurrent_edit");
            assert.equal(stale.currentSourceSeq, 8);
            assert.equal(stale.currentTargetSeq, 4);
          }
          const countsAfterRejects = await pool.query(
            `select (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                    (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests`,
            [artifactId],
          );
          assert.deepEqual(countsAfterRejects.rows[0], { ops: 2, requests: 1 });
        });

        await t.test("copy only writes the destination and legacy v1 writers stay isolated", async () => {
          const ownerId = await insertUser(pool, "B4 Copy");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          await insertTab(pool, artifactId, "t2", 1);
          const sourceId = nodeIdOf(10);
          const copiedId = nodeIdOf(20);
          const targetId = nodeIdOf(30);
          const sourceState = okState(rawState([paragraph(sourceId, "Origen")]));
          const targetState = okState(rawState([paragraph(targetId, "Destino")]));
          const sourceAnchors = [nodeAnchor("source-anchor", "main", sourceId)];
          await insertDraft(pool, artifactId, "main", sourceState, 5, { anchors: sourceAnchors });
          await insertDraft(pool, artifactId, "t2", targetState, 2);
          const sourceBefore = await pool.query(
            `select * from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          const result = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-copy-1",
            actor: actorOf(ownerId, {
              authorKind: "person",
              surface: "plugin",
              sessionId: "plugin-session",
              incarnation: "plugin-inc",
            }),
            operations: [
              {
                kind: "copy_between_tabs",
                source: { tabId: "main", baseSeq: 5, node: { nodeId: sourceId } },
                target: { tabId: "t2", baseSeq: 2, destination: { parent: "doc", index: 1 } },
                idMap: { [sourceId]: copiedId },
              },
            ],
          });
          assert.equal(result.ok, true, result.ok ? "" : `${result.kind}/${result.reason}`);
          if (!result.ok) return;
          assert.deepEqual(result.value.affectedTabIds, ["t2"]);
          assert.equal(result.value.logs.length, 1);
          assert.equal(result.value.logs[0]?.tabId, "t2");
          const sourceAfter = await pool.query(
            `select * from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(sourceAfter.rows[0], sourceBefore.rows[0]);
          const targetAfter = await pool.query(
            `select "seq", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 and "tabId" = 't2'`,
            [artifactId],
          );
          assert.equal(targetAfter.rows[0]?.seq, 3);
          assert.deepEqual(targetAfter.rows[0]?.anchors, []);
          assert.deepEqual(targetAfter.rows[0]?.anchorMap, {});
          const operations = await pool.query(
            `select "tabId", "seq", "surface", "authorKind", "transactionId", "ops" from "documentOperations" where "artifactId" = $1`,
            [artifactId],
          );
          assert.equal(operations.rows.length, 1);
          assert.equal(operations.rows[0]?.tabId, "t2");
          assert.equal(operations.rows[0]?.seq, 3);
          assert.equal(operations.rows[0]?.surface, "plugin");
          assert.equal(operations.rows[0]?.authorKind, "person");
          assert.equal(operations.rows[0]?.ops.ops[0]?.op, "insert_nodes");
          const v1Counts = await pool.query(
            `select (select count(*)::int from "documentBlocks" where "artifactId" = $1) as blocks,
                    (select count(*)::int from "documentSuggestionOps" s join "documentSuggestions" d on d.id = s."suggestionId" where d."artifactId" = $1) as suggestions`,
            [artifactId],
          );
          assert.deepEqual(v1Counts.rows[0], { blocks: 0, suggestions: 0 });
          const v1Refusal = await applyOperations({
            store: drizzleDocumentStore(database),
            artifactStore: memoryStore().store,
            artifactId,
            tabId: "main",
            authorKind: "person",
            authorId: ownerId,
            baseSeq: 5,
            idempotencyKey: "req-b4-v1-on-v2",
            ops: [{ op: "replace_document", text: "# v1" }] as never,
          });
          assert.equal(v1Refusal.ok, false);
          if (!v1Refusal.ok) {
            assert.equal(v1Refusal.kind, "operation_rejected");
            assert.equal(v1Refusal.reason, "version_mismatch");
            assert.equal(v1Refusal.expectedFormatVersion, 1);
            assert.equal(v1Refusal.actualFormatVersion, 2);
          }
          const sourceAfterRefusal = await pool.query(
            `select * from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(sourceAfterRefusal.rows[0], sourceBefore.rows[0]);
        });

        await t.test(
          "v1 and unknown versions, client limits, invalid server limits and missing drafts fail typed without writes",
          async () => {
            const ownerId = await insertUser(pool, "B4 Guards");
            const operation: DocV2DocumentOperation = {
              kind: "tab_batch",
              tabId: "main",
              baseSeq: 1,
              operations: [{ op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(99), "Nuevo")] }],
            };

            const v1Artifact = await insertArtifact(pool, ownerId);
            await insertTab(pool, v1Artifact, "main", 0);
            await insertDraft(pool, v1Artifact, "main", { formatVersion: 1, text: "# v1" }, 1, { formatVersion: 1 });
            const v1Attempt = await persistDocV2DocumentBatch({
              store,
              artifactId: v1Artifact,
              requestKey: "req-b4-v1",
              actor: actorOf(ownerId),
              operations: [operation],
            });
            assert.equal(v1Attempt.ok, false);
            if (!v1Attempt.ok) {
              assert.equal(v1Attempt.kind, "operation_rejected");
              assert.equal(v1Attempt.reason, "version_mismatch");
              assert.equal(v1Attempt.expectedFormatVersion, 2);
              assert.equal(v1Attempt.actualFormatVersion, 1);
            }

            const unknownArtifact = await insertArtifact(pool, ownerId);
            await insertTab(pool, unknownArtifact, "main", 0);
            await insertDraft(pool, unknownArtifact, "main", rawState([paragraph(nodeIdOf(1), "Uno")], 3), 1);
            const unknownAttempt = await persistDocV2DocumentBatch({
              store,
              artifactId: unknownArtifact,
              requestKey: "req-b4-unknown",
              actor: actorOf(ownerId),
              operations: [operation],
            });
            assert.equal(unknownAttempt.ok, false);
            if (!unknownAttempt.ok) {
              assert.equal(unknownAttempt.kind, "operation_rejected");
              assert.equal(unknownAttempt.reason, "unsupported_document_version");
            }

            const missingArtifact = await insertArtifact(pool, ownerId);
            await insertTab(pool, missingArtifact, "main", 0);
            const missingAttempt = await persistDocV2DocumentBatch({
              store,
              artifactId: missingArtifact,
              requestKey: "req-b4-missing",
              actor: actorOf(ownerId),
              operations: [operation],
            });
            assert.equal(missingAttempt.ok, false);
            if (!missingAttempt.ok) {
              assert.equal(missingAttempt.kind, "not_found");
              assert.equal(missingAttempt.reason, "draft_not_found");
            }

            const guardArtifact = await insertArtifact(pool, ownerId);
            await insertTab(pool, guardArtifact, "main", 0);
            await insertDraft(pool, guardArtifact, "main", okState(rawState([paragraph(nodeIdOf(1), "Uno")])), 1);
            const clientLimits = await persistDocV2DocumentBatch({
              store,
              artifactId: guardArtifact,
              requestKey: "req-b4-client-limits",
              actor: actorOf(ownerId),
              operations: [operation],
              limits: { maxOpsPerBatch: 1000 },
            } as never);
            assert.equal(clientLimits.ok, false);
            if (!clientLimits.ok) {
              assert.equal(clientLimits.kind, "validation");
              assert.equal(clientLimits.reason, "client_limits_not_allowed");
            }
            const tooMany = await persistDocV2DocumentBatch({
              store,
              artifactId: guardArtifact,
              requestKey: "req-b4-too-many",
              actor: actorOf(ownerId),
              operations: Array.from({ length: 51 }, () => operation),
            });
            assert.equal(tooMany.ok, false);
            if (!tooMany.ok) {
              assert.equal(tooMany.kind, "operation_rejected");
              assert.equal(tooMany.reason, "limit_exceeded");
            }
            const invalidServerLimits = await persistDocV2DocumentBatch(
              {
                store,
                artifactId: guardArtifact,
                requestKey: "req-b4-invalid-server",
                actor: actorOf(ownerId),
                operations: [operation],
              },
              { serverLimits: { maxOpsPerBatch: 0 } },
            );
            assert.equal(invalidServerLimits.ok, false);
            if (!invalidServerLimits.ok) {
              assert.equal(invalidServerLimits.kind, "error");
              assert.equal(invalidServerLimits.reason, "doc_v2_limits_invalid");
            }
            const invalidActor = await persistDocV2DocumentBatch({
              store,
              artifactId: guardArtifact,
              requestKey: "req-b4-bad-actor",
              actor: { ...actorOf(ownerId), sessionId: "" },
              operations: [operation],
            });
            assert.equal(invalidActor.ok, false);
            if (!invalidActor.ok) assert.equal(invalidActor.reason, "session_id_required");
            const counts = await pool.query(
              `select
               (select count(*)::int from "documentOperations" where "artifactId" = any($1::text[])) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = any($1::text[])) as requests,
               (select "seq" from "documentDrafts" where "artifactId" = $2 and "tabId" = 'main') as seq`,
              [[v1Artifact, unknownArtifact, missingArtifact, guardArtifact], guardArtifact],
            );
            assert.deepEqual(counts.rows[0], { ops: 0, requests: 0, seq: 1 });
          },
        );

        await t.test(
          "opposite concurrent moves serialize with deterministic locks and one typed conflict",
          async () => {
            const ownerId = await insertUser(pool, "B4 Concurrency");
            for (let round = 0; round < 3; round += 1) {
              const artifactId = await insertArtifact(pool, ownerId);
              await insertTab(pool, artifactId, "a", 0);
              await insertTab(pool, artifactId, "b", 1);
              const nodeA = nodeIdOf(100 + round);
              const nodeB = nodeIdOf(200 + round);
              await insertDraft(pool, artifactId, "a", okState(rawState([paragraph(nodeA, "A")])), 5);
              await insertDraft(pool, artifactId, "b", okState(rawState([paragraph(nodeB, "B")])), 5);
              const actor = actorOf(ownerId);
              const [first, second] = await Promise.all([
                persistDocV2DocumentBatch({
                  store,
                  artifactId,
                  requestKey: `req-b4-opp-a-${round}`,
                  actor,
                  operations: [moveOperation("a", "b", 5, 5, nodeA, 1)],
                }),
                persistDocV2DocumentBatch({
                  store,
                  artifactId,
                  requestKey: `req-b4-opp-b-${round}`,
                  actor,
                  operations: [moveOperation("b", "a", 5, 5, nodeB, 1)],
                }),
              ]);
              const successes = [first, second].filter((result) => result.ok);
              const failures = [first, second].filter((result) => !result.ok);
              assert.equal(successes.length, 1, `round ${round} must have one winner`);
              assert.equal(failures.length, 1, `round ${round} must have one loser`);
              const failure = failures[0];
              if (failure !== undefined && !failure.ok) {
                assert.equal(failure.kind, "concurrent_edit", `round ${round}`);
                assert.equal(failure.reason, "concurrent_edit", `round ${round}`);
                assert.equal(failure.currentSourceSeq, 6, `round ${round} source seq`);
                assert.equal(failure.currentTargetSeq, 6, `round ${round} target seq`);
              }
              const drafts = await pool.query(
                `select "tabId", "seq" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
                [artifactId],
              );
              assert.deepEqual(drafts.rows, [
                { tabId: "a", seq: 6 },
                { tabId: "b", seq: 6 },
              ]);
              const counts = await pool.query(
                `select
                 (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                 (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests`,
                [artifactId],
              );
              assert.deepEqual(counts.rows[0], { ops: 2, requests: 1 }, `round ${round}`);
            }
          },
        );

        await t.test("an intermediate database failure rolls back every write and the retry succeeds", async () => {
          const ownerId = await insertUser(pool, "B4 Rollback");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "a", 0);
          await insertTab(pool, artifactId, "b", 1);
          const nodeA = nodeIdOf(301);
          const nodeB = nodeIdOf(302);
          const stateA = okState(rawState([paragraph(nodeA, "A")]));
          const stateB = okState(rawState([paragraph(nodeB, "B")]));
          await insertDraft(pool, artifactId, "a", stateA, 4);
          await insertDraft(pool, artifactId, "b", stateB, 4);
          const before = await pool.query(
            `select "tabId", "seq", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
            [artifactId],
          );
          await pool.query(`drop trigger if exists b4_fail_draft_trigger on "documentDrafts"`);
          await pool.query(`drop function if exists b4_fail_draft_update()`);
          await pool.query(
            `create function b4_fail_draft_update() returns trigger as $$
             begin
               if new."tabId" = 'b' then raise exception 'b4 injected failure'; end if;
               return new;
             end;
             $$ language plpgsql`,
          );
          await pool.query(
            `create trigger b4_fail_draft_trigger before update on "documentDrafts"
             for each row execute function b4_fail_draft_update()`,
          );
          try {
            const failed = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "req-b4-rollback",
              actor: actorOf(ownerId),
              operations: [moveOperation("a", "b", 4, 4, nodeA, 1)],
            });
            assert.equal(failed.ok, false);
            if (!failed.ok) {
              assert.equal(failed.kind, "error");
              assert.equal(failed.reason, "doc_v2_commit_failed");
            }
            const afterFailure = await pool.query(
              `select "tabId", "seq", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
              [artifactId],
            );
            assert.deepEqual(afterFailure.rows, before.rows);
            const counts = await pool.query(
              `select
                 (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
                 (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests`,
              [artifactId],
            );
            assert.deepEqual(counts.rows[0], { ops: 0, requests: 0 });
          } finally {
            await pool.query(`drop trigger if exists b4_fail_draft_trigger on "documentDrafts"`);
            await pool.query(`drop function if exists b4_fail_draft_update()`);
          }
          const retried = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-rollback",
            actor: actorOf(ownerId),
            operations: [moveOperation("a", "b", 4, 4, nodeA, 1)],
          });
          assert.equal(retried.ok, true, retried.ok ? "" : `${retried.kind}/${retried.reason}`);
          if (!retried.ok) return;
          assert.equal(retried.value.replayed, false);
          const drafts = await pool.query(
            `select "tabId", "seq" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
            [artifactId],
          );
          assert.deepEqual(drafts.rows, [
            { tabId: "a", seq: 5 },
            { tabId: "b", seq: 5 },
          ]);
          const counts = await pool.query(
            `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests`,
            [artifactId],
          );
          assert.deepEqual(counts.rows[0], { ops: 2, requests: 1 });
        });

        await t.test(
          "readers replay persisted v2 logs and restore refuses without moving revision pointers",
          async () => {
            const ownerId = await insertUser(pool, "B4 Readers");
            const artifactId = await insertArtifact(pool, ownerId);
            await insertTab(pool, artifactId, "main", 0);
            await insertTab(pool, artifactId, "t2", 1);
            const mainId = nodeIdOf(401);
            const targetId = nodeIdOf(402);
            const mainState = okState(rawState([paragraph(mainId, "Main")]));
            const targetState = okState(rawState([paragraph(targetId, "Target")]));
            await insertDraft(pool, artifactId, "main", mainState, 1);
            await insertDraft(pool, artifactId, "t2", targetState, 1);
            const storage = memoryStore();
            const mainBytes = Buffer.from(JSON.stringify(mainState), "utf8");
            const targetBytes = Buffer.from(JSON.stringify(targetState), "utf8");
            const snapshotMain = await seedRevision(pool, artifactId, "main", 1, mainState);
            const snapshotTarget = await seedRevision(pool, artifactId, "t2", 1, targetState);
            const mainSha = createHash("sha256").update(mainBytes).digest("hex");
            const targetSha = createHash("sha256").update(targetBytes).digest("hex");
            const mainKey = (
              await pool.query(`select "storageKey" from "artifactRevisions" where "id" = $1`, [snapshotMain])
            ).rows[0]?.storageKey as string;
            const targetKey = (
              await pool.query(`select "storageKey" from "artifactRevisions" where "id" = $1`, [snapshotTarget])
            ).rows[0]?.storageKey as string;
            assert.equal((await storage.store.putRevisionAtKey(mainKey, mainBytes, mainSha)).ok, true);
            assert.equal((await storage.store.putRevisionAtKey(targetKey, targetBytes, targetSha)).ok, true);
            await pool.query(`update artifacts set "currentRevisionId" = $2, "publishedSeq" = 1 where "id" = $1`, [
              artifactId,
              snapshotMain,
            ]);
            await pool.query(
              `update "documentTabs" set "publishedSeq" = 1, "currentRevisionId" = $2 where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId, snapshotMain],
            );
            const pointersBefore = await pointersOf(pool, artifactId);

            const moved = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: "req-b4-readers",
              actor: actorOf(ownerId),
              operations: [moveOperation("main", "t2", 1, 1, mainId, 1)],
            });
            assert.equal(moved.ok, true, moved.ok ? "" : `${moved.kind}/${moved.reason}`);
            if (!moved.ok) return;
            assert.deepEqual(await pointersOf(pool, artifactId), pointersBefore);

            const documents = drizzleDocumentStore(database);
            const openedMain = await openDraft({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "main",
            });
            assert.equal(openedMain.ok, true, openedMain.ok ? "" : `${openedMain.kind}/${openedMain.reason}`);
            if (openedMain.ok) {
              assert.equal(openedMain.value.formatVersion, 2);
              assert.equal(openedMain.value.seq, 2);
              assert.equal("doc" in openedMain.value, true);
              if ("doc" in openedMain.value) {
                const structured = readDocStructured(openedMain.value.doc, { tabId: "main" });
                assert.equal(structured.ok, true);
                assert.equal(
                  structured.value.nodes.some((entry) => entry.nodeId === mainId),
                  false,
                );
              }
            }
            const openedTarget = await openDraft({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "t2",
            });
            assert.equal(openedTarget.ok, true);
            if (openedTarget.ok && "doc" in openedTarget.value) {
              const structured = readDocStructured(openedTarget.value.doc, { tabId: "t2" });
              assert.equal(structured.ok, true);
              assert.equal(
                structured.value.nodes.some((entry) => entry.nodeId === mainId),
                true,
              );
            }
            const applier = createDocV2OperationApplier();
            const replayedMain = await textAt({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "main",
              seq: 2,
              applyDocV2Operations: applier,
            });
            assert.equal(replayedMain.ok, true, replayedMain.ok ? "" : `${replayedMain.kind}/${replayedMain.reason}`);
            if (replayedMain.ok && "doc" in replayedMain.value) {
              const structured = readDocStructured(replayedMain.value.doc, { tabId: "main" });
              assert.equal(structured.ok, true);
              assert.equal(
                structured.value.nodes.some((entry) => entry.nodeId === mainId),
                false,
              );
            }
            const replayedTarget = await textAt({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "t2",
              seq: 2,
              applyDocV2Operations: applier,
            });
            assert.equal(
              replayedTarget.ok,
              true,
              replayedTarget.ok ? "" : `${replayedTarget.kind}/${replayedTarget.reason}`,
            );
            if (replayedTarget.ok && "doc" in replayedTarget.value) {
              const structured = readDocStructured(replayedTarget.value.doc, { tabId: "t2" });
              assert.equal(structured.ok, true);
              assert.equal(
                structured.value.nodes.some((entry) => entry.nodeId === mainId),
                true,
              );
            }
            const backend = createMcpBackend(database, storage.store);
            const mcpMain = await backend.documentTextAt(ownerId, artifactId, 2, "main");
            assert.deepEqual(mcpMain, { ok: false, kind: "validation", reason: "version_mismatch" });
            const mcpTarget = await backend.documentTextAt(ownerId, artifactId, 2, "t2");
            assert.deepEqual(mcpTarget, { ok: false, kind: "validation", reason: "version_mismatch" });
            const zeroWithoutSnapshot = await textAt({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "main",
              seq: 0,
              applyDocV2Operations: applier,
            });
            assert.equal(zeroWithoutSnapshot.ok, false);
            if (!zeroWithoutSnapshot.ok) {
              assert.equal(zeroWithoutSnapshot.reason, "sequence_not_recorded");
              assert.equal(zeroWithoutSnapshot.currentSeq, 2);
            }
            const beforeRestore = await pool.query(
              `select "tabId", "seq", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
              [artifactId],
            );
            const restore = await restoreDocument({
              store: documents,
              artifactStore: storage.store,
              artifactId,
              tabId: "main",
              authorKind: "person",
              authorId: ownerId,
              idempotencyKey: "req-b4-restore-v1",
              formatVersion: 1,
              text: "# restaurado v1",
            });
            assert.equal(restore.ok, false);
            if (!restore.ok) {
              assert.equal(restore.kind, "operation_rejected");
              assert.equal(restore.reason, "version_mismatch");
              assert.equal(restore.currentSeq, 2);
            }
            const afterRestore = await pool.query(
              `select "tabId", "seq", "state", "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 order by "tabId"`,
              [artifactId],
            );
            assert.deepEqual(afterRestore.rows, beforeRestore.rows);
            assert.deepEqual(await pointersOf(pool, artifactId), pointersBefore);
          },
        );

        await t.test("conversion maps are stored per artifact, reversible across tabs and conflict typed", async () => {
          const ownerId = await insertUser(pool, "B4 Conversion Map");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          await insertTab(pool, artifactId, "t2", 1);
          const nodeMain = nodeIdOf(501);
          const nodeT2 = nodeIdOf(502);
          const sourceMain = Buffer.from("# Main v1\n", "utf8");
          const sourceT2 = Buffer.from("# T2 v1\n", "utf8");
          const map = {
            formatVersion: 1 as const,
            kind: "doc-v2-conversion-map" as const,
            schemaVersion: 1 as const,
            artifactId,
            tabs: {
              main: {
                tabId: "main",
                origin: "gfm-markdown",
                source: {
                  encoding: "base64",
                  bytesBase64: sourceMain.toString("base64"),
                  sha256: createHash("sha256").update(sourceMain).digest("hex"),
                  byteLength: sourceMain.length,
                },
                boundary: { sourceSeq: 3, boundarySeq: 4 },
                legacy: { bToN: { b_deadbeef: nodeMain }, nToB: { [nodeMain]: "b_deadbeef" }, nodeIds: [] },
              },
              t2: {
                tabId: "t2",
                origin: "gfm-markdown",
                source: {
                  encoding: "base64",
                  bytesBase64: sourceT2.toString("base64"),
                  sha256: createHash("sha256").update(sourceT2).digest("hex"),
                  byteLength: sourceT2.length,
                },
                boundary: { sourceSeq: 1, boundarySeq: 2 },
                legacy: { bToN: { b_deadbeef: nodeT2 }, nToB: { [nodeT2]: "b_deadbeef" }, nodeIds: [] },
              },
            },
          };
          const preliminaryNull = {
            ...map,
            tabs: {
              ...map.tabs,
              main: { ...map.tabs.main, boundary: { sourceSeq: null, boundarySeq: null } },
            },
          };
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: preliminaryNull }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/main/boundary/sourceSeq",
            detail: "explicit_source_seq_required",
            tabId: "main",
          });
          const missingBoundary = {
            ...map,
            tabs: {
              ...map.tabs,
              main: { ...map.tabs.main, boundary: undefined },
            },
          };
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: missingBoundary }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/main/boundary",
            detail: "explicit_boundary_cut_required",
            tabId: "main",
          });
          const missingBoundarySeq = {
            ...map,
            tabs: {
              ...map.tabs,
              main: { ...map.tabs.main, boundary: { sourceSeq: 3 } },
            },
          };
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: missingBoundarySeq }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/main/boundary/boundarySeq",
            detail: "explicit_boundary_seq_required",
            tabId: "main",
          });
          const invalidTabId = {
            ...map,
            tabs: { "Bad.Tab": { ...map.tabs.main, tabId: "Bad.Tab" } },
          };
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: invalidTabId }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/Bad.Tab",
            detail: "invalid_document_tabs_id",
            tabId: "Bad.Tab",
          });
          const unknownTab = {
            ...map,
            tabs: { notes: { ...map.tabs.main, tabId: "notes" } },
          };
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: unknownTab }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/notes",
            detail: "unknown_document_tab",
            tabId: "notes",
          });
          assert.equal(await store.readConversionMap({ artifactId }), null, "rejected preliminary maps never persist");

          const saved = await store.writeConversionMap({ artifactId, map });
          assert.deepEqual(saved, { saved: true });
          const read = await store.readConversionMap({ artifactId });
          assert.deepEqual(read, map);
          assert.deepEqual(await store.writeConversionMap({ artifactId, map }), { saved: true });
          const conflicting = {
            ...map,
            tabs: {
              ...map.tabs,
              main: { ...map.tabs.main, boundary: { sourceSeq: 3, boundarySeq: 9 } },
            },
          };
          const conflict = await store.writeConversionMap({ artifactId, map: conflicting });
          assert.deepEqual(conflict, { saved: false, reason: "map_conflict" });
          assert.deepEqual(await store.readConversionMap({ artifactId }), map);
          assert.deepEqual(await store.writeConversionMap({ artifactId, map: preliminaryNull }), {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/main/boundary/sourceSeq",
            detail: "explicit_source_seq_required",
            tabId: "main",
          });
          const invalid = await store.writeConversionMap({
            artifactId,
            map: { ...map, artifactId: "other-artifact" },
          });
          assert.deepEqual(invalid, {
            saved: false,
            reason: "invalid_map",
            pointer: "/artifactId",
            detail: "artifact_id_mismatch",
          });
          const invalidDuplicateNodes = await store.writeConversionMap({
            artifactId,
            map: {
              ...map,
              tabs: {
                ...map.tabs,
                t2: {
                  ...map.tabs.t2,
                  legacy: { bToN: { b_deadbeef: nodeMain }, nToB: { [nodeMain]: "b_deadbeef" }, nodeIds: [] },
                },
              },
            },
          });
          assert.deepEqual(invalidDuplicateNodes, {
            saved: false,
            reason: "invalid_map",
            pointer: "/tabs/t2/legacy/bToN/b_deadbeef",
            detail: "node_id_duplicate_across_tabs",
            tabId: "t2",
          });
          assert.deepEqual(await store.readConversionMap({ artifactId }), map);
        });

        await t.test("permissions isolate owner and editor writes from reader, commenter and outsiders", async () => {
          const ownerId = await insertUser(pool, "B4 Owner Perm");
          const editorId = await insertUser(pool, "B4 Editor Perm");
          const readerId = await insertUser(pool, "B4 Reader Perm");
          const commenterId = await insertUser(pool, "B4 Commenter Perm");
          const outsiderId = await insertUser(pool, "B4 Outsider Perm");
          const artifactId = await insertArtifact(pool, ownerId);
          await insertTab(pool, artifactId, "main", 0);
          const baseNode = nodeIdOf(601);
          const newNode = nodeIdOf(602);
          await insertDraft(pool, artifactId, "main", okState(rawState([paragraph(baseNode, "Base")])), 1);
          for (const [userId, role] of [
            [editorId, "editor"],
            [readerId, "reader"],
            [commenterId, "commenter"],
          ] as const) {
            await pool.query(
              `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role")
               values ($1, $2, $3, $4)`,
              [artifactId, userId, ownerId, role],
            );
          }
          const operation: DocV2DocumentOperation = {
            kind: "tab_batch",
            tabId: "main",
            baseSeq: 1,
            operations: [{ op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(newNode, "Nuevo")] }],
          };
          for (const [label, userId] of [
            ["reader", readerId],
            ["commenter", commenterId],
            ["outsider", outsiderId],
          ] as const) {
            const denied = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: `req-b4-denied-${label}`,
              actor: actorOf(userId, { authorKind: "person", surface: "web" }),
              operations: [operation],
            });
            assert.equal(denied.ok, false, label);
            if (!denied.ok) {
              assert.equal(denied.kind, "forbidden", label);
              assert.equal(denied.reason, "artifact_forbidden", label);
            }
          }
          const deniedCounts = await pool.query(
            `select
               (select count(*)::int from "documentOperations" where "artifactId" = $1) as ops,
               (select count(*)::int from "documentV2Requests" where "artifactId" = $1) as requests,
               (select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main') as seq`,
            [artifactId],
          );
          assert.deepEqual(deniedCounts.rows[0], { ops: 0, requests: 0, seq: 1 });

          const allowed = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-editor",
            actor: actorOf(editorId, {
              authorKind: "person",
              surface: "web",
              sessionId: "web-session",
              incarnation: "web-inc",
            }),
            operations: [operation],
          });
          assert.equal(allowed.ok, true, allowed.ok ? "" : `${allowed.kind}/${allowed.reason}`);
          if (!allowed.ok) return;
          const log = await pool.query(
            `select "authorId", "authorKind", "surface", "sessionId", "incarnation" from "documentOperations" where "artifactId" = $1`,
            [artifactId],
          );
          assert.deepEqual(log.rows, [
            {
              authorId: editorId,
              authorKind: "person",
              surface: "web",
              sessionId: "web-session",
              incarnation: "web-inc",
            },
          ]);
          const draft = await pool.query(
            `select "seq", "updatedByUserId" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(draft.rows[0], { seq: 2, updatedByUserId: editorId });
          const ownerReuse = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "req-b4-editor",
            actor: actorOf(ownerId, {
              authorKind: "person",
              surface: "web",
              sessionId: "web-session",
              incarnation: "web-inc",
            }),
            operations: [operation],
          });
          assert.equal(ownerReuse.ok, false);
          if (!ownerReuse.ok) {
            assert.equal(ownerReuse.kind, "operation_rejected");
            assert.equal(ownerReuse.reason, "request_payload_mismatch");
          }
        });
      } finally {
        await database.close().catch(() => undefined);
      }
    });
  },
);
