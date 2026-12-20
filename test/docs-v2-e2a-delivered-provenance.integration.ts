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
import { canonicalDocV2Bytes, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { diffDocV2States } from "@artiflow/domain/doc-v2-editor";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import type { createAuth } from "../apps/api/src/auth.ts";
import type { HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import type { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";
const ORIGIN = "http://127.0.0.1:5173";
const MUTATION = { origin: ORIGIN, "content-type": "application/json" };
const DB_PREFIX = "artiflow_e2a_prov_test_";

type Reply = { status: number; text: string; json: Record<string, unknown> | null; headers: Headers };
type ToolResult = { isError?: boolean; content?: { type?: string; text?: string }[] };

let admin: Pool;
let database: Database;
let databaseName = "";
let server: ReturnType<typeof serve>;
let baseUrl = "";
let ownerId = "";
let readerId = "";
let connectMcp: (input: { userId: string; scopes: string[] }) => Promise<{
  ok: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  refused: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}>;
let mutate: (method: "POST" | "DELETE", path: string, body: unknown, userId: string) => Promise<Reply>;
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
  ownerId = await insertUser("E2a Provenance Owner");
  readerId = await insertUser("E2a Provenance Reader");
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
    const client = new Client({ name: "e2a-provenance-test", version: "0.0.0" });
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
      refused: async (name, args) => {
        const result = await call(name, args);
        const payload = jsonPayloadOf(result as never);
        assert.equal(result.isError, true, `${name} was expected to refuse: ${JSON.stringify(payload)}`);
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
  "one Doc keeps delivered-block corrections public while undelivered human notes stay out of public generation until authorized publication",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const owner = await connectMcp({ userId: ownerId, scopes: ["artifacts:read", "artifacts:write"] });
    const started = await owner.ok("artifact_generation_start", {
      title: "E2a procedencia",
      kind: "markdown",
      outline: [
        { label: "Entregada" },
        { label: "Nota humana" },
        { label: "SECRETO-PENDIENTE", type: "heading", level: 2 },
      ],
      idempotencyKey: "e2a-prov-start",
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
      idempotencyKey: "e2a-prov-intent",
      mutation: { kind: "intent", intent: { label: "INTENCION-PRIVADA", reservationId: secretNode } },
    });
    const delivered = await owner.ok("document_v2_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "e2a-prov-deliver",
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
    await database.pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, 'reader')`,
      [artifactId, readerId, ownerId],
    );

    const humanEdit = async (nodeId: string, text: string, requestKey: string, baseSeq: number) => {
      const edited = await persistDocV2DocumentBatch({
        store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
        artifactId,
        requestKey,
        actor: {
          authorId: ownerId,
          authorKind: "person",
          surface: "web",
          sessionId: "e2a-prov-web",
          incarnation: "e2a-prov-incarnation",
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
    const seqAfterDeliveredEdit = await humanEdit(
      deliveredNode,
      "TEXTO CORREGIDO HUMANO",
      "e2a-prov-edit-delivered",
      1,
    );
    await humanEdit(humanNoteNode, "NOTAS HUMANAS", "e2a-prov-edit-note", seqAfterDeliveredEdit);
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
    assert.equal(noteWithdrawn, true, "the never-delivered human edit reconciles to withdrawn");

    const liveAfter = await createLink(artifactId, { downloads: true }, ownerId);
    const withoutGeneration = await createLink(artifactId, { showGeneration: false, downloads: true }, ownerId);

    const assertProjection = (
      text: string,
      label: string,
      expected: { noteVisible: boolean; generationRedacted: boolean },
    ) => {
      assert.equal(text.includes("TEXTO CORREGIDO HUMANO"), true, `${label}: shows the delivered correction`);
      assert.equal(text.includes("DATO BORRADO"), false, `${label}: deleted delivered text never reappears`);
      assert.equal(text.includes("NOTAS HUMANAS"), expected.noteVisible, `${label}: human note visibility`);
      assert.equal(text.includes("SECRETO-PENDIENTE"), false, `${label}: hides pending label`);
      assert.equal(text.includes("INTENCION-PRIVADA"), false, `${label}: hides private intent`);
      assert.equal(text.includes("[!pending]"), false, `${label}: hides raw pending markers`);
      if (expected.generationRedacted) {
        assert.equal(text.includes('"currentIntent":null'), true, `${label}: public generation hides currentIntent`);
      }
    };

    const assertPublicSurfaces = async (
      token: string,
      label: string,
      expected: { noteVisible: boolean; generation: boolean },
    ) => {
      const page = await read(`/share/${token}`);
      assert.equal(page.status, 200, page.text);
      assertProjection(page.text, `${label} page`, { noteVisible: expected.noteVisible, generationRedacted: false });
      const meta = await read(`/share/${token}?meta=1&tab=main`);
      assert.equal(meta.status, 200, meta.text);
      if (!expected.generation) {
        for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
          assert.equal((await read(`/api/share/${token}/${suffix}`)).status, 404, `${label} ${suffix}`);
        }
        assert.equal(page.text.includes("share-live-config"), false, `${label} has no live config`);
      } else {
        const snapshot = await read(`/api/share/${token}/generation`);
        assert.equal(snapshot.status, 200, snapshot.text);
        assert.equal(snapshot.headers.get("cache-control"), "no-store");
        assertProjection(snapshot.text, `${label} snapshot`, {
          noteVisible: expected.noteVisible,
          generationRedacted: true,
        });
        const snapshotGeneration = snapshot.json?.generation as
          { currentIntent?: unknown; reservations?: unknown } | undefined;
        assert.equal(snapshotGeneration?.currentIntent, null);
        assert.deepEqual(snapshotGeneration?.reservations, []);
        const fragment = await read(`/api/share/${token}/generation/fragment`);
        assert.equal(fragment.status, 200, fragment.text);
        assertProjection(String(fragment.json?.html), `${label} fragment`, {
          noteVisible: expected.noteVisible,
          generationRedacted: false,
        });
        const events = await readSseSnapshot(`/api/share/${token}/generation/events`);
        assertProjection(events.text, `${label} SSE`, {
          noteVisible: expected.noteVisible,
          generationRedacted: true,
        });
      }
      if (token !== withoutGeneration.token) {
        const html = await read(`/api/share/${token}/export?format=html`);
        assert.equal(html.status, 200, html.text);
        assertProjection(html.text, `${label} HTML export`, {
          noteVisible: expected.noteVisible,
          generationRedacted: false,
        });
        printedHtml.length = 0;
        const pdf = await read(`/api/share/${token}/export?format=pdf`);
        assert.equal(pdf.status, 200, pdf.text);
        assert.equal(pdf.text.startsWith("%PDF"), true);
        assertProjection(printedHtml.at(-1) ?? "", `${label} PDF print HTML`, {
          noteVisible: expected.noteVisible,
          generationRedacted: false,
        });
      } else {
        const html = await read(`/api/share/${token}/export?format=html`);
        assert.equal(html.status, 200, html.text);
        assertProjection(html.text, `${label} HTML export`, {
          noteVisible: expected.noteVisible,
          generationRedacted: false,
        });
      }
    };

    await assertPublicSurfaces(liveBefore.token, "pre-existing live link active", {
      noteVisible: false,
      generation: true,
    });
    await assertPublicSurfaces(liveAfter.token, "new live link active", { noteVisible: false, generation: true });
    await assertPublicSurfaces(withoutGeneration.token, "showGeneration=false active", {
      noteVisible: false,
      generation: false,
    });

    const readerDocument = await read(`/api/artifacts/${artifactId}/document?tabId=main`, {}, readerId);
    assert.equal(readerDocument.status, 200, readerDocument.text);
    assert.equal(readerDocument.text.includes("NOTAS HUMANAS"), true, "authorized reader keeps the human note");
    assert.equal(readerDocument.text.includes("TEXTO CORREGIDO HUMANO"), true);
    assert.equal(readerDocument.text.includes("SECRETO-PENDIENTE"), false);
    assert.equal(readerDocument.text.includes("INTENCION-PRIVADA"), false);
    const readerLive = await read(`/api/artifacts/${artifactId}/generation/live?tab=main`, {}, readerId);
    assert.equal(readerLive.status, 200, readerLive.text);
    assert.equal(readerLive.text.includes("SECRETO-PENDIENTE"), false);
    assert.equal(readerLive.text.includes("INTENCION-PRIVADA"), false);
    assert.equal(readerLive.text.includes("NOTAS HUMANAS"), true, "authorized reader live keeps the human note");

    const ownerLive = await read(`/api/artifacts/${artifactId}/generation/live?tab=main`, {}, ownerId);
    assert.equal(ownerLive.status, 200);
    const ownerGeneration = ownerLive.json?.generation as { reservations?: { label: string }[] } | undefined;
    assert.equal(
      ownerGeneration?.reservations?.some((entry) => entry.label === "SECRETO-PENDIENTE"),
      true,
    );

    const closed = await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2a-prov-close",
      mutation: { kind: "complete" },
    });
    assert.equal(closed.status, "completed");
    await assertPublicSurfaces(liveBefore.token, "pre-existing live link closed", {
      noteVisible: false,
      generation: true,
    });
    await assertPublicSurfaces(liveAfter.token, "new live link closed", { noteVisible: false, generation: true });
    await assertPublicSurfaces(withoutGeneration.token, "showGeneration=false closed", {
      noteVisible: false,
      generation: false,
    });

    const assertPinned = (text: string, label: string) => {
      assert.equal(text.includes("E2a procedencia"), true, `${label}: pinned revision keeps its title`);
      assert.equal(text.includes("TEXTO CORREGIDO HUMANO"), false, `${label}: a pin never reads the human correction`);
      assert.equal(text.includes("DATO BORRADO"), false, `${label}: pinned initial revision has no draft delivery`);
      assert.equal(text.includes("NOTAS HUMANAS"), false, `${label}: a pin never reads the human note`);
      assert.equal(text.includes("SECRETO-PENDIENTE"), false, `${label}: pinned pending labels stay private`);
      assert.equal(text.includes("INTENCION-PRIVADA"), false, `${label}: pinned private intent stays private`);
      assert.equal(text.includes("[!pending]"), false, `${label}: pinned raw pending markers stay out`);
    };
    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assertPinned(pinnedPage.text, "pinned page");
    for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
      assert.equal((await read(`/api/share/${pinned.token}/${suffix}`)).status, 404, `pinned ${suffix}`);
    }

    const publishDocuments = drizzleDocumentStore(database);
    const publishedDraft = await publishDocuments.readDraft(artifactId, "main");
    assert.ok(
      publishedDraft !== null && publishedDraft !== undefined,
      "main draft exists for the inclusive publication",
    );
    const publishedValidated = validateDocV2State(publishedDraft.state);
    assert.equal(publishedValidated.ok, true, JSON.stringify(publishedValidated));
    if (!publishedValidated.ok) throw new Error("invalid publication fixture");
    const publishedBytes = canonicalDocV2Bytes(publishedValidated.value);
    const publishedSha256 = createHash("sha256").update(publishedBytes).digest("hex");
    const publishedStorageKey = `artifacts/${randomUUID()}`;
    const publishedStored = await artifactStore.putRevisionAtKey(publishedStorageKey, publishedBytes, publishedSha256);
    assert.equal(publishedStored.ok, true, JSON.stringify(publishedStored));
    const publishedRevisionId = randomUUID();
    await database.pool.query(
      `insert into "artifactRevisions" ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey","createdAt")
       values ($1,$2,'main',2,2,0,1,$3,$4,$5,now() + interval '1 second')`,
      [publishedRevisionId, artifactId, publishedBytes.length, publishedSha256, publishedStorageKey],
    );
    await database.pool.query(`update "artifacts" set "currentRevisionId" = $1, "publishedSeq" = 1 where "id" = $2`, [
      publishedRevisionId,
      artifactId,
    ]);
    await database.pool.query(
      `update "documentTabs" set "currentRevisionId" = $1, "publishedSeq" = 1 where "artifactId" = $2 and "tabId" = 'main'`,
      [publishedRevisionId, artifactId],
    );
    await assertPublicSurfaces(liveBefore.token, "pre-existing live link published", {
      noteVisible: true,
      generation: true,
    });
    const fragmentAfterPublish = await read(`/api/share/${liveBefore.token}/generation/fragment`);
    assert.equal(fragmentAfterPublish.status, 200);
    assert.equal(fragmentAfterPublish.json?.current, false, "a later authorized publication pauses live replacement");
    await assertPublicSurfaces(liveAfter.token, "new live link published", { noteVisible: true, generation: true });
    await assertPublicSurfaces(withoutGeneration.token, "showGeneration=false published", {
      noteVisible: true,
      generation: false,
    });
    const pinnedAfter = await read(`/share/${pinned.token}`);
    assert.equal(pinnedAfter.status, 200);
    assertPinned(pinnedAfter.text, "pinned page after publish");
  },
);

test(
  "splitting a delivered paragraph keeps both halves in the public projection through undo, redo, reload, close, reader and pin without exposing the private note",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    const owner = await connectMcp({ userId: ownerId, scopes: ["artifacts:read", "artifacts:write"] });
    const started = await owner.ok("artifact_generation_start", {
      title: "E2a split",
      kind: "markdown",
      outline: [{ label: "Entregada" }, { label: "Nota privada" }],
      idempotencyKey: "e2a-split-start",
    });
    const artifactId = String(started.artifactId);
    const sessionId = String(started.sessionId);
    const reservations = started.reservations as { id: string; label: string; state: string }[];
    const delivered = reservations[0]!.id;
    const note = reservations[1]!.id;
    await owner.ok("document_v2_apply", {
      artifactId,
      baseSeq: 0,
      idempotencyKey: "e2a-split-deliver",
      ops: [{ op: "replace_markdown", node: { nodeId: delivered }, markdown: "Primera mitad segunda mitad\n" }],
      generation: { sessionId },
    });
    const initialRevisionId = (
      await database.pool.query<{ currentRevisionId: string }>(
        `select "currentRevisionId" from "artifacts" where "id" = $1`,
        [artifactId],
      )
    ).rows[0]?.currentRevisionId;
    assert.ok(initialRevisionId);
    const liveLink = await createLink(artifactId, { downloads: true }, ownerId);
    const withoutGeneration = await createLink(artifactId, { showGeneration: false, downloads: true }, ownerId);
    const pinned = await createLink(artifactId, { pinnedRevisionId: initialRevisionId }, ownerId);
    await database.pool.query(
      `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, 'reader')`,
      [artifactId, readerId, ownerId],
    );

    const readDraft = async (): Promise<{ seq: number; state: DocV2State }> => {
      const rows = await database.pool.query<{ seq: number; state: unknown }>(
        `select "seq", "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
        [artifactId],
      );
      const row = rows.rows[0];
      assert.ok(row);
      const validated = validateDocV2State(row.state);
      assert.equal(validated.ok, true);
      if (!validated.ok) throw new Error("invalid draft state");
      return { seq: row.seq, state: validated.value };
    };
    const stateOf = (content: unknown[]): DocV2State => {
      const validated = validateDocV2State({
        formatVersion: 2,
        kind: "doc",
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
      });
      assert.equal(validated.ok, true, JSON.stringify(validated));
      if (!validated.ok) throw new Error("invalid fixture");
      return validated.value;
    };
    const paragraph = (nodeId: string, text: string) => ({
      type: "paragraph",
      attrs: { nodeId },
      content: text.length === 0 ? [] : [{ type: "text", text }],
    });
    const heading = (nodeId: string) => ({
      type: "heading",
      attrs: { nodeId, level: 1, titleLink: true },
      content: [{ type: "text", text: "E2a split" }],
    });
    let requestCounter = 0;
    const applyTarget = async (target: DocV2State): Promise<DocV2State> => {
      const current = await readDraft();
      const diff = diffDocV2States(current.state, target, { tabId: "main" });
      assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
      if (!diff.ok) throw new Error("diff failed");
      if (diff.operations.length === 0) return current.state;
      requestCounter += 1;
      const edited = await persistDocV2DocumentBatch({
        store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
        artifactId,
        requestKey: `e2a-split-web-${requestCounter}`,
        actor: {
          authorId: ownerId,
          authorKind: "person",
          surface: "web",
          sessionId: "e2a-split-web-session",
          incarnation: "e2a-split-web-incarnation",
          scopes: ["artifacts:read", "artifacts:write"],
        },
        operations: [
          {
            kind: "tab_batch",
            tabId: "main",
            baseSeq: current.seq,
            operations: diff.operations,
          },
        ],
      });
      assert.equal(edited.ok, true, JSON.stringify(edited));
      return (await readDraft()).state;
    };

    const draft0 = await readDraft();
    const headingNode = draft0.state.doc.content[0]!.attrs.nodeId;
    const noteText = "NOTA PRIVADA MISMO DOC";
    const withNote = stateOf([
      heading(headingNode),
      paragraph(delivered, "Primera mitad segunda mitad"),
      paragraph(note, noteText),
    ]);
    await applyTarget(withNote);

    const assertText = async (
      label: string,
      expectation: {
        first?: boolean;
        second?: boolean;
        full?: boolean;
        noteVisible?: boolean;
        newIndependentVisible?: boolean;
        projectionHidesDelivered?: boolean;
      },
    ) => {
      const page = await read(`/share/${liveLink.token}`);
      assert.equal(page.status, 200, page.text);
      const surfaces: [string, string][] = [["page", page.text]];
      const meta = await read(`/share/${liveLink.token}?meta=1&tab=main`);
      assert.equal(meta.status, 200, meta.text);
      const snapshot = await read(`/api/share/${liveLink.token}/generation`);
      assert.equal(snapshot.status, 200, snapshot.text);
      surfaces.push(["generation", snapshot.text]);
      const fragment = await read(`/api/share/${liveLink.token}/generation/fragment`);
      assert.equal(fragment.status, 200, fragment.text);
      surfaces.push(["fragment", String(fragment.json?.html)]);
      const events = await readSseSnapshot(`/api/share/${liveLink.token}/generation/events`);
      surfaces.push(["SSE", events.text]);
      const html = await read(`/api/share/${liveLink.token}/export?format=html`);
      assert.equal(html.status, 200, html.text);
      surfaces.push(["HTML export", html.text]);
      printedHtml.length = 0;
      const pdf = await read(`/api/share/${liveLink.token}/export?format=pdf`);
      assert.equal(pdf.status, 200, pdf.text);
      surfaces.push(["PDF print HTML", printedHtml.at(-1) ?? ""]);
      const noGenPage = await read(`/share/${withoutGeneration.token}`);
      assert.equal(noGenPage.status, 200, noGenPage.text);
      surfaces.push(["showGeneration=false page", noGenPage.text]);

      const expectFull = expectation.full ?? false;
      const expectFirst = expectation.first ?? expectFull;
      const expectSecond = expectation.second ?? expectFull;
      for (const [surface, text] of surfaces) {
        const where = `${label} ${surface}`;
        assert.equal(text.includes("Primera mitad"), expectFirst, `${where}: first half`);
        assert.equal(text.includes("segunda mitad"), expectSecond, `${where}: second half`);
        assert.equal(text.includes("Primera mitad segunda mitad"), expectFull, `${where}: full text`);
        assert.equal(text.includes(noteText), expectation.noteVisible ?? false, `${where}: private note stays private`);
        assert.equal(
          text.includes("BLOQUE NUEVO"),
          expectation.newIndependentVisible ?? false,
          `${where}: new independent text stays private`,
        );
        assert.equal(
          text.includes("NUEVO ARRIBA"),
          false,
          `${where}: text typed into the new empty start line stays private`,
        );
        if (expectation.projectionHidesDelivered === true) {
          assert.equal(text.includes("Primera mitad"), false, `${where}: mixed merge hides delivered side`);
        }
        if (surface === "generation" || surface === "SSE") {
          const generation = (
            JSON.parse(surface === "SSE" ? events.text.split("\n")[1]!.slice(6) : snapshot.text) as {
              generation?: { currentIntent?: unknown; reservations?: unknown };
            }
          ).generation;
          assert.equal(generation?.currentIntent, null, `${where}: current intent redacted`);
          assert.deepEqual(generation?.reservations, [], `${where}: reservations redacted`);
        }
      }
      return { page, snapshot, fragment, events, html };
    };

    await assertText("delivered with private note", { full: true });
    await assertText("delivered new link", { full: true });
    const initialSnapshot = await read(`/api/share/${liveLink.token}/generation`);
    assert.equal(initialSnapshot.status, 200);

    const splitMiddle = stateOf([
      heading(headingNode),
      paragraph(delivered, "Primera mitad "),
      paragraph("n_000000000000000000000000000000a1", "segunda mitad"),
      paragraph(note, noteText),
    ]);
    await applyTarget(splitMiddle);
    await assertText("Enter in the middle", { first: true, second: true });

    await applyTarget(withNote);
    await assertText("undo split", { full: true });
    await applyTarget(splitMiddle);
    await assertText("redo split", { first: true, second: true });
    await applyTarget(withNote);

    const splitStart = stateOf([
      heading(headingNode),
      paragraph(delivered, ""),
      paragraph("n_000000000000000000000000000000a2", "Primera mitad segunda mitad"),
      paragraph(note, noteText),
    ]);
    await applyTarget(splitStart);
    await assertText("Enter at the start", { full: true, second: true });
    const typedStart = stateOf([
      heading(headingNode),
      paragraph(delivered, "NUEVO ARRIBA"),
      paragraph("n_000000000000000000000000000000a2", "Primera mitad segunda mitad"),
      paragraph(note, noteText),
    ]);
    await applyTarget(typedStart);
    await assertText("typing into the new empty start line", { full: true, second: true });
    await applyTarget(splitStart);
    await assertText("undo typing into the new empty start line", { full: true, second: true });
    await applyTarget(typedStart);
    await assertText("redo typing into the new empty start line", { full: true, second: true });
    await applyTarget(splitStart);
    await applyTarget(withNote);

    const splitEnd = stateOf([
      heading(headingNode),
      paragraph(delivered, "Primera mitad segunda mitad"),
      paragraph("n_000000000000000000000000000000a3", ""),
      paragraph(note, noteText),
    ]);
    await applyTarget(splitEnd);
    await assertText("Enter at the end", { full: true });
    const newBlock = "n_000000000000000000000000000000a3";
    const withNewBlock = stateOf([
      heading(headingNode),
      paragraph(delivered, "Primera mitad segunda mitad"),
      paragraph(newBlock, "BLOQUE NUEVO"),
      paragraph(note, noteText),
    ]);
    await applyTarget(withNewBlock);
    await assertText("new independent block after split end", { full: true });
    assert.equal(
      (await read(`/share/${liveLink.token}`)).text.includes("BLOQUE NUEVO"),
      false,
      "typing in the new trailing paragraph never exposes it",
    );
    const mergedMixed = stateOf([
      heading(headingNode),
      paragraph(delivered, "Primera mitad segunda mitadBLOQUE NUEVO"),
      paragraph(note, noteText),
    ]);
    await applyTarget(mergedMixed);
    await assertText("join public with private", { projectionHidesDelivered: true });
    await applyTarget(withNewBlock);
    await assertText("undo join restores delivered side only", { full: true });

    await applyTarget(splitMiddle);
    const readerDocument = await read(`/api/artifacts/${artifactId}/document?tabId=main`, {}, readerId);
    assert.equal(readerDocument.status, 200, readerDocument.text);
    assert.equal(readerDocument.text.includes("Primera mitad"), true, "reader sees first half");
    assert.equal(readerDocument.text.includes("segunda mitad"), true, "reader sees second half");
    assert.equal(readerDocument.text.includes(noteText), true, "reader keeps the private note");
    const readerLive = await read(`/api/artifacts/${artifactId}/generation/live?tabId=main`, {}, readerId);
    assert.equal(readerLive.status, 200, readerLive.text);
    assert.equal(readerLive.text.includes("Primera mitad"), true);
    assert.equal(readerLive.text.includes("segunda mitad"), true);
    assert.equal(readerLive.text.includes(noteText), true);

    const closed = await owner.ok("artifact_generation_update", {
      artifactId,
      idempotencyKey: "e2a-split-close",
      mutation: { kind: "complete" },
    });
    assert.equal(closed.status, "completed");
    await assertText("after close", { first: true, second: true });

    const pinnedPage = await read(`/share/${pinned.token}`);
    assert.equal(pinnedPage.status, 200);
    assert.equal(pinnedPage.text.includes("E2a split"), true);
    assert.equal(pinnedPage.text.includes("Primera mitad"), false, "pin keeps initial revision");
    assert.equal(pinnedPage.text.includes("segunda mitad"), false, "pin never follows draft split");
    assert.equal(pinnedPage.text.includes(noteText), false, "pin never exposes private note");
    for (const suffix of ["generation", "generation/fragment", "generation/events"]) {
      assert.equal((await read(`/api/share/${pinned.token}/${suffix}`)).status, 404, `pinned ${suffix}`);
    }
  },
);
