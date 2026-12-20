import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import OriginWebSocket from "ws";

import { validateDocV2State, docV2Digest, type DocV2ParagraphNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";
import { updateDocV2ProtectedNodes, type DocV2Actor } from "../apps/api/src/domain/documents/doc-v2-persistence.ts";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import {
  attachCollabServer,
  COLLAB_CLOSE_FORBIDDEN,
  COLLAB_CLOSE_NOT_FOUND,
  COLLAB_CLOSE_UNAUTHORIZED,
  type CollabAuthorizer,
} from "../apps/api/src/collab/socket.ts";
import {
  createDocV2SyncClient,
  type DocV2SyncClient,
  type DocV2SyncOutboxStorage,
} from "../apps/dashboard/src/doc-v2-sync-client.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const MIGRATIONS = new URL("../drizzle", import.meta.url).pathname;
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, value: string): DocV2ParagraphNode => ({
  type: "paragraph",
  attrs: { nodeId },
  content: [{ type: "text", text: value }],
});

const rawState = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const okState = (input: unknown): DocV2State => {
  const result = validateDocV2State(input);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const insertOp = (baseSeq: number, nodeId: string, text: string, index = 1): DocV2DocumentOperation => ({
  kind: "tab_batch",
  tabId: "main",
  baseSeq,
  operations: [
    {
      op: "insert_nodes",
      parent: "doc",
      index,
      nodes: [paragraph(nodeId, text)],
    },
  ],
});

const basesOf = (operations: readonly DocV2DocumentOperation[]) => {
  const map = new Map<string, number>();
  for (const op of operations) {
    if (op.kind === "tab_batch" && !map.has(op.tabId)) map.set(op.tabId, op.baseSeq);
  }
  return [...map.entries()].map(([tabId, seq]) => ({ tabId, seq }));
};

const assertLoopback = (): URL => {
  const url = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the sync test needs a disposable loopback database",
  );
  return url;
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { admin: Pool; url: string; name: string }) => Promise<void>,
): Promise<void> => {
  const raw = assertLoopback();
  const admin = new Pool({ connectionString: DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    await body({ admin, url: url.toString(), name });
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
};

const seedDatabase = async (pool: Pool, users: { owner: string; editor: string }, state: DocV2State) => {
  const artifactId = randomUUID();
  for (const [label, id] of Object.entries(users)) {
    await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
      id,
      label,
      `${label}-${id}@example.test`,
    ]);
  }
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    artifactId,
    users.owner,
    "B5 sync",
  ]);
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, 'main', 'main', 0)`,
    [artifactId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap")
     values ($1, 'main', 0, 2, $2::jsonb, '[]'::jsonb, $3::jsonb)`,
    [artifactId, JSON.stringify(state), JSON.stringify(buildAnchorMap([]))],
  );
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role")
     values ($1, $2, $3, 'editor')`,
    [artifactId, users.editor, users.owner],
  );
  return artifactId;
};

const authorizerFor =
  (database: Database): CollabAuthorizer =>
  async ({ headers, artifactId }) => {
    const userId = headers.get("x-test-user");
    if (userId === null || userId === "") return { ok: false, code: COLLAB_CLOSE_UNAUTHORIZED, reason: "unauthorized" };
    const rows = await database.pool.query<{ access: string; kind: string }>(
      `select case when a."ownerId" = $2 then 'owner' else coalesce(s.role, 'none') end as access, a.kind
       from artifacts a
       left join "artifactShares" s on s."artifactId" = a.id and s."sharedWithUserId" = $2
       where a.id = $1 and a."deletedAt" is null
       limit 1`,
      [artifactId, userId],
    );
    const row = rows.rows[0];
    if (row === undefined) return { ok: false, code: COLLAB_CLOSE_NOT_FOUND, reason: "not_found" };
    if (row.access !== "owner" && row.access !== "editor") {
      return { ok: false, code: COLLAB_CLOSE_FORBIDDEN, reason: "forbidden" };
    }
    if (row.kind !== "markdown") return { ok: false, code: COLLAB_CLOSE_FORBIDDEN, reason: "not_a_document" };
    return { ok: true, userId };
  };

class MemoryOutbox implements DocV2SyncOutboxStorage {
  raw: string | null = null;
  load(): string | null {
    return this.raw;
  }
  save(raw: string): void {
    this.raw = raw;
  }
}

function socketPolyfill(userId: string): unknown {
  return class extends OriginWebSocket {
    constructor(address: string | URL) {
      const url = new URL(address);
      super(address, undefined, {
        origin: url.origin.replace(/^ws/, "http"),
        headers: { "x-test-user": userId },
      });
    }
  };
}

type Harness = {
  database: Database;
  rooms: Rooms;
  collab: Awaited<ReturnType<typeof attachCollabServer>>;
  server: Server;
  origin: string;
  port: number;
  close: () => Promise<void>;
};

async function startHarness(database: Database, port = 0): Promise<Harness> {
  const rooms = createRooms({
    store: drizzleDocumentStore(database),
    artifactStore: memoryStore().store,
    docV2Persistence: postgresDocV2Store(database),
    debounceMs: 10,
    log: () => undefined,
  });
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  const collab = attachCollabServer({
    server,
    rooms,
    authorize: authorizerFor(database),
    allowedOrigin: origin,
    reauthorizeMs: 60_000,
  });
  let closed = false;
  return {
    database,
    rooms,
    collab,
    server,
    origin,
    port: address.port,
    close: async () => {
      if (closed) return;
      closed = true;
      await collab.close();
      await rooms.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const waitFor = async (check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
};

const clientFor = (input: {
  harness: Harness;
  artifactId: string;
  userId: string;
  tabId?: string;
  sessionId?: string;
  incarnation?: string;
  storage?: DocV2SyncOutboxStorage;
}) =>
  createDocV2SyncClient({
    origin: input.harness.origin,
    artifactId: input.artifactId,
    tabId: input.tabId ?? "main",
    user: { id: input.userId, name: "Synthetic User" },
    sessionId: input.sessionId,
    incarnation: input.incarnation,
    storage: input.storage,
    websocket: socketPolyfill(input.userId),
    reconnectDelayMs: 10,
  });

async function connectAndSync(client: DocV2SyncClient): Promise<void> {
  client.connect();
  await client.waitForSync(5000);
  await waitFor(() => client.online(), "client online");
}

const draftState = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocV2State }> => {
  const rows = await database.pool.query<{ seq: number; state: unknown }>(
    `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  const row = rows.rows[0];
  assert.ok(row);
  const validation = validateDocV2State(row.state);
  assert.equal(validation.ok, true);
  if (!validation.ok) throw new Error("unreachable");
  return { seq: row.seq, state: validation.value };
};

const operationRows = async (database: Database, artifactId: string) =>
  (
    await database.pool.query<{
      seq: number;
      authorId: string;
      authorKind: string;
      surface: string;
      sessionId: string;
      incarnation: string;
    }>(
      `select seq, "authorId", "authorKind", surface, "sessionId", incarnation
       from "documentOperations" where "artifactId" = $1 order by seq asc`,
      [artifactId],
    )
  ).rows;

const requestRows = async (database: Database, artifactId: string) =>
  (
    await database.pool.query<{ requestKey: string; authorId: string; surface: string; incarnation: string }>(
      `select "requestKey", "authorId", surface, incarnation
       from "documentV2Requests" where "artifactId" = $1 order by "createdAt" asc, "requestKey" asc`,
      [artifactId],
    )
  ).rows;

test(
  "Yjs v2 room converges two clients and an MCP agent with individual authorship and no echo",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b5_converge", async ({ url }) => {
      const database = createDatabase(url);
      let harness: Harness | null = null;
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
        const ownerId = randomUUID();
        const editorId = randomUUID();
        const initialState = okState(rawState([paragraph(nodeIdOf(1), "Base"), paragraph(nodeIdOf(2), "Final")]));
        const artifactId = await seedDatabase(database.pool, { owner: ownerId, editor: editorId }, initialState);
        harness = await startHarness(database);

        const clientA = clientFor({
          harness,
          artifactId,
          userId: ownerId,
          sessionId: "session-a",
          incarnation: "incarnation-a",
        });
        const clientB = clientFor({
          harness,
          artifactId,
          userId: editorId,
          sessionId: "session-b",
          incarnation: "incarnation-b",
        });
        await connectAndSync(clientA);
        await connectAndSync(clientB);
        assert.equal(clientA.yState().ok, true);
        assert.equal(digestOfClient(clientA), docV2Digest(initialState));
        assert.equal(digestOfClient(clientB), docV2Digest(initialState));

        const keyA = clientA.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(3), "Cliente A")] },
        ]);
        await waitFor(() => clientA.saveStatus() === "saved", "client A saved");
        await waitFor(async () => (await draftState(database, artifactId)).seq === 1, "client A persisted seq 1");
        const afterA = await draftState(database, artifactId);
        await waitFor(() => digestOfClient(clientB) === docV2Digest(afterA.state), "client B converges after A");
        assert.equal(digestOfClient(clientA), docV2Digest(afterA.state));
        assert.equal(digestOfClient(clientB), docV2Digest(afterA.state));
        assert.ok(keyA.startsWith("sync:"));

        const agentActor: DocV2Actor & { scopes: string[] } = {
          authorId: ownerId,
          authorKind: "agent",
          surface: "mcp",
          sessionId: "mcp-session",
          incarnation: "mcp-incarnation",
          scopes: ["artifacts:read", "artifacts:write"],
        };
        const missingScopesActor: DocV2Actor = {
          authorId: ownerId,
          authorKind: "agent",
          surface: "mcp",
          sessionId: "mcp-session",
          incarnation: "mcp-incarnation",
        };
        const opsMissingScopes = [insertOp(1, nodeIdOf(6), "Sin scopes", 2)];
        const missingScopesAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-no-scopes",
          actor: missingScopesActor,
          bases: basesOf(opsMissingScopes),
          operations: opsMissingScopes,
        });
        assert.equal(missingScopesAck.status, "rejected");
        if (missingScopesAck.status === "rejected") {
          assert.equal(missingScopesAck.reason, "transport_scopes_required");
        }
        const readOnlyScopesAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-read-only",
          actor: { ...missingScopesActor, scopes: ["artifacts:read"] },
          bases: basesOf(opsMissingScopes),
          operations: opsMissingScopes,
        });
        assert.equal(readOnlyScopesAck.status, "rejected");
        if (readOnlyScopesAck.status === "rejected") {
          assert.equal(readOnlyScopesAck.kind, "forbidden");
          assert.equal(readOnlyScopesAck.reason, "insufficient_scope");
        }
        assert.equal((await draftState(database, artifactId)).seq, 1, "unauthorized MCP writes never advance seq");
        assert.equal((await operationRows(database, artifactId)).length, 1);
        const opsAgent = [insertOp(1, nodeIdOf(4), "Agente MCP", 2)];
        const agentAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-agent-1",
          actor: agentActor,
          bases: basesOf(opsAgent),
          operations: opsAgent,
        });
        assert.equal(agentAck.status, "applied");
        await waitFor(async () => (await draftState(database, artifactId)).seq === 2, "agent persisted seq 2");
        const afterAgent = await draftState(database, artifactId);
        await waitFor(() => digestOfClient(clientA) === docV2Digest(afterAgent.state), "client A receives agent state");
        await waitFor(() => digestOfClient(clientB) === docV2Digest(afterAgent.state), "client B receives agent state");

        const keyB = clientB.enqueueTabOperations([
          {
            op: "insert_nodes",
            parent: "doc",
            index: 3,
            nodes: [paragraph(nodeIdOf(5), "Cliente B")],
          },
        ]);
        await waitFor(() => clientB.saveStatus() === "saved", "client B saved");
        await waitFor(async () => (await draftState(database, artifactId)).seq === 3, "final persisted seq 3");
        const finalState = await draftState(database, artifactId);
        await waitFor(() => digestOfClient(clientA) === docV2Digest(finalState.state), "client A converges");
        await waitFor(() => digestOfClient(clientB) === docV2Digest(finalState.state), "client B converges");
        assert.ok(keyB.startsWith("sync:"));
        assert.notEqual(keyA, keyB);

        const rows = await operationRows(database, artifactId);
        assert.deepEqual(
          rows.map((row) => [row.seq, row.authorId, row.authorKind, row.surface]),
          [
            [1, ownerId, "person", "web"],
            [2, ownerId, "agent", "mcp"],
            [3, editorId, "person", "web"],
          ],
          "each writer keeps its own author and channel in the log",
        );
        assert.equal(rows.length, 3, "no echo or duplicate writes");
        assert.equal((await requestRows(database, artifactId)).length, 3);
        assert.equal(clientA.outbox().length, 0);
        assert.equal(clientB.outbox().length, 0);
        assert.equal(clientA.saveStatus(), "saved");
        assert.equal(clientA.connection(), "online");
        clientA.close();
        clientB.close();
      } finally {
        await harness?.close();
        await database.close().catch(() => undefined);
      }
    });
  },
);

const digestOfClient = (client: DocV2SyncClient): string => {
  const state = client.yState();
  return state.ok ? state.value.digest : "pending";
};

test(
  "concurrent v2 edits serialize without line merge, expose a recoverable conflict and recover offline work after leave",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b5_conflict", async ({ url }) => {
      const database = createDatabase(url);
      let harness: Harness | null = null;
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
        const ownerId = randomUUID();
        const editorId = randomUUID();
        const initialState = okState(rawState([paragraph(nodeIdOf(1), "Base")]));
        const artifactId = await seedDatabase(database.pool, { owner: ownerId, editor: editorId }, initialState);
        harness = await startHarness(database);

        const clientA = clientFor({
          harness,
          artifactId,
          userId: ownerId,
          sessionId: "session-a",
          incarnation: "incarnation-a",
        });
        const clientBStorage = new MemoryOutbox();
        const clientB = clientFor({
          harness,
          artifactId,
          userId: editorId,
          sessionId: "session-b",
          incarnation: "incarnation-b",
          storage: clientBStorage,
        });
        await connectAndSync(clientA);
        await connectAndSync(clientB);

        const conflictsA: string[] = [];
        const conflictsB: string[] = [];
        clientA.subscribe((event) => {
          if (event.type === "conflict") conflictsA.push(event.requestKey);
        });
        clientB.subscribe((event) => {
          if (event.type === "conflict") conflictsB.push(event.requestKey);
        });

        const keyA = clientA.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(2), "Solo A")] },
        ]);
        const keyB = clientB.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(3), "Solo B")] },
        ]);
        await waitFor(
          async () => clientA.saveStatus() !== "unconfirmed" && clientB.saveStatus() !== "unconfirmed",
          "both concurrent batches resolve",
        );
        assert.equal((await draftState(database, artifactId)).seq, 1, "exactly one writer wins");
        const rows = await operationRows(database, artifactId);
        assert.equal(rows.length, 1);
        const loser = clientA.saveStatus() === "conflict" ? clientA : clientB;
        const winner = loser === clientA ? clientB : clientA;
        const loserKey = loser === clientA ? keyA : keyB;
        const loserConflicts = loser === clientA ? conflictsA : conflictsB;
        assert.equal(winner.saveStatus(), "saved");
        assert.equal(loser.saveStatus(), "conflict");
        assert.deepEqual(loserConflicts, [loserKey], "conflict is exposed immediately without a new external write");
        const conflictAck = loser.conflictOf(loserKey);
        assert.ok(conflictAck && conflictAck.status === "conflict");
        if (conflictAck?.status === "conflict") {
          assert.equal(conflictAck.recoverable, true);
          assert.equal(conflictAck.reason, "concurrent_edit");
          assert.equal(conflictAck.currentSeq, 1);
        }
        assert.equal(loser.outbox().length, 1, "the conflicted batch is preserved for explicit resolution");
        const winnerState = await draftState(database, artifactId);
        const text = JSON.stringify(winnerState.state);
        assert.equal(
          text.includes("Solo A") && text.includes("Solo B"),
          false,
          "v2 never merges lines from two conflicting writers",
        );

        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(loser.outbox().length, 1, "no automatic retry with a new key");
        assert.equal((await draftState(database, artifactId)).seq, 1);
        const resolvedKey = loser.resolveConflict(loserKey, { action: "rebase" });
        assert.ok(resolvedKey !== null && resolvedKey !== loserKey);
        await waitFor(() => loser.saveStatus() === "saved", "resolved conflict saved");
        const afterResolve = await draftState(database, artifactId);
        assert.equal(afterResolve.seq, 2);
        const resolvedRows = await operationRows(database, artifactId);
        assert.equal(resolvedRows.length, 2);
        assert.equal(
          resolvedRows.some((row) => row.authorId === ownerId) && resolvedRows.some((row) => row.authorId === editorId),
          true,
          "both users keep distinct authorship across the conflict and resolution",
        );

        clientB.disconnect();
        assert.equal(clientB.connection(), "offline");
        const offlineKey = clientB.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(4), "Offline")] },
        ]);
        assert.equal(clientB.saveStatus(), "unconfirmed", "connection and save state are distinct");
        assert.equal(clientB.connection(), "offline");
        assert.equal(clientB.outbox()[0]?.request.requestKey, offlineKey);
        assert.equal((await draftState(database, artifactId)).seq, 2, "offline work is not persisted yet");
        clientB.close();

        const replaced = clientFor({
          harness,
          artifactId,
          userId: editorId,
          sessionId: clientB.sessionId,
          incarnation: "incarnation-replaced",
          storage: clientBStorage,
        });
        await connectAndSync(replaced);
        await waitFor(() => replaced.saveStatus() === "conflict", "replaced incarnation conflict");
        const replacedAck = replaced.conflictOf(offlineKey);
        assert.ok(replacedAck && replacedAck.status === "conflict");
        if (replacedAck?.status === "conflict") {
          assert.equal(replacedAck.recoverable, true);
          assert.equal(replacedAck.reason, "incarnation_replaced");
        }
        assert.equal((await draftState(database, artifactId)).seq, 2, "unapplied replaced incarnation never writes");
        assert.equal(replaced.outbox().length, 1);
        const replacementKey = replaced.resolveConflict(offlineKey, { action: "rebase" });
        assert.ok(replacementKey !== null && replacementKey !== offlineKey);
        await waitFor(() => replaced.saveStatus() === "saved", "explicit replacement saved");
        assert.equal((await draftState(database, artifactId)).seq, 3);
        const finalRows = await operationRows(database, artifactId);
        assert.equal(finalRows.length, 3);
        assert.equal(finalRows[2]?.authorId, editorId);
        const finalStateAfterReplacement = await draftState(database, artifactId);
        await waitFor(
          () => digestOfClient(clientA) === docV2Digest(finalStateAfterReplacement.state),
          "client A converges after explicit resolution",
        );
        clientA.close();
        replaced.close();
      } finally {
        await harness?.close();
        await database.close().catch(() => undefined);
      }
    });
  },
);

test(
  "a lost ack, server restart and permission revocation recover durably without duplicate sequence steps",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b5_recovery", async ({ url }) => {
      const database = createDatabase(url);
      let harness: Harness | null = null;
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
        const ownerId = randomUUID();
        const editorId = randomUUID();
        const initialState = okState(rawState([paragraph(nodeIdOf(1), "Base")]));
        const artifactId = await seedDatabase(database.pool, { owner: ownerId, editor: editorId }, initialState);
        harness = await startHarness(database);
        const firstHarness = harness;
        const droppedKeys = new Set<string>();
        let dropNext = true;
        const originalReceive = firstHarness.rooms.receiveDocV2Message.bind(firstHarness.rooms);
        firstHarness.rooms.receiveDocV2Message = async (input) => {
          const ack = await originalReceive(input);
          if (input.message.type === "request" && dropNext) {
            dropNext = false;
            droppedKeys.add(input.message.requestKey);
            return null;
          }
          return ack;
        };

        const clientA = clientFor({
          harness: firstHarness,
          artifactId,
          userId: ownerId,
          sessionId: "session-a",
          incarnation: "incarnation-a",
        });
        await connectAndSync(clientA);
        const lostKey = clientA.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 1, nodes: [paragraph(nodeIdOf(2), "Lost ack")] },
        ]);
        await waitFor(async () => (await draftState(database, artifactId)).seq === 1, "commit before lost ack");
        await waitFor(() => droppedKeys.has(lostKey), "ack dropped");
        assert.equal(clientA.saveStatus(), "unconfirmed");
        assert.equal(clientA.outbox().length, 1);

        const restartPort = firstHarness.port;
        await firstHarness.close();
        harness = null;
        await waitFor(() => clientA.connection() === "offline", "client offline after server close");

        const restarted = await startHarness(database, restartPort);
        harness = restarted;
        clientA.reconnect();
        await clientA.waitForSync(5000);
        await waitFor(() => clientA.saveStatus() === "saved", "replayed ack arrives");
        assert.equal(clientA.outbox().length, 0);
        assert.equal((await draftState(database, artifactId)).seq, 1, "replay did not append a second seq");
        assert.equal((await operationRows(database, artifactId)).length, 1);
        assert.equal((await requestRows(database, artifactId)).length, 1);
        clientA.close();

        const revokedStorage = new MemoryOutbox();
        const editorClient = clientFor({
          harness: restarted,
          artifactId,
          userId: editorId,
          sessionId: "session-editor",
          incarnation: "incarnation-editor",
          storage: revokedStorage,
        });
        await connectAndSync(editorClient);
        await database.pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
          artifactId,
          editorId,
        ]);
        const revokedKey = editorClient.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 2, nodes: [paragraph(nodeIdOf(3), "Revoked")] },
        ]);
        await waitFor(() => editorClient.saveStatus() === "conflict", "revocation rejected");
        assert.equal(editorClient.conflictOf(revokedKey)?.status, "rejected");
        assert.equal((await draftState(database, artifactId)).seq, 1, "revoked writer never advances the draft");
        assert.equal((await operationRows(database, artifactId)).length, 1);

        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role")
           values ($1, $2, $3, 'editor')`,
          [artifactId, editorId, ownerId],
        );
        const appliedStorage = new MemoryOutbox();
        const appliedClient = clientFor({
          harness: restarted,
          userId: editorId,
          artifactId,
          sessionId: "session-editor",
          incarnation: "incarnation-editor",
          storage: appliedStorage,
        });
        let dropNextRestarted = true;
        const originalReceiveRestarted = restarted.rooms.receiveDocV2Message.bind(restarted.rooms);
        restarted.rooms.receiveDocV2Message = async (input) => {
          const ack = await originalReceiveRestarted(input);
          if (input.message.type === "request" && dropNextRestarted) {
            dropNextRestarted = false;
            droppedKeys.add(input.message.requestKey);
            return null;
          }
          return ack;
        };
        await connectAndSync(appliedClient);
        const appliedKey = appliedClient.enqueueTabOperations([
          { op: "insert_nodes", parent: "doc", index: 2, nodes: [paragraph(nodeIdOf(4), "Applied then revoked")] },
        ]);
        await waitFor(async () => (await draftState(database, artifactId)).seq === 2, "applied before revocation");
        await waitFor(() => droppedKeys.has(appliedKey), "second ack dropped");
        await database.pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
          artifactId,
          editorId,
        ]);
        appliedClient.flushPending();
        await waitFor(() => appliedClient.saveStatus() === "conflict", "revoked recovery rejected");
        const denied = appliedClient.conflictOf(appliedKey);
        assert.ok(denied && denied.status === "rejected");
        if (denied?.status === "rejected") assert.equal(denied.reason, "artifact_forbidden");
        assert.equal((await draftState(database, artifactId)).seq, 2, "revoked recovery does not leak an ack or write");
        assert.equal((await operationRows(database, artifactId)).length, 2);
        appliedClient.close();
        editorClient.close();
      } finally {
        await harness?.close();
        await database.close().catch(() => undefined);
      }
    });
  },
);
test(
  "B6 scopes and block protections hold through the v2 room and sync authority with migration 0037",
  { skip: SKIP },
  async () => {
    await withDisposableDatabase("b5_permissions", async ({ url }) => {
      const database = createDatabase(url);
      let harness: Harness | null = null;
      try {
        await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
        const ownerId = randomUUID();
        const editorId = randomUUID();
        const protectedNode = nodeIdOf(2);
        const initialState = okState(rawState([paragraph(nodeIdOf(1), "Base"), paragraph(protectedNode, "Final")]));
        const artifactId = await seedDatabase(database.pool, { owner: ownerId, editor: editorId }, initialState);
        const columnRows = await database.pool.query<{ column_name: string }>(
          `select column_name from information_schema.columns
           where table_name = 'documentDrafts' and column_name = 'protectedNodes'`,
        );
        assert.deepEqual(
          columnRows.rows.map((row) => row.column_name),
          ["protectedNodes"],
          "the additive 0037 migration is applied",
        );
        const docV2Store = postgresDocV2Store(database);
        const ownerActor: DocV2Actor = {
          authorId: ownerId,
          authorKind: "person",
          surface: "web",
          sessionId: "owner-protect",
          incarnation: "owner-protect-incarnation",
        };
        const protection = await updateDocV2ProtectedNodes({
          store: docV2Store,
          artifactId,
          actor: ownerActor,
          tabId: "main",
          add: [protectedNode],
          scopes: undefined,
        });
        assert.equal(protection.ok, true);
        if (!protection.ok) return;
        assert.deepEqual(protection.value.protectedNodes, [protectedNode]);

        harness = await startHarness(database);
        const clientA = clientFor({
          harness,
          artifactId,
          userId: ownerId,
          sessionId: "owner-web",
          incarnation: "owner-web-incarnation",
        });
        await connectAndSync(clientA);
        const agentActor: DocV2Actor & { scopes: string[] } = {
          authorId: ownerId,
          authorKind: "agent",
          surface: "mcp",
          sessionId: "mcp-protect",
          incarnation: "mcp-protect-incarnation",
          scopes: ["artifacts:read", "artifacts:write"],
        };
        const blockedDelete = [
          {
            kind: "tab_batch" as const,
            tabId: "main",
            baseSeq: 0,
            operations: [{ op: "delete_node" as const, node: { nodeId: protectedNode } }],
          },
        ];
        const blockedAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-blocked-delete",
          actor: agentActor,
          bases: basesOf(blockedDelete),
          operations: blockedDelete,
        });
        assert.equal(blockedAck.status, "rejected");
        if (blockedAck.status === "rejected") {
          assert.equal(blockedAck.kind, "operation_rejected");
          assert.equal(blockedAck.reason, "block_protected");
          assert.equal(blockedAck.nodeId, protectedNode);
        }
        assert.equal((await draftState(database, artifactId)).seq, 0, "a protected node is never deleted by an agent");
        assert.equal((await operationRows(database, artifactId)).length, 0);
        assert.equal(digestOfClient(clientA), docV2Digest(initialState));

        const safeInsert = [insertOp(0, nodeIdOf(3), "Agente seguro", 0)];
        const safeAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-safe-insert",
          actor: agentActor,
          bases: basesOf(safeInsert),
          operations: safeInsert,
        });
        assert.equal(safeAck.status, "applied");
        await waitFor(async () => (await draftState(database, artifactId)).seq === 1, "safe agent insert persisted");
        const afterAgent = await draftState(database, artifactId);
        await waitFor(
          () => digestOfClient(clientA) === docV2Digest(afterAgent.state),
          "client converges on agent insert",
        );

        clientA.enqueueTabOperations([
          {
            op: "replace_range",
            target: { nodeId: protectedNode },
            start: 0,
            end: 5,
            content: [{ type: "text", text: "Cambio" }],
          },
        ]);
        await waitFor(() => clientA.saveStatus() === "saved", "person can edit a protected node");
        assert.equal((await draftState(database, artifactId)).seq, 2);
        const afterPerson = await draftState(database, artifactId);
        await waitFor(
          () => digestOfClient(clientA) === docV2Digest(afterPerson.state),
          "client converges on person edit",
        );
        assert.equal(JSON.stringify(afterPerson.state).includes("Cambio"), true);

        const blockedAgentEdit = [
          {
            kind: "tab_batch" as const,
            tabId: "main",
            baseSeq: 2,
            operations: [
              {
                op: "replace_range" as const,
                target: { nodeId: protectedNode },
                start: 0,
                end: 6,
                content: [{ type: "text" as const, text: "Agente" }],
              },
            ],
          },
        ];
        const blockedEditAck = await harness.rooms.applyExternalDocV2({
          artifactId,
          tabId: "main",
          requestKey: "sync:mcp-blocked-edit",
          actor: agentActor,
          bases: basesOf(blockedAgentEdit),
          operations: blockedAgentEdit,
        });
        assert.equal(blockedEditAck.status, "rejected");
        if (blockedEditAck.status === "rejected") {
          assert.equal(blockedEditAck.reason, "block_protected");
          assert.equal(blockedEditAck.nodeId, protectedNode);
        }
        assert.equal((await draftState(database, artifactId)).seq, 2);
        const rows = await operationRows(database, artifactId);
        assert.deepEqual(
          rows.map((row) => [row.seq, row.authorId, row.authorKind, row.surface]),
          [
            [1, ownerId, "agent", "mcp"],
            [2, ownerId, "person", "web"],
          ],
        );
        clientA.close();
      } finally {
        await harness?.close();
        await database.close().catch(() => undefined);
      }
    });
  },
);
