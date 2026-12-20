import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { canonicalDocV2Bytes, docV2Digest, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";
import { convertGfmMarkdownToDocV2, projectMarkdown } from "@artiflow/domain/doc-v2-markdown";
import { readRevisionBytes } from "@artiflow/domain/doc-readers";
import { documentBlocks } from "@artiflow/domain/document-operations";

import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createDocV2SyncAuthority } from "../apps/api/src/collab/doc-v2-sync.ts";
import {
  createDocV2NamedVersion,
  persistDocV2DocumentBatch,
  updateDocV2ProtectedNodes,
  type DocV2Actor,
} from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { createDocV2HistoryHandlers } from "../apps/api/src/domain/documents/doc-v2-history.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { stageHistoryMigrations, removeStagedHistoryMigrations } from "./helpers/docs-v2-history-migrations.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.local DB";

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
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const textOf = (state: DocV2State, id: string): string => {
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

const insertArtifact = async (pool: Pool, ownerId: string, title = "Docs v2 history"): Promise<string> => {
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
  seq: number,
  options: { anchors?: DocV2Anchor[]; protectedNodes?: string[] } = {},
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

const webActor = (userId: string): DocV2Actor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId: "web-session-1",
  incarnation: "web-incarnation-1",
});

const mcpActor = (userId: string, key = "session-1"): DocV2Actor => ({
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
): DocV2DocumentOperation => ({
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

const draftStateOf = async (pool: Pool, artifactId: string, tabId: string): Promise<DocV2State> => {
  const rows = await pool.query(`select "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`, [
    artifactId,
    tabId,
  ]);
  return okStateFrom(rows.rows[0]?.state);
};

const okStateFrom = (raw: unknown): DocV2State => {
  const checked = validateDocV2State(raw);
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason}`);
  if (!checked.ok) throw new Error("invalid state");
  return checked.value;
};

test(
  "Docs v2 history records named/automatic versions and protection events, restores scopes and keeps permissions and protections",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7history", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(database.pool), { migrationsFolder: migrations });
          const store = postgresDocV2Store(database);
          const workspace = memoryStore();
          const authority = createDocV2SyncAuthority({ store });
          const handlers = (surface: "web" | "mcp") =>
            createDocV2HistoryHandlers({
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
          const anchors: DocV2Anchor[] = [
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

          const named = await createDocV2NamedVersion({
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
             from "documentV2Versions" where "artifactId" = $1 order by "tabId"`,
            [artifactId],
          );
          assert.equal(namedRows.rows.length, 2, "a named version captures every v2 tab");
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

          const edited = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "d7-edit-a",
            actor: mcpActor(owner, "edit-a"),
            operations: [replaceTextOp("main", a, 2, 5, 10, "")],
            now: new Date("2026-12-21T10:01:00.000Z"),
          });
          assert.equal(edited.ok, true, edited.ok ? "" : `${edited.kind}/${edited.reason}`);
          const later = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: "d7-edit-b",
            actor: webActor(owner),
            operations: [replaceTextOp("main", b, 3, 0, 4, "Beta later")],
            now: new Date("2026-12-21T10:02:00.000Z"),
          });
          assert.equal(later.ok, true, later.ok ? "" : `${later.kind}/${later.reason}`);
          const versionsAfterEdits = await pool.query(
            `select "kind", "action", "surface", "seq" from "documentV2Versions"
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

          const protectedAdd = await updateDocV2ProtectedNodes({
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
            `select "nodeId", "action", "tabId", "surface", "authorId" from "documentV2ProtectionEvents"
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
          const anchorsAfterBlock = mainAfterBlock.rows[0]?.anchors as DocV2Anchor[];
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

test(
  "restoring across the conversion snapshot boundary works both ways and leaves historical bytes and replay intact",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const migrations = stageHistoryMigrations();
    try {
      await withDisposableDatabase("d7conversion", async ({ url }) => {
        const database = createDatabase(url);
        const pool = database.pool;
        try {
          await migrate(drizzle(database.pool), { migrationsFolder: migrations });
          const store = postgresDocV2Store(database);
          const workspace = memoryStore();
          const authority = createDocV2SyncAuthority({ store });
          const handlers = createDocV2HistoryHandlers({
            store,
            artifactStore: workspace.store,
            surface: "web",
            applyExternal: (external) => authority.applyExternal(external),
          });
          const owner = await insertUser(pool, "D7 Boundary");
          const artifactId = await insertArtifact(pool, owner, "Conversion boundary");
          await insertTab(pool, artifactId, "main", 0);
          const v1Text = "# Documento v1\n\nTexto previo a la frontera.\n";
          const v1Bytes = new TextEncoder().encode(v1Text);
          const v1Sha = createHash("sha256").update(v1Bytes).digest("hex");
          const v1Key = `artifacts/${randomUUID()}`;
          const v1Stored = await workspace.store.putRevisionAtKey(v1Key, v1Bytes, v1Sha);
          assert.equal(v1Stored.ok, true);
          const v1Scanned = documentBlocks(v1Text);
          const v1Blocks = v1Scanned.map((block, index) => ({
            id: `b_${(index + 1).toString(16).padStart(8, "0")}`,
            kind: block.kind,
            content: block.content,
            line: block.line,
            column: block.column,
          }));
          const v1BlockIndex = Object.fromEntries(
            v1Blocks.map((block) => [block.id, { line: block.line, column: block.column, kind: block.kind }]),
          );
          let mint = 100;
          const converted = convertGfmMarkdownToDocV2(
            {
              artifactId,
              tabId: "main",
              document: { formatVersion: 1, text: v1Text },
              blocks: v1Blocks.map(({ id, kind, content }) => ({ id, kind, content })),
              sourceSeq: 3,
              boundarySeq: 4,
            },
            { mintNodeId: () => nodeId(mint++) },
          );
          assert.equal(converted.ok, true, converted.ok ? "" : JSON.stringify(converted.error));
          if (!converted.ok) return;
          const mapSaved = await store.writeConversionMap({ artifactId, map: converted.value.map });
          assert.equal(mapSaved.saved, true, mapSaved.saved ? "" : mapSaved.detail);
          const v2State = converted.value.state;
          const v2Bytes = canonicalDocV2Bytes(v2State);
          const v2Sha = createHash("sha256").update(v2Bytes).digest("hex");
          const v2Key = `artifacts/${randomUUID()}`;
          const v2Stored = await workspace.store.putRevisionAtKey(v2Key, v2Bytes, v2Sha);
          assert.equal(v2Stored.ok, true);
          const rev1 = randomUUID();
          const rev2 = randomUUID();
          await pool.query(
            `insert into "artifactRevisions"
              ("id", "artifactId", "tabId", "revision", "formatVersion", "seqFrom", "seqTo", "sizeBytes", "sha256", "storageKey", "blockIndex")
             values ($1, $2, 'main', 1, 1, 1, 3, $3, $4, $5, $10::jsonb),
                    ($6, $2, 'main', 2, 2, 4, 4, $7, $8, $9, null)`,
            [
              rev1,
              artifactId,
              v1Bytes.length,
              v1Sha,
              v1Key,
              rev2,
              v2Bytes.length,
              v2Sha,
              v2Key,
              JSON.stringify(v1BlockIndex),
            ],
          );
          await pool.query(
            `update "documentTabs" set "publishedSeq" = 4, "currentRevisionId" = $2 where "artifactId" = $1 and "tabId" = 'main'`,
            [artifactId, rev2],
          );
          const firstHeading = v2State.doc.content.find((node) => node.type === "heading");
          assert.ok(firstHeading, "the converted v1 heading exists");
          const firstHeadingId = firstHeading.attrs.nodeId;
          const editedState: DocV2State = {
            ...v2State,
            doc: {
              ...v2State.doc,
              content: [
                ...v2State.doc.content,
                {
                  type: "paragraph",
                  attrs: { nodeId: nodeId(102) },
                  content: [{ type: "text", text: "Párrafo posterior" }],
                },
              ],
            },
          };
          const validatedEdited = validateDocV2State(editedState);
          assert.equal(validatedEdited.ok, true);
          if (!validatedEdited.ok) return;
          const anchors: DocV2Anchor[] = [
            {
              id: "boundary-comment",
              type: "comment",
              tabId: "main",
              target: { kind: "node", nodeId: firstHeadingId },
            },
          ];
          await insertDraft(pool, artifactId, "main", validatedEdited.value, 5, {
            anchors,
            protectedNodes: [firstHeadingId],
          });
          const beforeBytes = {
            v1: Buffer.from(
              (await workspace.store.getRevision(v1Key, v1Sha)).ok
                ? ((await workspace.store.getRevision(v1Key, v1Sha)) as { ok: true; value: { bytes: Uint8Array } })
                    .value.bytes
                : [],
            ),
            v2: Buffer.from(
              (await workspace.store.getRevision(v2Key, v2Sha)).ok
                ? ((await workspace.store.getRevision(v2Key, v2Sha)) as { ok: true; value: { bytes: Uint8Array } })
                    .value.bytes
                : [],
            ),
          };
          const tail = await handlers.restore({
            artifactId,
            versionId: `revision:${rev1}`,
            scope: "tab",
            tabId: "main",
            idempotencyKey: "d7-boundary-v1",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(tail.ok, true, tail.ok ? "" : `${tail.refusal.error}/${tail.refusal.message}`);
          const stateFromV1 = await draftStateOf(pool, artifactId, "main");
          const projectedV1 = projectMarkdown(stateFromV1).markdown;
          assert.match(projectedV1, /Documento v1/);
          assert.match(projectedV1, /Texto previo a la frontera\./);
          const anchorsFromV1 = (
            await pool.query(
              `select "anchors", "protectedNodes" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            )
          ).rows[0];
          const anchorsFromV1List = Array.isArray(anchorsFromV1?.anchors)
            ? (anchorsFromV1.anchors as DocV2Anchor[])
            : [];
          assert.equal(
            anchorsFromV1List.some((anchor) => anchor.id === "boundary-comment"),
            true,
          );
          assert.deepEqual(anchorsFromV1?.protectedNodes, [firstHeadingId]);

          const head = await handlers.restore({
            artifactId,
            versionId: `revision:${rev2}`,
            scope: "tab",
            tabId: "main",
            idempotencyKey: "d7-boundary-v2",
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(head.ok, true, head.ok ? "" : `${head.refusal.error}/${head.refusal.message}`);
          const stateFromV2 = await draftStateOf(pool, artifactId, "main");
          assert.deepEqual(stateFromV2, v2State);
          assert.equal(docV2Digest(stateFromV2), docV2Digest(v2State));

          const afterV1 = await workspace.store.getRevision(v1Key, v1Sha);
          const afterV2 = await workspace.store.getRevision(v2Key, v2Sha);
          assert.equal(afterV1.ok, true);
          assert.equal(afterV2.ok, true);
          if (afterV1.ok && afterV2.ok) {
            assert.deepEqual(Buffer.from(afterV1.value.bytes), beforeBytes.v1, "historical v1 bytes stay untouched");
            assert.deepEqual(Buffer.from(afterV2.value.bytes), beforeBytes.v2, "historical v2 bytes stay untouched");
          }
          const revisions = await pool.query(
            `select "id", "formatVersion", "sha256" from "artifactRevisions" where "artifactId" = $1 order by "revision"`,
            [artifactId],
          );
          assert.deepEqual(
            revisions.rows.map((row) => [row.id, row.formatVersion, row.sha256]),
            [
              [rev1, 1, v1Sha],
              [rev2, 2, v2Sha],
            ],
          );
          const history = await handlers.list({
            artifactId,
            versionId: `revision:${rev1}`,
            caller: { userId: owner, scopes: [] },
          });
          assert.equal(history.ok, true);
          if (history.ok) {
            const version = (history.value as { version: { formatVersion: number; tabs: { state: DocV2State }[] } })
              .version;
            assert.equal(version.formatVersion, 1);
            assert.equal(
              projectMarkdown(version.tabs[0] ? version.tabs[0].state : v2State).markdown.includes("Documento v1"),
              true,
            );
          }

          const logs = await pool.query(
            `select "baseSeq", "ops" from "documentOperations"
             where "artifactId" = $1 and "tabId" = 'main' order by "seq"`,
            [artifactId],
          );
          assert.equal(logs.rows.length, 2);
          const secondLog = logs.rows[1];
          assert.equal(secondLog?.ops?.ops?.[0]?.op, "restore_state");
          const replayed = readRevisionBytes(v2Bytes, 2, { tabId: "main" });
          assert.equal(replayed.ok, true);
          if (replayed.ok && replayed.value.formatVersion === 2) assert.deepEqual(replayed.value, v2State);
        } finally {
          await database.close().catch(() => undefined);
        }
      });
    } finally {
      removeStagedHistoryMigrations(migrations);
    }
  },
);
