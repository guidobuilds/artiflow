import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import {
  createPostgresGenerationService,
  drizzleGenerationArtifacts,
} from "../apps/api/src/adapters/postgres/generation-service.ts";
import { drizzleGenerationStore } from "../apps/api/src/adapters/postgres/generation-store.ts";
import { createStorageBackend, type StorageBackend } from "../apps/api/src/adapters/storage/select.ts";
import type { S3StorageConfig } from "../apps/api/src/config.ts";
import {
  MAIN_TAB_ID,
  completeReservations,
  ensureBlocks,
  openDraft,
} from "../apps/api/src/domain/documents/service.ts";
import {
  readGeneration,
  type GenerationPorts,
  type GenerationUpdateValue,
  type UpdateGenerationInput,
} from "../apps/api/src/domain/generation/service.ts";
import type {
  GenerationFailure,
  GenerationResult,
  GenerationSnapshot,
} from "../apps/api/src/domain/generation/model.ts";
import { seedTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const GARAGE_CONFIG = fileURLToPath(new URL("../docker/garage.toml", import.meta.url));
const RESERVED_PORTS = new Set([5432, 3900, 3901, 3902, 3903, 9000, 9001, 54329]);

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
  for (const name of names) {
    if (name.length > 0) docker(["rm", "-f", name], 30_000);
  }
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

const valueOf = <T>(result: GenerationResult<T>, label: string): T => {
  assert.equal(result.ok, true, `${label}: ${result.ok ? "" : `${result.kind}/${result.reason}`}`);
  if (!result.ok) assert.fail("unreachable");
  return result.value;
};

const refusalOf = <T>(result: GenerationResult<T>, label: string): GenerationFailure => {
  assert.equal(result.ok, false, `${label}: expected refusal`);
  if (result.ok) assert.fail("unreachable");
  return result;
};

let database: Database | null = null;
let maintenance: Pool | null = null;
let storageBackend: StorageBackend | null = null;
let ports: GenerationPorts | null = null;
let service: ReturnType<typeof createPostgresGenerationService> | null = null;
let ownerId = "";
let otherId = "";
let databaseName = "";
let pgContainer = "";
let garageContainer = "";
let connectionString = "";
let pgPassword = "";
let pgPort = 0;
let s3Port = 0;
let bucketName = "";
let used = false;

const requireService = () => {
  assert.ok(service !== null, "postgres generation service is ready");
  return service;
};
const requirePorts = () => {
  assert.ok(ports !== null, "postgres generation ports are ready");
  return ports;
};
const requireDatabase = () => {
  assert.ok(database !== null, "database is ready");
  return database;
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
  pgContainer = `artiflow-gen-sessions-pg-${suffix}`;
  garageContainer = `artiflow-gen-sessions-garage-${suffix}`;
  databaseName = `artiflow_gen_${suffix}`;
  bucketName = `artiflow-gen-${suffix}`;
  const taken = new Set<number>();
  pgPort = await freePort(taken);
  taken.add(pgPort);
  s3Port = await freePort(taken);
  const password = `genpw_${randomBytes(12).toString("hex")}`;
  pgPassword = password;
  const accessKeyId = `GK${randomBytes(9).toString("hex").toUpperCase()}`;
  const secretAccessKey = randomBytes(32).toString("hex");
  connectionString = `postgres://artiflow_gen:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/${databaseName}`;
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
        `POSTGRES_PASSWORD=${password}`,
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
        `${GARAGE_CONFIG}:${"/etc/garage.toml"}:ro`,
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
        assert.ok(storageBackend !== null);
        await storageBackend.driver.health();
        return true;
      },
      30_000,
      () => "HeadBucket did not answer for the ephemeral bucket",
    );
    database = createDatabase(connectionString);
    await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
    const owner = await seedTrustedAccount(database, {
      name: "Generation Owner",
      email: `gen-owner-${suffix}@example.test`,
    });
    const other = await seedTrustedAccount(database, {
      name: "Generation Other",
      email: `gen-other-${suffix}@example.test`,
    });
    ownerId = owner.userId;
    otherId = other.userId;
    const documents = drizzleDocumentStore(database);
    ports = {
      store: drizzleGenerationStore(database),
      documents,
      artifactStore: storageBackend.store,
      artifacts: drizzleGenerationArtifacts(database, storageBackend.store),
    };
    service = createPostgresGenerationService({ database, artifactStore: storageBackend.store, documents });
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
        `[generation-integration] storage close failed: ${error instanceof Error ? error.name : "unknown"}`,
      );
    } finally {
      storageBackend = null;
    }
    if (database !== null) {
      await database.close().catch(() => undefined);
      database = null;
    }
    if (databaseName.length > 0 && pgPort > 0) {
      maintenance = new Pool({
        connectionString: `postgres://artiflow_gen:${encodeURIComponent(pgPassword)}@127.0.0.1:${pgPort}/postgres`,
        max: 1,
        connectionTimeoutMillis: 2000,
      });
      try {
        await maintenance.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName));
        const leftover = await maintenance.query<{ count: number }>(
          "select count(*)::int as count from pg_database where datname like 'artiflow_gen_%'",
        );
        assert.equal(leftover.rows[0]?.count, 0, "no ephemeral generation database remains");
      } finally {
        await maintenance.end().catch(() => undefined);
        maintenance = null;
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

const startMarkdown = async (input: {
  ownerId?: string;
  idempotencyKey: string;
  title?: string;
  outline?: { label: string }[];
}): Promise<GenerationSnapshot> =>
  valueOf(
    await requireService().startGeneration({
      ownerId: input.ownerId ?? ownerId,
      idempotencyKey: input.idempotencyKey,
      kind: "markdown",
      title: input.title ?? "Informe real",
      ...(input.outline === undefined ? {} : { outline: input.outline }),
    }),
    "start markdown",
  );

const runUpdate = (
  target: { sessionId: string } | { artifactId: string; tabId?: string },
  mutation: UpdateGenerationInput["mutation"],
  extra: { ownerId?: string; idempotencyKey?: string } = {},
) =>
  requireService().updateGeneration({
    ownerId: extra.ownerId ?? ownerId,
    target,
    mutation,
    ...(extra.idempotencyKey === undefined ? {} : { idempotencyKey: extra.idempotencyKey }),
  });

const runUpdateOk = async (
  target: { sessionId: string } | { artifactId: string; tabId?: string },
  mutation: UpdateGenerationInput["mutation"],
  extra: { ownerId?: string; idempotencyKey?: string } = {},
): Promise<GenerationUpdateValue> => valueOf(await runUpdate(target, mutation, extra), "update generation");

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

test(
  "migration 0031 applies with the existing migrations and creation persists real rows",
  { timeout: 120_000 },
  async () => {
    assert.equal(used, true, "before hook ran");
    const tables = await rowsOf<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name in ('generationSessions', 'generationRequestKeys') order by table_name`,
    );
    assert.deepEqual(
      tables.map((row) => row.table_name),
      ["generationRequestKeys", "generationSessions"],
    );
    const constraints = await rowsOf<{ count: number }>(
      `select count(*)::int as count from pg_constraint where conname like 'generationSessions_%' or conname like 'generationRequestKeys_%'`,
    );
    assert.equal((constraints[0]?.count ?? 0) >= 12, true, "real check constraints exist on both tables");

    const snapshot = await startMarkdown({
      idempotencyKey: "int-create",
      title: "Informe real",
      outline: [{ label: "Intro" }, { label: "Cierre" }],
    });
    const rows = await rowsOf<{
      plan: { id: string; label: string; state: string }[];
      progressSeq: number;
      shareableSeq: number;
      status: string;
      activity: string;
      currentIntent: unknown;
      closedAt: Date | null;
      shareable: { text: string; blocks: { blockId: string; origin: string }[] };
    }>(`select * from "generationSessions" where id = $1`, [snapshot.sessionId]);
    const row = rows[0];
    assert.ok(row);
    assert.equal(row.progressSeq, 0);
    assert.equal(row.shareableSeq, 0);
    assert.equal(row.status, "active");
    assert.equal(row.activity, "working");
    assert.equal(row.currentIntent, null);
    assert.equal(row.closedAt, null);
    assert.equal(row.plan.length, 2);
    assert.deepEqual(
      row.plan.map((entry) => entry.label),
      ["Intro", "Cierre"],
    );
    assert.equal(row.shareable.text.includes("# Informe real"), true);
    assert.equal(row.shareable.text.includes("> [!pending] Intro"), true);
    assert.equal(row.shareable.blocks.length, 3);
    assert.equal(
      row.shareable.blocks.every((block) => block.origin === "shared"),
      true,
    );
    const firstRevision = await revisionState(snapshot.artifactId);
    assert.equal(firstRevision.publishedSeq, 0);
    assert.equal(firstRevision.revisionCount, 1);
    assert.notEqual(firstRevision.currentRevisionId, null);

    const store = requirePorts();
    const opened = await openDraft({
      store: store.documents,
      artifactStore: store.artifactStore,
      artifactId: snapshot.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(opened.ok, true, opened.ok ? "" : opened.reason);
    if (!opened.ok) return;
    assert.equal(opened.value.seq, 0);
    assert.equal(opened.value.text, "# Informe real\n\n> [!pending] Intro\n\n> [!pending] Cierre\n");
    const ensured = await ensureBlocks({ store: store.documents, artifactId: snapshot.artifactId, tabId: MAIN_TAB_ID });
    assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
    if (!ensured.ok) return;
    const pending = ensured.value.filter((entry) => entry.deletedAt === null && entry.kind === "pending");
    assert.deepEqual(
      pending.map((entry) => entry.blockId),
      snapshot.reservations.map((reservation) => reservation.id),
    );

    const replay = await startMarkdown({
      idempotencyKey: "int-create",
      title: "Informe real",
      outline: [{ label: "Intro" }, { label: "Cierre" }],
    });
    assert.deepEqual(replay, snapshot);
    const countsAfterReplay = await rowsOf<{ sessions: number; artifacts: number; revisions: number }>(
      `select
        (select count(*)::int from "generationSessions" where "ownerId" = $1) as sessions,
        (select count(*)::int from "artifacts" where "ownerId" = $1) as artifacts,
        (select count(*)::int from "artifactRevisions" r join "artifacts" a on a.id = r."artifactId" where a."ownerId" = $1) as revisions`,
      [ownerId],
    );
    assert.deepEqual(countsAfterReplay[0], { sessions: 1, artifacts: 1, revisions: 1 });

    const mismatch = refusalOf(
      await requireService().startGeneration({
        ownerId,
        idempotencyKey: "int-create",
        kind: "markdown",
        title: "Otro",
        outline: [{ label: "Intro" }, { label: "Cierre" }],
      }),
      "payload mismatch",
    );
    assert.equal(mismatch.kind, "request_payload_mismatch");
    const countsAfterMismatch = await rowsOf<{ sessions: number; artifacts: number }>(
      `select
        (select count(*)::int from "generationSessions" where "ownerId" = $1) as sessions,
        (select count(*)::int from "artifacts" where "ownerId" = $1) as artifacts`,
      [ownerId],
    );
    assert.deepEqual(countsAfterMismatch[0], { sessions: 1, artifacts: 1 });

    const otherSnapshot = await startMarkdown({
      ownerId: otherId,
      idempotencyKey: "int-create",
      title: "Informe real",
      outline: [{ label: "Intro" }, { label: "Cierre" }],
    });
    assert.notEqual(otherSnapshot.artifactId, snapshot.artifactId);
    assert.equal(
      refusalOf(
        await requireService().readGeneration({ ownerId: otherId, target: { artifactId: snapshot.artifactId } }),
        "foreign read",
      ).kind,
      "not_found",
    );
  },
);

test("concurrent creation with the same key persists a single artifact and session", { timeout: 120_000 }, async () => {
  const beforeCounts = await rowsOf<{ artifacts: number; sessions: number; revisions: number }>(
    `select
        (select count(*)::int from "artifacts" where "ownerId" = $1) as artifacts,
        (select count(*)::int from "generationSessions" where "ownerId" = $1) as sessions,
        (select count(*)::int from "artifactRevisions" r join "artifacts" a on a.id = r."artifactId" where a."ownerId" = $1) as revisions`,
    [ownerId],
  );
  const input = {
    ownerId,
    idempotencyKey: "int-create-race",
    kind: "markdown",
    title: "Carrera real",
    outline: [{ label: "Intro" }],
  };
  const [left, right] = await Promise.all([
    requireService().startGeneration(input),
    requireService().startGeneration(input),
  ]);
  const winners = [left, right].filter((result) => result.ok);
  const losers = [left, right].filter((result) => !result.ok);
  assert.equal(winners.length >= 1, true);
  for (const loser of losers) {
    if (loser.ok) assert.fail("unreachable");
    assert.equal(loser.kind, "conflict");
    assert.equal(loser.reason, "creation_in_progress");
    assert.equal(loser.retryable, true);
  }
  const afterCounts = await rowsOf<{ artifacts: number; sessions: number; revisions: number }>(
    `select
        (select count(*)::int from "artifacts" where "ownerId" = $1) as artifacts,
        (select count(*)::int from "generationSessions" where "ownerId" = $1) as sessions,
        (select count(*)::int from "artifactRevisions" r join "artifacts" a on a.id = r."artifactId" where a."ownerId" = $1) as revisions`,
    [ownerId],
  );
  const before = beforeCounts[0];
  const after = afterCounts[0];
  assert.ok(before && after);
  assert.equal(after.artifacts, before.artifacts + 1);
  assert.equal(after.sessions, before.sessions + 1);
  assert.equal(after.revisions, before.revisions + 1);
  const winner = winners[0];
  assert.ok(winner);
  if (!winner.ok) return;
  const retried = valueOf(await requireService().startGeneration(input), "retry creation");
  assert.equal(retried.artifactId, winner.value.artifactId);
  assert.equal(retried.sessionId, winner.value.sessionId);
  const keys = await rowsOf<{ completedAt: Date | null; sessionId: string | null; artifactId: string | null }>(
    `select "completedAt", "sessionId", "artifactId" from "generationRequestKeys" where "ownerId" = $1 and operation = 'start' and key = 'int-create-race'`,
    [ownerId],
  );
  assert.equal(keys.length, 1);
  assert.notEqual(keys[0]?.completedAt ?? null, null);
  assert.equal(keys[0]?.sessionId, winner.value.sessionId);
  assert.equal(keys[0]?.artifactId, winner.value.artifactId);
});

test(
  "real persistence keeps plan, shareable and monotonic sequences across update, withdraw, reopen and reconciliation",
  { timeout: 120_000 },
  async () => {
    const snapshot = await startMarkdown({
      idempotencyKey: "int-session",
      title: "Sesión real",
      outline: [{ label: "Intro" }, { label: "Riesgos" }, { label: "Cierre" }],
    });
    const target = { sessionId: snapshot.sessionId };
    const intro = snapshot.reservations[0];
    const riesgos = snapshot.reservations[1];
    const cierre = snapshot.reservations[2];
    assert.ok(intro && riesgos && cierre);
    const revisionBefore = await revisionState(snapshot.artifactId);

    const idle = await runUpdateOk(target, { kind: "activity", activity: "idle" }, { idempotencyKey: "int-act" });
    assert.equal(idle.snapshot.progressSeq, 1);
    const activityRow = await rowsOf<{ activity: string; progressSeq: number }>(
      `select activity, "progressSeq" from "generationSessions" where id = $1`,
      [snapshot.sessionId],
    );
    assert.deepEqual(activityRow[0], { activity: "idle", progressSeq: 1 });

    await runUpdateOk(target, {
      kind: "intent",
      intent: { label: "Revisando riesgos", reservationId: riesgos.id },
    });
    const intentRow = await rowsOf<{ currentIntent: { label: string; reservationId: string }; progressSeq: number }>(
      `select "currentIntent", "progressSeq" from "generationSessions" where id = $1`,
      [snapshot.sessionId],
    );
    assert.deepEqual(intentRow[0]?.currentIntent, { label: "Revisando riesgos", reservationId: riesgos.id });
    assert.equal(intentRow[0]?.progressSeq, 2);

    const appended = await runUpdateOk(
      target,
      { kind: "append", reservations: [{ label: "Extra" }] },
      { idempotencyKey: "int-append" },
    );
    assert.equal(appended.snapshot.progressSeq, 3);
    assert.equal(appended.snapshot.shareableSeq, 1);
    const added = appended.reservationsAdded[0];
    assert.ok(added);
    const planAfterAppend = await rowsOf<{ plan: { id: string; state: string }[]; shareableSeq: number }>(
      `select plan, "shareableSeq" from "generationSessions" where id = $1`,
      [snapshot.sessionId],
    );
    assert.equal(planAfterAppend[0]?.plan.length, 4);
    assert.equal(planAfterAppend[0]?.plan[3]?.id, added.id);
    assert.equal(planAfterAppend[0]?.shareableSeq, 1);
    const durablePorts = requirePorts();
    const openedAfterAppend = await openDraft({
      store: durablePorts.documents,
      artifactStore: durablePorts.artifactStore,
      artifactId: snapshot.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(openedAfterAppend.ok, true, openedAfterAppend.ok ? "" : openedAfterAppend.reason);
    if (!openedAfterAppend.ok) return;
    if ("doc" in openedAfterAppend.value) assert.fail("expected a text draft");
    assert.equal(openedAfterAppend.value.text.includes("> [!pending] Extra"), true);
    const ensuredAppend = await ensureBlocks({
      store: durablePorts.documents,
      artifactId: snapshot.artifactId,
      tabId: MAIN_TAB_ID,
    });
    assert.equal(ensuredAppend.ok, true, ensuredAppend.ok ? "" : ensuredAppend.reason);
    if (!ensuredAppend.ok) return;
    assert.equal(
      ensuredAppend.value.some((row) => row.blockId === added.id && row.deletedAt === null && row.kind === "pending"),
      true,
    );
    const replayAppend = await runUpdateOk(
      target,
      { kind: "append", reservations: [{ label: "Extra" }] },
      { idempotencyKey: "int-append" },
    );
    assert.equal(replayAppend.replayed, true);
    assert.equal(replayAppend.snapshot.progressSeq, 3);

    const withdrawn = await runUpdateOk(
      target,
      { kind: "withdraw", reservationIds: [riesgos.id] },
      { idempotencyKey: "int-withdraw" },
    );
    assert.equal(withdrawn.snapshot.progressSeq, 4);
    assert.equal(withdrawn.snapshot.shareableSeq, 2);
    assert.equal(withdrawn.snapshot.currentIntent, null);
    assert.deepEqual(
      withdrawn.snapshot.reservations.map((reservation) => [reservation.id, reservation.state]),
      [
        [intro.id, "pending"],
        [riesgos.id, "withdrawn"],
        [cierre.id, "pending"],
        [added.id, "pending"],
      ],
    );
    const persisted = await rowsOf<{
      progressSeq: number;
      shareableSeq: number;
      currentIntent: unknown;
      plan: { id: string; state: string }[];
      shareable: { text: string; blocks: { blockId: string }[] };
    }>(
      `select "progressSeq", "shareableSeq", "currentIntent", plan, shareable from "generationSessions" where id = $1`,
      [snapshot.sessionId],
    );
    assert.equal(persisted[0]?.progressSeq, 4);
    assert.equal(persisted[0]?.shareableSeq, 2);
    assert.equal(persisted[0]?.currentIntent, null);
    assert.equal(persisted[0]?.plan[1]?.state, "withdrawn");
    assert.equal(persisted[0]?.shareable.text.includes("Riesgos"), false);
    assert.equal(persisted[0]?.shareable.text.includes("Intro"), true);
    assert.equal(persisted[0]?.shareable.text.includes("Extra"), true);
    assert.equal(persisted[0]?.shareable.text.includes("> [!pending] Extra"), true);
    assert.equal(
      persisted[0]?.shareable.blocks.some((row) => row.blockId === riesgos.id),
      false,
    );
    const reopened = await openDraft({
      store: durablePorts.documents,
      artifactStore: durablePorts.artifactStore,
      artifactId: snapshot.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(reopened.ok, true, reopened.ok ? "" : reopened.reason);
    if (!reopened.ok) return;
    if ("doc" in reopened.value) assert.fail("expected a text draft");
    assert.equal(reopened.value.text.includes("> [!pending] Riesgos"), false);
    assert.equal(reopened.value.text.includes("> [!pending] Intro"), true);
    assert.equal(reopened.value.text.includes("> [!pending] Extra"), true);
    assert.equal(reopened.value.seq > 0, true);
    const revisionAfterWithdraw = await revisionState(snapshot.artifactId);
    assert.deepEqual(revisionAfterWithdraw, revisionBefore);

    const human = await completeReservations({
      store: durablePorts.documents,
      artifactStore: durablePorts.artifactStore,
      artifactId: snapshot.artifactId,
      authorKind: "person",
      authorId: ownerId,
      idempotencyKey: "int-human-withdraw",
      plan: [intro.id, riesgos.id, cierre.id, added.id],
      requests: [{ op: "withdraw", reservationId: cierre.id }],
      now: new Date(),
    });
    assert.equal(human.ok, true, human.ok ? "" : human.reason);
    const reconciled = valueOf(
      await readGeneration(durablePorts, { ownerId, target: { artifactId: snapshot.artifactId } }),
      "reconciled read",
    );
    assert.equal(reconciled.progressSeq, 5);
    assert.equal(reconciled.shareableSeq, 3);
    assert.equal(reconciled.reservations.find((reservation) => reservation.id === cierre.id)?.state, "withdrawn");
    const persistedAfterReconcile = await rowsOf<{ shareable: { text: string } }>(
      `select shareable from "generationSessions" where id = $1`,
      [snapshot.sessionId],
    );
    assert.equal(persistedAfterReconcile[0]?.shareable.text.includes("Cierre"), false);
    const secondRead = valueOf(
      await readGeneration(durablePorts, { ownerId, target: { sessionId: snapshot.sessionId } }),
      "second read",
    );
    assert.deepEqual(secondRead, reconciled);
    assert.deepEqual(await revisionState(snapshot.artifactId), revisionBefore);
  },
);

test(
  "canvas sessions persist a valid scene, placement plan and keep the shareable sequence stable",
  { timeout: 120_000 },
  async () => {
    const snapshot = valueOf(
      await requireService().startGeneration({
        ownerId,
        idempotencyKey: "int-canvas",
        kind: "canvas",
        title: "Landing real",
        outline: [
          { label: "Portada", placement: { pageId: "page-1", x: 5, y: 6, w: 200, h: 120 } },
          { label: "Detalle" },
        ],
      }),
      "start canvas",
    );
    assert.equal(snapshot.reservations.length, 2);
    for (const reservation of snapshot.reservations) assert.match(reservation.id, /^frm_[0-9a-f]{8}$/);
    const rows = await rowsOf<{
      kind: string;
      plan: { id: string; placement?: { pageId?: string; x: number; y: number; w: number; h: number } }[];
      shareable: {
        scene: { formatVersion: number; pages: { id: string; name: string }[]; frames: unknown[] };
        frames: unknown[];
      };
    }>(`select kind, plan, shareable from "generationSessions" where id = $1`, [snapshot.sessionId]);
    assert.equal(rows[0]?.kind, "canvas");
    assert.equal(rows[0]?.plan.length, 2);
    assert.deepEqual(rows[0]?.plan[0]?.placement, { pageId: "page-1", x: 5, y: 6, w: 200, h: 120 });
    assert.equal("placement" in (rows[0]?.plan[1] ?? {}), false);
    assert.equal(rows[0]?.shareable.scene.formatVersion, 2);
    assert.deepEqual(rows[0]?.shareable.scene.pages, [{ id: "page-1", name: "Page 1" }]);
    assert.deepEqual(rows[0]?.shareable.scene.frames, []);
    assert.deepEqual(rows[0]?.shareable.frames, []);
    const durablePorts = requirePorts();
    const draft = await durablePorts.documents.readDraft(snapshot.artifactId, MAIN_TAB_ID);
    assert.ok(draft);
    assert.equal(draft.seq, 0);
    assert.deepEqual((draft.state as { scene: unknown }).scene, rows[0]?.shareable.scene);
    const revisionBefore = await revisionState(snapshot.artifactId);

    const appended = await runUpdateOk(
      { sessionId: snapshot.sessionId },
      { kind: "append", reservations: [{ label: "Nueva", placement: { x: 1, y: 2, w: 30, h: 40 } }] },
      { idempotencyKey: "int-canvas-append" },
    );
    assert.equal(appended.snapshot.progressSeq, 1);
    assert.equal(appended.snapshot.shareableSeq, 0);
    const added = appended.reservationsAdded[0];
    assert.ok(added);
    assert.match(added.id, /^frm_[0-9a-f]{8}$/);
    const withdrawn = await runUpdateOk(
      { sessionId: snapshot.sessionId },
      {
        kind: "withdraw",
        reservationIds: [added.id],
      },
    );
    assert.equal(withdrawn.snapshot.progressSeq, 2);
    assert.equal(withdrawn.snapshot.shareableSeq, 0);
    assert.equal(withdrawn.snapshot.reservations.find((entry) => entry.id === added.id)?.state, "withdrawn");
    assert.deepEqual(await revisionState(snapshot.artifactId), revisionBefore);
  },
);

test(
  "concurrent session updates serialize in postgres without losing changes or regressing sequences",
  { timeout: 120_000 },
  async () => {
    const snapshot = await startMarkdown({
      idempotencyKey: "int-concurrent",
      title: "Concurrencia real",
      outline: [{ label: "Intro" }],
    });
    const revisionBefore = await revisionState(snapshot.artifactId);
    const target = { sessionId: snapshot.sessionId };
    const intro = snapshot.reservations[0];
    assert.ok(intro);
    const [left, right] = await Promise.all([
      runUpdate(target, { kind: "activity", activity: "idle" }, { idempotencyKey: "int-concurrent-a" }),
      runUpdate(
        target,
        { kind: "intent", intent: { label: "En paralelo", reservationId: intro.id } },
        { idempotencyKey: "int-concurrent-b" },
      ),
    ]);
    assert.equal(left.ok, true, left.ok ? "" : `${left.kind}/${left.reason}`);
    assert.equal(right.ok, true, right.ok ? "" : `${right.kind}/${right.reason}`);
    const rows = await rowsOf<{
      activity: string;
      currentIntent: { label: string; reservationId: string } | null;
      progressSeq: number;
      shareableSeq: number;
    }>(`select activity, "currentIntent", "progressSeq", "shareableSeq" from "generationSessions" where id = $1`, [
      snapshot.sessionId,
    ]);
    assert.equal(rows[0]?.progressSeq, 2);
    assert.equal(rows[0]?.activity, "idle");
    assert.deepEqual(rows[0]?.currentIntent, { label: "En paralelo", reservationId: intro.id });
    assert.equal(rows[0]?.shareableSeq, 0);

    const completed = await runUpdateOk(target, { kind: "complete" }, { idempotencyKey: "int-complete" });
    assert.equal(completed.snapshot.status, "completed");
    assert.equal(completed.snapshot.progressSeq, 3);
    const completedAgain = await runUpdateOk(target, { kind: "complete" });
    assert.equal(completedAgain.snapshot.progressSeq, 3);
    assert.equal(
      refusalOf(await runUpdate(target, { kind: "resume" }), "resume completed").reason,
      "generation_already_completed",
    );
    assert.deepEqual(await revisionState(snapshot.artifactId), revisionBefore);
  },
);
