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

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

const expectSqlState = (query: Promise<unknown>, code: string): Promise<void> =>
  assert.rejects(query, (error: { code?: string }) => {
    assert.equal(error.code, code, `expected SQLSTATE ${code}`);
    return true;
  });

const stagedMigrations = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-b3-migrations-"));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((entry) => entry.idx < 34);
  writeFileSync(journalPath, JSON.stringify(journal));
  for (const [sqlName, snapshotName] of [
    ["0034_docs_v2_readers_constraints.sql", "0034_snapshot.json"],
    ["0035_docs_v2_persistence.sql", "0035_snapshot.json"],
    ["0036_docs_v2_constraints_hardening.sql", "0036_snapshot.json"],
  ] as const) {
    rmSync(join(folder, sqlName), { force: true });
    rmSync(join(folder, "meta", snapshotName), { force: true });
  }
  return folder;
};

const insertUser = async (pool: Pool): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    "B3 Reader",
    `b3-reader-${id}@example.test`,
  ]);
  return id;
};

const insertArtifact = async (pool: Pool, ownerId: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    id,
    ownerId,
    "B3 constraints",
  ]);
  return id;
};

test(
  "the 0034 migration applies over v1 rows, preserves them and enforces the new constraints",
  { skip: DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database" },
  async () => {
    const raw = DATABASE_URL;
    const url = new URL(raw);
    assert.equal(
      LOOPBACK_HOSTS.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
      true,
      "the migration test needs a disposable loopback database",
    );
    const admin = new Pool({ connectionString: raw, max: 1, connectionTimeoutMillis: 5000 });
    const databaseName = `artiflow_b3_readers_${randomUUID().replaceAll("-", "")}`;
    const staged = stagedMigrations();
    let database: ReturnType<typeof createDatabase> | undefined;
    try {
      await admin.query("SELECT 1");
      await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
      const testUrl = new URL(raw);
      testUrl.pathname = `/${databaseName}`;
      database = createDatabase(testUrl.toString());
      const pool = database.pool;

      await migrate(drizzle(pool), { migrationsFolder: staged });
      const ownerId = await insertUser(pool);
      const artifactId = await insertArtifact(pool, ownerId);

      const v1Bytes = Buffer.from("# Documento v1\n\nTexto previo.\n", "utf8");
      const v1Sha = createHash("sha256").update(v1Bytes).digest("hex");
      const revisionId = randomUUID();
      await pool.query(
        `insert into "artifactRevisions" ("id", "artifactId", "tabId", "revision", "formatVersion", "sizeBytes", "sha256", "storageKey")
         values ($1, $2, 'main', 1, 1, $3, $4, $5)`,
        [revisionId, artifactId, v1Bytes.length, v1Sha, `artifacts/${revisionId}`],
      );
      const v1State = JSON.stringify({ text: "# Documento v1\n\nTexto previo.\n" });
      await pool.query(
        `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
         values ($1, 'main', 1, 1, $2::jsonb)`,
        [artifactId, v1State],
      );
      const v1Ops = JSON.stringify([{ op: "replace_document", text: "# Documento v1\n\nTexto previo.\n" }]);
      await pool.query(
        `insert into "documentOperations" ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
         values ($1, 'main', 1, 0, 'person', $2, $3::jsonb, 'applied', 'b3-v1-op')`,
        [artifactId, ownerId, v1Ops],
      );

      await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });

      const revision = await pool.query(
        `select "formatVersion", "sha256", "storageKey" from "artifactRevisions" where "id" = $1`,
        [revisionId],
      );
      assert.deepEqual(revision.rows[0], {
        formatVersion: 1,
        sha256: v1Sha,
        storageKey: `artifacts/${revisionId}`,
      });
      const draft = await pool.query(`select "formatVersion", "state" from "documentDrafts" where "artifactId" = $1`, [
        artifactId,
      ]);
      assert.equal(draft.rows[0]?.formatVersion, 1);
      assert.equal(JSON.stringify(draft.rows[0]?.state), v1State);
      const operation = await pool.query(`select "ops" from "documentOperations" where "idempotencyKey" = 'b3-v1-op'`);
      assert.equal(JSON.stringify(operation.rows[0]?.ops), v1Ops);

      const constraints = await pool.query<{ conname: string }>(
        `select conname from pg_constraint where conname = any($1::text[]) order by conname`,
        [
          [
            "artifactRevisions_formatVersion_allowlist_check",
            "documentDrafts_formatVersion_allowlist_check",
            "documentDrafts_kind_doc_check",
            "documentOperations_ops_log_check",
          ],
        ],
      );
      assert.deepEqual(
        constraints.rows.map((row) => row.conname),
        [
          "artifactRevisions_formatVersion_allowlist_check",
          "documentDrafts_formatVersion_allowlist_check",
          "documentDrafts_kind_doc_check",
          "documentOperations_ops_log_check",
        ],
      );

      await expectSqlState(
        pool.query(
          `insert into "artifactRevisions" ("id", "artifactId", "revision", "formatVersion", "sizeBytes", "sha256", "storageKey")
           values ($1, $2, 2, 3, 1, $3, $4)`,
          [randomUUID(), artifactId, "a".repeat(64), "artifacts/unknown-version"],
        ),
        "23514",
      );
      await expectSqlState(
        pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'bad-kind', 0, 1, '{"kind":"doc"}'::jsonb)`,
          [artifactId],
        ),
        "23514",
      );
      await expectSqlState(
        pool.query(
          `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
           values ($1, 'bad-version', 0, 3, '{"text":"x"}'::jsonb)`,
          [artifactId],
        ),
        "23514",
      );
      await pool.query(
        `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state")
         values ($1, 'doc-v2', 0, 2, '{"formatVersion":2,"kind":"doc","doc":{"type":"doc","attrs":{"schemaVersion":1},"content":[]}}'::jsonb)`,
        [artifactId],
      );
      await expectSqlState(
        pool.query(
          `insert into "documentOperations" ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
           values ($1, 'main', 2, 1, 'agent', $2, '{"opFormat":"doc-v9","schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b3-bad-format')`,
          [artifactId, ownerId],
        ),
        "23514",
      );
      await expectSqlState(
        pool.query(
          `insert into "documentOperations" ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
           values ($1, 'main', 3, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":2,"ops":[]}'::jsonb, 'applied', 'b3-bad-schema')`,
          [artifactId, ownerId],
        ),
        "23514",
      );
      await expectSqlState(
        pool.query(
          `insert into "documentOperations" ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey")
           values ($1, 'main', 4, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":1,"ops":{}}'::jsonb, 'applied', 'b3-bad-ops')`,
          [artifactId, ownerId],
        ),
        "23514",
      );
      await pool.query(
        `insert into "documentOperations"
           ("artifactId", "tabId", "seq", "baseSeq", "authorKind", "authorId", "ops", "result", "idempotencyKey",
            "payloadDigest", "surface", "transactionId", "sessionId", "incarnation")
         values ($1, 'main', 5, 1, 'agent', $2, '{"opFormat":"doc-v2","schemaVersion":1,"ops":[]}'::jsonb, 'applied', 'b3-v2-envelope',
                 $3, 'mcp', 'doc2-tx:b3', 'b3-session', 'b3-incarnation')`,
        [artifactId, ownerId, "b".repeat(64)],
      );
    } finally {
      rmSync(staged, { recursive: true, force: true });
      if (database !== undefined) await database.close().catch(() => undefined);
      await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);
