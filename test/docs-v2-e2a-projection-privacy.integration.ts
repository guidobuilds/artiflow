import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import type { createAuth } from "../apps/api/src/auth.ts";
import type { HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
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
