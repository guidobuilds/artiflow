import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { Hono } from "hono";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { drizzleGenerationStore } from "../apps/api/src/adapters/postgres/generation-store.ts";
import { drizzleGenerationArtifacts } from "../apps/api/src/adapters/postgres/generation-service.ts";
import { createStorageBackend, type StorageBackend } from "../apps/api/src/adapters/storage/select.ts";
import type { S3StorageConfig } from "../apps/api/src/config.ts";
import { encodePrincipal, PRINCIPAL_HEADER } from "../apps/api/src/http/principal.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createGenerationV1App } from "../apps/api/src/routes/v1/generation.ts";
import { createSceneV1App } from "../apps/api/src/routes/v1/scene.ts";
import { MAIN_TAB_ID, applyOperations, ensureBlocks, openDraft } from "../apps/api/src/domain/documents/service.ts";
import { deliverGenerationDocument, deliverGenerationScene } from "../apps/api/src/domain/generation/delivery.ts";
import { readGenerationLiveSnapshot, type GenerationLiveSnapshot } from "../apps/api/src/domain/generation/live.ts";
import {
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationPorts,
} from "../apps/api/src/domain/generation/service.ts";
import type { McpBackend } from "@artiflow/mcp-server/ports";
import type { SceneOperation } from "@artiflow/domain/scene-operations";
import { seedTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const GARAGE_CONFIG = fileURLToPath(new URL("../docker/garage.toml", import.meta.url));
const RESERVED_PORTS = new Set([5432, 3900, 3901, 3902, 3903, 9000, 9001, 54329]);
const PUBLIC_ORIGIN = "http://127.0.0.1:5173";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = async (taken: Set<number>): Promise<number> => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.unref();
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const value = typeof address === "object" && address !== null ? address.port : 0;
        server.close(() => resolve(value));
      });
    });
    if (!RESERVED_PORTS.has(port) && !taken.has(port)) return port;
  }
  throw new Error("no exclusive loopback port available");
};

const docker = (args: string[], timeout = 120_000) => spawnSync("docker", args, { encoding: "utf8", timeout });

const dockerOk = (args: string[], label: string, timeout = 120_000): string => {
  const result = docker(args, timeout);
  if (result.error !== undefined) throw new Error(`${label}: ${result.error.message}`);
  assert.equal(result.status, 0, `${label}: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

const cleanupContainers = (names: readonly string[]): void => {
  for (const name of names) if (name.length > 0) docker(["rm", "-f", name], 30_000);
};

const waitFor = async (
  label: string,
  check: () => Promise<boolean> | boolean,
  timeoutMs: number,
  describeFailure: () => string,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let ready = false;
    try {
      ready = await check();
    } catch {
      ready = false;
    }
    if (ready) return;
    if (Date.now() > deadline) throw new Error(`${label} was not ready: ${describeFailure()}`);
    await sleep(200);
  }
};

let database: Database | null = null;
let storageBackend: StorageBackend | null = null;
let backend: McpBackend | null = null;
let ownerId = "";
let otherId = "";
let databaseName = "";
let pgContainer = "";
let garageContainer = "";
let pgPort = 0;
let pgPassword = "";
let used = false;

const requireBackend = () => {
  assert.ok(backend !== null, "MCP backend is ready");
  return backend;
};

const markdownLive = (snapshot: GenerationLiveSnapshot) => {
  assert.ok(snapshot.generation !== null, "session snapshot carries a generation");
  assert.ok(snapshot.shareable !== null, "session snapshot carries a shareable");
  const shareable = snapshot.shareable;
  if (shareable.kind !== "markdown") assert.fail("expected markdown shareable");
  return { generation: snapshot.generation, shareable };
};

const requireDatabase = () => {
  assert.ok(database !== null, "database is ready");
  return database;
};
const requireStorage = () => {
  assert.ok(storageBackend !== null, "storage backend is ready");
  return storageBackend;
};

before(async () => {
  used = true;
  const dockerVersion = docker(["version", "--format", "{{.Server.Version}}"]);
  assert.equal(
    dockerVersion.status,
    0,
    `docker is required for the ephemeral integration stack: ${dockerVersion.stderr.trim() || dockerVersion.error?.message}`,
  );
  for (const image of ["postgres:16-alpine", "dxflrs/garage:v2.4.1"]) {
    const inspected = docker(["image", "inspect", image]);
    assert.equal(inspected.status, 0, `image ${image} must exist locally because containers run with --pull=never`);
  }
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  pgContainer = `artiflow-gen-protocol-pg-${suffix}`;
  garageContainer = `artiflow-gen-protocol-garage-${suffix}`;
  databaseName = `artiflow_genproto_${suffix}`;
  const bucketName = `artiflow-genproto-${suffix}`;
  const taken = new Set<number>();
  pgPort = await freePort(taken);
  taken.add(pgPort);
  const s3Port = await freePort(taken);
  pgPassword = `genpw_${randomBytes(12).toString("hex")}`;
  const accessKeyId = `GK${randomBytes(9).toString("hex").toUpperCase()}`;
  const secretAccessKey = randomBytes(32).toString("hex");
  const connectionString = `postgres://artiflow_gen:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/${databaseName}`;
  try {
    dockerOk(
      [
        "run",
        "-d",
        "--rm",
        "--pull=never",
        "--name",
        pgContainer,
        "-e",
        `POSTGRES_DB=${databaseName}`,
        "-e",
        "POSTGRES_USER=artiflow_gen",
        "-e",
        `POSTGRES_PASSWORD=${pgPassword}`,
        "-p",
        `127.0.0.1:${pgPort}:5432`,
        "postgres:16-alpine",
      ],
      "start postgres",
    );
    await waitFor(
      "postgres",
      async () => {
        const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 1000 });
        try {
          await pool.query("select 1");
          return true;
        } finally {
          await pool.end().catch(() => undefined);
        }
      },
      60_000,
      () => dockerOk(["logs", "--tail", "40", pgContainer], "postgres logs"),
    );
    dockerOk(
      [
        "run",
        "-d",
        "--rm",
        "--pull=never",
        "--name",
        garageContainer,
        "-e",
        "GARAGE_CONFIG_FILE=/etc/garage.toml",
        "-e",
        `GARAGE_DEFAULT_ACCESS_KEY=${accessKeyId}`,
        "-e",
        `GARAGE_DEFAULT_SECRET_KEY=${secretAccessKey}`,
        "-e",
        `GARAGE_DEFAULT_BUCKET=${bucketName}`,
        "-p",
        `127.0.0.1:${s3Port}:9000`,
        "-v",
        `${GARAGE_CONFIG}:/etc/garage.toml:ro`,
        "dxflrs/garage:v2.4.1",
        "/garage",
        "server",
        "--single-node",
        "--default-bucket",
      ],
      "start garage",
    );
    await waitFor(
      "garage health",
      () => docker(["exec", garageContainer, "/garage", "health", "--quiet"], 10_000).status === 0,
      60_000,
      () => dockerOk(["logs", "--tail", "40", garageContainer], "garage logs"),
    );
    const storageConfig: S3StorageConfig = {
      driver: "s3",
      endpoint: `http://127.0.0.1:${s3Port}`,
      region: "us-east-1",
      bucket: bucketName,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    };
    storageBackend = createStorageBackend(storageConfig);
    await waitFor(
      "garage bucket",
      async () => {
        await requireStorage().driver.health();
        return true;
      },
      30_000,
      () => "HeadBucket did not answer for the ephemeral bucket",
    );
    database = createDatabase(connectionString);
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
    const owner = await seedTrustedAccount(database, {
      name: "Protocol Owner",
      email: `genproto-owner-${suffix}@example.test`,
    });
    const other = await seedTrustedAccount(database, {
      name: "Protocol Other",
      email: `genproto-other-${suffix}@example.test`,
    });
    ownerId = owner.userId;
    otherId = other.userId;
    backend = createMcpBackend(database, storageBackend.store);
  } catch (error) {
    cleanupContainers([pgContainer, garageContainer]);
    throw error;
  }
});

after(async () => {
  if (!used) return;
  try {
    try {
      storageBackend?.close();
    } catch (error) {
      console.error(
        `[generation-protocol-integration] storage close failed: ${error instanceof Error ? error.name : "unknown"}`,
      );
    } finally {
      storageBackend = null;
    }
    if (database !== null) {
      await database.close().catch(() => undefined);
      database = null;
    }
    if (databaseName.length > 0 && pgPort > 0) {
      const maintenance = new Pool({
        connectionString: `postgres://artiflow_gen:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/postgres`,
        max: 1,
        connectionTimeoutMillis: 2000,
      });
      try {
        await maintenance.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
        const leftover = await maintenance.query<{ count: number }>(
          "select count(*)::int as count from pg_database where datname like 'artiflow_genproto_%'",
        );
        assert.equal(leftover.rows[0]?.count, 0, "no ephemeral generation protocol database remains");
      } finally {
        await maintenance.end().catch(() => undefined);
      }
    }
  } finally {
    cleanupContainers([pgContainer, garageContainer]);
    for (const name of [pgContainer, garageContainer]) {
      if (name.length === 0) continue;
      const remaining = docker(["ps", "-a", "--format", "{{.Names}}", "--filter", `name=^/${name}$`]);
      assert.equal(remaining.stdout.trim(), "", `container ${name} was removed`);
    }
  }
});

const rowsOf = async <T extends Record<string, unknown>>(query: string, values: unknown[] = []): Promise<T[]> => {
  const result = await requireDatabase().pool.query<T>(query, values);
  return result.rows;
};

const requireOk = <T>(
  result: { ok: true; value: T } | { ok: false; kind: string; reason: string } | { mode: "historical" },
  label: string,
): T => {
  if ("mode" in result) assert.fail(`${label}: expected a concrete result, got historical mode`);
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : `${result.kind}/${result.reason}`}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const requireFailure = <T>(
  result: { ok: true; value: T } | { ok: false; kind: string; reason: string; [key: string]: unknown },
  label: string,
): { ok: false; kind: string; reason: string; [key: string]: unknown } => {
  assert.equal(result.ok, false, `${label}: expected refusal`);
  if (result.ok) assert.fail("unreachable");
  return result;
};

const startMarkdown = async (key: string, outline: { label: string }[]) =>
  requireOk(
    await requireBackend().generationStart!({
      ownerId,
      title: "Protocolo real",
      kind: "markdown",
      outline,
      idempotencyKey: key,
    }),
    "generationStart",
  );

const revisionState = async (artifactId: string) => {
  const rows = await rowsOf<{ currentRevisionId: string | null; publishedSeq: number }>(
    `select "currentRevisionId", "publishedSeq" from "artifacts" where id = $1`,
    [artifactId],
  );
  const revisions = await rowsOf<{ count: number }>(
    `select count(*)::int as count from "artifactRevisions" where "artifactId" = $1`,
    [artifactId],
  );
  assert.ok(rows[0]);
  return {
    currentRevisionId: rows[0].currentRevisionId,
    publishedSeq: rows[0].publishedSeq,
    revisionCount: revisions[0]?.count ?? 0,
  };
};

const realGenerationPorts = (): GenerationPorts => {
  const db = requireDatabase();
  const storage = requireStorage();
  return {
    store: drizzleGenerationStore(db),
    documents: drizzleDocumentStore(db),
    artifactStore: storage.store,
    artifacts: drizzleGenerationArtifacts(db, storage.store),
    now: () => new Date(),
    newId: () => randomUUID(),
  };
};

const htmlFrame = (id: string, x = 0, y = 0, w = 100, h = 80) => ({
  id,
  name: `Frame ${id}`,
  x,
  y,
  w,
  h,
  html: `<!doctype html><html><body><h1>${id}</h1></body></html>`,
  mode: "fixed" as const,
  page: "page-1",
});

const nodeFrame = (id: string, x = 0, y = 0, w = 100, h = 80) => ({
  id,
  name: `Frame ${id}`,
  x,
  y,
  w,
  h,
  nodes: [{ id: `${id}-n1`, type: "rect" as const, x: 0, y: 0, w: 20, h: 20, fill: "#eeeeee" }],
});

test(
  "backend start is idempotent and concurrent creation persists one artifact and one session",
  { timeout: 120_000 },
  async () => {
    const started = await startMarkdown("proto-start", [{ label: "Intro" }, { label: "Cierre" }]);
    assert.equal(started.draftSeq, 0);
    assert.equal(started.progressSeq, 0);
    assert.equal(started.shareableSeq, 0);
    assert.equal(started.reservations.length, 2);
    const replay = await startMarkdown("proto-start", [{ label: "Intro" }, { label: "Cierre" }]);
    assert.deepEqual(replay, started);
    const mismatch = requireFailure(
      await requireBackend().generationStart!({
        ownerId,
        title: "Otro",
        kind: "markdown",
        outline: [{ label: "Intro" }, { label: "Cierre" }],
        idempotencyKey: "proto-start",
      }),
      "start mismatch",
    );
    assert.equal(mismatch.kind, "request_payload_mismatch");
    const concurrentInput = {
      ownerId,
      title: "Carrera protocolo",
      kind: "markdown" as const,
      outline: [{ label: "Intro" }],
      idempotencyKey: "proto-race",
    };
    const before = await rowsOf<{ count: number }>(
      `select count(*)::int as count from "generationSessions" where "ownerId" = $1`,
      [ownerId],
    );
    const [left, right] = await Promise.all([
      requireBackend().generationStart!(concurrentInput),
      requireBackend().generationStart!(concurrentInput),
    ]);
    assert.equal(
      [left, right].some((result) => result.ok),
      true,
    );
    const winner = left.ok ? left : right;
    assert.equal(winner.ok, true);
    if (!winner.ok) return;
    const retry = requireOk(await requireBackend().generationStart!(concurrentInput), "race retry");
    assert.equal(retry.sessionId, winner.value.sessionId);
    const after = await rowsOf<{ sessions: number; artifacts: number }>(
      `select
        (select count(*)::int from "generationSessions" where "ownerId" = $1) as sessions,
        (select count(*)::int from "artifacts" where "ownerId" = $1) as artifacts`,
      [ownerId],
    );
    assert.equal(after[0]?.sessions, (before[0]?.count ?? 0) + 1);
    const foreign = requireFailure(
      await requireBackend().generationGet!({ ownerId: otherId, artifactId: started.artifactId }),
      "foreign get",
    );
    assert.equal(foreign.kind, "not_found");
  },
);

test(
  "backend real delivery batches 1+2+1, keeps shared privacy and rejects atomically on prior withdrawal",
  { timeout: 120_000 },
  async () => {
    const started = await startMarkdown("proto-deliver", [
      { label: "A" },
      { label: "B" },
      { label: "C" },
      { label: "D" },
    ]);
    const [a, b, c, d] = started.reservations;
    assert.ok(a && b && c && d);
    const revisionBefore = await revisionState(started.artifactId);
    const store = requireStorage();
    const documents = drizzleDocumentStore(requireDatabase());
    const draftAtStart = await openDraft({
      store: documents,
      artifactStore: store.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draftAtStart.ok, true, draftAtStart.ok ? "" : draftAtStart.reason);
    if (!draftAtStart.ok) return;
    assert.equal(draftAtStart.value.seq, 0);

    const first = requireOk(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 0,
        idempotencyKey: "proto-batch-a",
        ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A." }],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId },
      }),
      "apply A",
    );
    assert.equal(first.replayed, false);
    assert.equal(first.published, false);
    assert.equal(first.stored, true);
    assert.equal(first.generation?.progressSeq, 1);
    assert.equal(first.generation?.shareableSeq, 1);

    const human = await documents.readDraft(started.artifactId, MAIN_TAB_ID);
    assert.ok(human);
    const humanSeq = human.seq;
    const humanApply = await applyOperations({
      store: documents,
      artifactStore: store.store,
      artifactId: started.artifactId,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: humanSeq,
      idempotencyKey: "proto-human-private",
      ops: [{ op: "append_blocks", text: "Nota humana privada." }],
      now: new Date(),
    });
    assert.equal(humanApply.ok, true, humanApply.ok ? "" : humanApply.reason);

    const second = requireOk(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: humanSeq,
        idempotencyKey: "proto-batch-bc",
        ops: [
          { op: "replace_block", blockId: b.id, markdown: "B uno.\n\nB dos." },
          { op: "replace_block", blockId: c.id, markdown: "C entregada." },
        ],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId, nextIntent: { label: "Sigo con D", reservationId: d.id } },
      }),
      "apply B+C",
    );
    assert.equal(second.generation?.progressSeq, 2);
    assert.equal(second.generation?.shareableSeq, 2);
    assert.deepEqual(second.generation?.currentIntent, { label: "Sigo con D", reservationId: d.id });
    assert.deepEqual(second.generation?.completedReservationIds, [b.id, c.id]);
    const sessionRow = await rowsOf<{
      plan: { id: string; state: string }[];
      progressSeq: number;
      shareableSeq: number;
      shareable: { text: string; blocks: { blockId: string }[] };
      currentIntent: unknown;
    }>(
      `select plan, "progressSeq", "shareableSeq", shareable, "currentIntent" from "generationSessions" where id = $1`,
      [started.sessionId],
    );
    assert.equal(sessionRow[0]?.progressSeq, 2);
    assert.equal(sessionRow[0]?.shareableSeq, 2);
    assert.equal(sessionRow[0]?.shareable.text.includes("Nota humana privada."), false);
    assert.equal(sessionRow[0]?.shareable.text.includes("Contenido A."), true);
    assert.equal(sessionRow[0]?.shareable.text.includes("B uno."), true);
    assert.equal(sessionRow[0]?.shareable.text.includes("C entregada."), true);
    assert.deepEqual(sessionRow[0]?.currentIntent, { label: "Sigo con D", reservationId: d.id });
    const draftAfter = await openDraft({
      store: documents,
      artifactStore: store.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draftAfter.ok, true);
    if (!draftAfter.ok) return;
    if ("doc" in draftAfter.value) assert.fail("expected a text draft");
    assert.equal(draftAfter.value.text.includes("Nota humana privada."), true);
    assert.equal(draftAfter.value.text.includes("B uno."), true);
    const ensured = await ensureBlocks({ store: documents, artifactId: started.artifactId, tabId: MAIN_TAB_ID });
    assert.equal(ensured.ok, true);
    if (!ensured.ok) return;
    const liveLedger = ensured.value.filter((row) => row.deletedAt === null);
    const liveIds = new Set(liveLedger.map((row) => row.blockId));
    const shareableBlockIds = sessionRow[0]?.shareable.blocks.map((row) => row.blockId) ?? [];
    for (const id of shareableBlockIds) assert.equal(liveIds.has(id), true, `shareable block ${id} matches ledger`);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    const replay = requireOk(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: humanSeq,
        idempotencyKey: "proto-batch-bc",
        ops: [
          { op: "replace_block", blockId: b.id, markdown: "B uno.\n\nB dos." },
          { op: "replace_block", blockId: c.id, markdown: "C entregada." },
        ],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId, nextIntent: { label: "Sigo con D", reservationId: d.id } },
      }),
      "replay B+C",
    );
    assert.equal(replay.replayed, true);
    assert.equal(replay.generation?.progressSeq, 2);
    const mismatch = requireFailure(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: humanSeq,
        idempotencyKey: "proto-batch-bc",
        ops: [{ op: "replace_block", blockId: b.id, markdown: "Distinta." }],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId },
      }),
      "payload mismatch",
    );
    assert.equal(mismatch.reason, "request_payload_mismatch");

    const withdrawn = requireOk(
      await requireBackend().generationUpdate!({
        ownerId,
        sessionId: started.sessionId,
        idempotencyKey: "proto-withdraw-d",
        mutation: { kind: "withdraw", reservationIds: [d.id] },
      }),
      "withdraw D",
    );
    assert.equal(withdrawn.reservationsWithdrawn.includes(d.id), true);
    const planBefore = await rowsOf<{ plan: unknown; progressSeq: number; shareableSeq: number }>(
      `select plan, "progressSeq", "shareableSeq" from "generationSessions" where id = $1`,
      [started.sessionId],
    );
    const draftBeforeReject = await openDraft({
      store: documents,
      artifactStore: store.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draftBeforeReject.ok, true, draftBeforeReject.ok ? "" : draftBeforeReject.reason);
    if (!draftBeforeReject.ok) return;
    const rejected = requireFailure(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: humanSeq + 2,
        idempotencyKey: "proto-batch-withdrawn",
        ops: [{ op: "replace_block", blockId: d.id, markdown: "D tarde." }],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId },
      }),
      "withdrawn target batch",
    );
    assert.equal(rejected.kind, "operation_rejected");
    assert.deepEqual(rejected.unavailable, [{ reservationId: d.id, reason: "withdrawn" }]);
    assert.equal(Array.isArray(rejected.remaining), true);
    const planAfter = await rowsOf<{ plan: unknown; progressSeq: number; shareableSeq: number }>(
      `select plan, "progressSeq", "shareableSeq" from "generationSessions" where id = $1`,
      [started.sessionId],
    );
    assert.deepEqual(planAfter[0], planBefore[0]);
    const draftAfterReject = await openDraft({
      store: documents,
      artifactStore: store.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draftAfterReject.ok, true);
    if (!draftAfterReject.ok) return;
    assert.equal(draftAfterReject.value.text, draftBeforeReject.value.text);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);
    const replayRejection = requireFailure(
      await requireBackend().documentApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: humanSeq + 2,
        idempotencyKey: "proto-batch-withdrawn",
        ops: [{ op: "replace_block", blockId: d.id, markdown: "D tarde." }],
        tabId: MAIN_TAB_ID,
        generation: { sessionId: started.sessionId },
      }),
      "replayed rejection",
    );
    assert.equal(replayRejection.reason, rejected.reason);
  },
);

test(
  "backend real canvas delivery keeps frame ids, placement and shareable scene without publishing",
  { timeout: 120_000 },
  async () => {
    const started = requireOk(
      await requireBackend().generationStart!({
        ownerId,
        title: "Canvas real",
        kind: "canvas",
        outline: [
          { label: "Portada", placement: { pageId: "page-1", x: 10, y: 20, w: 300, h: 200 } },
          { label: "Detalle" },
        ],
        idempotencyKey: "proto-canvas",
      }),
      "canvas start",
    );
    const [portada, detalle] = started.reservations;
    assert.ok(portada && detalle);
    const revisionBefore = await revisionState(started.artifactId);
    const truncated = requireFailure(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 0,
        idempotencyKey: "proto-canvas-truncated",
        ops: [
          {
            op: "add_frame",
            frame: {
              ...htmlFrame(portada.id, 10, 20, 300, 200),
              html: "<!doctype html><html><head><style>body{",
            },
          } as SceneOperation,
        ],
        generation: { sessionId: started.sessionId },
      }),
      "canvas truncated html",
    );
    assert.equal(truncated.kind, "operation_rejected");
    assert.equal(truncated.reason, "invalid_artboard_html");
    const afterTruncated = await rowsOf<{
      shareable: { scene: { frames: { id: string }[] }; frames: { frameId: string }[] };
      plan: { id: string; state: string }[];
    }>(`select shareable, plan from "generationSessions" where id = $1`, [started.sessionId]);
    assert.deepEqual(
      afterTruncated[0]?.plan.map((entry) => [entry.id, entry.state]),
      [
        [portada.id, "pending"],
        [detalle.id, "pending"],
      ],
    );
    assert.deepEqual(afterTruncated[0]?.shareable.scene.frames, []);
    assert.deepEqual(afterTruncated[0]?.shareable.frames, []);
    const mismatch = requireFailure(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 0,
        idempotencyKey: "proto-canvas-mismatch",
        ops: [{ op: "add_frame", frame: htmlFrame(portada.id, 12, 20, 300, 200) } as SceneOperation],
        generation: { sessionId: started.sessionId },
      }),
      "canvas placement mismatch",
    );
    assert.equal(mismatch.reason, "reservation_placement_mismatch");
    assert.deepEqual(mismatch.remaining, [portada.id, detalle.id]);
    const first = requireOk(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 0,
        idempotencyKey: "proto-canvas-portada",
        ops: [{ op: "add_frame", frame: htmlFrame(portada.id, 10, 20, 300, 200) } as SceneOperation],
        generation: { sessionId: started.sessionId, nextIntent: { label: "Detalle", reservationId: detalle.id } },
      }),
      "canvas apply portada",
    );
    assert.equal(first.published, false);
    assert.equal(first.stored, true);
    assert.equal(first.generation?.progressSeq, 1);
    assert.equal(first.generation?.shareableSeq, 1);
    const second = requireOk(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 1,
        idempotencyKey: "proto-canvas-detalle",
        ops: [{ op: "add_frame", frame: nodeFrame(detalle.id, 400, 20, 120, 90) } as SceneOperation],
        generation: { sessionId: started.sessionId, close: true },
      }),
      "canvas apply detalle",
    );
    assert.equal(second.generation?.status, "completed");
    assert.equal(second.generation?.progressSeq, 2);
    assert.equal(second.generation?.shareableSeq, 2);
    const rows = await rowsOf<{
      shareable: { scene: { frames: { id: string }[] }; frames: { frameId: string }[] };
      plan: { id: string; state: string }[];
    }>(`select shareable, plan from "generationSessions" where id = $1`, [started.sessionId]);
    assert.deepEqual(
      rows[0]?.shareable.scene.frames.map((frame) => frame.id),
      [portada.id, detalle.id],
    );
    assert.deepEqual(
      rows[0]?.plan.map((entry) => entry.state),
      ["completed", "completed"],
    );
    const documents = drizzleDocumentStore(requireDatabase());
    const draft = await documents.readDraft(started.artifactId, MAIN_TAB_ID);
    assert.ok(draft);
    const scene = (draft.state as { scene: { frames: { id: string }[] } }).scene;
    assert.deepEqual(
      scene.frames.map((frame) => frame.id),
      [portada.id, detalle.id],
    );
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);
    const historicalTruncated = requireFailure(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 2,
        idempotencyKey: "proto-canvas-historical-truncated",
        ops: [
          {
            op: "update_frame",
            id: portada.id,
            props: { html: "<!doctype html><html><head><script>const a = 1;" },
          } as SceneOperation,
        ],
      }),
      "historical truncated update_frame",
    );
    assert.equal(historicalTruncated.kind, "operation_rejected");
    assert.equal(historicalTruncated.reason, "invalid_artboard_html");
    const historicalCanvasEdit = requireOk(
      await requireBackend().sceneApply({
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 2,
        idempotencyKey: "proto-canvas-historical-add",
        ops: [
          { op: "add_frame", frame: nodeFrame("proto-canvas-historical-frame", 50, 50, 120, 90) } as SceneOperation,
        ],
      }),
      "historical canvas edit after close",
    );
    assert.equal(historicalCanvasEdit.seq, 3);
    const draftAfterHistorical = await documents.readDraft(started.artifactId, MAIN_TAB_ID);
    assert.ok(draftAfterHistorical);
    const sceneAfterHistorical = (draftAfterHistorical.state as { scene: { frames: { id: string }[] } }).scene;
    assert.equal(
      sceneAfterHistorical.frames.some((frame) => frame.id === "proto-canvas-historical-frame"),
      true,
    );
  },
);

test(
  "v1 generation and document apply routes mount on v1 target with principal scopes and stable URLs",
  { timeout: 120_000 },
  async () => {
    const app = new Hono();
    app.route(
      "/",
      createGenerationV1App({
        database: requireDatabase(),
        store: requireStorage().store,
        publicOrigin: PUBLIC_ORIGIN,
      }),
    );
    app.route("/", createSceneV1App({ database: requireDatabase(), store: requireStorage().store }));
    const call = (
      method: string,
      path: string,
      options: { body?: unknown; principal?: { userId: string; scopes: string[] } } = {},
    ) =>
      app.fetch(
        new Request(`http://127.0.0.1:5173${path}`, {
          method,
          headers: {
            [PRINCIPAL_HEADER]: encodePrincipal(
              options.principal ?? { userId: ownerId, scopes: ["artifacts:write", "artifacts:read"] },
            ),
            ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        }),
      );
    const start = await call("POST", "/api/artifacts/generation", {
      body: {
        title: "V1 real",
        kind: "markdown",
        outline: [{ label: "A" }, { label: "B" }],
        idempotencyKey: "proto-v1-start",
      },
    });
    assert.equal(start.status, 201);
    const started = (await start.json()) as {
      sessionId: string;
      artifactId: string;
      draftSeq: number;
      url?: string;
      reservations: { id: string }[];
    };
    assert.equal(started.url, `${PUBLIC_ORIGIN}/artifact/${started.artifactId}`);
    assert.equal(started.draftSeq, 0);
    const replay = await call("POST", "/api/artifacts/generation", {
      body: {
        title: "V1 real",
        kind: "markdown",
        outline: [{ label: "A" }, { label: "B" }],
        idempotencyKey: "proto-v1-start",
      },
    });
    assert.equal(replay.status, 201);
    assert.equal(((await replay.json()) as { sessionId: string }).sessionId, started.sessionId);
    const mismatch = await call("POST", "/api/artifacts/generation", {
      body: {
        title: "Otro",
        kind: "markdown",
        outline: [{ label: "A" }, { label: "B" }],
        idempotencyKey: "proto-v1-start",
      },
    });
    assert.equal(mismatch.status, 409);
    assert.equal(((await mismatch.json()) as { error: string }).error, "request_payload_mismatch");

    const get = await call("GET", `/api/artifacts/${started.artifactId}/generation?tab=main`);
    assert.equal(get.status, 200);
    const got = (await get.json()) as { url?: string; sessionId: string; draftSeq: number };
    assert.equal(got.url, `${PUBLIC_ORIGIN}/artifact/${started.artifactId}`);
    assert.equal(got.sessionId, started.sessionId);
    const foreignGet = await call("GET", `/api/artifacts/${started.artifactId}/generation`, {
      principal: { userId: otherId, scopes: ["artifacts:read"] },
    });
    assert.equal(foreignGet.status, 404);
    const noScope = await call("POST", `/api/artifacts/${started.artifactId}/generation/update`, {
      body: { idempotencyKey: "proto-v1-noscope", mutation: { kind: "activity", activity: "idle" } },
      principal: { userId: ownerId, scopes: [] },
    });
    assert.equal(noScope.status, 401);

    const activity = await call("POST", `/api/artifacts/${started.artifactId}/generation/update`, {
      body: {
        sessionId: started.sessionId,
        idempotencyKey: "proto-v1-activity",
        mutation: { kind: "activity", activity: "idle" },
      },
    });
    assert.equal(activity.status, 200);
    const activityValue = (await activity.json()) as { activity: string; progressSeq: number; draftSeq: number };
    assert.equal(activityValue.activity, "idle");
    assert.equal(activityValue.progressSeq, 1);
    const sessionMismatch = await call("POST", `/api/artifacts/${started.artifactId}/generation/update`, {
      body: {
        sessionId: randomUUID(),
        idempotencyKey: "proto-v1-session-mismatch",
        mutation: { kind: "activity", activity: "working" },
      },
    });
    assert.equal(sessionMismatch.status, 400);
    assert.equal(((await sessionMismatch.json()) as { message: string }).message, "generation_session_id_mismatch");

    const [a, b] = started.reservations;
    assert.ok(a && b);
    const apply = await call("POST", `/api/artifacts/${started.artifactId}/document/apply`, {
      body: {
        baseSeq: 0,
        tabId: "main",
        idempotencyKey: "proto-v1-apply",
        ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido V1." }],
        generation: { sessionId: started.sessionId },
      },
    });
    assert.equal(apply.status, 200);
    const appliedValue = (await apply.json()) as {
      seq: number;
      stored: boolean;
      generation: { progressSeq: number; shareableSeq: number; completedReservationIds: string[] };
    };
    assert.equal(appliedValue.stored, true);
    assert.equal(appliedValue.generation.progressSeq, 2);
    assert.equal(appliedValue.generation.shareableSeq, 1);
    assert.deepEqual(appliedValue.generation.completedReservationIds, [a.id]);
    const rejected = await call("POST", `/api/artifacts/${started.artifactId}/document/apply`, {
      body: {
        baseSeq: 1,
        tabId: "main",
        idempotencyKey: "proto-v1-apply-withdrawn",
        ops: [{ op: "replace_block", blockId: "b_ffffffff", markdown: "Fantasma." }],
        generation: { sessionId: started.sessionId },
      },
    });
    assert.equal(rejected.status, 400);
    const rejectedBody = (await rejected.json()) as {
      error: string;
      unavailable: { reservationId: string; reason: string }[];
      remaining: string[];
    };
    assert.equal(rejectedBody.error, "invalid_operation");
    assert.deepEqual(rejectedBody.unavailable, [{ reservationId: "b_ffffffff", reason: "not_in_plan" }]);
    assert.deepEqual(rejectedBody.remaining, [b.id]);

    const canvasStart = await call("POST", "/api/artifacts/generation", {
      body: {
        title: "V1 canvas",
        kind: "canvas",
        outline: [
          { label: "Portada", placement: { pageId: "page-1", x: 10, y: 20, w: 300, h: 200 } },
          { label: "Detalle" },
        ],
        idempotencyKey: "proto-v1-canvas",
      },
    });
    assert.equal(canvasStart.status, 201);
    const canvasStarted = (await canvasStart.json()) as {
      sessionId: string;
      artifactId: string;
      reservations: { id: string }[];
    };
    const [portada, detalle] = canvasStarted.reservations;
    assert.ok(portada && detalle);
    const missingGeneration = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/scene/apply`, {
      body: {
        baseSeq: 0,
        idempotencyKey: "proto-v1-scene-no-generation",
        ops: [{ op: "add_frame", frame: htmlFrame(portada.id, 10, 20, 300, 200) }],
      },
    });
    assert.equal(missingGeneration.status, 400);
    assert.equal(((await missingGeneration.json()) as { message: string }).message, "generation_session_required");
    const mismatchedGeneration = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/scene/apply`, {
      body: {
        baseSeq: 0,
        idempotencyKey: "proto-v1-scene-wrong-session",
        ops: [{ op: "add_frame", frame: htmlFrame(portada.id, 10, 20, 300, 200) }],
        generation: { sessionId: randomUUID() },
      },
    });
    assert.equal(mismatchedGeneration.status, 400);
    assert.equal(
      ((await mismatchedGeneration.json()) as { message: string }).message,
      "generation_session_id_mismatch",
    );
    const canvasApply = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/scene/apply`, {
      body: {
        baseSeq: 0,
        idempotencyKey: "proto-v1-scene-apply",
        ops: [{ op: "add_frame", frame: htmlFrame(portada.id, 10, 20, 300, 200) }],
        generation: { sessionId: canvasStarted.sessionId, nextIntent: { label: "Sigo", reservationId: detalle.id } },
      },
    });
    assert.equal(canvasApply.status, 200);
    const canvasApplied = (await canvasApply.json()) as {
      stored: boolean;
      published: boolean;
      generation: {
        progressSeq: number;
        shareableSeq: number;
        completedReservationIds: string[];
        currentIntent: unknown;
      };
    };
    assert.equal(canvasApplied.stored, true);
    assert.equal(canvasApplied.published, false);
    assert.equal(canvasApplied.generation.progressSeq, 1);
    assert.equal(canvasApplied.generation.shareableSeq, 1);
    assert.deepEqual(canvasApplied.generation.completedReservationIds, [portada.id]);
    assert.deepEqual(canvasApplied.generation.currentIntent, { label: "Sigo", reservationId: detalle.id });
    const closed = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/generation/update`, {
      body: {
        sessionId: canvasStarted.sessionId,
        idempotencyKey: "proto-v1-canvas-close",
        mutation: { kind: "complete" },
      },
    });
    assert.equal(closed.status, 200);
    const afterClose = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/scene/apply`, {
      body: {
        baseSeq: 1,
        idempotencyKey: "proto-v1-scene-after-close",
        ops: [{ op: "add_frame", frame: htmlFrame(detalle.id, 0, 0, 100, 100) }],
        generation: { sessionId: canvasStarted.sessionId },
      },
    });
    assert.equal(afterClose.status, 409);
    assert.equal(((await afterClose.json()) as { message: string }).message, "generation_not_active");
    const historicalCanvas = await call("POST", `/api/artifacts/${canvasStarted.artifactId}/scene/apply`, {
      body: {
        baseSeq: 1,
        idempotencyKey: "proto-v1-scene-historical",
        ops: [{ op: "add_frame", frame: nodeFrame("proto-v1-historical-frame", 50, 50, 120, 90) }],
      },
    });
    assert.equal(historicalCanvas.status, 200);
    assert.equal(((await historicalCanvas.json()) as { seq: number }).seq, 2);
    const markdownClose = await call("POST", `/api/artifacts/${started.artifactId}/generation/update`, {
      body: {
        sessionId: started.sessionId,
        idempotencyKey: "proto-v1-doc-close",
        mutation: { kind: "complete" },
      },
    });
    assert.equal(markdownClose.status, 200);
    const historicalDoc = await call("POST", `/api/artifacts/${started.artifactId}/document/apply`, {
      body: {
        baseSeq: 1,
        tabId: "main",
        idempotencyKey: "proto-v1-doc-historical",
        ops: [{ op: "append_blocks", text: "Edición histórica V1." }],
      },
    });
    assert.equal(historicalDoc.status, 200);
    const historicalDocBody = (await historicalDoc.json()) as { seq: number };
    assert.equal(historicalDocBody.seq, 2);
  },
);

test(
  "real postgres concurrent markdown deliveries and in-flight read keep shareable and plan coherent",
  { timeout: 120_000 },
  async () => {
    const base = realGenerationPorts();
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    let paused = false;
    const ports: GenerationPorts = {
      ...base,
      store: {
        ...base.store,
        claimBatch: async (input) => {
          if (!paused && input.key === "pg-concurrent-md-b") {
            paused = true;
            enteredResolve();
            await gate;
          }
          return base.store.claimBatch(input);
        },
      },
    };
    const started = requireOk(
      await startGeneration(ports, {
        ownerId,
        idempotencyKey: "pg-concurrent-md-start",
        kind: "markdown",
        title: "PG concurrente",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "pg concurrent start",
    );
    const [a, b] = started.reservations;
    assert.ok(a && b);
    const privateNote = await applyOperations({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-concurrent-private",
      ops: [{ op: "append_blocks", text: "Nota privada concurrente." }],
    });
    assert.equal(privateNote.ok, true, privateNote.ok ? "" : privateNote.reason);
    const revisionBefore = await revisionState(started.artifactId);
    const pendingB = deliverGenerationDocument(ports, {
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      ownerId,
      authorKind: "agent",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-concurrent-md-b",
      ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B\n\nBloque extra B" }],
      generation: { sessionId: started.sessionId },
    });
    await entered;
    const resultA = requireOk(
      await deliverGenerationDocument(ports, {
        artifactId: started.artifactId,
        tabId: MAIN_TAB_ID,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 1,
        idempotencyKey: "pg-concurrent-md-a",
        ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A" }],
        generation: { sessionId: started.sessionId },
      }),
      "pg concurrent A",
    );
    assert.equal(resultA.generation.progressSeq, 1);
    releaseResolve();
    const resultB = requireOk(await pendingB, "pg concurrent B");
    assert.equal(resultB.generation.progressSeq, 2);
    const session = await base.store.readSession({ lookup: { sessionId: started.sessionId }, ownerId });
    assert.ok(session);
    if (!("text" in session.shareable)) assert.fail("expected markdown shareable");
    assert.equal(session.shareable.text.includes("Contenido A"), true);
    assert.equal(session.shareable.text.includes("Contenido B"), true);
    assert.equal(session.shareable.text.includes("Bloque extra B"), true);
    assert.equal(session.shareable.text.includes("Nota privada concurrente."), false);
    assert.equal(
      session.reservations.every((reservation) => reservation.state === "completed"),
      true,
    );
    assert.equal(session.progressSeq, 2);
    assert.equal(session.shareableSeq, 2);
    const rows = await rowsOf<{ shareable: { blocks: { blockId: string }[] } }>(
      `select shareable from "generationSessions" where id = $1`,
      [started.sessionId],
    );
    assert.equal(
      rows[0]?.shareable.blocks.every((block) => typeof block.blockId === "string"),
      true,
    );
    const ensured = await ensureBlocks({ store: ports.documents, artifactId: started.artifactId, tabId: MAIN_TAB_ID });
    assert.equal(ensured.ok, true);
    if (!ensured.ok) return;
    const liveIds = new Set(ensured.value.filter((row) => row.deletedAt === null).map((row) => row.blockId));
    for (const block of session.shareable.blocks) assert.equal(liveIds.has(block.blockId), true);
    const draft = await openDraft({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draft.ok, true);
    if (!draft.ok) return;
    if ("doc" in draft.value) assert.fail("expected a text draft");
    assert.equal(draft.value.text.includes("Nota privada concurrente."), true);
    assert.equal(draft.value.text.includes("Contenido A"), true);
    assert.equal(draft.value.text.includes("Contenido B"), true);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    let recordedResolve!: () => void;
    const recorded = new Promise<void>((resolve) => {
      recordedResolve = resolve;
    });
    let releaseRecord!: () => void;
    const recordGate = new Promise<void>((resolve) => {
      releaseRecord = resolve;
    });
    let recordPaused = false;
    const inflightBase = realGenerationPorts();
    const inflightPorts: GenerationPorts = {
      ...inflightBase,
      store: {
        ...inflightBase.store,
        recordBatch: async (input) => {
          const result = await inflightBase.store.recordBatch(input);
          if (!recordPaused && input.key === "pg-inflight-batch" && input.status === "content_applied") {
            recordPaused = true;
            recordedResolve();
            await recordGate;
          }
          return result;
        },
      },
    };
    const inflightStart = requireOk(
      await startGeneration(inflightPorts, {
        ownerId,
        idempotencyKey: "pg-inflight-start",
        kind: "markdown",
        title: "PG inflight",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "pg inflight start",
    );
    const [ia] = inflightStart.reservations;
    assert.ok(ia);
    const pendingDelivery = deliverGenerationDocument(inflightPorts, {
      artifactId: inflightStart.artifactId,
      tabId: MAIN_TAB_ID,
      ownerId,
      authorKind: "agent",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-inflight-batch",
      ops: [{ op: "replace_block", blockId: ia.id, markdown: "Contenido A" }],
      generation: { sessionId: inflightStart.sessionId },
    });
    await recorded;
    const duringRead = requireOk(
      await readGeneration(inflightPorts, {
        ownerId,
        target: { sessionId: inflightStart.sessionId },
      }),
      "pg read during delivery",
    );
    assert.equal(duringRead.reservations.find((reservation) => reservation.id === ia.id)?.state, "pending");
    assert.equal(duringRead.progressSeq, 0);
    assert.equal(duringRead.shareableSeq, 0);
    releaseRecord();
    const delivered = requireOk(await pendingDelivery, "pg inflight delivery");
    assert.equal(delivered.generation.progressSeq, 1);
    assert.equal(delivered.generation.shareableSeq, 1);
    const finalSession = await inflightBase.store.readSession({
      lookup: { sessionId: inflightStart.sessionId },
      ownerId,
    });
    assert.ok(finalSession);
    assert.equal(finalSession.reservations.find((reservation) => reservation.id === ia.id)?.state, "completed");
    if (!("text" in finalSession.shareable)) assert.fail("expected markdown shareable");
    assert.equal(finalSession.shareable.text.includes("Contenido A"), true);
    const inflightLedger = await ensureBlocks({
      store: inflightPorts.documents,
      artifactId: inflightStart.artifactId,
      tabId: MAIN_TAB_ID,
    });
    assert.equal(inflightLedger.ok, true);
    if (!inflightLedger.ok) return;
    const rowA = inflightLedger.value.find((row) => row.blockId === ia.id && row.deletedAt === null);
    assert.ok(rowA);
    const humanDelete = await applyOperations({
      store: inflightPorts.documents,
      artifactStore: inflightPorts.artifactStore,
      artifactId: inflightStart.artifactId,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 1,
      idempotencyKey: "pg-inflight-human-delete",
      ops: [{ op: "delete_block", blockId: ia.id, ifHash: rowA.hash }],
    });
    assert.equal(humanDelete.ok, true, humanDelete.ok ? "" : humanDelete.reason);
    const afterHumanDelete = requireOk(
      await readGeneration(inflightPorts, {
        ownerId,
        target: { sessionId: inflightStart.sessionId },
      }),
      "pg read after human delete",
    );
    assert.equal(afterHumanDelete.reservations.find((reservation) => reservation.id === ia.id)?.state, "completed");
    const afterSession = await inflightBase.store.readSession({
      lookup: { sessionId: inflightStart.sessionId },
      ownerId,
    });
    assert.ok(afterSession && "text" in afterSession.shareable);
    assert.equal(afterSession.shareable.text.includes("Contenido A"), true);
  },
);

test(
  "real postgres concurrent canvas deliveries and delivery-withdraw race keep shareable coherent",
  { timeout: 120_000 },
  async () => {
    const base = realGenerationPorts();
    let recordedResolve!: () => void;
    const recorded = new Promise<void>((resolve) => {
      recordedResolve = resolve;
    });
    let releaseRecord!: () => void;
    const recordGate = new Promise<void>((resolve) => {
      releaseRecord = resolve;
    });
    let paused = false;
    const ports: GenerationPorts = {
      ...base,
      store: {
        ...base.store,
        recordBatch: async (input) => {
          const result = await base.store.recordBatch(input);
          if (!paused && input.key === "pg-concurrent-canvas-a" && input.status === "content_applied") {
            paused = true;
            recordedResolve();
            await recordGate;
          }
          return result;
        },
      },
    };
    const started = requireOk(
      await startGeneration(ports, {
        ownerId,
        idempotencyKey: "pg-concurrent-canvas-start",
        kind: "canvas",
        title: "PG canvas concurrente",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "pg canvas start",
    );
    const [a, b] = started.reservations;
    assert.ok(a && b);
    const revisionBefore = await revisionState(started.artifactId);
    const pendingA = deliverGenerationScene(ports, {
      artifactId: started.artifactId,
      ownerId,
      authorKind: "agent",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-concurrent-canvas-a",
      ops: [{ op: "add_frame", frame: htmlFrame(a.id) } as SceneOperation],
      generation: { sessionId: started.sessionId },
    });
    await recorded;
    const resultB = requireOk(
      await deliverGenerationScene(ports, {
        artifactId: started.artifactId,
        ownerId,
        authorKind: "agent",
        authorId: ownerId,
        baseSeq: 1,
        idempotencyKey: "pg-concurrent-canvas-b",
        ops: [{ op: "add_frame", frame: nodeFrame(b.id) } as SceneOperation],
        generation: { sessionId: started.sessionId },
      }),
      "pg canvas B",
    );
    assert.equal(resultB.generation.progressSeq, 1);
    releaseRecord();
    const resultA = requireOk(await pendingA, "pg canvas A");
    assert.equal(resultA.generation.progressSeq, 2);
    const session = await base.store.readSession({ lookup: { sessionId: started.sessionId }, ownerId });
    assert.ok(session);
    if (!("scene" in session.shareable)) assert.fail("expected canvas shareable");
    const shareableFrameIds = session.shareable.scene.frames.map((frame) => frame.id);
    assert.equal(shareableFrameIds.includes(a.id), true);
    assert.equal(shareableFrameIds.includes(b.id), true);
    assert.deepEqual(session.shareable.frames.map((frame) => frame.frameId).sort(), [a.id, b.id].sort());
    assert.equal(
      session.reservations.every((reservation) => reservation.state === "completed"),
      true,
    );
    assert.equal(session.progressSeq, 2);
    assert.equal(session.shareableSeq, 2);
    const draft = await ports.documents.readDraft(started.artifactId, MAIN_TAB_ID);
    assert.ok(draft);
    const draftScene = (draft.state as { scene: { frames: { id: string }[] } }).scene;
    assert.deepEqual(draftScene.frames.map((frame) => frame.id).sort(), [a.id, b.id].sort());
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    const withdrawBase = realGenerationPorts();
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseWithdrawGate!: () => void;
    const withdrawGate = new Promise<void>((resolve) => {
      releaseWithdrawGate = resolve;
    });
    let claimPaused = false;
    const withdrawPorts: GenerationPorts = {
      ...withdrawBase,
      store: {
        ...withdrawBase.store,
        claimBatch: async (input) => {
          if (!claimPaused && input.key === "pg-race-withdraw-b") {
            claimPaused = true;
            enteredResolve();
            await withdrawGate;
          }
          return withdrawBase.store.claimBatch(input);
        },
      },
    };
    const raceStart = requireOk(
      await startGeneration(withdrawPorts, {
        ownerId,
        idempotencyKey: "pg-race-withdraw-start",
        kind: "markdown",
        title: "PG retiro concurrente",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "pg race start",
    );
    const [ra, rb] = raceStart.reservations;
    assert.ok(ra && rb);
    const pendingB = deliverGenerationDocument(withdrawPorts, {
      artifactId: raceStart.artifactId,
      tabId: MAIN_TAB_ID,
      ownerId,
      authorKind: "agent",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-race-withdraw-b",
      ops: [{ op: "replace_block", blockId: rb.id, markdown: "Contenido B" }],
      generation: { sessionId: raceStart.sessionId },
    });
    await entered;
    const withdrawal = requireOk(
      await updateGeneration(withdrawPorts, {
        ownerId,
        target: { sessionId: raceStart.sessionId },
        idempotencyKey: "pg-race-withdraw-a",
        mutation: { kind: "withdraw", reservationIds: [ra.id] },
      }),
      "pg concurrent withdraw",
    );
    assert.equal(withdrawal.snapshot.reservations.find((reservation) => reservation.id === ra.id)?.state, "withdrawn");
    releaseWithdrawGate();
    const deliveredB = requireOk(await pendingB, "pg delivery after withdraw");
    assert.equal(deliveredB.generation.progressSeq, 2);
    assert.equal(deliveredB.generation.shareableSeq, 2);
    const raceSession = await withdrawBase.store.readSession({
      lookup: { sessionId: raceStart.sessionId },
      ownerId,
    });
    assert.ok(raceSession);
    if (!("text" in raceSession.shareable)) assert.fail("expected markdown shareable");
    assert.equal(raceSession.shareable.text.includes("Contenido B"), true);
    assert.equal(raceSession.shareable.text.includes("> [!pending] A"), false);
    assert.equal(raceSession.shareable.text.includes("> [!pending] B"), false);
    assert.deepEqual(
      raceSession.reservations.map((reservation) => [reservation.id, reservation.state]),
      [
        [ra.id, "withdrawn"],
        [rb.id, "completed"],
      ],
    );
    const raceDraft = await openDraft({
      store: withdrawPorts.documents,
      artifactStore: withdrawPorts.artifactStore,
      artifactId: raceStart.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(raceDraft.ok, true);
    if (!raceDraft.ok) return;
    if ("doc" in raceDraft.value) assert.fail("expected a text draft");
    assert.equal(raceDraft.value.text.includes("> [!pending] A"), false);
    assert.equal(raceDraft.value.text.includes("Contenido B"), true);
  },
);

test(
  "real postgres markdown append updates the confirmed shareable, stays private-safe and allows later delivery",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "pg-append-shareable-start",
        kind: "markdown",
        title: "Append shareable",
        outline: [{ label: "A" }],
      }),
      "append shareable start",
    );
    const a = started.reservations[0];
    assert.ok(a);
    const revisionBefore = await revisionState(started.artifactId);
    const human = await applyOperations({
      store: platforms.documents,
      artifactStore: platforms.artifactStore,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "pg-append-shareable-private",
      ops: [{ op: "append_blocks", text: "PRIVADO APPEND REAL" }],
    });
    assert.equal(human.ok, true, human.ok ? "" : human.reason);
    const deliveredA = requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents: platforms.documents, artifactStore: platforms.artifactStore },
        {
          artifactId: started.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 1,
          idempotencyKey: "pg-append-shareable-a",
          ops: [{ op: "replace_block", blockId: a.id, markdown: "Contenido A" }],
          generation: { sessionId: started.sessionId },
        },
      ),
      "deliver A",
    );
    assert.equal(deliveredA.generation.progressSeq, 1);
    assert.equal(deliveredA.generation.shareableSeq, 1);
    const appended = requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: started.sessionId },
        idempotencyKey: "pg-append-shareable-b",
        mutation: { kind: "append", reservations: [{ label: "B" }] },
      }),
      "append B",
    );
    assert.equal(appended.snapshot.progressSeq, 2);
    assert.equal(appended.snapshot.shareableSeq, 2);
    const b = appended.reservationsAdded[0];
    assert.ok(b);
    assert.equal(b.state, "pending");
    const live = requireOk(
      await readGenerationLiveSnapshot(platforms, {
        artifactOwnerId: ownerId,
        artifactId: started.artifactId,
        tabId: MAIN_TAB_ID,
      }),
      "live after append",
    );
    const liveDoc = markdownLive(live);
    assert.equal(liveDoc.shareable.text.includes("Contenido A"), true);
    assert.equal(liveDoc.shareable.text.includes("> [!pending] B"), true);
    assert.equal(liveDoc.shareable.text.includes("PRIVADO APPEND REAL"), false);
    assert.equal(live.progressSeq, 2);
    assert.equal(live.shareableSeq, 2);
    assert.equal(
      liveDoc.shareable.blocks.some((row) => row.blockId === b.id && row.kind === "pending"),
      true,
    );
    const sessionRow = await rowsOf<{ shareable: { text: string } }>(
      `select shareable from "generationSessions" where id = $1`,
      [started.sessionId],
    );
    assert.equal(sessionRow[0]?.shareable.text, liveDoc.shareable.text);
    const deliveredB = requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents: platforms.documents, artifactStore: platforms.artifactStore },
        {
          artifactId: started.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 3,
          idempotencyKey: "pg-append-shareable-deliver-b",
          ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B" }],
          generation: { sessionId: started.sessionId },
        },
      ),
      "deliver appended B",
    );
    assert.equal(deliveredB.generation.progressSeq, 3);
    assert.equal(deliveredB.generation.shareableSeq, 3);
    assert.deepEqual(deliveredB.generation.completedReservationIds, [b.id]);
    const finalLive = requireOk(
      await readGenerationLiveSnapshot(platforms, {
        artifactOwnerId: ownerId,
        artifactId: started.artifactId,
        tabId: MAIN_TAB_ID,
      }),
      "live after delivery",
    );
    const finalDoc = markdownLive(finalLive);
    assert.equal(finalDoc.shareable.text.includes("Contenido A"), true);
    assert.equal(finalDoc.shareable.text.includes("Contenido B"), true);
    assert.equal(finalDoc.shareable.text.includes("[!pending]"), false);
    assert.equal(finalDoc.shareable.text.includes("PRIVADO APPEND REAL"), false);
    const ensured = await ensureBlocks({
      store: platforms.documents,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
    });
    assert.equal(ensured.ok, true);
    if (!ensured.ok) return;
    const liveLedger = ensured.value.filter((row) => row.deletedAt === null);
    for (const block of finalDoc.shareable.blocks) {
      const ledgerRow = liveLedger.find((row) => row.blockId === block.blockId);
      assert.ok(ledgerRow, `shareable block ${block.blockId} matches live ledger`);
      assert.equal(ledgerRow.hash, block.hash);
    }
    const draft = await openDraft({
      store: platforms.documents,
      artifactStore: platforms.artifactStore,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draft.ok, true);
    if (!draft.ok) return;
    if ("doc" in draft.value) assert.fail("expected a text draft");
    assert.equal(draft.value.text.includes("PRIVADO APPEND REAL"), true);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    const removedStart = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "pg-append-withdraw-start",
        kind: "markdown",
        title: "Append withdraw",
        outline: [{ label: "A" }],
      }),
      "append withdraw start",
    );
    const appendedRemoved = requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: removedStart.sessionId },
        idempotencyKey: "pg-append-withdraw-b",
        mutation: { kind: "append", reservations: [{ label: "B" }] },
      }),
      "append B to withdraw",
    );
    assert.equal(appendedRemoved.snapshot.progressSeq, 1);
    assert.equal(appendedRemoved.snapshot.shareableSeq, 1);
    const bRemoved = appendedRemoved.reservationsAdded[0];
    assert.ok(bRemoved);
    const withdrawn = requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: removedStart.sessionId },
        idempotencyKey: "pg-append-withdraw-remove",
        mutation: { kind: "withdraw", reservationIds: [bRemoved.id] },
      }),
      "withdraw appended B",
    );
    assert.equal(withdrawn.snapshot.progressSeq, 2);
    assert.equal(withdrawn.snapshot.shareableSeq, 2);
    assert.equal(withdrawn.snapshot.reservations.find((row) => row.id === bRemoved.id)?.state, "withdrawn");
    const afterWithdraw = requireOk(
      await readGenerationLiveSnapshot(platforms, {
        artifactOwnerId: ownerId,
        artifactId: removedStart.artifactId,
        tabId: MAIN_TAB_ID,
      }),
      "live after withdraw",
    );
    const afterWithdrawDoc = markdownLive(afterWithdraw);
    assert.equal(afterWithdrawDoc.shareable.text.includes("> [!pending] B"), false);
    assert.equal(
      afterWithdrawDoc.shareable.blocks.some((row) => row.blockId === bRemoved.id),
      false,
    );
    const removedDraft = await openDraft({
      store: platforms.documents,
      artifactStore: platforms.artifactStore,
      artifactId: removedStart.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(removedDraft.ok, true);
    if (!removedDraft.ok) return;
    if ("doc" in removedDraft.value) assert.fail("expected a text draft");
    assert.equal(removedDraft.value.text.includes("> [!pending] B"), false);
  },
);
