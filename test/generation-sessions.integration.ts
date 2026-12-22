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
import { MAIN_TAB_ID } from "../apps/api/src/application/documents/service.ts";
import {
  type GenerationPorts,
  type GenerationUpdateValue,
  type UpdateGenerationInput,
} from "../apps/api/src/application/generation/service.ts";
import type {
  GenerationFailure,
  GenerationResult,
  GenerationSnapshot,
} from "../apps/api/src/application/generation/model.ts";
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
    await seedTrustedAccount(database, {
      name: "Generation Other",
      email: `gen-other-${suffix}@example.test`,
    });
    ownerId = owner.userId;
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

const startCanvas = async (input: {
  ownerId?: string;
  idempotencyKey: string;
  title?: string;
  outline?: { label: string }[];
}): Promise<GenerationSnapshot> =>
  valueOf(
    await requireService().startGeneration({
      ownerId: input.ownerId ?? ownerId,
      idempotencyKey: input.idempotencyKey,
      kind: "canvas",
      title: input.title ?? "Landing real",
      ...(input.outline === undefined ? {} : { outline: input.outline }),
    }),
    "start canvas",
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
    kind: "canvas",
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
    const snapshot = await startCanvas({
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
