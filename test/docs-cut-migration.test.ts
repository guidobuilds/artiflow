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
import { Hono } from "hono";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { deleteArtifact } from "../apps/api/src/application/deletion.ts";
import { persistDocDocumentBatch } from "../apps/api/src/application/documents/doc-persistence.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import { createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createGenerationLiveApp } from "../apps/api/src/routes/generation-live.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createGenerationV1App } from "../apps/api/src/routes/v1/generation.ts";
import { createDocV1App } from "../apps/api/src/routes/v1/doc.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { docReadHandler, plainDocApply } from "./helpers/doc-handlers.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

const stageMigrationsUpTo = (lastIdx: number): string => {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-cut-migrations-"));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
};

const assertLoopback = (): URL => {
  const url = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the migration test needs a disposable loopback database",
  );
  return url;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string }) => Promise<void>,
): Promise<void> => {
  const raw = assertLoopback();
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    await body({ pool: admin, url: url.toString() });
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
};

const expectSqlState = (query: Promise<unknown>, code: string): Promise<void> =>
  assert.rejects(query, (error: { code?: string }) => {
    assert.equal(error.code, code, `expected SQLSTATE ${code}`);
    return true;
  });

const migrateTo = async (url: string, folder: string): Promise<void> => {
  const pool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
};

const columnsOf = async (pool: Pool, table: string): Promise<{ column: string; defaultValue: string | null }[]> => {
  const result = await pool.query<{ column_name: string; column_default: string | null }>(
    `select column_name, column_default from information_schema.columns where table_schema = 'public' and table_name = $1`,
    [table],
  );
  return result.rows.map((row) => ({ column: row.column_name, defaultValue: row.column_default }));
};

test(
  "a clean database applies the cut with only the new kinds writable and format 2 by default",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("cut_clean", async ({ url }) => {
      await migrateTo(url, MIGRATIONS);
      const pool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
      try {
        const tables = await pool.query<{
          name: string | null;
          versions: string | null;
          oldversions: string | null;
          suggestions: string | null;
          blocks: string | null;
        }>(
          `select replace(to_regclass('public."documentConversionMaps"')::text, '"', '') as name,
                  replace(to_regclass('public."documentVersions"')::text, '"', '') as versions,
                  replace(to_regclass('public."documentV2Versions"')::text, '"', '') as oldversions,
                  replace(to_regclass('public."documentReviewSuggestions"')::text, '"', '') as suggestions,
                  replace(to_regclass('public."documentBlocks"')::text, '"', '') as blocks`,
        );
        assert.equal(tables.rows[0]?.name, null, "the retired conversion map table is gone");
        assert.equal(tables.rows[0]?.versions, "documentVersions");
        assert.equal(tables.rows[0]?.oldversions, null);
        assert.equal(tables.rows[0]?.suggestions, "documentReviewSuggestions");
        assert.equal(tables.rows[0]?.blocks, "documentBlocks", "old inert rows and tables are never destroyed");

        for (const table of ["artifactRevisions", "documentDrafts"]) {
          const formatVersion = (await columnsOf(pool, table)).find((entry) => entry.column === "formatVersion");
          assert.match(formatVersion?.defaultValue ?? "", /\b2\b/, `${table}.formatVersion defaults to 2`);
        }

        const user = randomUUID();
        await pool.query(`insert into "user" ("id","name","email") values ($1,'Cut','cut@example.test')`, [user]);
        for (const kind of ["html", "doc", "canvas", "deck"]) {
          await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,$4)`, [
            randomUUID(),
            user,
            kind,
            kind,
          ]);
        }
        await expectSqlState(
          pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,'old','markdown')`, [
            randomUUID(),
            user,
          ]),
          "23514",
        );

        const artifactId = randomUUID();
        await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,'gen','doc')`, [
          artifactId,
          user,
        ]);
        await pool.query(
          `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","plan","shareable")
           values ($1,$2,$3,'main','doc','[]'::jsonb,'{}'::jsonb)`,
          [`session-${randomUUID()}`, artifactId, user],
        );
        await expectSqlState(
          pool.query(
            `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","plan","shareable")
             values ($1,$2,$3,'other','markdown','[]'::jsonb,'{}'::jsonb)`,
            [`session-${randomUUID()}`, artifactId, user],
          ),
          "23514",
        );

        await pool.query(
          `insert into "artifactComments" ("artifactId","authorId","body","anchor")
           values ($1,$2,'ok',$3::jsonb)`,
          [
            artifactId,
            user,
            JSON.stringify({
              kind: "doc",
              tabId: "main",
              nodeId: "n_00000000000000000000000000000001",
              targetKind: "block",
              quotedText: "x",
            }),
          ],
        );
        await expectSqlState(
          pool.query(
            `insert into "artifactComments" ("artifactId","authorId","body","anchor")
             values ($1,$2,'old',$3::jsonb)`,
            [
              artifactId,
              user,
              JSON.stringify({ kind: "text-range", startLine: 1, startCol: 1, endLine: 1, endCol: 1, quotedText: "x" }),
            ],
          ),
          "23514",
        );
      } finally {
        await pool.end();
      }
    });
  },
);

test(
  "upgrading from 0045 preserves old Docs, sessions, comments and logs inert and enforces the cut on new writes",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const staged = stageMigrationsUpTo(45);
    try {
      await withDisposableDatabase("cut_upgrade", async ({ url }) => {
        await migrateTo(url, staged);
        const pool = new Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
        try {
          const user = randomUUID();
          await pool.query(`insert into "user" ("id","name","email") values ($1,'Old','old@example.test')`, [user]);
          const oldV2 = randomUUID();
          const oldV1 = randomUUID();
          const oldHtml = randomUUID();
          const docState = {
            formatVersion: 2,
            kind: "doc",
            doc: {
              type: "doc",
              attrs: { schemaVersion: 1 },
              content: [
                {
                  type: "paragraph",
                  attrs: { nodeId: "n_00000000000000000000000000000001" },
                  content: [{ type: "text", text: "Old v2 Doc" }],
                },
              ],
            },
          };
          const insertArtifact = async (id: string, kind: string, title: string) => {
            await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,$4)`, [
              id,
              user,
              title,
              kind,
            ]);
          };
          await insertArtifact(oldV2, "markdown", "Old v2 Doc");
          await insertArtifact(oldV1, "markdown", "Old v1 Doc");
          await insertArtifact(oldHtml, "html", "Old Page");
          const revisionOf = async (artifactId: string, formatVersion: number, text: string): Promise<string> => {
            const id = randomUUID();
            const bytes = Buffer.from(text, "utf8");
            await pool.query(
              `insert into "artifactRevisions"
                 ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey")
               values ($1,$2,'main',1,$3,0,0,$4,$5,$6)`,
              [id, artifactId, formatVersion, bytes.length, sha(bytes.toString("utf8")), `artifacts/${randomUUID()}`],
            );
            return id;
          };
          const oldV2Revision = await revisionOf(oldV2, 2, JSON.stringify(docState));
          await revisionOf(oldV1, 1, "# Old v1\n");
          await revisionOf(oldHtml, 2, "<!doctype html><html><body>old</body></html>");
          await pool.query(
            `insert into "documentDrafts"
               ("artifactId","tabId","seq","formatVersion","state","anchors","anchorMap","updatedByUserId")
             values ($1,'main',1,2,$2::jsonb,'[]'::jsonb,'{}'::jsonb,$3),
                    ($4,'main',1,1,'{"formatVersion":1,"text":"# Old v1"}','[]'::jsonb,'{}'::jsonb,$3)`,
            [oldV2, JSON.stringify(docState), user, oldV1],
          );
          const commentId = randomUUID();
          await pool.query(
            `insert into "artifactComments" ("id","artifactId","authorId","parentId","anchor","tabId","body")
             values ($1,$2,$3,null,$4::jsonb,'main','Old comment')`,
            [
              commentId,
              oldV2,
              user,
              JSON.stringify({
                kind: "doc-v2",
                tabId: "main",
                nodeId: "n_00000000000000000000000000000001",
                targetKind: "block",
                quotedText: "Old v2 Doc",
              }),
            ],
          );
          const legacyCommentId = randomUUID();
          await pool.query(
            `insert into "artifactComments" ("id","artifactId","authorId","parentId","anchor","tabId","body")
             values ($1,$2,$3,null,$4::jsonb,'main','Legacy comment')`,
            [
              legacyCommentId,
              oldV2,
              user,
              JSON.stringify({
                kind: "text-range",
                startLine: 1,
                startCol: 1,
                endLine: 1,
                endCol: 1,
                quotedText: "Old",
              }),
            ],
          );
          await pool.query(
            `insert into "documentOperations"
               ("artifactId","tabId","seq","baseSeq","authorKind","authorId","ops","payloadDigest","result",
                "idempotencyKey","surface","transactionId","sessionId","incarnation")
             values ($1,'main',1,0,'person',$2,$3::jsonb,$4,'applied','old-op-1','web','tx-1','sess-1','inc-1')`,
            [
              oldV2,
              user,
              JSON.stringify({ formatVersion: 2, opFormat: "doc-v2", schemaVersion: 1, ops: [] }),
              sha("old-op"),
            ],
          );
          const oldSession = `session-${randomUUID()}`;
          await pool.query(
            `insert into "generationSessions"
               ("id","artifactId","ownerId","tabId","kind","status","activity","plan","shareable","closedAt")
             values ($1,$2,$3,'main','markdown','completed','idle','[]'::jsonb,'{"formatVersion":2,"text":"old"}'::jsonb,now())`,
            [oldSession, oldV2, user],
          );
          await pool.query(
            `insert into "generationBatches" ("sessionId","artifactId","tabId","kind","key","payloadDigest","status")
             values ($1,$2,'main','markdown','old-key',$3,'completed')`,
            [oldSession, oldV2, sha("old-batch")],
          );
          await pool.query(
            `insert into "artifactEditAnnouncements" ("id","artifactId","ownerId","tabId","kind","target","expiresAt")
             values ($1,$2,$3,'main','markdown','{}'::jsonb,now() + interval '1 hour')`,
            [`ann-${randomUUID()}`, oldV2, user],
          );
          const oldBlocks = await pool.query(`select count(*)::int as count from "documentBlocks"`);
          const oldSuggestions = await pool.query(`select count(*)::int as count from "documentSuggestions"`);

          await migrateTo(url, MIGRATIONS);

          const kinds = await pool.query<{ id: string; kind: string }>(
            `select id, kind from artifacts where id = any($1::text[]) order by kind`,
            [[oldV2, oldV1, oldHtml]],
          );
          assert.deepEqual(
            kinds.rows.map((row) => row.kind),
            ["html", "markdown", "markdown"],
            "old artifacts are never converted or deleted",
          );
          assert.equal(
            (await pool.query(`select count(*)::int as count from artifacts where kind = 'legacy-markdown'`)).rows[0]
              ?.count,
            0,
          );
          const drafts = await pool.query<{ artifactId: string; formatVersion: number; state: unknown }>(
            `select "artifactId", "formatVersion", state from "documentDrafts" order by "artifactId", "tabId"`,
          );
          const draftByArtifact = new Map(drafts.rows.map((row) => [row.artifactId, row]));
          assert.deepEqual(draftByArtifact.get(oldV2)?.state, docState);
          assert.equal(draftByArtifact.get(oldV2)?.formatVersion, 2);
          assert.deepEqual(draftByArtifact.get(oldV1)?.state, { formatVersion: 1, text: "# Old v1" });
          assert.equal(draftByArtifact.get(oldV1)?.formatVersion, 1);
          assert.equal(
            (await pool.query(`select "formatVersion" from "artifactRevisions" where id = $1`, [oldV2Revision])).rows[0]
              ?.formatVersion,
            2,
          );

          const comment = await pool.query<{ anchor: { kind: string } }>(
            `select anchor from "artifactComments" where id = $1`,
            [commentId],
          );
          assert.equal(comment.rows[0]?.anchor.kind, "doc");

          await pool.query(`update artifacts set title = 'Old v2 renamed' where id = $1`, [oldV2]);
          const updatedOld = await pool.query<{ kind: string; title: string }>(
            `select kind, title from artifacts where id = $1`,
            [oldV2],
          );
          assert.deepEqual(updatedOld.rows[0], { kind: "markdown", title: "Old v2 renamed" });
          const database = createDatabase(url);
          try {
            const { store } = memoryStore();
            const deletion = await deleteArtifact({ database, artifactStore: store }, oldV1, user);
            assert.equal(deletion.ok, true, JSON.stringify(deletion));
          } finally {
            await database.close();
          }
          const softDeleted = await pool.query<{ kind: string; deletedAt: Date | null }>(
            `select kind, "deletedAt" from artifacts where id = $1`,
            [oldV1],
          );
          assert.equal(softDeleted.rows[0]?.kind, "markdown");
          assert.notEqual(
            softDeleted.rows[0]?.deletedAt,
            null,
            "a legacy artifact can still be soft-deleted by its owner",
          );
          await expectSqlState(pool.query(`update artifacts set kind = 'doc' where id = $1`, [oldV2]), "23514");
          await expectSqlState(pool.query(`update artifacts set kind = 'markdown' where id = $1`, [oldHtml]), "23514");
          await pool.query(`update "artifactComments" set "resolvedAt" = now() where id = $1`, [legacyCommentId]);
          assert.notEqual(
            (await pool.query(`select "resolvedAt" from "artifactComments" where id = $1`, [legacyCommentId])).rows[0]
              ?.resolvedAt,
            null,
            "an existing legacy comment stays manageable without a check violation",
          );
          await expectSqlState(
            pool.query(`update "artifactComments" set anchor = jsonb_set(anchor, '{kind}', '"doc"') where id = $1`, [
              legacyCommentId,
            ]),
            "23514",
          );
          const operation = await pool.query<{ ops: { opFormat: string } }>(
            `select ops from "documentOperations" where "idempotencyKey" = 'old-op-1'`,
          );
          assert.equal(operation.rows[0]?.ops.opFormat, "doc");
          const session = await pool.query<{ kind: string }>(`select kind from "generationSessions" where id = $1`, [
            oldSession,
          ]);
          assert.equal(session.rows[0]?.kind, "markdown", "old sessions stay inert without a tombstone rewrite");
          assert.equal(
            (await pool.query(`select kind from "generationBatches" where "key" = 'old-key'`)).rows[0]?.kind,
            "markdown",
          );
          assert.equal((await pool.query(`select kind from "artifactEditAnnouncements"`)).rows[0]?.kind, "markdown");
          const surfaceDatabase = createDatabase(url);
          try {
            const { store: legacyStore } = memoryStore();
            const auth = { api: { getSession: async () => null } } as never;
            const headers = {
              "x-artiflow-principal": JSON.stringify({
                userId: user,
                scopes: ["artifacts:read", "artifacts:write"],
              }),
              origin: "http://127.0.0.1:5479",
              "content-type": "application/json",
            };
            const commentsApp = new Hono();
            commentsApp.route(
              "/",
              createCommentsApp({
                database: surfaceDatabase,
                auth,
                store: legacyStore,
                publicOrigin: "http://127.0.0.1:5479",
                principal: true,
              }),
            );
            for (const [method, path] of [
              ["GET", `/api/artifacts/${oldV2}/comments`],
              ["POST", `/api/artifacts/${oldV2}/comments`],
              ["POST", `/api/artifacts/${oldV2}/comments/${legacyCommentId}/resolve`],
            ] as const) {
              const response = await commentsApp.request(path, {
                method,
                headers,
                ...(method === "POST"
                  ? {
                      body: JSON.stringify({
                        anchor: {
                          kind: "element",
                          selector: "p",
                          point: { x: 0.5, y: 0.5 },
                          textHint: "x",
                          viewportWidth: 800,
                        },
                        body: "New legacy comment",
                        expectedRevisionId: "55555555-5555-4555-8555-555555555555",
                      }),
                    }
                  : {}),
              });
              assert.equal(response.status, 409, `${method} ${path}`);
              assert.deepEqual(await response.json(), { error: "wrong_kind" });
            }
            assert.equal(
              (
                await pool.query(`select count(*)::int as count from "artifactComments" where "artifactId" = $1`, [
                  oldV2,
                ])
              ).rows[0]?.count,
              2,
              "no comment is created on a legacy artifact",
            );

            const sharingApp = new Hono();
            sharingApp.route(
              "/",
              createSharingApp({
                database: surfaceDatabase,
                auth,
                publicOrigin: "http://127.0.0.1:5479",
                principal: true,
              }),
            );
            const linkResponse = await sharingApp.request(`/api/artifacts/${oldV2}/links`, {
              method: "POST",
              headers,
              body: "{}",
            });
            assert.equal(linkResponse.status, 409);
            assert.deepEqual(await linkResponse.json(), { error: "wrong_kind" });

            const generationApp = new Hono();
            generationApp.route("/", createGenerationV1App({ database: surfaceDatabase, store: legacyStore }));
            const generationRead = await generationApp.request(`/api/artifacts/${oldV2}/generation`, {
              headers: {
                "x-artiflow-principal": JSON.stringify({ userId: user, scopes: ["artifacts:read"] }),
              },
            });
            assert.equal(generationRead.status, 404);
            assert.deepEqual(await generationRead.json(), {
              error: "not_found",
              message: "generation_not_found",
            });
            const liveApp = new Hono();
            liveApp.route(
              "/",
              createGenerationLiveApp({
                database: surfaceDatabase,
                store: legacyStore,
                auth,
                publicOrigin: "http://127.0.0.1:5479",
                principal: true,
              }),
            );
            const liveRead = await liveApp.request(`/api/artifacts/${oldV2}/generation/live`, {
              headers: {
                "x-artiflow-principal": JSON.stringify({ userId: user, scopes: ["artifacts:read"] }),
              },
            });
            assert.equal(liveRead.status, 404);
            assert.deepEqual(await liveRead.json(), {
              error: "generation_not_found",
              message: "generation_not_found",
            });

            const backend = createMcpBackend(surfaceDatabase, legacyStore);
            assert.ok(backend.generationGet);
            const mcpGeneration = await backend.generationGet({ ownerId: user, artifactId: oldV2 });
            assert.equal(mcpGeneration.ok, false);
            if (!mcpGeneration.ok)
              assert.deepEqual([mcpGeneration.kind, mcpGeneration.reason], ["not_found", "generation_not_found"]);
            assert.ok(backend.generationUpdate);
            const mcpCancel = await backend.generationUpdate({
              ownerId: user,
              artifactId: oldV2,
              idempotencyKey: "legacy-cancel",
              mutation: { kind: "cancel" },
            });
            assert.equal(mcpCancel.ok, false);
            if (!mcpCancel.ok)
              assert.deepEqual([mcpCancel.kind, mcpCancel.reason], ["not_found", "generation_not_found"]);

            const docApp = new Hono();
            docApp.route(
              "/",
              createDocV1App({ docRead: docReadHandler(surfaceDatabase, "api"), docApply: plainDocApply() }),
            );
            const docReadResponse = await docApp.request(`/api/artifacts/${oldV2}/document/read`, {
              headers: {
                "x-artiflow-principal": JSON.stringify({ userId: user, scopes: ["artifacts:read"] }),
              },
            });
            assert.equal(docReadResponse.status, 409);
            const docReadBody = (await docReadResponse.json()) as Record<string, unknown>;
            assert.equal(docReadBody.error, "wrong_kind");
            assert.equal(docReadBody.message, "artifact_kind_not_supported");
            const docWrite = await persistDocDocumentBatch({
              store: postgresDocStore(surfaceDatabase),
              artifactId: oldV2,
              requestKey: "legacy-doc-write",
              actor: {
                authorId: user,
                authorKind: "person",
                surface: "api",
                sessionId: "legacy-session",
                incarnation: "legacy-incarnation",
                scopes: ["artifacts:write"],
              },
              operations: [{}] as never,
            });
            assert.equal(docWrite.ok, false);
            if (!docWrite.ok)
              assert.deepEqual([docWrite.kind, docWrite.reason], ["wrong_kind", "artifact_kind_not_supported"]);

            const libraryApp = new Hono();
            libraryApp.route(
              "/",
              createLibraryApp({
                database: surfaceDatabase,
                auth,
                store: legacyStore,
                publicOrigin: "http://127.0.0.1:5479",
                principal: true,
                deletion: { publicOrigin: "http://127.0.0.1:5479" },
              }),
            );
            const deleted = await libraryApp.request(`/api/artifacts/${oldV2}`, {
              method: "DELETE",
              headers: { ...headers, "content-type": "application/json" },
              body: "{}",
            });
            assert.equal(deleted.status, 200);
            const deletedRow = await pool.query<{ kind: string; deletedAt: Date | null }>(
              `select kind, "deletedAt" from artifacts where id = $1`,
              [oldV2],
            );
            assert.equal(deletedRow.rows[0]?.kind, "markdown");
            assert.notEqual(deletedRow.rows[0]?.deletedAt, null, "owner deletion soft-deletes the legacy row");
          } finally {
            await surfaceDatabase.close();
          }
          const legacyTables = await pool.query<{
            maps: string | null;
            blocks: string | null;
            suggestions: string | null;
          }>(
            `select replace(to_regclass('public."documentConversionMaps"')::text, '"', '') as maps,
                    replace(to_regclass('public."documentBlocks"')::text, '"', '') as blocks,
                    replace(to_regclass('public."documentSuggestions"')::text, '"', '') as suggestions`,
          );
          assert.equal(legacyTables.rows[0]?.maps, null);
          assert.equal(legacyTables.rows[0]?.blocks, "documentBlocks");
          assert.equal(legacyTables.rows[0]?.suggestions, "documentSuggestions");
          assert.deepEqual(
            (await pool.query(`select count(*)::int as count from "documentBlocks"`)).rows[0]?.count,
            oldBlocks.rows[0]?.count,
          );
          assert.deepEqual(
            (await pool.query(`select count(*)::int as count from "documentSuggestions"`)).rows[0]?.count,
            oldSuggestions.rows[0]?.count,
          );

          for (const table of ["artifactRevisions", "documentDrafts"]) {
            const formatVersion = (await columnsOf(pool, table)).find((entry) => entry.column === "formatVersion");
            assert.match(formatVersion?.defaultValue ?? "", /\b2\b/, `${table}.formatVersion defaults to 2`);
          }
          await expectSqlState(
            pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,'new','markdown')`, [
              randomUUID(),
              user,
            ]),
            "23514",
          );
          const newDoc = randomUUID();
          await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,'New Doc','doc')`, [
            newDoc,
            user,
          ]);
          for (const kind of ["html", "canvas", "deck"])
            await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,$4)`, [
              randomUUID(),
              user,
              `New ${kind}`,
              kind,
            ]);
          await expectSqlState(
            pool.query(
              `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","plan","shareable")
               values ($1,$2,$3,'main','markdown','[]'::jsonb,'{}'::jsonb)`,
              [`session-${randomUUID()}`, newDoc, user],
            ),
            "23514",
          );
          await pool.query(
            `insert into "generationSessions" ("id","artifactId","ownerId","tabId","kind","plan","shareable")
             values ($1,$2,$3,'main','doc','[]'::jsonb,'{}'::jsonb)`,
            [`session-${randomUUID()}`, newDoc, user],
          );
          await expectSqlState(
            pool.query(
              `insert into "generationBatches" ("sessionId","artifactId","tabId","kind","key","payloadDigest","status")
               values ($1,$2,'main','markdown','new-key',$3,'pending')`,
              [oldSession, oldV2, sha("new-batch")],
            ),
            "23514",
          );
          await expectSqlState(
            pool.query(
              `insert into "artifactEditAnnouncements" ("id","artifactId","ownerId","tabId","kind","target","expiresAt")
               values ($1,$2,$3,'other','markdown','{}'::jsonb,now() + interval '1 hour')`,
              [`ann-${randomUUID()}`, oldV2, user],
            ),
            "23514",
          );
          await expectSqlState(
            pool.query(
              `insert into "artifactComments" ("artifactId","authorId","body","anchor")
               values ($1,$2,'old',$3::jsonb)`,
              [
                newDoc,
                user,
                JSON.stringify({
                  kind: "block",
                  tabId: "main",
                  nodeId: "n_00000000000000000000000000000001",
                  quotedText: "x",
                }),
              ],
            ),
            "23514",
          );
          await pool.query(
            `insert into "artifactComments" ("artifactId","authorId","body","anchor")
             values ($1,$2,'ok',$3::jsonb)`,
            [
              newDoc,
              user,
              JSON.stringify({
                kind: "doc",
                tabId: "main",
                nodeId: "n_00000000000000000000000000000001",
                targetKind: "block",
                quotedText: "x",
              }),
            ],
          );
        } finally {
          await pool.end();
        }
      });
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }
  },
);
