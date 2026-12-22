import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { buildAnchorMap, type DocAnchor } from "@artiflow/domain/doc-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createAuth } from "../apps/api/src/auth.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { drizzleDocGenerationCreate } from "../apps/api/src/adapters/postgres/generation-service.ts";
import { createDocSyncAuthority } from "../apps/api/src/collab/doc-sync.ts";
import { createRooms } from "../apps/api/src/collab/rooms.ts";
import { createDocWriteTransport, wrapDocPersistenceMetadata } from "../apps/api/src/application/doc/transport.ts";
import { createDocSuggestionHandlers } from "../apps/api/src/application/documents/doc-suggestions.ts";
import {
  commentNotificationDrafts,
  createDocGenerationNotifier,
  createDocSuggestionNotifier,
  generationInterruptionDrafts,
  listDocNotifications,
  markDocNotificationsRead,
  recordDocNotifications,
  shareNotificationDrafts,
  suggestionDecidedDrafts,
} from "../apps/api/src/application/notifications/notifications.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createNotificationsApp } from "../apps/api/src/routes/notifications.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { docReadHandler, plainDocApply } from "./helpers/doc-handlers.ts";

const DRIZZLE = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";
const ORIGIN = "http://127.0.0.1:5173";
const WRITER_SCOPES = ["artifacts:read", "artifacts:write"];
const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = { heading: nodeId(1), price: nodeId(2), note: nodeId(3) } as const;

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const heading = (id: string, text: string) => ({
  type: "heading" as const,
  attrs: { nodeId: id, level: 1 },
  content: [{ type: "text" as const, text }],
});

const fixtureState = (): DocState => {
  const checked = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        heading(ids.heading, "Presupuesto"),
        paragraph(ids.price, "El precio es $15.000 por mes."),
        paragraph(ids.note, "Nota de alcance."),
      ],
    },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error.reason);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the notifications test needs a disposable loopback database",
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
    `${label.toLowerCase().replaceAll(" ", "-")}-${id}@example.test`,
  ]);
  return id;
};

const seedArtifact = async (pool: Pool, ownerId: string): Promise<string> => {
  const artifactId = randomUUID();
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'D6 Notificaciones', 'doc')`,
    [artifactId, ownerId],
  );
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, 'main', 'main', 0)`,
    [artifactId],
  );
  const anchors: DocAnchor[] = [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb)`,
    [
      artifactId,
      JSON.stringify(fixtureState()),
      JSON.stringify(anchors),
      JSON.stringify(buildAnchorMap(anchors)),
      JSON.stringify([]),
    ],
  );
  return artifactId;
};

const insertShare = async (pool: Pool, artifactId: string, ownerId: string, userId: string, role: string) => {
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, $4)`,
    [artifactId, userId, ownerId, role],
  );
};

const connectTools = async (input: {
  database: Database;
  handlers?: ReturnType<typeof createDocSuggestionHandlers>;
  userId: string;
  scopes: string[];
}) => {
  const artifactStore = memoryStore().store;
  const docStore = postgresDocStore(input.database);
  const documents = drizzleDocumentStore(input.database);
  const rooms = createRooms({
    store: documents,
    artifactStore,
    docPersistence: wrapDocPersistenceMetadata(docStore),
    log: () => undefined,
  });
  const docWriteTransport = createDocWriteTransport({
    store: docStore,
    documents,
    surface: "mcp",
    applyExternal: (external) => rooms.applyExternalDoc(external),
  });
  const backend = createMcpBackend(input.database, artifactStore, undefined, {
    docGeneration: {
      createArtifact: drizzleDocGenerationCreate(input.database, artifactStore),
      writeTransport: docWriteTransport,
    },
  });
  const server = createArtifactTools({
    backend: backend as McpBackend,
    database: input.database,
    store: artifactStore,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    docRead: docReadHandler(input.database, "mcp"),
    docApply: plainDocApply(docWriteTransport),
    ...(input.handlers === undefined ? {} : { docSuggestions: input.handlers }),
  })({ userId: input.userId, scopes: input.scopes });
  const client = new Client({ name: "d6-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; content?: unknown }>;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError ?? false, false, JSON.stringify(payload));
    return payload;
  };
  return { ok, call, close: () => client.close() };
};

const proposerOps = (text: string) => ({
  ops: [
    {
      op: "replace_range",
      target: { nodeId: ids.price },
      start: 13,
      end: 20,
      content: [{ type: "text" as const, text }],
    },
  ],
});

test(
  "D6 notifications: MCP suggestions and decisions group by intervention, dedupe replays and hide revoked artifacts",
  { skip: SKIP, timeout: 180_000 },
  async () => {
    await withDisposableDatabase("d6_notifications", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      const servers: { close: () => Promise<void> }[] = [];
      try {
        await migrate(drizzle(pool), { migrationsFolder: DRIZZLE });
        const ownerId = await insertUser(pool, "D6 Owner");
        const editorId = await insertUser(pool, "D6 Editor");
        const artifactId = await seedArtifact(pool, ownerId);
        await insertShare(pool, artifactId, ownerId, editorId, "editor");

        const store = postgresDocStore(database);
        const authority = createDocSyncAuthority({ store, log: () => undefined });
        const handlers = createDocSuggestionHandlers({
          store,
          surface: "mcp",
          applyExternal: (external) => authority.applyExternal(external),
          notifications: createDocSuggestionNotifier(database.db),
        });
        const editor = await connectTools({ database, handlers, userId: editorId, scopes: WRITER_SCOPES });
        servers.push(editor);

        const first = await editor.ok("document_suggest", {
          artifactId,
          tabId: "main",
          intervention: "mcp-batch-notif",
          ...proposerOps("$18.000"),
        });
        const second = await editor.ok("document_suggest", {
          artifactId,
          tabId: "main",
          intervention: "mcp-batch-notif",
          ...proposerOps("$19.000"),
        });
        const secondId = String(second.id);
        assert.notEqual(String(first.id), secondId);

        const ownerList = await listDocNotifications(database.db, ownerId);
        assert.equal(ownerList.unreadCount, 2);
        assert.equal(ownerList.groups.length, 1, "one MCP intervention collapses into one group");
        const ownerGroup = ownerList.groups[0];
        if (ownerGroup === undefined) throw new Error("missing notification group");
        assert.equal(ownerGroup.interventionKey, "intervention:mcp-batch-notif");
        assert.equal(ownerGroup.artifactId, artifactId);
        assert.equal(ownerGroup.artifactTitle, "D6 Notificaciones");
        assert.equal(ownerGroup.count, 2);
        assert.equal(ownerGroup.unreadCount, 2);
        assert.deepEqual(ownerGroup.kinds, ["suggestion"]);
        assert.equal(ownerGroup.events[0]?.surface, "mcp");
        assert.equal(ownerGroup.events[0]?.actorId, editorId);
        assert.equal(ownerGroup.events[0]?.actorKind, "agent");
        assert.equal(ownerGroup.events[0]?.actorName, "D6 Editor");
        assert.deepEqual(Object.keys(ownerGroup.events[0]?.target ?? {}).sort(), ["suggestionId", "tabId"]);

        const editorListBefore = await listDocNotifications(database.db, editorId);
        assert.equal(editorListBefore.groups.length, 0, "a notification is never delivered to its author");

        const decided = await editor.ok("document_decide", {
          artifactId,
          tabId: "main",
          suggestionId: secondId,
          verdict: "reject",
          idempotencyKey: "d6-decide-1",
        });
        assert.equal(decided.verdict, "reject");
        const replay = await editor.ok("document_decide", {
          artifactId,
          tabId: "main",
          suggestionId: secondId,
          verdict: "reject",
          idempotencyKey: "d6-decide-1",
        });
        assert.equal(replay.replayed, true);

        const rows = await pool.query<{ count: string }>(
          `select count(*)::text as count from "documentNotifications" where "recipientId" = $1`,
          [ownerId],
        );
        assert.equal(rows.rows[0]?.count, "2", "the decision replays without adding rows to the owner");

        const editorList = await listDocNotifications(database.db, editorId);
        assert.equal(editorList.groups.length, 1);
        const decisionGroup = editorList.groups[0];
        if (decisionGroup === undefined) throw new Error("missing decision group");
        assert.equal(decisionGroup.interventionKey, "intervention:mcp-batch-notif");
        assert.deepEqual(decisionGroup.kinds, ["decision"]);
        assert.equal(decisionGroup.count, 1, "a repeated decision replay never duplicates the notification");
        assert.equal(decisionGroup.events[0]?.actorKind, "agent");

        await pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
          artifactId,
          editorId,
        ]);
        const revokedList = await listDocNotifications(database.db, editorId);
        assert.equal(revokedList.groups.length, 0, "revoking access hides the artifact and its notifications");
        assert.equal(revokedList.unreadCount, 0);
        const probe = await pool.query<{ target: Record<string, unknown> }>(
          `select "target" from "documentNotifications" where "recipientId" = $1`,
          [editorId],
        );
        assert.equal(probe.rows.length, 1);
        assert.deepEqual(Object.keys(probe.rows[0]?.target ?? {}).sort(), ["suggestionId", "tabId"]);
      } finally {
        for (const server of servers) await server.close();
        await pool.end().catch(() => undefined);
      }
    });
  },
);

test(
  "D6 notifications: mentions, assignments, replies and invitations dedupe, respect access and carry no document content",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("d6_comments", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      try {
        await migrate(drizzle(pool), { migrationsFolder: DRIZZLE });
        const ownerId = await insertUser(pool, "D6 Owner");
        const anaId = await insertUser(pool, "D6 Ana");
        const bobId = await insertUser(pool, "D6 Bob");
        const outsiderId = await insertUser(pool, "D6 Outsider");
        const artifactId = await seedArtifact(pool, ownerId);
        await insertShare(pool, artifactId, ownerId, anaId, "editor");
        await insertShare(pool, artifactId, ownerId, bobId, "commenter");
        const rootId = randomUUID();
        const replyId = randomUUID();

        const drafts = commentNotificationDrafts({
          artifactId,
          actorId: ownerId,
          surface: "web",
          rootCommentId: rootId,
          commentId: rootId,
          mentionIds: [anaId, bobId, outsiderId, ownerId],
          assigneeId: bobId,
        });
        const firstWrite = await recordDocNotifications(database.db, drafts);
        assert.equal(firstWrite.inserted, 3, "ana mention, bob mention and bob assignment are stored");
        assert.equal(firstWrite.unreadable, 1, "the outsider without access is never notified");
        assert.equal(firstWrite.dropped, 1, "the owner mentioning themselves is dropped");

        const repeated = await recordDocNotifications(database.db, drafts);
        assert.equal(repeated.inserted, 0, "replaying the same events inserts nothing");

        const replyDrafts = commentNotificationDrafts({
          artifactId,
          actorId: anaId,
          surface: "web",
          rootCommentId: rootId,
          commentId: replyId,
          mentionIds: [bobId],
          replyRecipientIds: [ownerId, bobId],
        });
        await recordDocNotifications(database.db, replyDrafts);
        const bobList = await listDocNotifications(database.db, bobId);
        assert.equal(bobList.groups.length, 1, "the whole thread collapses into one intervention group");
        const bobGroup = bobList.groups[0];
        if (bobGroup === undefined) throw new Error("missing thread group");
        assert.deepEqual([...bobGroup.kinds].sort(), ["assignment", "mention", "reply"]);
        assert.equal(bobGroup.count, 4);
        assert.equal(
          bobGroup.events.every((event) => event.target.commentId === rootId),
          true,
        );

        const forbiddenText = await pool.query<{ hits: string }>(
          `select count(*)::text as hits from "documentNotifications"
           where "target"::text ilike '%secret%' or "target"::text ilike '%body%' or "target"::text ilike '%quote%'`,
        );
        assert.equal(forbiddenText.rows[0]?.hits, "0", "notification targets carry ids only");

        const invitation = await recordDocNotifications(
          database.db,
          shareNotificationDrafts({ artifactId, shareId: randomUUID(), actorId: ownerId, recipientId: anaId }),
        );
        assert.equal(invitation.inserted, 1);
        const anaList = await listDocNotifications(database.db, anaId);
        assert.equal(
          anaList.groups.some((group) => group.kinds.includes("invitation")),
          true,
        );
        assert.equal(
          anaList.groups.some((group) => group.kinds.includes("mention")),
          true,
        );

        const marked = await markDocNotificationsRead(database.db, anaId, { all: true });
        assert.equal(marked.read, anaList.unreadCount);
        const afterRead = await listDocNotifications(database.db, anaId);
        assert.equal(afterRead.unreadCount, 0);
        assert.equal(
          afterRead.groups.every((group) => group.readAt !== null),
          true,
        );

        const crossUser = await markDocNotificationsRead(database.db, ownerId, {
          ids: [anaList.groups[0]?.events[0]?.id ?? randomUUID()],
        });
        assert.equal(crossUser.read, 0, "a recipient cannot mark someone else's notifications read");

        const interrupted = generationInterruptionDrafts({
          artifactId,
          sessionId: "gen-session-1",
          tabId: "main",
          ownerId,
          status: "cancelled",
          pendingReservations: 2,
          surface: "mcp",
        });
        const interruptedWrite = await recordDocNotifications(database.db, interrupted);
        assert.equal(interruptedWrite.inserted, 1);
        const quiet = generationInterruptionDrafts({
          artifactId,
          sessionId: "gen-session-2",
          tabId: "main",
          ownerId,
          status: "cancelled",
          pendingReservations: 0,
          surface: "mcp",
        });
        assert.equal(quiet.length, 0, "a generation with nothing pending raises no interruption");

        const notifier = createDocGenerationNotifier(database.db);
        await notifier({
          artifactId,
          sessionId: "gen-session-1",
          tabId: "main",
          ownerId,
          status: "cancelled",
          pendingReservations: 2,
          surface: "mcp",
        });
        const ownerList = await listDocNotifications(database.db, ownerId);
        const interruptionGroup = ownerList.groups.find((group) => group.kinds.includes("interruption"));
        assert.ok(interruptionGroup, "the owner receives the interrupted generation notification");
        assert.equal(interruptionGroup.interventionKey, "generation:gen-session-1");
        assert.equal(interruptionGroup.count, 1, "notifier replays never duplicate the interruption");
        assert.deepEqual(Object.keys(interruptionGroup.events[0]?.target ?? {}).sort(), [
          "generationSessionId",
          "tabId",
        ]);

        const decidedDrafts = suggestionDecidedDrafts({
          artifactId,
          verdict: "accept",
          suggestions: [{ id: "sgv_0123456789ab", tabId: "main", intervention: "mcp-batch-notif", authorId: anaId }],
          deciderId: ownerId,
          deciderKind: "agent",
          deciderSurface: "mcp",
        });
        const decisionWrite = await recordDocNotifications(database.db, decidedDrafts);
        assert.equal(decisionWrite.inserted, 1);

        const notificationsApp = new Hono();
        notificationsApp.route(
          "/",
          createNotificationsApp({
            database,
            auth: { api: { getSession: async () => null } } as unknown as ReturnType<typeof createAuth>,
            publicOrigin: ORIGIN,
            principal: true,
          }),
        );
        const headersFor = (userId: string) => ({
          "x-artiflow-principal": JSON.stringify({ userId, scopes: ["artifacts:read"] }),
          "content-type": "application/json",
          origin: ORIGIN,
        });
        const unauth = await notificationsApp.request("/api/notifications", { method: "GET" });
        assert.equal(unauth.status, 401);
        const listed = await notificationsApp.request("/api/notifications", {
          method: "GET",
          headers: headersFor(anaId),
        });
        assert.equal(listed.status, 200);
        const body = (await listed.json()) as { unreadCount: number; groups: { kinds: string[] }[] };
        assert.equal(body.unreadCount, 1);
        assert.equal(
          body.groups.some((group) => group.kinds.includes("decision")),
          true,
        );
        const badRead = await notificationsApp.request("/api/notifications/read", {
          method: "POST",
          headers: headersFor(anaId),
          body: JSON.stringify({ ids: ["not-a-uuid"] }),
        });
        assert.equal(badRead.status, 400);
        const markedAll = await notificationsApp.request("/api/notifications/read", {
          method: "POST",
          headers: headersFor(anaId),
          body: JSON.stringify({ all: true }),
        });
        assert.equal(markedAll.status, 200);
        const revokedBefore = await listDocNotifications(database.db, bobId);
        assert.ok(revokedBefore.unreadCount > 0);
        await pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
          artifactId,
          bobId,
        ]);
        const revokedAfter = await listDocNotifications(database.db, bobId);
        assert.equal(revokedAfter.groups.length, 0, "revoking bob's access hides the thread notifications");
      } finally {
        await pool.end().catch(() => undefined);
      }
    });
  },
);

test(
  "D6 notifications over MCP: the notifications tool lists groups for the caller only and needs read scope",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("d6_mcp", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      const servers: { close: () => Promise<void> }[] = [];
      try {
        await migrate(drizzle(pool), { migrationsFolder: DRIZZLE });
        const ownerId = await insertUser(pool, "D6 Owner");
        const anaId = await insertUser(pool, "D6 Ana");
        const strangerId = await insertUser(pool, "D6 Stranger");
        const artifactId = await seedArtifact(pool, ownerId);
        await insertShare(pool, artifactId, ownerId, anaId, "editor");
        await recordDocNotifications(
          database.db,
          commentNotificationDrafts({
            artifactId,
            actorId: ownerId,
            surface: "web",
            rootCommentId: randomUUID(),
            commentId: randomUUID(),
            mentionIds: [anaId],
          }),
        );
        const owner = await connectTools({ database, userId: anaId, scopes: WRITER_SCOPES });
        servers.push(owner);
        const listed = await owner.ok("artifact_list_notifications", {});
        const groups = listed.groups as { artifactTitle: string; kinds: string[]; count: number }[];
        assert.equal(listed.unreadCount, 1);
        assert.equal(groups.length, 1);
        assert.equal(groups[0]?.artifactTitle, "D6 Notificaciones");
        assert.deepEqual(groups[0]?.kinds, ["mention"]);
        assert.equal(groups[0]?.count, 1);

        const stranger = await connectTools({ database, userId: strangerId, scopes: WRITER_SCOPES });
        servers.push(stranger);
        const empty = await stranger.ok("artifact_list_notifications", {});
        assert.equal(empty.unreadCount, 0);
        assert.deepEqual(empty.groups, []);

        const reader = await connectTools({ database, userId: anaId, scopes: ["artifacts:write"] });
        servers.push(reader);
        const refused = await reader.call("artifact_list_notifications", {});
        assert.equal(refused.isError, true, "a write-only token cannot read notifications");
      } finally {
        for (const server of servers) await server.close();
        await pool.end().catch(() => undefined);
      }
    });
  },
);

test(
  "D6 notifications: an MCP generation interrupted with pending reservations notifies the owner once",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("d6_generation", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      const servers: { close: () => Promise<void> }[] = [];
      try {
        await migrate(drizzle(pool), { migrationsFolder: DRIZZLE });
        const ownerId = await insertUser(pool, "D6 Owner");
        const owner = await connectTools({ database, userId: ownerId, scopes: WRITER_SCOPES });
        servers.push(owner);
        const started = await owner.ok("artifact_generation_start", {
          title: "Propuesta interrumpida",
          kind: "doc",
          idempotencyKey: "d6-gen-start-1",
          outline: [{ label: "Resumen" }, { label: "Alcance" }],
        });
        const artifactId = String(started.artifactId);
        assert.equal((started.reservations as unknown[]).length, 2);
        const before = await listDocNotifications(database.db, ownerId);
        assert.equal(before.groups.length, 0);

        await owner.ok("artifact_generation_update", {
          artifactId,
          idempotencyKey: "d6-gen-cancel-1",
          mutation: { kind: "cancel" },
        });
        const once = await listDocNotifications(database.db, ownerId);
        assert.equal(once.groups.length, 1);
        const group = once.groups[0];
        if (group === undefined) throw new Error("missing interruption group");
        assert.deepEqual(group.kinds, ["interruption"]);
        assert.equal(group.count, 1);
        assert.equal(group.artifactTitle, "Propuesta interrumpida");
        assert.equal(group.events[0]?.surface, "mcp");
        assert.equal(group.events[0]?.actorKind, "agent");
        assert.match(group.interventionKey, /^generation:/);
        assert.deepEqual(Object.keys(group.events[0]?.target ?? {}).sort(), ["generationSessionId", "tabId"]);
        assert.equal(group.events[0]?.target.generationSessionId, String(started.sessionId));

        await owner.ok("artifact_generation_update", {
          artifactId,
          idempotencyKey: "d6-gen-cancel-2",
          mutation: { kind: "cancel" },
        });
        const twice = await listDocNotifications(database.db, ownerId);
        assert.equal(twice.groups.length, 1);
        assert.equal(twice.groups[0]?.count, 1, "a repeated cancel never duplicates the interruption");
      } finally {
        for (const server of servers) await server.close();
        await pool.end().catch(() => undefined);
      }
    });
  },
);
