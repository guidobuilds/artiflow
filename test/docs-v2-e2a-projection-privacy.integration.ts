import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { drizzleGenerationStore } from "../apps/api/src/adapters/postgres/generation-store.ts";
import { drizzleDocV2GenerationCreate } from "../apps/api/src/adapters/postgres/generation-service.ts";
import { createRooms } from "../apps/api/src/collab/rooms.ts";
import {
  createDocV2WriteTransport,
  wrapDocV2PersistenceMetadata,
} from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { persistDocV2DocumentBatch } from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { applyDocV2WithGeneration } from "../apps/api/src/domain/generation/doc-v2-delivery.ts";
import type { GenerationDocV2Support } from "../apps/api/src/domain/generation/service.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createGenerationLiveApp } from "../apps/api/src/routes/generation-live.ts";
import { createAssetsApp } from "../apps/api/src/routes/assets.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createTab } from "../apps/api/src/domain/documents/service.ts";
import type { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import type { createAuth } from "../apps/api/src/auth.ts";
import type { HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import { canonicalDocV2Bytes, validateDocV2State, type DocV2BlockNode } from "@artiflow/domain/doc-v2";
import type { DocV2InsertableNode } from "@artiflow/domain/doc-v2-operations";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";
const ORIGIN = "http://127.0.0.1:5173";
const MUTATION = { origin: ORIGIN, "content-type": "application/json" };
const DB_PREFIX = "artiflow_e2a_priv_test_";

type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };
type ToolResult = { isError?: boolean; content?: { type?: string; text?: string }[] };

let admin: Pool;
let database: Database;
let databaseName = "";
let server: ReturnType<typeof serve>;
let baseUrl = "";
let ownerId = "";
let readerId = "";
let editorId = "";
let outsiderId = "";
let connectMcp: (input: { userId: string; scopes: string[] }) => Promise<{
  ok: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}>;
let mutate: (method: "POST" | "DELETE" | "PATCH", path: string, body: unknown, userId: string) => Promise<Reply>;
let artifactStore: ArtifactStore;
const printedHtml: string[] = [];

const cookieOf = (userId: string): string => `uid=${encodeURIComponent(userId)}`;

const read = async (path: string, init: RequestInit = {}, userId?: string): Promise<Reply> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...init.headers, ...(userId === undefined ? {} : { cookie: cookieOf(userId) }) },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};

const insertUser = async (label: string): Promise<string> => {
  const id = randomUUID();
  await database.pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    label,
    `${label.toLowerCase().replaceAll(" ", "-")}-${id}@example.test`,
  ]);
  return id;
};

const createLink = async (artifactId: string, body: Record<string, unknown>, userId: string) => {
  const created = await mutate("POST", `/api/artifacts/${artifactId}/links`, body, userId);
  assert.equal(created.status, 201, created.text);
  return { id: String(created.json?.id), token: String(created.json?.token) };
};

const readSseSnapshot = async (
  path: string,
  userId?: string,
): Promise<{ text: string; json: Record<string, unknown> }> => {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      accept: "text/event-stream",
      ...(userId === undefined ? {} : { cookie: cookieOf(userId) }),
    },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  const reader = response.body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 5000;
  while (!buffer.includes("\n\n") && Date.now() < deadline) {
    const next = await reader.read();
    if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  controller.abort();
  const dataLine = buffer.split("\n").find((line) => line.startsWith("data: "));
  assert.ok(dataLine, `SSE frame carried data: ${buffer}`);
  return { text: buffer, json: JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown> };
};

before(async () => {
  if (!DATABASE_URL) return;
  const raw = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost", "::1"].includes(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the integration test needs a disposable loopback database",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `${DB_PREFIX}${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const own = new URL(DATABASE_URL);
  own.pathname = `/${databaseName}`;
  database = createDatabase(own.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  ownerId = await insertUser("E2a Owner");
  readerId = await insertUser("E2a Reader");
  editorId = await insertUser("E2a Editor");
  outsiderId = await insertUser("E2a Outsider");
  const { store } = memoryStore();
  artifactStore = store;
  const docV2Store = postgresDocV2Store(database);
  const documents = drizzleDocumentStore(database);
  const rooms = createRooms({
    store: documents,
    artifactStore: store,
    docV2Persistence: wrapDocV2PersistenceMetadata(docV2Store),
    log: () => undefined,
  });
  const mcpTransport = createDocV2WriteTransport({
    store: docV2Store,
    documents,
    surface: "mcp",
    applyExternal: (external) => rooms.applyExternalDocV2(external),
  });
  const createArtifact = drizzleDocV2GenerationCreate(database, store);
  const generation: GenerationDocV2Support = { enabled: true, createArtifact, writeTransport: mcpTransport };
  const baseStore = drizzleGenerationStore(database);
  const applyHandler = (input: Parameters<typeof applyDocV2WithGeneration>[1]) =>
    applyDocV2WithGeneration({ store: baseStore, documents, transport: mcpTransport }, input);
  connectMcp = async (input) => {
    const backend = createMcpBackend(database, store, undefined, { docV2Generation: generation });
    const mcpServer = createArtifactTools({
      backend,
      database,
      store,
      publicOrigin: ORIGIN,
      requireScope: "artifacts:write",
      readScope: "artifacts:read",
      docV2Write: mcpTransport,
      docV2Apply: applyHandler,
    })({ userId: input.userId, scopes: input.scopes });
    const client = new Client({ name: "e2a-mcp-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(clientTransport), client.connect(serverTransport)]);
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }) as Promise<ToolResult>;
    return {
      ok: async (name, args) => {
        const result = await call(name, args);
        const payload = jsonPayloadOf(result as never);
        assert.equal(result.isError ?? false, false, `${name}: ${JSON.stringify(payload)}`);
        return payload;
      },
    };
  };
  const auth = {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const cookie = headers.get("cookie") ?? "";
        const match = /(?:^|;\s*)uid=([^;]+)/.exec(cookie);
        return match ? { user: { id: decodeURIComponent(match[1] ?? "") }, session: { id: "e2a-session" } } : null;
      },
    },
  } as unknown as ReturnType<typeof createAuth>;
  const fakePrinter: HtmlPdfPrinter = {
    print: async (html: string) => {
      printedHtml.push(html);
      return { pdf: new TextEncoder().encode("%PDF-1.4 synthetic\n"), durationMs: 1 };
    },
    stats: () => ({ active: 0, queued: 0, closed: false }),
    close: async () => undefined,
  };
  const app = new Hono();
  app.route("/", createSharingApp({ database, auth, publicOrigin: ORIGIN }));
  app.route("/", createShareViewerApp({ database, store, printClient: fakePrinter }));
  app.route("/", createGenerationLiveApp({ database, store, auth, publicOrigin: ORIGIN }));
  app.route("/", createAssetsApp({ database, auth, store, publicOrigin: ORIGIN }));
  app.route("/", createEditingApp({ database, auth, store, publicOrigin: ORIGIN }));
  server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    started.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  mutate = (method, path, body, userId) =>
    read(path, { method, headers: MUTATION, body: JSON.stringify(body) }, userId);
});

after(async () => {
  if (!DATABASE_URL) return;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await database.close();
  await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
  const leftover = await admin.query<{ count: number }>(
    "select count(*)::int as count from pg_database where datname like $1",
    [`${DB_PREFIX}%`],
  );
  assert.equal(leftover.rows[0]?.count, 0, "no throwaway database remains");
  await admin.end();
});

test(
  "delivering, editing and closing a Doc v2 keeps public views, API, events and exports on the current projection without leaking reader-private fields",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const owner = await connectMcp({ userId: ownerId, scopes: ["artifacts:read", "artifacts:write"] });
    const started = await owner.ok("artifact_generation_start", {
      title: "E2a privacidad",
      kind: "markdown",
      outline: [{ label: "ETIQUETA-ENTREGADA" }, { label: "SECRETO-PENDIENTE", type: "heading", level: 2 }],
      idempotencyKey: "e2a-start",
    });
    const artifactId = String(started.artifactId);
    const sessionId = String(started.sessionId);
    const reservations = started.reservations as { id: string; label: string; state: string }[];
    assert.equal(reservations.length, 2);
    const deliveredNode = reservations[0]!.id;
    const secretNode = reservations[1]!.id;
    await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2a-intent",
      mutation: { kind: "intent", intent: { label: "INTENCION-PRIVADA", reservationId: secretNode } },
    });
    const delivered = await owner.ok("document_v2_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "e2a-deliver",
      ops: [{ op: "replace_markdown", node: { nodeId: deliveredNode }, markdown: "DATO BORRADO\n" }],
      generation: { sessionId, nextIntent: { label: "INTENCION-PRIVADA", reservationId: secretNode } },
    });
    assert.equal(delivered.stored, true);
    const initialRevisionId = (
      await database.pool.query<{ currentRevisionId: string }>(
        `select "currentRevisionId" from "artifacts" where "id" = $1`,
        [artifactId],
      )
    ).rows[0]?.currentRevisionId;
    assert.ok(initialRevisionId);
    const liveBefore = await createLink(artifactId, { downloads: true }, ownerId);
    const pinned = await createLink(artifactId, { pinnedRevisionId: initialRevisionId }, ownerId);
    for (const [userId, role] of [
      [readerId, "reader"],
      [editorId, "editor"],
    ] as const) {
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, $4)`,
        [artifactId, userId, ownerId, role],
      );
    }

    const edited = await persistDocV2DocumentBatch({
      store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
      artifactId,
      requestKey: "e2a-human-edit",
      actor: {
        authorId: ownerId,
        authorKind: "person",
        surface: "web",
        sessionId: "e2a-web-session",
        incarnation: "e2a-web-incarnation",
        scopes: ["artifacts:read", "artifacts:write"],
      },
      operations: [
        {
          kind: "tab_batch",
          tabId: "main",
          baseSeq: 1,
          operations: [
            {
              op: "replace_node",
              node: { nodeId: deliveredNode },
              replacement: {
                type: "paragraph",
                attrs: { nodeId: deliveredNode },
                content: [{ type: "text", text: "TEXTO CORREGIDO HUMANO" }],
              },
            },
          ],
        },
      ],
    });
    assert.equal(edited.ok, true, JSON.stringify(edited));
    const liveAfter = await createLink(artifactId, { downloads: true }, ownerId);
    const withoutGeneration = await createLink(artifactId, { showGeneration: false, downloads: true }, ownerId);

    const assertPublicProjection = (text: string, label: string) => {
      assert.equal(text.includes("TEXTO CORREGIDO HUMANO"), true, `${label} shows the human correction`);
      assert.equal(text.includes("DATO BORRADO"), false, `${label} never restores deleted agent text`);
      assert.equal(text.includes("SECRETO-PENDIENTE"), false, `${label} hides pending labels`);
      assert.equal(text.includes("INTENCION-PRIVADA"), false, `${label} hides private intent`);
      assert.equal(text.includes("[!pending]"), false, `${label} hides raw pending markers`);
    };
    const assertPublicViews = async (token: string, label: string) => {
      const page = await read(`/share/${token}`);
      assert.equal(page.status, 200, page.text);
      assertPublicProjection(page.text, `${label} page`);
      const snapshot = await read(`/api/share/${token}/generation`);
      assert.equal(snapshot.status, 200, snapshot.text);
      assert.equal(snapshot.headers.get("cache-control"), "no-store");
      const generation = snapshot.json?.generation as Record<string, unknown>;
      assert.equal(generation.sessionId, sessionId);
      assert.equal(generation.currentIntent, null);
      assert.deepEqual(generation.reservations, []);
      const shareable = snapshot.json?.shareable as Record<string, unknown>;
      assertPublicProjection(String(shareable.text), `${label} snapshot`);
      const fragment = await read(`/api/share/${token}/generation/fragment`);
      assert.equal(fragment.status, 200, fragment.text);
      assert.equal(fragment.headers.get("cache-control"), "no-store");
      assert.equal(fragment.json?.current, true);
      assertPublicProjection(String(fragment.json?.html), `${label} fragment`);
      const events = await readSseSnapshot(`/api/share/${token}/generation/events`);
      assertPublicProjection(events.text, `${label} event`);
      const eventGeneration = events.json.generation as Record<string, unknown>;
      assert.equal(eventGeneration.currentIntent, null);
      assert.deepEqual(eventGeneration.reservations, []);
      const eventShareable = events.json.shareable as Record<string, unknown>;
      assertPublicProjection(String(eventShareable.text), `${label} event snapshot`);
    };

    await assertPublicViews(liveBefore.token, "pre-existing live link while active");
    await assertPublicViews(liveAfter.token, "new live link while active");

    const exportedHtml = await read(`/api/share/${liveBefore.token}/export?format=html`);
    assert.equal(exportedHtml.status, 200);
    assertPublicProjection(exportedHtml.text, "public HTML export");
    const exportedPdf = await read(`/api/share/${liveBefore.token}/export?format=pdf`);
    assert.equal(exportedPdf.status, 200);
    assert.equal(exportedPdf.text.startsWith("%PDF"), true, "the public PDF export is a PDF");
    assertPublicProjection(printedHtml.at(-1) ?? "", "public PDF print HTML");

    const readerLive = await read(`/api/artifacts/${artifactId}/generation/live`, {}, readerId);
    assert.equal(readerLive.status, 200, readerLive.text);
    const readerGeneration = readerLive.json?.generation as Record<string, unknown>;
    assert.equal(readerGeneration.sessionId, sessionId);
    assert.equal(readerGeneration.currentIntent, null);
    assert.deepEqual(readerGeneration.reservations, []);
    assert.equal(readerLive.text.includes("SECRETO-PENDIENTE"), false);
    assert.equal(readerLive.text.includes("INTENCION-PRIVADA"), false);
    const readerShareable = readerLive.json?.shareable as Record<string, unknown>;
    assertPublicProjection(String(readerShareable.text), "reader generation view");
    const readerEvents = await readSseSnapshot(`/api/artifacts/${artifactId}/generation/events`, readerId);
    assert.equal(readerEvents.text.includes("SECRETO-PENDIENTE"), false);
    assert.equal(readerEvents.text.includes("INTENCION-PRIVADA"), false);
    const readerEventGeneration = readerEvents.json.generation as Record<string, unknown>;
    assert.equal(readerEventGeneration.currentIntent, null);
    assert.deepEqual(readerEventGeneration.reservations, []);
    const readerEventShareable = readerEvents.json.shareable as Record<string, unknown>;
    assertPublicProjection(String(readerEventShareable.text), "reader event view");
    const ownerLive = await read(`/api/artifacts/${artifactId}/generation/live`, {}, ownerId);
    assert.equal(ownerLive.status, 200, ownerLive.text);
    const ownerGeneration = ownerLive.json?.generation as Record<string, unknown>;
    assert.equal(
      (ownerGeneration.reservations as { label: string }[]).some((entry) => entry.label === "SECRETO-PENDIENTE"),
      true,
      "the owner still sees the reservation plan",
    );
    assert.deepEqual(ownerGeneration.currentIntent, { label: "INTENCION-PRIVADA", reservationId: secretNode });
    const editorLive = await read(`/api/artifacts/${artifactId}/generation/live`, {}, editorId);
    assert.equal(editorLive.status, 200, editorLive.text);
    assert.equal(editorLive.text.includes("SECRETO-PENDIENTE"), true, "an editor keeps the plan");
    assert.equal((await read(`/api/artifacts/${artifactId}/generation/live`, {}, outsiderId)).status, 404);
    assert.equal((await read(`/api/artifacts/${artifactId}/generation/live`)).status, 401);

    const closed = await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2a-close",
      mutation: { kind: "complete" },
    });
    assert.equal(closed.status, "completed");
    await assertPublicViews(liveBefore.token, "pre-existing live link closed session");
    await assertPublicViews(liveAfter.token, "new live link closed session");

    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("TEXTO CORREGIDO HUMANO"), false, "a pin never reads the human draft");
    assert.equal(pinnedPage.text.includes("DATO BORRADO"), false);
    assert.equal(pinnedPage.text.includes("SECRETO-PENDIENTE"), false);
    for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
      assert.equal((await read(`/api/share/${pinned.token}/${suffix}`)).status, 404, `pinned ${suffix}`);
    }

    const quietPage = await read(`/share/${withoutGeneration.token}`);
    assert.equal(quietPage.status, 200);
    assertPublicProjection(quietPage.text, "showGeneration=false page");
    assert.equal(quietPage.text.includes("share-live-config"), false);
    assert.equal(quietPage.text.includes("EventSource"), false);
    for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
      assert.equal((await read(`/api/share/${withoutGeneration.token}/${suffix}`)).status, 404, `quiet ${suffix}`);
    }
    const quietHtml = await read(`/api/share/${withoutGeneration.token}/export?format=html`);
    assert.equal(quietHtml.status, 200);
    assertPublicProjection(quietHtml.text, "showGeneration=false export");
  },
);

test(
  "a later partial or other-tab revision never exposes the private human note through the live draft while an inclusive publication authorizes it",
  { skip: SKIP, timeout: 180_000 },
  async () => {
    const documents = drizzleDocumentStore(database);
    const owner = await connectMcp({ userId: ownerId, scopes: ["artifacts:read", "artifacts:write"] });
    const started = await owner.ok("artifact_generation_start", {
      title: "E2b publicacion parcial",
      kind: "markdown",
      outline: [
        { label: "Entregada" },
        { label: "Nota humana" },
        { label: "SECRETO-PENDIENTE", type: "heading", level: 2 },
      ],
      idempotencyKey: "e2b-partial-start",
    });
    const artifactId = String(started.artifactId);
    const sessionId = String(started.sessionId);
    const reservations = started.reservations as { id: string; label: string; state: string }[];
    assert.equal(reservations.length, 3);
    const deliveredNode = reservations[0]!.id;
    const humanNoteNode = reservations[1]!.id;
    const secretNode = reservations[2]!.id;
    await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2b-partial-intent",
      mutation: { kind: "intent", intent: { label: "INTENCION-PRIVADA", reservationId: secretNode } },
    });
    const delivered = await owner.ok("document_v2_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "e2b-partial-deliver",
      ops: [{ op: "replace_markdown", node: { nodeId: deliveredNode }, markdown: "DATO BORRADO\n" }],
      generation: { sessionId, nextIntent: { label: "INTENCION-PRIVADA", reservationId: secretNode } },
    });
    assert.equal(delivered.stored, true);
    const initialRevisionId = (
      await database.pool.query<{ currentRevisionId: string }>(
        `select "currentRevisionId" from "artifacts" where "id" = $1`,
        [artifactId],
      )
    ).rows[0]?.currentRevisionId;
    assert.ok(initialRevisionId);
    const liveBefore = await createLink(artifactId, { downloads: true }, ownerId);
    const pinned = await createLink(artifactId, { pinnedRevisionId: initialRevisionId, downloads: true }, ownerId);
    const withoutGeneration = await createLink(artifactId, { showGeneration: false, downloads: true }, ownerId);
    const createdTab = await createTab({ store: documents, artifactId, tabId: "notas", name: "Notas" });
    assert.equal(createdTab.ok, true, JSON.stringify(createdTab));
    const scoped = await createLink(artifactId, { tabs: ["main", "notas"], downloads: true }, ownerId);
    await database.pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, 'reader')`,
      [artifactId, readerId, ownerId],
    );

    const humanEdit = async (nodeId: string, text: string, requestKey: string, baseSeq: number): Promise<number> => {
      const edited = await persistDocV2DocumentBatch({
        store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
        artifactId,
        requestKey,
        actor: {
          authorId: ownerId,
          authorKind: "person",
          surface: "web",
          sessionId: "e2b-partial-web",
          incarnation: "e2b-partial-incarnation",
          scopes: ["artifacts:read", "artifacts:write"],
        },
        operations: [
          {
            kind: "tab_batch",
            tabId: "main",
            baseSeq,
            operations: [
              {
                op: "replace_node",
                node: { nodeId },
                replacement: {
                  type: "paragraph",
                  attrs: { nodeId },
                  content: [{ type: "text", text }],
                },
              },
            ],
          },
        ],
      });
      assert.equal(edited.ok, true, JSON.stringify(edited));
      return edited.value.tabs.find((tab) => tab.tabId === "main")?.seq ?? baseSeq + 1;
    };

    const seqAfterDelivered = await humanEdit(deliveredNode, "TEXTO CORREGIDO HUMANO", "e2b-edit-delivered", 1);
    const seqAfterNote = await humanEdit(humanNoteNode, "NOTAS HUMANAS", "e2b-edit-note", seqAfterDelivered);

    const assetBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x2a, 0x2b, 0x2c]);
    const uploaded = await read(
      `/api/artifacts/${artifactId}/assets`,
      {
        method: "POST",
        headers: { ...MUTATION, "content-type": "image/png", "content-length": String(assetBytes.length) },
        body: assetBytes,
      },
      ownerId,
    );
    assert.equal(uploaded.status, 201, uploaded.text);
    const assetSha = String(uploaded.json?.id);
    const imageNodeId = `n_${"5".repeat(32)}`;
    const postPrivateNodeId = `n_${"6".repeat(32)}`;
    const insertNodes = async (
      nodes: readonly DocV2InsertableNode[],
      baseSeq: number,
      requestKey: string,
      index: number,
    ): Promise<number> => {
      const persisted = await persistDocV2DocumentBatch({
        store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
        artifactId,
        requestKey,
        actor: {
          authorId: ownerId,
          authorKind: "person",
          surface: "web",
          sessionId: "e2b-partial-web",
          incarnation: "e2b-partial-incarnation",
          scopes: ["artifacts:read", "artifacts:write"],
        },
        operations: [
          {
            kind: "tab_batch",
            tabId: "main",
            baseSeq,
            operations: [{ op: "insert_nodes", parent: "doc", index, nodes }],
          },
        ],
      });
      assert.equal(persisted.ok, true, JSON.stringify(persisted));
      return persisted.value.tabs.find((tab) => tab.tabId === "main")?.seq ?? baseSeq + 1;
    };
    await insertNodes(
      [
        {
          type: "image",
          attrs: {
            nodeId: imageNodeId,
            kind: "asset",
            sha256: assetSha,
            alt: "Anexo de la nota",
            caption: null,
            width: null,
            alignment: null,
          },
        },
      ],
      seqAfterNote,
      "e2b-insert-image",
      3,
    );

    const reconcileDeadline = Date.now() + 10_000;
    let noteWithdrawn = false;
    while (Date.now() < reconcileDeadline) {
      const live = await read(`/api/artifacts/${artifactId}/generation/live?tab=main`, {}, ownerId);
      assert.equal(live.status, 200, live.text);
      const rows = (live.json?.generation as { reservations?: { id: string; state: string }[] })?.reservations ?? [];
      if (rows.find((entry) => entry.id === humanNoteNode)?.state === "withdrawn") {
        noteWithdrawn = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(noteWithdrawn, true, "the never-delivered human note reconciles to withdrawn");

    const closed = await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2b-partial-close",
      mutation: { kind: "complete" },
    });
    assert.equal(closed.status, "completed");
    const liveAfter = await createLink(artifactId, { downloads: true }, ownerId);

    const draftStateOf = async (): Promise<{ seq: number; nodes: Map<string, DocV2BlockNode> }> => {
      const draft = await documents.readDraft(artifactId, "main");
      assert.ok(draft !== null && draft !== undefined, "main draft exists");
      const validated = validateDocV2State(draft.state);
      assert.equal(validated.ok, true, JSON.stringify(validated));
      if (!validated.ok) throw new Error("invalid draft state");
      const nodes = new Map<string, DocV2BlockNode>();
      for (const node of validated.value.doc.content) {
        const nodeId = (node.attrs as { nodeId?: string }).nodeId;
        assert.equal(typeof nodeId, "string");
        if (typeof nodeId === "string") nodes.set(nodeId, node);
      }
      return { seq: draft.seq, nodes };
    };
    const nodeOf = (nodes: Map<string, DocV2BlockNode>, nodeId: string): DocV2BlockNode => {
      const found = nodes.get(nodeId);
      assert.ok(found !== undefined, `node ${nodeId} exists in the draft`);
      return found;
    };
    const digestOfNodes = (nodes: readonly DocV2BlockNode[]): string => {
      const validated = validateDocV2State({
        formatVersion: 2,
        kind: "doc",
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [...nodes] },
      });
      assert.equal(validated.ok, true, JSON.stringify(validated));
      if (!validated.ok) throw new Error("invalid expected state");
      return createHash("sha256").update(canonicalDocV2Bytes(validated.value)).digest("hex");
    };

    const closedDraft = await draftStateOf();
    const draftNodeIds = [...closedDraft.nodes.keys()];
    const titleNodeId = draftNodeIds[0]!;
    assert.deepEqual(
      draftNodeIds.slice(1),
      [deliveredNode, humanNoteNode, imageNodeId],
      "the closed draft keeps the corrected delivered block, the human note and the image while dropping the pending placeholder",
    );

    const putRevision = async (input: {
      tabId: string;
      revision: number;
      nodes: readonly DocV2BlockNode[];
      offsetSeconds: number;
    }): Promise<{ revisionId: string; sha256: string; nodes: readonly DocV2BlockNode[] }> => {
      const validated = validateDocV2State({
        formatVersion: 2,
        kind: "doc",
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [...input.nodes] },
      });
      assert.equal(validated.ok, true, JSON.stringify(validated));
      if (!validated.ok) throw new Error("invalid published revision");
      const bytes = canonicalDocV2Bytes(validated.value);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const storageKey = `artifacts/${randomUUID()}`;
      const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
      assert.equal(stored.ok, true, JSON.stringify(stored));
      const revisionId = randomUUID();
      await database.pool.query(
        `insert into "artifactRevisions" ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey","createdAt")
         values ($1,$2,$3,$4,2,0,1,$5,$6,$7, now() + make_interval(secs => $8::int))`,
        [revisionId, artifactId, input.tabId, input.revision, bytes.length, sha256, storageKey, input.offsetSeconds],
      );
      if (input.tabId === "main")
        await database.pool.query(
          `update "artifacts" set "currentRevisionId" = $1, "publishedSeq" = 1 where "id" = $2`,
          [revisionId, artifactId],
        );
      await database.pool.query(
        `update "documentTabs" set "currentRevisionId" = $1, "publishedSeq" = 1 where "artifactId" = $2 and "tabId" = $3`,
        [revisionId, artifactId, input.tabId],
      );
      return { revisionId, sha256, nodes: validated.value.doc.content };
    };

    const forbiddenEverywhere = [
      "DATO BORRADO",
      "SECRETO-PENDIENTE",
      "INTENCION-PRIVADA",
      "[!pending]",
      "NOTAS PRIVADAS POSTERIORES",
      "CAMBIO-PRIVADO-POSTERIOR",
    ];
    type SurfaceExpectation = { correction: string; note: "hidden" | "published"; digest: string; current: boolean };
    const assertSurfaceText = (text: string, label: string, expected: SurfaceExpectation): void => {
      assert.equal(text.includes(expected.correction), true, `${label}: shows ${expected.correction}`);
      assert.equal(text.includes("NOTAS HUMANAS"), expected.note === "published", `${label}: public note visibility`);
      for (const blocked of forbiddenEverywhere) {
        assert.equal(text.includes(blocked), false, `${label}: hides ${blocked}`);
      }
    };
    const assetStatus = async (token: string): Promise<number> =>
      (await read(`/artifact/${artifactId}/asset/${assetSha}?token=${token}`)).status;

    const assertPublicSurfaces = async (
      token: string,
      label: string,
      expected: SurfaceExpectation & { tab?: string },
    ): Promise<void> => {
      const tab = expected.tab ?? "main";
      const page = await read(`/share/${token}?tab=${tab}`);
      assert.equal(page.status, 200, page.text);
      assertSurfaceText(page.text, `${label} page`, expected);
      const meta = await read(`/share/${token}?meta=1&tab=${tab}`);
      assert.equal(meta.status, 200, meta.text);
      assert.equal(meta.json?.sha256, expected.digest, `${label}: meta digest is the authorized projection digest`);
      const snapshot = await read(`/api/share/${token}/generation?tab=${tab}`);
      assert.equal(snapshot.status, 200, snapshot.text);
      assert.equal(snapshot.headers.get("cache-control"), "no-store");
      assertSurfaceText(snapshot.text, `${label} generation API`, expected);
      const generation = snapshot.json?.generation as { currentIntent?: unknown; reservations?: unknown } | undefined;
      assert.equal(generation?.currentIntent, null);
      assert.deepEqual(generation?.reservations, []);
      const fragment = await read(`/api/share/${token}/generation/fragment?tab=${tab}`);
      assert.equal(fragment.status, 200, fragment.text);
      assert.equal(fragment.headers.get("cache-control"), "no-store");
      assert.equal(fragment.json?.current, expected.current, `${label}: live current flag`);
      assertSurfaceText(String(fragment.json?.html), `${label} fragment`, expected);
      const events = await readSseSnapshot(`/api/share/${token}/generation/events?tab=${tab}`);
      assertSurfaceText(events.text, `${label} SSE`, expected);
      const eventGeneration = events.json.generation as { currentIntent?: unknown; reservations?: unknown } | undefined;
      assert.equal(eventGeneration?.currentIntent, null);
      assert.deepEqual(eventGeneration?.reservations, []);
      const html = await read(`/api/share/${token}/export?format=html&tab=${tab}`);
      assert.equal(html.status, 200, html.text);
      assertSurfaceText(html.text, `${label} HTML export`, expected);
      printedHtml.length = 0;
      const pdf = await read(`/api/share/${token}/export?format=pdf&tab=${tab}`);
      assert.equal(pdf.status, 200, pdf.text);
      assert.equal(pdf.text.startsWith("%PDF"), true, `${label}: PDF export is a PDF`);
      assertSurfaceText(printedHtml.at(-1) ?? "", `${label} PDF print HTML`, expected);
    };
    const assertQuietSurfaces = async (label: string, expected: SurfaceExpectation): Promise<void> => {
      const page = await read(`/share/${withoutGeneration.token}`);
      assert.equal(page.status, 200, page.text);
      assertSurfaceText(page.text, `${label} showGeneration=false page`, expected);
      assert.equal(page.text.includes("share-live-config"), false);
      assert.equal(page.text.includes("EventSource"), false);
      const html = await read(`/api/share/${withoutGeneration.token}/export?format=html`);
      assert.equal(html.status, 200, html.text);
      assertSurfaceText(html.text, `${label} showGeneration=false HTML export`, expected);
      printedHtml.length = 0;
      const pdf = await read(`/api/share/${withoutGeneration.token}/export?format=pdf`);
      assert.equal(pdf.status, 200, pdf.text);
      assertSurfaceText(printedHtml.at(-1) ?? "", `${label} showGeneration=false PDF print HTML`, expected);
      for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
        assert.equal(
          (await read(`/api/share/${withoutGeneration.token}/${suffix}`)).status,
          404,
          `${label} showGeneration=false ${suffix}`,
        );
      }
      assert.equal(
        await assetStatus(withoutGeneration.token),
        expected.note === "published" ? 200 : 404,
        `${label}: showGeneration=false asset authorization`,
      );
    };
    const assertPinned = async (label: string): Promise<void> => {
      const page = await read(`/share/${pinned.token}`);
      assert.equal(page.status, 200, page.text);
      for (const hidden of [
        "TEXTO CORREGIDO HUMANO",
        "CORRECCION VIVA",
        "NOTAS HUMANAS",
        "NOTAS PRIVADAS POSTERIORES",
        "CAMBIO-PRIVADO-POSTERIOR",
        "DATO BORRADO",
        "SECRETO-PENDIENTE",
        "INTENCION-PRIVADA",
        "[!pending]",
      ]) {
        assert.equal(page.text.includes(hidden), false, `${label}: pin hides ${hidden}`);
      }
      for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
        assert.equal((await read(`/api/share/${pinned.token}/${suffix}`)).status, 404, `${label}: pinned ${suffix}`);
      }
      assert.equal(await assetStatus(pinned.token), 404, `${label}: pin never authorizes the draft asset`);
    };
    const assertReader = async (label: string): Promise<void> => {
      const document = await read(`/api/artifacts/${artifactId}/document?tabId=main`, {}, readerId);
      assert.equal(document.status, 200, document.text);
      assert.equal(document.text.includes("SECRETO-PENDIENTE"), false, `${label}: reader hides pending labels`);
      assert.equal(document.text.includes("INTENCION-PRIVADA"), false, `${label}: reader hides private intent`);
      const live = await read(`/api/artifacts/${artifactId}/generation/live?tab=main`, {}, readerId);
      assert.equal(live.status, 200, live.text);
      assert.equal(live.text.includes("SECRETO-PENDIENTE"), false, `${label}: reader live hides pending labels`);
      assert.equal(live.text.includes("INTENCION-PRIVADA"), false, `${label}: reader live hides private intent`);
    };

    const safeNodes = [nodeOf(closedDraft.nodes, titleNodeId), nodeOf(closedDraft.nodes, deliveredNode)];
    const safeDigest = digestOfNodes(safeNodes);
    const closedSafe: SurfaceExpectation = {
      correction: "TEXTO CORREGIDO HUMANO",
      note: "hidden",
      digest: safeDigest,
      current: true,
    };
    await assertPublicSurfaces(liveBefore.token, "closed pre-existing link", closedSafe);
    await assertPublicSurfaces(liveAfter.token, "closed new link", closedSafe);
    await assertPublicSurfaces(scoped.token, "closed scoped link", closedSafe);
    await assertQuietSurfaces("closed", closedSafe);
    await assertPinned("closed");
    await assertReader("closed");
    assert.equal(await assetStatus(liveBefore.token), 404, "closed: undelivered human note asset stays private");

    await putRevision({ tabId: "main", revision: 2, nodes: safeNodes, offsetSeconds: 1 });
    const partialSafe: SurfaceExpectation = { ...closedSafe, current: false };
    await assertPublicSurfaces(liveBefore.token, "partial publication pre-existing link", partialSafe);
    await assertPublicSurfaces(liveAfter.token, "partial publication new link", partialSafe);
    await assertPublicSurfaces(scoped.token, "partial publication scoped link", partialSafe);
    await assertQuietSurfaces("partial publication", partialSafe);
    await assertPinned("partial publication");
    await assertReader("partial publication");
    assert.equal(await assetStatus(liveBefore.token), 404, "partial publication omitting the note never authorizes it");
    assert.equal(
      await assetStatus(scoped.token),
      404,
      "partial publication omitting the note never authorizes it (scoped)",
    );

    const noteDraftNode = nodeOf(closedDraft.nodes, humanNoteNode);
    const imageDraftNode = nodeOf(closedDraft.nodes, imageNodeId);
    await putRevision({ tabId: "notas", revision: 1, nodes: [noteDraftNode, imageDraftNode], offsetSeconds: 2 });
    await assertPublicSurfaces(liveBefore.token, "other-tab publication pre-existing link", partialSafe);
    await assertPublicSurfaces(liveAfter.token, "other-tab publication new link", partialSafe);
    await assertPublicSurfaces(scoped.token, "other-tab publication scoped main", partialSafe);
    const notasPage = await read(`/share/${scoped.token}?tab=notas`);
    assert.equal(notasPage.status, 200, notasPage.text);
    assert.equal(
      notasPage.text.includes("NOTAS HUMANAS"),
      false,
      "another tab publication never exposes the main note",
    );
    assert.equal(
      await assetStatus(liveBefore.token),
      404,
      "other-tab publication never authorizes the main note asset",
    );
    await assertReader("other-tab publication");

    const inclusiveNodes = [
      nodeOf(closedDraft.nodes, titleNodeId),
      nodeOf(closedDraft.nodes, deliveredNode),
      noteDraftNode,
      imageDraftNode,
    ];
    const inclusiveRevision = await putRevision({
      tabId: "main",
      revision: 3,
      nodes: inclusiveNodes,
      offsetSeconds: 3,
    });
    const inclusivePublished: SurfaceExpectation = {
      correction: "TEXTO CORREGIDO HUMANO",
      note: "published",
      digest: inclusiveRevision.sha256,
      current: false,
    };
    await assertPublicSurfaces(liveBefore.token, "inclusive publication pre-existing link", inclusivePublished);
    await assertPublicSurfaces(liveAfter.token, "inclusive publication new link", inclusivePublished);
    await assertPublicSurfaces(scoped.token, "inclusive publication scoped link", inclusivePublished);
    await assertQuietSurfaces("inclusive publication", inclusivePublished);
    await assertPinned("inclusive publication");
    await assertReader("inclusive publication");
    assert.equal(await assetStatus(liveBefore.token), 200, "inclusive publication authorizes the published image");
    assert.equal(await assetStatus(scoped.token), 200, "inclusive publication authorizes the published image (scoped)");

    const beforePrivate = await draftStateOf();
    await humanEdit(humanNoteNode, "NOTAS PRIVADAS POSTERIORES", "e2b-private-note", beforePrivate.seq);
    await humanEdit(deliveredNode, "CORRECCION VIVA", "e2b-live-delivered", beforePrivate.seq + 1);
    const currentBeforePrivateInsert = await draftStateOf();
    await insertNodes(
      [
        {
          type: "paragraph",
          attrs: { nodeId: postPrivateNodeId },
          content: [{ type: "text", text: "CAMBIO-PRIVADO-POSTERIOR" }],
        },
      ],
      currentBeforePrivateInsert.seq,
      "e2b-insert-private",
      currentBeforePrivateInsert.nodes.size,
    );

    const afterPrivate = await draftStateOf();
    const publishedNoteNode = inclusiveRevision.nodes.find(
      (entry) => (entry.attrs as { nodeId?: string }).nodeId === humanNoteNode,
    );
    const publishedImageNode = inclusiveRevision.nodes.find(
      (entry) => (entry.attrs as { nodeId?: string }).nodeId === imageNodeId,
    );
    assert.ok(publishedNoteNode !== undefined);
    assert.ok(publishedImageNode !== undefined);
    const afterPrivateDigest = digestOfNodes([
      nodeOf(afterPrivate.nodes, titleNodeId),
      nodeOf(afterPrivate.nodes, deliveredNode),
      publishedNoteNode,
      publishedImageNode,
    ]);
    const afterPrivateExpectation: SurfaceExpectation = {
      correction: "CORRECCION VIVA",
      note: "published",
      digest: afterPrivateDigest,
      current: false,
    };
    await assertPublicSurfaces(liveBefore.token, "later private changes pre-existing link", afterPrivateExpectation);
    await assertPublicSurfaces(liveAfter.token, "later private changes new link", afterPrivateExpectation);
    await assertPublicSurfaces(scoped.token, "later private changes scoped link", afterPrivateExpectation);
    await assertQuietSurfaces("later private changes", afterPrivateExpectation);
    await assertPinned("later private changes");
    assert.equal(await assetStatus(liveBefore.token), 200, "a published image stays authorized");
    const readerPrivate = await read(`/api/artifacts/${artifactId}/document?tabId=main`, {}, readerId);
    assert.equal(readerPrivate.status, 200, readerPrivate.text);
    assert.equal(
      readerPrivate.text.includes("NOTAS PRIVADAS POSTERIORES"),
      true,
      "the authorized reader keeps the later human draft note",
    );
    assert.equal(
      readerPrivate.text.includes("CAMBIO-PRIVADO-POSTERIOR"),
      true,
      "the authorized reader keeps the later private draft block",
    );
    assert.equal(
      readerPrivate.text.includes("CORRECCION VIVA"),
      true,
      "the authorized reader keeps the live delivered correction",
    );
    assert.equal(
      readerPrivate.text.includes("NOTAS HUMANAS"),
      false,
      "the authorized reader reads the current draft note, not the stale published copy",
    );
    const readerPrivateLive = await read(`/api/artifacts/${artifactId}/generation/live?tab=main`, {}, readerId);
    assert.equal(readerPrivateLive.status, 200, readerPrivateLive.text);
    assert.equal(
      readerPrivateLive.text.includes("NOTAS PRIVADAS POSTERIORES"),
      true,
      "the authorized reader live view keeps the human draft note",
    );
    assert.equal(readerPrivateLive.text.includes("SECRETO-PENDIENTE"), false);
    console.log(
      "[e2b-partial]",
      JSON.stringify({
        artifactId,
        sessionId,
        safeDigest,
        inclusiveDigest: inclusiveRevision.sha256,
        afterPrivateDigest,
        titleNodeId,
      }),
    );
  },
);
