import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocState } from "@artiflow/domain/doc";
import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocStore } from "../apps/api/src/adapters/postgres/doc-store.ts";
import { drizzleGenerationStore } from "../apps/api/src/adapters/postgres/generation-store.ts";
import {
  drizzleDocGenerationCreate,
  postgresGenerationPorts,
} from "../apps/api/src/adapters/postgres/generation-service.ts";
import { createRooms } from "../apps/api/src/collab/rooms.ts";
import {
  createDocWriteTransport,
  wrapDocPersistenceMetadata,
} from "../apps/api/src/application/documents/doc-tool-transport.ts";
import { persistDocDocumentBatch } from "../apps/api/src/application/documents/doc-persistence.ts";
import { applyDocWithGeneration } from "../apps/api/src/application/generation/doc-delivery.ts";
import { readGenerationLiveSnapshot } from "../apps/api/src/application/generation/live.ts";
import type { GenerationDocSupport } from "../apps/api/src/application/generation/service.ts";
import type { GenerationStore } from "../apps/api/src/application/generation/store.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createGenerationV1App } from "../apps/api/src/routes/v1/generation.ts";
import { createDocV1App } from "../apps/api/src/routes/v1/doc.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with a disposable loopback database";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost", "::1"].includes(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the integration test needs a disposable loopback database",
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

type ToolResult = { isError?: boolean; content?: { type?: string; text?: string }[] };

test(
  "D2 Docs progressive generation works through real MCP and plugin surfaces on disposable Postgres",
  { skip: SKIP, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("d2_doc_", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      try {
        await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
        const ownerId = await insertUser(pool, "D2 Owner");
        const editorId = await insertUser(pool, "D2 Editor");
        const readerId = await insertUser(pool, "D2 Reader");
        const outsiderId = await insertUser(pool, "D2 Outsider");
        const { store: artifactStore } = memoryStore();
        const docStore = postgresDocStore(database);
        const documents = drizzleDocumentStore(database);
        const rooms = createRooms({
          store: documents,
          artifactStore,
          docPersistence: wrapDocPersistenceMetadata(docStore),
          log: () => undefined,
        });
        const mcpTransport = createDocWriteTransport({
          store: docStore,
          documents,
          surface: "mcp",
          applyExternal: (external) => rooms.applyExternalDoc(external),
        });
        const apiTransport = createDocWriteTransport({
          store: docStore,
          documents,
          surface: "api",
          applyExternal: (external) => rooms.applyExternalDoc(external),
        });
        const createArtifact = drizzleDocGenerationCreate(database, artifactStore);
        const mcpGeneration: GenerationDocSupport = {
          createArtifact,
          writeTransport: mcpTransport,
        };
        const apiGeneration: GenerationDocSupport = {
          createArtifact,
          writeTransport: apiTransport,
        };
        const baseGenerationStore = drizzleGenerationStore(database);
        let failRecordOnce = false;
        let failMutateOnce = false;
        const wrappedStore: GenerationStore = {
          ...baseGenerationStore,
          readSession: (input) => baseGenerationStore.readSession(input),
          readSessionByArtifact: (input) => baseGenerationStore.readSessionByArtifact!(input),
          createSession: (input) => baseGenerationStore.createSession(input),
          claimRequest: (input) => baseGenerationStore.claimRequest(input),
          releaseRequest: (input) => baseGenerationStore.releaseRequest(input),
          mutateSession: (input) => {
            if (failMutateOnce) {
              failMutateOnce = false;
              return Promise.reject(new Error("simulated crash before session projection"));
            }
            return baseGenerationStore.mutateSession(input);
          },
          claimBatch: (input) => baseGenerationStore.claimBatch(input),
          readBatch: (input) => baseGenerationStore.readBatch(input),
          listInFlightBatches: (id) => baseGenerationStore.listInFlightBatches(id),
          recordBatch: (input) => {
            if (failRecordOnce) {
              failRecordOnce = false;
              return Promise.reject(new Error("simulated crash after commit"));
            }
            return baseGenerationStore.recordBatch(input);
          },
          releaseBatch: (input) => baseGenerationStore.releaseBatch(input),
        };
        const applyHandler =
          (
            transport: typeof mcpTransport,
          ): ((input: Parameters<typeof applyDocWithGeneration>[1]) => ReturnType<typeof applyDocWithGeneration>) =>
          (input) =>
            applyDocWithGeneration({ store: wrappedStore, documents, transport }, input);
        const connectMcp = async (input: {
          userId: string;
          scopes: string[];
          transport?: typeof mcpTransport;
          apply?: ReturnType<typeof applyHandler>;
        }) => {
          const backend = createMcpBackend(database, artifactStore, undefined, { docGeneration: mcpGeneration });
          const server = createArtifactTools({
            backend,
            database,
            store: artifactStore,
            publicOrigin: "https://artifacts.example",
            requireScope: "artifacts:write",
            readScope: "artifacts:read",
            docWrite: input.transport ?? mcpTransport,
            docApply: input.apply ?? applyHandler(input.transport ?? mcpTransport),
          })({ userId: input.userId, scopes: input.scopes });
          const client = new Client({ name: "d2-mcp-test", version: "0.0.0" });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
          const call = (name: string, args: Record<string, unknown>) =>
            client.callTool({ name, arguments: args }) as Promise<ToolResult>;
          const ok = async (name: string, args: Record<string, unknown>) => {
            const result = await call(name, args);
            const payload = jsonPayloadOf(result as never);
            assert.equal(result.isError ?? false, false, `${name}: ${JSON.stringify(payload)}`);
            return payload;
          };
          const refused = async (name: string, args: Record<string, unknown>) => {
            const result = await call(name, args);
            const payload = jsonPayloadOf(result as never);
            assert.equal(result.isError, true, `${name} was expected to refuse: ${JSON.stringify(payload)}`);
            return payload;
          };
          return { ok, refused, call };
        };

        const owner = await connectMcp({
          userId: ownerId,
          scopes: ["artifacts:read", "artifacts:write"],
        });
        const draftRow = async (artifactId: string, tabId = "main") =>
          (
            await pool.query(
              `select "seq", "formatVersion", "state" from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`,
              [artifactId, tabId],
            )
          ).rows[0] as { seq: number; formatVersion: number; state: unknown };
        const liveOf = async (artifactId: string, publicView = false) =>
          readGenerationLiveSnapshot(postgresGenerationPorts({ database, artifactStore }), {
            artifactOwnerId: ownerId,
            artifactId,
            tabId: "main",
            publicView,
          });

        await t.test(
          "MCP start creates a Doc early with typed reservations and grouped delivery advances once per batch",
          async () => {
            const started = await owner.ok("artifact_generation_start", {
              title: "Propuesta D2",
              kind: "doc",
              outline: [
                { label: "Resumen" },
                { label: "Riesgos", type: "heading", level: 2 },
                { label: "Costos", type: "table" },
              ],
              idempotencyKey: "d2-start-1",
            });
            assert.equal(started.formatVersion, 2);
            assert.equal(started.url, `https://artifacts.example/artifact/${started.artifactId}`);
            const reservations = started.reservations as {
              id: string;
              label: string;
              state: string;
              type?: string;
              guard?: string;
            }[];
            assert.equal(reservations.length, 3);
            assert.match(reservations[0]!.id, /^n_[0-9a-f]{32}$/);
            assert.equal(reservations[1]!.type, "heading");
            assert.equal(reservations[2]!.type, "table");
            assert.match(reservations[0]!.guard ?? "", /^[0-9a-f]{64}$/);
            const artifactId = String(started.artifactId);
            const sessionId = String(started.sessionId);
            const draft = await draftRow(artifactId);
            assert.equal(draft.formatVersion, 2);
            assert.equal(draft.seq, 0);
            const valid = validateDocState(draft.state);
            assert.equal(valid.ok, true);
            if (valid.ok) assert.equal(valid.value.doc.content.length, 4);
            const revisionRows = await pool.query(
              `select count(*)::int as count from "artifactRevisions" where "artifactId" = $1`,
              [artifactId],
            );
            assert.equal(revisionRows.rows[0].count, 1, "no revision was published by the session");
            const liveBefore = await liveOf(artifactId);
            assert.equal(liveBefore.ok, true);
            if (liveBefore.ok) {
              const shareable = liveBefore.value.shareable;
              assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2);
              assert.equal(JSON.stringify(shareable).includes("Resumen"), false);
            }
            const deliveredA = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d2-mcp-a",
              ops: [
                { op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: "Resumen entregado.\n" },
              ],
              generation: { sessionId, nextIntent: { label: "Redactando", reservationId: reservations[1]!.id } },
            });
            assert.equal(deliveredA.stored, true);
            assert.equal(deliveredA.replayed, false);
            assert.equal(deliveredA.seq, 1);
            const genA = deliveredA.generation as { completedReservationIds: string[]; remaining: string[] };
            assert.deepEqual(genA.completedReservationIds, [reservations[0]!.id]);
            assert.deepEqual(genA.remaining, [reservations[1]!.id, reservations[2]!.id]);
            const deliveredBC = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-mcp-bc",
              ops: [
                { op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "## Gestión de riesgos\n" },
                {
                  op: "replace_markdown",
                  node: { nodeId: reservations[2]!.id },
                  markdown: "| Concepto |\n| --- |\n| Licencias |\n",
                },
              ],
              generation: { sessionId, close: true },
            });
            assert.equal(deliveredBC.seq, 2);
            assert.equal((deliveredBC.generation as { status: string }).status, "completed");
            const replay = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-mcp-bc",
              ops: [
                { op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "## Gestión de riesgos\n" },
                {
                  op: "replace_markdown",
                  node: { nodeId: reservations[2]!.id },
                  markdown: "| Concepto |\n| --- |\n| Licencias |\n",
                },
              ],
              generation: { sessionId, close: true },
            });
            assert.equal(replay.replayed, true);
            assert.equal(replay.seq, 2);
            const after = await draftRow(artifactId);
            assert.equal(after.seq, 2);
            const afterText = JSON.stringify(after.state);
            assert.equal(afterText.includes("Resumen entregado."), true);
            assert.equal((afterText.match(/Resumen entregado\./g) ?? []).length, 1);
            const liveAfter = await liveOf(artifactId);
            assert.equal(liveAfter.ok, true);
            if (liveAfter.ok) {
              const shareable = liveAfter.value.shareable;
              assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2);
              assert.equal(shareable.text.includes("Resumen entregado."), true);
              assert.equal(shareable.text.includes("Gestión de riesgos"), true);
              assert.equal(shareable.text.includes("[!pending]"), false);
              assert.equal(JSON.stringify(liveAfter.value).includes("Redactando"), false);
            }
            const stale = await owner.refused("document_apply", {
              artifactId,
              baseSeq: 2,
              idempotencyKey: "d2-stale",
              ops: [{ op: "replace_markdown", node: { nodeId: nodeIdOf(999) }, markdown: "No.\n" }],
              generation: { sessionId },
            });
            assert.equal(stale.error, "generation_not_active");
            const mismatch = await owner.refused("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-mcp-bc",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "Otro.\n" }],
              generation: { sessionId, close: true },
            });
            assert.equal(mismatch.message, "request_payload_mismatch");
          },
        );

        await t.test(
          "closing with pending reservations cleans them and never leaks pending labels publicly",
          async () => {
            const started = await owner.ok("artifact_generation_start", {
              title: "Cierre seguro",
              kind: "doc",
              outline: [{ label: "ENTREGADO-UNO" }, { label: "SECRETO-PENDIENTE-DOS" }],
              idempotencyKey: "d2-close-start",
            });
            const reservations = started.reservations as { id: string }[];
            const artifactId = String(started.artifactId);
            const sessionId = String(started.sessionId);
            await owner.ok("artifact_generation_update", {
              artifactId,
              idempotencyKey: "d2-close-intent",
              mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: reservations[1]!.id } },
            });
            const closed = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d2-close-batch",
              ops: [
                { op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: "Contenido publicado.\n" },
              ],
              generation: { sessionId, close: true },
            });
            assert.equal((closed.generation as { status: string }).status, "completed");
            assert.equal((closed.generation as { currentIntent: unknown }).currentIntent, null);
            const draft = await draftRow(artifactId);
            const draftJson = JSON.stringify(draft.state);
            assert.equal(draftJson.includes("Contenido publicado."), true);
            assert.equal(draftJson.includes("SECRETO-PENDIENTE-DOS"), false);
            assert.equal(
              (closed.generation as { reservations: { state: string }[] }).reservations[1]?.state,
              "withdrawn",
            );
            const ownerLive = await liveOf(artifactId);
            assert.equal(ownerLive.ok, true);
            if (ownerLive.ok) {
              assert.equal(JSON.stringify(ownerLive.value.shareable).includes("SECRETO-PENDIENTE"), false);
              assert.equal(JSON.stringify(ownerLive.value.shareable).includes("NOTA-PRIVADA"), false);
            }
            const publicLive = await liveOf(artifactId, true);
            assert.equal(publicLive.ok, true);
            if (publicLive.ok) {
              assert.equal(JSON.stringify(publicLive.value).includes("SECRETO-PENDIENTE"), false);
              assert.equal(JSON.stringify(publicLive.value).includes("NOTA-PRIVADA"), false);
              assert.deepEqual(publicLive.value.generation?.reservations, []);
              assert.equal(publicLive.value.generation?.currentIntent, null);
            }
          },
        );

        await t.test(
          "human edits reconcile to withdrawn and are preserved, while B6 permissions gate delivery",
          async () => {
            const started = await owner.ok("artifact_generation_start", {
              title: "Humano y permisos",
              kind: "doc",
              outline: [{ label: "Humano" }, { label: "Entregable" }],
              idempotencyKey: "d2-human-start",
            });
            const reservations = started.reservations as { id: string }[];
            const artifactId = String(started.artifactId);
            const sessionId = String(started.sessionId);
            const applied = await persistDocDocumentBatch({
              store: wrapDocPersistenceMetadata(docStore),
              artifactId,
              requestKey: "d2-human-edit",
              actor: {
                authorId: ownerId,
                authorKind: "person",
                surface: "web",
                sessionId: "d2-web-session",
                incarnation: "d2-web-incarnation",
                scopes: ["artifacts:read", "artifacts:write"],
              },
              operations: [
                {
                  kind: "tab_batch",
                  tabId: "main",
                  baseSeq: 0,
                  operations: [
                    {
                      op: "replace_node",
                      node: { nodeId: reservations[0]!.id },
                      replacement: {
                        type: "paragraph",
                        attrs: { nodeId: reservations[0]!.id },
                        content: [{ type: "text", text: "Edición humana preservada." }],
                      },
                    },
                  ],
                },
              ],
            });
            assert.equal(applied.ok, true, JSON.stringify(applied));
            const read = await owner.ok("artifact_generation_get", { artifactId });
            const afterRead = read.reservations as { id: string; state: string }[];
            assert.equal(afterRead.find((entry) => entry.id === reservations[0]!.id)?.state, "withdrawn");
            const late = await owner.refused("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-late-human",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: "No debe pisar.\n" }],
              generation: { sessionId },
            });
            assert.equal(late.error, "invalid_operation");
            assert.deepEqual(late.unavailable, [{ reservationId: reservations[0]!.id, reason: "withdrawn" }]);
            assert.equal(
              JSON.stringify((await draftRow(artifactId)).state).includes("Edición humana preservada."),
              true,
            );

            await pool.query(
              `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
              [artifactId, editorId, ownerId],
            );
            await pool.query(
              `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
              [artifactId, readerId, ownerId],
            );
            const reader = await connectMcp({
              userId: readerId,
              scopes: ["artifacts:read", "artifacts:write"],
            });
            const readerWrite = await reader.refused("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-reader-write",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "No.\n" }],
              generation: { sessionId },
            });
            assert.equal(readerWrite.error, "forbidden");
            const outsider = await connectMcp({
              userId: outsiderId,
              scopes: ["artifacts:read", "artifacts:write"],
            });
            const outsiderWrite = await outsider.refused("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-outsider-write",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "No.\n" }],
              generation: { sessionId },
            });
            assert.equal(outsiderWrite.error, "forbidden");
            const editor = await connectMcp({
              userId: editorId,
              scopes: ["artifacts:read", "artifacts:write"],
            });
            const editorWrite = await editor.ok("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-editor-write",
              ops: [
                { op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "Entregado por editor.\n" },
              ],
              generation: { sessionId, close: true },
            });
            assert.equal(editorWrite.stored, true);
            const provenance = await pool.query(
              `select "authorId", "surface" from "documentOperations" where "artifactId" = $1 order by "seq" desc limit 1`,
              [artifactId],
            );
            assert.equal(provenance.rows[0]?.authorId, editorId);
            assert.equal(provenance.rows[0]?.surface, "mcp");
            const live = await liveOf(artifactId);
            assert.equal(live.ok, true);
            if (live.ok) {
              const shareable = live.value.shareable;
              assert.ok(shareable !== null && shareable.kind === "doc" && shareable.formatVersion === 2);
              assert.equal(shareable.text.includes("Edición humana preservada."), true);
              assert.equal(shareable.text.includes("Entregado por editor."), true);
            }
          },
        );

        await t.test(
          "recovery after a crash between commit and projection replays without duplicating on Postgres",
          async () => {
            const started = await owner.ok("artifact_generation_start", {
              title: "Recuperación",
              kind: "doc",
              outline: [{ label: "R1" }, { label: "R2" }],
              idempotencyKey: "d2-recovery-start",
            });
            const reservations = started.reservations as { id: string }[];
            const artifactId = String(started.artifactId);
            const sessionId = String(started.sessionId);
            failRecordOnce = true;
            const crashed = await owner.refused("document_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d2-recover-1",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: "Recuperado uno.\n" }],
              generation: { sessionId },
            });
            assert.equal(crashed.message, "batch_recovery_in_progress");
            const committed = await draftRow(artifactId);
            assert.equal(committed.seq, 1, "the document committed before the projection crash");
            const retried = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 0,
              idempotencyKey: "d2-recover-1",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: "Recuperado uno.\n" }],
              generation: { sessionId },
            });
            assert.equal(retried.replayed, true);
            assert.equal(retried.seq, 1);
            assert.equal(
              (JSON.stringify((await draftRow(artifactId)).state).match(/Recuperado uno\./g) ?? []).length,
              1,
            );
            const logCount = await pool.query(
              `select count(*)::int as count from "documentOperations" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(logCount.rows[0].count, 1);
            failMutateOnce = true;
            const crashed2 = await owner.refused("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-recover-2",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "Recuperado dos.\n" }],
              generation: { sessionId, close: true },
            });
            assert.equal(crashed2.message, "generation_session_persist_failed");
            const retried2 = await owner.ok("document_apply", {
              artifactId,
              baseSeq: 1,
              idempotencyKey: "d2-recover-2",
              ops: [{ op: "replace_markdown", node: { nodeId: reservations[1]!.id }, markdown: "Recuperado dos.\n" }],
              generation: { sessionId, close: true },
            });
            assert.equal(retried2.replayed, true);
            assert.equal(retried2.seq, 2);
            const after = await draftRow(artifactId);
            assert.equal(after.seq, 2);
            assert.equal((JSON.stringify(after.state).match(/Recuperado dos\./g) ?? []).length, 1);
            const stateCount = await pool.query(
              `select count(*)::int as count from "documentOperations" where "artifactId" = $1 and "tabId" = 'main'`,
              [artifactId],
            );
            assert.equal(stateCount.rows[0].count, 2);
            const read = await owner.ok("artifact_generation_get", { artifactId });
            assert.equal(read.status, "completed");
            assert.equal(
              (read.reservations as { state: string }[]).every((entry) => entry.state === "completed"),
              true,
            );
          },
        );

        await t.test(
          "plugin REST generation and Doc routes work with API provenance and a missing Doc backend fails closed",
          async () => {
            const pluginGenerationApp = createGenerationV1App({
              database,
              store: artifactStore,
              publicOrigin: "https://artifacts.example",
              docGeneration: apiGeneration,
            });
            const pluginDocApp = createDocV1App({
              database,
              store: artifactStore,
              docWriteTransport: apiTransport,
              docApply: applyHandler(apiTransport),
            });
            const headers = (userId: string, scopes: string[]) => ({
              "x-artiflow-principal": JSON.stringify({ userId, scopes }),
              "content-type": "application/json",
            });
            const created = await pluginGenerationApp.request("/api/artifacts/generation", {
              method: "POST",
              headers: headers(ownerId, ["artifacts:read", "artifacts:write"]),
              body: JSON.stringify({
                title: "Plugin D2",
                kind: "doc",
                outline: [{ label: "Sección plugin", type: "heading", level: 2 }],
                idempotencyKey: "d2-plugin-start",
              }),
            });
            assert.equal(created.status, 201);
            const createdBody = (await created.json()) as Record<string, unknown>;
            assert.equal(createdBody.formatVersion, 2);
            assert.equal(createdBody.url, `https://artifacts.example/artifact/${createdBody.artifactId}`);
            const reservations = createdBody.reservations as { id: string; type?: string }[];
            assert.equal(reservations[0]?.type, "heading");
            const artifactId = String(createdBody.artifactId);
            const sessionId = String(createdBody.sessionId);
            const applied = await pluginDocApp.request(`/api/artifacts/${artifactId}/document/apply`, {
              method: "POST",
              headers: headers(ownerId, ["artifacts:read", "artifacts:write"]),
              body: JSON.stringify({
                baseSeq: 0,
                idempotencyKey: "d2-plugin-apply",
                ops: [
                  {
                    op: "replace_markdown",
                    node: { nodeId: reservations[0]!.id },
                    markdown: "## Sección del plugin\n",
                  },
                ],
                generation: { sessionId, close: true },
              }),
            });
            assert.equal(applied.status, 200);
            const appliedBody = (await applied.json()) as Record<string, unknown>;
            assert.equal(appliedBody.stored, true);
            assert.equal(appliedBody.seq, 1);
            assert.equal((appliedBody.generation as { status: string }).status, "completed");
            const provenance = await pool.query(
              `select "authorId", "surface" from "documentOperations" where "artifactId" = $1 order by "seq" desc limit 1`,
              [artifactId],
            );
            assert.equal(provenance.rows[0]?.authorId, ownerId);
            assert.equal(provenance.rows[0]?.surface, "api");
            const replay = await pluginDocApp.request(`/api/artifacts/${artifactId}/document/apply`, {
              method: "POST",
              headers: headers(ownerId, ["artifacts:read", "artifacts:write"]),
              body: JSON.stringify({
                baseSeq: 0,
                idempotencyKey: "d2-plugin-apply",
                ops: [
                  {
                    op: "replace_markdown",
                    node: { nodeId: reservations[0]!.id },
                    markdown: "## Sección del plugin\n",
                  },
                ],
                generation: { sessionId, close: true },
              }),
            });
            assert.equal(replay.status, 200);
            const replayBody = (await replay.json()) as Record<string, unknown>;
            assert.equal(replayBody.replayed, true);
            const readerAttempt = await pluginDocApp.request(`/api/artifacts/${artifactId}/document/apply`, {
              method: "POST",
              headers: headers(readerId, ["artifacts:read", "artifacts:write"]),
              body: JSON.stringify({
                baseSeq: 1,
                idempotencyKey: "d2-plugin-reader",
                ops: [
                  {
                    op: "replace_node",
                    node: { nodeId: reservations[0]!.id },
                    replacement: {
                      type: "heading",
                      attrs: { nodeId: reservations[0]!.id, level: 2 },
                      content: [{ type: "text", text: "No" }],
                    },
                  },
                ],
              }),
            });
            assert.equal(readerAttempt.status, 403);

            const beforeLegacy = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
            const legacyApp = createGenerationV1App({ database, store: artifactStore });
            const legacy = await legacyApp.request("/api/artifacts/generation", {
              method: "POST",
              headers: headers(ownerId, ["artifacts:read", "artifacts:write"]),
              body: JSON.stringify({
                title: "V1 compat",
                kind: "doc",
                outline: [{ label: "Intro" }],
                idempotencyKey: "d2-v1-start",
              }),
            });
            assert.equal(legacy.status, 500, "with no Doc backend the legacy format 1 creation path fails closed");
            const legacyBody = (await legacy.json()) as Record<string, unknown>;
            assert.deepEqual([legacyBody.error, legacyBody.message], ["unavailable", "doc_write_transport_required"]);
            assert.equal(legacyBody.artifactId, undefined, "no legacy Doc artifact is created");
            const afterLegacy = await pool.query<{ count: number }>(`select count(*)::int as count from "artifacts"`);
            assert.equal(
              afterLegacy.rows[0]?.count,
              beforeLegacy.rows[0]?.count,
              "the refused start writes no artifact row",
            );
          },
        );
      } finally {
        await database.close().catch(() => undefined);
      }
    });
  },
);
