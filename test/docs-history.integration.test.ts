import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap, type DocAnchor, type DocDocumentOperation } from "@artiflow/domain/doc-operations";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { createDocSyncAuthority } from "../apps/api/src/collab/doc-sync.ts";
import {
  createDocNamedVersion,
  persistDocDocumentBatch,
  updateDocProtectedNodes,
  type DocActor,
} from "../apps/api/src/application/documents/doc-persistence.ts";
import { createDocHistoryHandlers } from "../apps/api/src/application/documents/doc-history.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-history-migrations.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.local DB";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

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

const textOf = (state: DocState, id: string): string => {
  const visit = (node: unknown): string | null => {
    if (typeof node !== "object" || node === null) return null;
    const record = node as Record<string, unknown>;
    const attrs = record.attrs as Record<string, unknown> | undefined;
    if (attrs?.nodeId === id)
      return Array.isArray(record.content)
        ? record.content
            .map((child) =>
              typeof child === "object" && child !== null && (child as { type?: unknown }).type === "text"
                ? String((child as { text?: unknown }).text ?? "")
                : "",
            )
            .join("")
        : "";
    if (!Array.isArray(record.content)) return null;
    for (const child of record.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc) ?? "";
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the history test needs a disposable loopback database",
  );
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

const insertUser = async (pool: Pool, label: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    label,
    `${label}-${id}@example.test`,
  ]);
  return id;
};

const insertArtifact = async (pool: Pool, ownerId: string, title = "Docs history"): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'doc')`, [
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

const webActor = (userId: string): DocActor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId: "web-session-1",
  incarnation: "web-incarnation-1",
});

const mcpActor = (userId: string, key = "session-1"): DocActor => ({
  authorId: userId,
  authorKind: "agent",
  surface: "mcp",
  sessionId: `mcp-${key}`,
  incarnation: `incarnation-${key}`,
  scopes: ["artifacts:read", "artifacts:write"],
});

const replaceTextOp = (
  tabId: string,
  nodeIdValue: string,
  baseSeq: number,
  start: number,
  end: number,
  text: string,
): DocDocumentOperation => ({
  kind: "tab_batch",
  tabId,
  baseSeq,
  operations: [
    {
      op: "replace_range",
      target: { nodeId: nodeIdValue },
      start,
      end,
      content: text === "" ? [] : [{ type: "text", text }],
    },
  ],
});

const draftStateOf = async (pool: Pool, artifactId: string, tabId: string): Promise<DocState> => {
  const rows = await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`, [
    artifactId,
    tabId,
  ]);
  return okStateFrom(rows.rows[0]?.state);
};

const okStateFrom = (raw: unknown): DocState => {
  const checked = validateDocState(raw);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason}`);
  if (!checked.ok) throw new Error("invalid state");
  return checked.value;
};

test(
  "Docs history records named/automatic versions and protection events, restores scopes and keeps permissions and protections",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7history", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(database.pool), { migrationsFolder: migrations });
          const store = postgresDocStore(database);
          const workspace = memoryStore();
          const authority = createDocSyncAuthority({ store });
          const handlers = (surface: "web" | "mcp") =>
            createDocHistoryHandlers({
              store,
              artifactStore: workspace.store,
              surface,
              applyExternal: (external) => authority.applyExternal(external),
            });

          const owner = await insertUser(pool, "D7 Owner");
          const editor = await insertUser(pool, "D7 Editor");
          const artifactId = await insertArtifact(pool, owner);
          await insertTab(pool, artifactId, "main", 0);
          await insertTab(pool, artifactId, "notes", 1);
          const a = nodeId(1);
          const b = nodeId(2);
          const c = nodeId(3);
          const anchors: DocAnchor[] = [
            { id: "c-a", type: "comment", tabId: "main", target: { kind: "node", nodeId: a } },
            { id: "t-a", type: "comment", tabId: "main", target: { kind: "text", nodeId: a, start: 0, end: 5 } },
            { id: "c-b", type: "comment", tabId: "main", target: { kind: "node", nodeId: b } },
          ];
          await insertDraft(pool, artifactId, "main", okState([paragraph(a, "Alpha tail"), paragraph(b, "Beta")]), 2, {
            anchors,
            protectedNodes: [b],
          });
          await insertDraft(pool, artifactId, "notes", okState([paragraph(c, "Gamma")]), 1);
          await insertShare(pool, artifactId, owner, editor, "editor");

          const named = await createDocNamedVersion({
            store,
            artifactId,
            actor: webActor(owner),
            name: "Baseline",
            now: new Date("2026-12-21T10:00:00.000Z"),
          });
          assert.equal(named.ok, true, named.ok ? "" : `${named.kind}/${named.reason}`);
          if (!named.ok) return;
          const namedRows = await pool.query(
            `select "versionId", "kind", "action", "name", "tabId", "seq", "surface", "authorId"
             from "documentVersions" where "artifactId" = $1 order by "tabId"`,
            [artifactId],
          );
          assert.equal(namedRows.rows.length, 2, "a named version captures every Doc tab");
          assert.equal(
            namedRows.rows.every((row) => row.kind === "named" && row.action === "named"),
            true,
          );
          assert.equal(
            namedRows.rows.every((row) => row.name === "Baseline"),
            true,
          );
          assert.equal(
            namedRows.rows.every((row) => row.surface === "web" && row.authorId === owner),
            true,
          );

          const edited = await persistDocDocumentBatch({
            store,
            artifactId,
            requestKey: "d7-edit-a",
            actor: mcpActor(owner, "edit-a"),
            operations: [replaceTextOp("main", a, 2, 5, 10, "")],
            now: new Date("2026-12-21T10:01:00.000Z"),
          });
          assert.equal(edited.ok, true, edited.ok ? "" : `${edited.kind}/${edited.reason}`);
          const later = await persistDocDocumentBatch({
            store,
            artifactId,
            requestKey: "d7-edit-b",
            actor: webActor(owner),
            operations: [replaceTextOp("main", b, 3, 0, 4, "Beta later")],
            now: new Date("2026-12-21T10:02:00.000Z"),
          });
          assert.equal(later.ok, true, later.ok ? "" : `${later.kind}/${later.reason}`);
          const versionsAfterEdits = await pool.query(
            `select "kind", "action", "surface", "seq" from "documentVersions"
             where "artifactId" = $1 and "kind" = 'automatic' order by "createdAt"`,
            [artifactId],
          );
          assert.deepEqual(
            versionsAfterEdits.rows.map((row) => [row.action, row.surface, row.seq]),
            [
              ["edit", "mcp", 3],
              ["edit", "web", 4],
            ],
          );

          const protectedAdd = await updateDocProtectedNodes({
            store,
            artifactId,
            actor: webActor(owner),
            tabId: "main",
            add: [a],
            remove: [b],
            now: new Date("2026-12-21T10:03:00.000Z"),
          });
          assert.equal(protectedAdd.ok, true, protectedAdd.ok ? "" : `${protectedAdd.kind}/${protectedAdd.reason}`);
          const protectionRows = await pool.query(
            `select "nodeId", "action", "tabId", "surface", "authorId" from "documentProtectionEvents"
             where "artifactId" = $1 order by "createdAt"`,
            [artifactId],
          );
          assert.deepEqual(
            protectionRows.rows.map((row) => [row.nodeId, row.action, row.tabId, row.surface, row.authorId]),
            [
              [a, "protect", "main", "web", owner],
              [b, "unprotect", "main", "web", owner],
            ],
          );

          const webHistory = handlers("web");
          const listed = await webHistory.list({ artifactId, caller: { userId: owner, scopes: [] } });
          assert.equal(listed.ok, true, listed.ok ? "" : `${listed.refusal.error}/${listed.refusal.message}`);
          if (!listed.ok) return;
          const entries = (listed.value as { entries: { type: string; kind?: string; action?: string }[] }).entries;
          assert.equal(
            entries.some((entry) => entry.type === "version" && entry.kind === "named"),
            true,
          );
          assert.equal(entries.filter((entry) => entry.type === "protection").length, 2);

          const onlyNamed = await webHistory.list({
            artifactId,
            kind: "named",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(onlyNamed.ok, true);
          if (onlyNamed.ok) {
            const onlyEntries = (onlyNamed.value as { entries: { kind?: string; type: string }[] }).entries;
            assert.equal(onlyEntries.length, 1);
            assert.equal(
              onlyEntries.every((entry) => entry.type === "version" && entry.kind === "named"),
              true,
            );
          }
          const onlyProtection = await webHistory.list({
            artifactId,
            kind: "protection",
            tabId: "main",
            surface: "web",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(onlyProtection.ok, true);
          if (onlyProtection.ok) {
            const onlyEntries = (onlyProtection.value as { entries: { type: string }[] }).entries;
            assert.equal(onlyEntries.length, 2);
            assert.equal(
              onlyEntries.every((entry) => entry.type === "protection"),
              true,
            );
          }
          const onlyMcp = await webHistory.list({
            artifactId,
            surface: "mcp",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(onlyMcp.ok, true);
          if (onlyMcp.ok) {
            const onlyEntries = (
              onlyMcp.value as { entries: { action?: string; actor?: { surface: string } | null }[] }
            ).entries;
            assert.equal(onlyEntries.length, 1);
            assert.equal(onlyEntries[0]?.actor?.surface, "mcp");
          }
          const searched = await webHistory.list({
            artifactId,
            search: "baseline",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(searched.ok, true);
          if (searched.ok) {
            const searchedEntries = (searched.value as { entries: { kind?: string }[] }).entries;
            assert.equal(searchedEntries.length, 1);
            assert.equal(searchedEntries[0]?.kind, "named");
          }
          const detail = await webHistory.list({
            artifactId,
            versionId: named.value.versionId,
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(detail.ok, true);
          if (detail.ok) {
            const version = (detail.value as { version: { tabs: { tabId: string }[] } }).version;
            assert.deepEqual(
              version.tabs.map((tab) => tab.tabId),
              ["main", "notes"],
            );
          }

          const sharesBefore = await pool.query(
            `select "sharedWithUserId", "role" from "artifactShares" where "artifactId" = $1`,
            [artifactId],
          );
          const restoredBlock = await webHistory.restore({
            artifactId,
            versionId: named.value.versionId,
            scope: "block",
            tabId: "main",
            nodeId: a,
            idempotencyKey: "d7-restore-block-a",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(
            restoredBlock.ok,
            true,
            restoredBlock.ok ? "" : `${restoredBlock.refusal.error}/${restoredBlock.refusal.message}`,
          );
          const stateAfterBlock = await draftStateOf(pool, artifactId, "main");
          assert.equal(textOf(stateAfterBlock, a), "Alpha tail", "the restored block returns to the named version");
          assert.equal(textOf(stateAfterBlock, b), "Beta later", "compatible later edits outside the block survive");
          const notesAfterBlock = await draftStateOf(pool, artifactId, "notes");
          assert.equal(textOf(notesAfterBlock, c), "Gamma", "other tabs are untouched by a block restore");
          const mainAfterBlock = await pool.query(
            `select "anchors", "protectedNodes", "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          const anchorsAfterBlock = mainAfterBlock.rows[0]?.anchors as DocAnchor[];
          assert.equal(
            anchorsAfterBlock.some((anchor) => anchor.id === "c-a"),
            true,
            "node anchors survive restore",
          );
          assert.equal(
            anchorsAfterBlock.some((anchor) => anchor.id === "t-a"),
            true,
            "text anchors survive restore",
          );
          assert.equal(
            anchorsAfterBlock.some((anchor) => anchor.id === "c-b"),
            true,
          );
          assert.deepEqual(
            mainAfterBlock.rows[0]?.protectedNodes,
            [a],
            "current protections stay; unprotect is not undone",
          );
          assert.equal(mainAfterBlock.rows[0]?.seq, 5, "restore advances the sequence once");
          const sharesAfter = await pool.query(
            `select "sharedWithUserId", "role" from "artifactShares" where "artifactId" = $1`,
            [artifactId],
          );
          assert.deepEqual(sharesAfter.rows, sharesBefore.rows, "restore never changes permissions");

          const restoreLogs = await pool.query(
            `select "surface", "ops", "transactionId" from "documentOperations"
             where "artifactId" = $1 and "seq" = 5 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.equal(restoreLogs.rows.length, 1);
          assert.equal(restoreLogs.rows[0]?.surface, "web");
          assert.equal(restoreLogs.rows[0]?.ops?.ops?.[0]?.op, "restore_state");
          assert.equal(restoreLogs.rows[0]?.ops?.ops?.[0]?.restoredFromVersionId, named.value.versionId);

          const replay = await webHistory.restore({
            artifactId,
            versionId: named.value.versionId,
            scope: "block",
            tabId: "main",
            nodeId: a,
            idempotencyKey: "d7-restore-block-a",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(replay.ok, true);
          if (replay.ok) assert.equal(replay.value.replayed, true, "the same restore key replays without writing");
          const seqAfterReplay = await pool.query(
            `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.equal(seqAfterReplay.rows[0]?.seq, 5);

          const restoredDoc = await webHistory.restore({
            artifactId,
            versionId: named.value.versionId,
            scope: "document",
            idempotencyKey: "d7-restore-document",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(
            restoredDoc.ok,
            true,
            restoredDoc.ok ? "" : `${restoredDoc.refusal.error}/${restoredDoc.refusal.message}`,
          );
          const mainAfterDoc = await draftStateOf(pool, artifactId, "main");
          const notesAfterDoc = await draftStateOf(pool, artifactId, "notes");
          assert.equal(textOf(mainAfterDoc, a), "Alpha tail");
          assert.equal(textOf(mainAfterDoc, b), "Beta");
          assert.equal(textOf(notesAfterDoc, c), "Gamma");
          const protectedAfterDoc = await pool.query(
            `select "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.deepEqual(protectedAfterDoc.rows[0]?.protectedNodes, [a]);

          await pool.query(`delete from "artifactShares" where "artifactId" = $1`, [artifactId]);
          const revoked = await handlers("mcp").restore({
            artifactId,
            versionId: named.value.versionId,
            scope: "document",
            caller: { userId: editor, scopes: ["artifacts:read", "artifacts:write"] },
          });
          assert.equal(revoked.ok, false, "a revoked editor cannot restore");
          if (!revoked.ok) assert.equal(revoked.refusal.error, "forbidden");
          const seqUnchanged = await pool.query(
            `select "seq" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId],
          );
          assert.equal(seqUnchanged.rows[0]?.seq, 6, "a refused restore writes nothing");
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);
