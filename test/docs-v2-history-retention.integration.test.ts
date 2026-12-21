import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createDocV2SyncAuthority } from "../apps/api/src/collab/doc-v2-sync.ts";
import { createDocV2HistoryHandlers } from "../apps/api/src/domain/documents/doc-v2-history.ts";
import {
  createDocV2NamedVersion,
  persistDocV2DocumentBatch,
  type DocV2Actor,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-v2-history-migrations.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});
const okState = (content: unknown[]): DocV2State => {
  const checked = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const withDisposableDatabase = async (prefix: string, body: (input: { url: string }) => Promise<void>) => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the retention test needs a disposable loopback database",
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

const insertArtifact = async (pool: Pool, ownerId: string, title: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    id,
    ownerId,
    title,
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
  state: DocV2State,
  seq = 0,
): Promise<void> => {
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, $2, $3, 2, $4::jsonb, '[]'::jsonb, $5::jsonb, '[]'::jsonb)`,
    [artifactId, tabId, seq, JSON.stringify(state), JSON.stringify(buildAnchorMap([]))],
  );
};

const insertVersion = async (
  pool: Pool,
  input: {
    artifactId: string;
    versionId: string;
    kind: "automatic" | "named";
    action: "edit" | "restore" | "named";
    name: string | null;
    tabId: string;
    seq: number;
    createdAt: Date;
    state: DocV2State;
    authorId: string;
    restoredFromVersionId?: string | null;
  },
): Promise<void> => {
  await pool.query(
    `insert into "documentV2Versions"
      ("versionId","artifactId","kind","action","name","tabId","seq","state","anchors","anchorMap",
       "authorId","authorKind","surface","sessionId","incarnation","restoredFromVersionId","createdAt")
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'[]'::jsonb,'{}'::jsonb,$9,'person','web','web-session-1','web-incarnation-1',$10,$11)`,
    [
      input.versionId,
      input.artifactId,
      input.kind,
      input.action,
      input.name,
      input.tabId,
      input.seq,
      JSON.stringify(input.state),
      input.authorId,
      input.restoredFromVersionId ?? null,
      input.createdAt,
    ],
  );
};

const webActor = (userId: string): DocV2Actor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId: "web-session-1",
  incarnation: "web-incarnation-1",
});

const replaceText = (
  tabId: string,
  target: string,
  baseSeq: number,
  start: number,
  end: number,
  text: string,
): DocV2DocumentOperation => ({
  kind: "tab_batch",
  tabId,
  baseSeq,
  operations: [
    {
      op: "replace_range",
      target: { nodeId: target },
      start,
      end,
      content: [{ type: "text", text }],
    },
  ],
});

const textOfFirstParagraph = async (pool: Pool, artifactId: string, tabId: string): Promise<string> => {
  const rows = await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`, [
    artifactId,
    tabId,
  ]);
  const checked = validateDocV2State(rows.rows[0]?.state);
  assert.equal(checked.ok, true);
  if (!checked.ok) throw new Error("invalid state");
  const first = checked.value.doc.content[0];
  assert.equal(first?.type, "paragraph");
  if (first?.type !== "paragraph") return "";
  return first.content.map((child) => (child.type === "text" ? child.text : "")).join("");
};

const automaticVersionIds = async (pool: Pool, artifactId: string): Promise<string[]> => {
  const rows = await pool.query(
    `select distinct "versionId" from "documentV2Versions"
     where "artifactId" = $1 and "kind" = 'automatic'
     order by "versionId"`,
    [artifactId],
  );
  return rows.rows.map((row) => row.versionId as string);
};

test(
  "automatic history retention keeps the newest limit, preserves named versions and references, and refuses pruned restores",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7retention", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(pool), { migrationsFolder: migrations });
          const store = postgresDocV2Store(database, { automaticVersionLimit: 3 });
          const workspace = memoryStore();
          let restoreClock = Date.parse("2026-12-21T01:00:10.000Z");
          const authority = createDocV2SyncAuthority({ store, now: () => new Date((restoreClock += 1000)) });
          const handlers = createDocV2HistoryHandlers({
            store,
            artifactStore: workspace.store,
            surface: "web",
            applyExternal: (external) => authority.applyExternal(external),
          });
          const owner = await insertUser(pool, "Retention Owner");
          const artifactId = await insertArtifact(pool, owner, "Retention document");
          await insertTab(pool, artifactId, "main", 0);
          const body = nodeId(1);
          await insertDraft(pool, artifactId, "main", okState([paragraph(body, "v0")]));

          const named = await createDocV2NamedVersion({
            store,
            artifactId,
            actor: webActor(owner),
            name: "Named keep",
            now: new Date("2026-12-21T01:00:00.000Z"),
          });
          assert.equal(named.ok, true);
          if (!named.ok) return;

          const editIds: string[] = [];
          let previousText = "v0";
          for (let edit = 1; edit <= 5; edit += 1) {
            const nextText = `v${edit}`;
            const applied = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: `retention-edit-${edit}`,
              actor: webActor(owner),
              operations: [replaceText("main", body, edit - 1, 0, previousText.length, nextText)],
              now: new Date(Date.parse("2026-12-21T01:00:00.000Z") + edit * 1000),
            });
            assert.equal(applied.ok, true, applied.ok ? "" : `${applied.kind}/${applied.reason}`);
            if (!applied.ok) return;
            const row = await pool.query(
              `select "versionId" from "documentV2Versions"
               where "artifactId" = $1 and "kind" = 'automatic' and "seq" = $2`,
              [artifactId, edit],
            );
            assert.equal(row.rows.length, 1);
            editIds.push(row.rows[0]?.versionId as string);
            previousText = nextText;
          }

          const keptAfterEdits = await automaticVersionIds(pool, artifactId);
          assert.equal(keptAfterEdits.length, 3, "the automatic limit bounds stored automatic groups");
          assert.deepEqual(
            new Set(keptAfterEdits),
            new Set(editIds.slice(2)),
            "the newest three automatic versions stay",
          );
          const namedRows = await pool.query(
            `select count(*)::int as n from "documentV2Versions" where "artifactId" = $1 and "kind" = 'named'`,
            [artifactId],
          );
          assert.equal(namedRows.rows[0]?.n, 1, "named versions are never pruned");
          const listedAutomatic = await handlers.list({
            artifactId,
            kind: "automatic",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(listedAutomatic.ok, true);
          if (listedAutomatic.ok) {
            const entries = (listedAutomatic.value as { entries: { versionId: string }[] }).entries;
            assert.deepEqual(
              entries.map((entry) => entry.versionId),
              [...editIds.slice(2)].reverse(),
              "history lists retained automatic versions newest first",
            );
          }

          const prunedRestore = await handlers.restore({
            artifactId,
            versionId: editIds[0] as string,
            scope: "block",
            tabId: "main",
            nodeId: body,
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(prunedRestore.ok, false);
          if (!prunedRestore.ok) {
            assert.equal(prunedRestore.refusal.error, "not_found");
            assert.equal(prunedRestore.refusal.message, "version_not_found");
          }
          assert.equal(await textOfFirstParagraph(pool, artifactId, "main"), "v5", "a pruned restore writes nothing");

          const retainedRestore = await handlers.restore({
            artifactId,
            versionId: editIds[3] as string,
            scope: "block",
            tabId: "main",
            nodeId: body,
            idempotencyKey: "retention-restore-v4",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(retainedRestore.ok, true, retainedRestore.ok ? "" : `${retainedRestore.refusal.error}`);
          assert.equal(await textOfFirstParagraph(pool, artifactId, "main"), "v4");
          const afterRestore = await automaticVersionIds(pool, artifactId);
          assert.equal(afterRestore.length, 3, "the restore also obeys the automatic limit");
          assert.equal(afterRestore.includes(editIds[3] as string), true, "the restored source stays while referenced");
          assert.equal(afterRestore.includes(editIds[2] as string), false, "the oldest unreferenced version is pruned");

          const namedRestore = await handlers.restore({
            artifactId,
            versionId: named.value.versionId,
            scope: "document",
            idempotencyKey: "retention-restore-named",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(namedRestore.ok, true, namedRestore.ok ? "" : `${namedRestore.refusal.error}`);
          assert.equal(await textOfFirstParagraph(pool, artifactId, "main"), "v0");
          const namedAfter = await pool.query(
            `select "versionId", "name" from "documentV2Versions" where "artifactId" = $1 and "kind" = 'named'`,
            [artifactId],
          );
          assert.equal(namedAfter.rows.length, 1);
          assert.equal(namedAfter.rows[0]?.versionId, named.value.versionId);
          assert.equal(namedAfter.rows[0]?.name, "Named keep");

          const automaticAfterNamed = await automaticVersionIds(pool, artifactId);
          assert.equal(automaticAfterNamed.includes(editIds[3] as string), true);
          assert.equal(automaticAfterNamed.length <= 4, true, "the bound holds plus referenced automatic versions");
          const explicit = await store.pruneDocV2History!({ artifactId, limit: 2 });
          const afterExplicit = await automaticVersionIds(pool, artifactId);
          assert.equal(explicit.deletedVersionIds.length, 1);
          assert.equal(afterExplicit.length, explicit.keptAutomaticVersionIds.length);
          assert.equal(afterExplicit.length <= 3, true, "limit two plus the referenced source");
          assert.equal(
            afterExplicit.includes(editIds[3] as string),
            true,
            "referenced automatic versions survive pruning",
          );
          const second = await store.pruneDocV2History!({ artifactId, limit: 2 });
          assert.deepEqual(second.deletedVersionIds, []);
          assert.equal(second.deletedRows, 0);
          await assert.rejects(() => store.pruneDocV2History!({ artifactId, limit: 0 }), RangeError);
          assert.throws(() => postgresDocV2Store(database, { automaticVersionLimit: 0 }), RangeError);
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);

test(
  "retention order is deterministic, cleans multi-tab rows and keeps named, referenced and other-document versions",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7retention_order", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(pool), { migrationsFolder: migrations });
          const store = postgresDocV2Store(database);
          const owner = await insertUser(pool, "Retention Order");
          const artifactId = await insertArtifact(pool, owner, "Retention references");
          const otherArtifact = await insertArtifact(pool, owner, "Other retention document");
          const state = okState([paragraph(nodeId(1), "state")]);
          const T = Date.parse("2026-12-21T02:00:00.000Z");
          const at = (seconds: number) => new Date(T + seconds * 1000);
          const ids = {
            named: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            a1: "11111111-1111-4111-8111-111111111111",
            a2: "22222222-2222-4222-8222-222222222222",
            a3: "33333333-3333-4333-8333-333333333333",
            a4: "44444444-4444-4444-8444-444444444444",
            other: "99999999-9999-4999-8999-999999999999",
          };
          await insertTab(pool, artifactId, "main", 0);
          await insertTab(pool, artifactId, "notes", 1);
          await insertVersion(pool, {
            artifactId: otherArtifact,
            versionId: ids.other,
            kind: "automatic",
            action: "edit",
            name: null,
            tabId: "main",
            seq: 1,
            createdAt: at(0),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.named,
            kind: "named",
            action: "named",
            name: "Named keep",
            tabId: "main",
            seq: 0,
            createdAt: at(0),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.a1,
            kind: "automatic",
            action: "edit",
            name: null,
            tabId: "main",
            seq: 1,
            createdAt: at(1),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.a1,
            kind: "automatic",
            action: "edit",
            name: null,
            tabId: "notes",
            seq: 1,
            createdAt: at(1),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.a2,
            kind: "automatic",
            action: "edit",
            name: null,
            tabId: "main",
            seq: 2,
            createdAt: at(2),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.a3,
            kind: "automatic",
            action: "edit",
            name: null,
            tabId: "main",
            seq: 3,
            createdAt: at(3),
            state,
            authorId: owner,
          });
          await insertVersion(pool, {
            artifactId,
            versionId: ids.a4,
            kind: "automatic",
            action: "restore",
            name: null,
            tabId: "main",
            seq: 4,
            createdAt: at(4),
            state,
            authorId: owner,
            restoredFromVersionId: ids.a2,
          });
          const protectionBefore = await pool.query(
            `insert into "documentV2ProtectionEvents"
              ("artifactId","tabId","nodeId","action","authorId","authorKind","surface","sessionId","incarnation")
             values ($1,'main',$2,'protect',$3,'person','web','session-1','incarnation-1')
             returning "id"`,
            [artifactId, nodeId(1), owner],
          );
          const protectionId = protectionBefore.rows[0]?.id as string;

          const result = await store.pruneDocV2History!({ artifactId, limit: 2 });
          assert.deepEqual(result.deletedVersionIds, [ids.a1], "oldest automatic version is pruned");
          assert.equal(result.deletedRows, 2, "every tab row of a pruned version is removed");
          assert.deepEqual(
            result.keptAutomaticVersionIds,
            [ids.a4, ids.a3, ids.a2],
            "kept references keep the restoredFrom target while keeping deterministic newest-first order",
          );
          const remaining = await pool.query(
            `select "versionId", "tabId" from "documentV2Versions" where "artifactId" = $1 order by "versionId", "tabId"`,
            [artifactId],
          );
          assert.deepEqual(
            remaining.rows.map((row) => row.versionId),
            [ids.a2, ids.a3, ids.a4, ids.named],
          );
          const otherRows = await pool.query(`select "versionId" from "documentV2Versions" where "artifactId" = $1`, [
            otherArtifact,
          ]);
          assert.deepEqual(
            otherRows.rows.map((row) => row.versionId),
            [ids.other],
            "other documents are untouched",
          );
          const protectionAfter = await pool.query(
            `select "id" from "documentV2ProtectionEvents" where "artifactId" = $1`,
            [artifactId],
          );
          assert.deepEqual(
            protectionAfter.rows.map((row) => row.id),
            [protectionId],
            "protection audit is untouched",
          );

          const again = await store.pruneDocV2History!({ artifactId, limit: 2 });
          assert.deepEqual(again.deletedVersionIds, []);
          assert.deepEqual(again.keptAutomaticVersionIds, [ids.a4, ids.a3, ids.a2], "pruning is idempotent");

          const tieArtifact = await insertArtifact(pool, owner, "Retention tie A");
          const reverseTieArtifact = await insertArtifact(pool, owner, "Retention tie B");
          const tieIds = [
            "00000000-0000-4000-8000-000000000001",
            "00000000-0000-4000-8000-000000000002",
            "00000000-0000-4000-8000-000000000003",
          ];
          const reverseTieIds = [
            "00000000-0000-4000-8000-000000000011",
            "00000000-0000-4000-8000-000000000012",
            "00000000-0000-4000-8000-000000000013",
          ];
          for (const [artifact, order] of [
            [tieArtifact, tieIds],
            [reverseTieArtifact, [...reverseTieIds].reverse()],
          ] as const) {
            for (const [index, versionId] of order.entries()) {
              await insertVersion(pool, {
                artifactId: artifact,
                versionId,
                kind: "automatic",
                action: "edit",
                name: null,
                tabId: "main",
                seq: index + 1,
                createdAt: at(10),
                state,
                authorId: owner,
              });
            }
          }
          const tieA = await store.pruneDocV2History!({ artifactId: tieArtifact, limit: 1 });
          const tieB = await store.pruneDocV2History!({ artifactId: reverseTieArtifact, limit: 1 });
          assert.deepEqual(tieA.keptAutomaticVersionIds, [tieIds[2]]);
          assert.deepEqual(tieB.keptAutomaticVersionIds, [reverseTieIds[2]]);
          assert.deepEqual(tieA.deletedVersionIds, [tieIds[0], tieIds[1]]);
          assert.deepEqual(tieB.deletedVersionIds, [reverseTieIds[0], reverseTieIds[1]]);
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);

test(
  "retention stays bounded under concurrent writes and concurrent pruning",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7retention_concurrency", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(pool), { migrationsFolder: migrations });
          const store = postgresDocV2Store(database, { automaticVersionLimit: 2 });
          const owner = await insertUser(pool, "Retention Concurrent");
          const artifactId = await insertArtifact(pool, owner, "Retention concurrent");
          await insertTab(pool, artifactId, "main", 0);
          const body = nodeId(1);
          await insertDraft(pool, artifactId, "main", okState([paragraph(body, "start")]));
          const named = await createDocV2NamedVersion({
            store,
            artifactId,
            actor: webActor(owner),
            name: "Concurrent keep",
            now: new Date("2026-12-21T03:00:00.000Z"),
          });
          assert.equal(named.ok, true);

          const first = persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "concurrent-edit-1",
            actor: webActor(owner),
            operations: [replaceText("main", body, 0, 0, 5, "one")],
            now: new Date("2026-12-21T03:00:01.000Z"),
          });
          const second = persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "concurrent-edit-2",
            actor: webActor(owner),
            operations: [replaceText("main", body, 0, 0, 5, "two")],
            now: new Date("2026-12-21T03:00:02.000Z"),
          });
          const results = await Promise.all([first, second]);
          assert.equal(results.filter((result) => result.ok).length, 1, "one concurrent writer wins");
          const conflict = results.find((result) => !result.ok);
          assert.ok(conflict !== undefined && conflict.kind === "concurrent_edit", "the loser sees a typed conflict");
          assert.equal((await automaticVersionIds(pool, artifactId)).length, 1);

          let currentText = await textOfFirstParagraph(pool, artifactId, "main");
          for (let edit = 3; edit <= 5; edit += 1) {
            const nextText = `v${edit}`;
            const result = await persistDocV2DocumentBatch({
              store,
              artifactId,
              requestKey: `concurrent-edit-${edit}`,
              actor: webActor(owner),
              operations: [replaceText("main", body, edit - 2, 0, currentText.length, nextText)],
              now: new Date(Date.parse("2026-12-21T03:00:00.000Z") + edit * 1000),
            });
            assert.equal(result.ok, true, result.ok ? "" : `${result.kind}/${result.reason}`);
            currentText = nextText;
          }
          assert.equal((await automaticVersionIds(pool, artifactId)).length, 2, "sequential writes stay bounded");
          const namedRows = await pool.query(
            `select count(*)::int as n from "documentV2Versions" where "artifactId" = $1 and "kind" = 'named'`,
            [artifactId],
          );
          assert.equal(namedRows.rows[0]?.n, 1);

          for (let index = 0; index < 4; index += 1) {
            await insertVersion(pool, {
              artifactId,
              versionId: `77777777-7777-4777-8777-00000000000${index}`,
              kind: "automatic",
              action: "edit",
              name: null,
              tabId: "main",
              seq: 100 + index,
              createdAt: new Date(Date.parse("2026-12-21T01:00:00.000Z") + index * 1000),
              state: okState([paragraph(body, "older")]),
              authorId: owner,
            });
          }
          const totalBefore = (await automaticVersionIds(pool, artifactId)).length;
          assert.equal(totalBefore, 6);
          const [pruneA, pruneB] = await Promise.all([
            store.pruneDocV2History!({ artifactId, limit: 2 }),
            store.pruneDocV2History!({ artifactId, limit: 2 }),
          ]);
          assert.equal(
            pruneA.deletedRows + pruneB.deletedRows,
            totalBefore - 2,
            "serialized prunes delete each row once",
          );
          assert.equal(pruneA.deletedVersionIds.length + pruneB.deletedVersionIds.length, totalBefore - 2);
          assert.equal((await automaticVersionIds(pool, artifactId)).length, 2, "concurrent pruning leaves the bound");
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);
