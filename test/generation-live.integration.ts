import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
import { drizzleEditAnnouncementStore } from "../apps/api/src/adapters/postgres/announcement-store.ts";
import { createStorageBackend, type StorageBackend } from "../apps/api/src/adapters/storage/select.ts";
import type { S3StorageConfig } from "../apps/api/src/config.ts";
import { encodePrincipal, PRINCIPAL_HEADER } from "../apps/api/src/http/principal.ts";
import type { McpClaims } from "@artiflow/mcp-server/claims";
import type { McpBearerVerifier } from "../apps/api/src/http/bearer.ts";
import type { createAuth } from "../apps/api/src/auth.ts";
import { createGenerationV1App } from "../apps/api/src/routes/v1/generation.ts";
import { createGenerationLiveApp } from "../apps/api/src/routes/generation-live.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import { createSuggestionsApp } from "../apps/api/src/routes/suggestions.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import { createArtifactWithRevision } from "../apps/api/src/domain/commits.ts";
import { canonicalScene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import {
  MAIN_TAB_ID,
  applyOperations,
  ensureBlocks,
  openDraft,
  publish,
} from "../apps/api/src/domain/documents/service.ts";
import { deliverGenerationDocument } from "../apps/api/src/domain/generation/delivery.ts";
import { announceArtifactEdit } from "../apps/api/src/domain/generation/announcement.ts";
import { startGeneration, updateGeneration, type GenerationPorts } from "../apps/api/src/domain/generation/service.ts";
import {
  GenerationLiveSseParser,
  GenerationLiveTracker,
  parseGenerationLiveSnapshot,
  type GenerationLiveSnapshot,
} from "../apps/dashboard/src/generation-live.ts";
import { seedTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const GARAGE_CONFIG = fileURLToPath(new URL("../docker/garage.toml", import.meta.url));
const RESERVED_PORTS = new Set([5432, 3900, 3901, 3902, 3903, 9000, 9001, 54329]);

const sessionLive = (snapshot: GenerationLiveSnapshot) => {
  assert.ok(snapshot.generation !== null, "session snapshot carries a generation");
  assert.ok(snapshot.shareable !== null, "session snapshot carries a shareable");
  return { generation: snapshot.generation, shareable: snapshot.shareable };
};

const markdownLive = (snapshot: GenerationLiveSnapshot) => {
  const live = sessionLive(snapshot);
  const shareable = live.shareable;
  if (shareable.kind !== "markdown") assert.fail("expected markdown shareable");
  return { generation: live.generation, shareable };
};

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
let ownerId = "";
let databaseName = "";
let pgContainer = "";
let garageContainer = "";
let pgPort = 0;
let pgPassword = "";
let used = false;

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
  databaseName = `artiflow_genlive_${suffix}`;
  const bucketName = `artiflow-genlive-${suffix}`;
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
      email: `genlive-owner-${suffix}@example.test`,
    });
    ownerId = owner.userId;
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
        `[generation-live-integration] storage close failed: ${error instanceof Error ? error.name : "unknown"}`,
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
          "select count(*)::int as count from pg_database where datname like 'artiflow_genlive_%'",
        );
        assert.equal(leftover.rows[0]?.count, 0, "no ephemeral generation live database remains");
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
    announcements: drizzleEditAnnouncementStore(db),
    now: () => new Date(),
    newId: () => randomUUID(),
  };
};

const authOfSessions = (): ReturnType<typeof createAuth> =>
  ({
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const cookie = headers.get("cookie") ?? "";
        const match = /(?:^|;\s*)livesession=([^;]+)/.exec(cookie);
        return match ? { user: { id: decodeURIComponent(match[1] ?? "") }, session: { id: "live-session" } } : null;
      },
    },
  }) as unknown as ReturnType<typeof createAuth>;

const bearerVerifierOf = (): McpBearerVerifier => {
  return async (request, handler) => {
    const header = request.headers.get("authorization") ?? "";
    if (!header.startsWith("Bearer ")) return new Response("{}", { status: 401 });
    const token = header.slice("Bearer ".length);
    const [userId, scopePart] = token.split("|");
    if (userId === undefined || userId.length === 0) return new Response("{}", { status: 401 });
    const claims: McpClaims = {
      userId,
      scopes: scopePart === undefined || scopePart.length === 0 ? [] : scopePart.split(","),
    };
    return handler(request, claims);
  };
};

const cookieOf = (userId: string): string => `livesession=${encodeURIComponent(userId)}`;

const mountLive = (options: { pollIntervalMs?: number; heartbeatIntervalMs?: number; principal?: true } = {}) => {
  const app = new Hono();
  app.route(
    "/",
    createGenerationLiveApp({
      database: requireDatabase(),
      store: requireStorage().store,
      auth: authOfSessions(),
      ...(options.principal === true ? { principal: true } : { bearerVerifier: bearerVerifierOf() }),
      pollIntervalMs: options.pollIntervalMs ?? 20,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 200,
    }),
  );
  return app;
};

const call = (
  app: Hono,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    bearer?: string;
    principal?: { userId: string; scopes: string[] };
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
) =>
  app.fetch(
    new Request(`http://127.0.0.1:5173${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
        ...(options.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }),
        ...(options.principal === undefined ? {} : { [PRINCIPAL_HEADER]: encodePrincipal(options.principal) }),
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );

type SseReader = {
  next: (timeoutMs?: number) => Promise<{ id: string | null; snapshot: GenerationLiveSnapshot }>;
  expectClosed: (timeoutMs?: number) => Promise<void>;
  cancel: () => Promise<void>;
};

const readWithTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("sse_read_timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const openSse = async (response: Response): Promise<SseReader> => {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/i);
  assert.match(response.headers.get("cache-control") ?? "", /no-cache/);
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  const body = response.body;
  assert.ok(body);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new GenerationLiveSseParser();
  const queue: { id: string | null; snapshot: GenerationLiveSnapshot }[] = [];
  let done = false;
  const pump = async (timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (queue.length === 0 && !done) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("sse_read_timeout");
      const result = await readWithTimeout(reader.read(), remaining);
      if (result.done) {
        done = true;
        break;
      }
      const chunk = decoder.decode(result.value, { stream: true });
      for (const frame of parser.push(chunk)) {
        if (frame.data.length === 0) continue;
        const parsed = JSON.parse(frame.data) as unknown;
        const snapshot = parseGenerationLiveSnapshot(parsed);
        assert.equal(snapshot.ok, true);
        if (snapshot.ok) queue.push({ id: frame.id, snapshot: snapshot.value });
      }
    }
  };
  return {
    async next(timeoutMs = 3000) {
      await pump(timeoutMs);
      const item = queue.shift();
      if (item === undefined) assert.fail("sse stream closed before an event arrived");
      return item;
    },
    async expectClosed(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (!done) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) assert.fail("sse stream stayed open");
        const result = await readWithTimeout(reader.read(), remaining);
        if (result.done) {
          done = true;
          break;
        }
        const chunk = decoder.decode(result.value, { stream: true });
        for (const frame of parser.push(chunk)) {
          if (frame.data.length === 0) continue;
          queue.push({
            id: frame.id,
            snapshot: (
              parseGenerationLiveSnapshot(JSON.parse(frame.data)) as { ok: true; value: GenerationLiveSnapshot }
            ).value,
          });
        }
      }
      assert.equal(queue.length, 0, "a revoked stream must not deliver further events");
    },
    async cancel() {
      await reader.cancel().catch(() => undefined);
    },
  };
};

const shareTo = async (artifactId: string, userId: string, role: "reader" | "editor" | "commenter") => {
  await rowsOf(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, $4)`,
    [artifactId, userId, ownerId, role],
  );
};

const seedAccount = async (label: string) =>
  seedTrustedAccount(requireDatabase(), {
    name: `Live ${label}`,
    email: `genlive-${label}-${randomUUID()}@example.test`,
  });

const snapshotOf = async (app: Hono, path: string, options: Parameters<typeof call>[2] = {}) => {
  const response = await call(app, path, options);
  assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const parsed = parseGenerationLiveSnapshot(await response.json());
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.reason);
  if (!parsed.ok) assert.fail("unreachable");
  return { response, snapshot: parsed.value };
};

test(
  "live snapshot is authorized for owner and shared roles and public unpinned links without leaking private draft",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-snapshot-start",
        kind: "markdown",
        title: "Live privacidad",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "live snapshot start",
    );
    const [a, b] = started.reservations;
    assert.ok(a && b);
    const documents = drizzleDocumentStore(requireDatabase());
    const human = await applyOperations({
      store: documents,
      artifactStore: requireStorage().store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "live-snapshot-private",
      ops: [{ op: "append_blocks", text: "PRIVADO HUMANO A" }],
    });
    assert.equal(human.ok, true, human.ok ? "" : human.reason);
    const delivered = requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents, artifactStore: platforms.artifactStore },
        {
          artifactId: started.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 1,
          idempotencyKey: "live-snapshot-deliver-b",
          ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B compartido" }],
          generation: { sessionId: started.sessionId },
        },
      ),
      "deliver B",
    );
    assert.equal(delivered.generation.progressSeq, 1);
    assert.equal(delivered.generation.shareableSeq, 1);
    const editor = await seedAccount("editor");
    const commenter = await seedAccount("commenter");
    const reader = await seedAccount("reader");
    const outsider = await seedAccount("outsider");
    await shareTo(started.artifactId, editor.userId, "editor");
    await shareTo(started.artifactId, commenter.userId, "commenter");
    await shareTo(started.artifactId, reader.userId, "reader");
    const revisionBefore = await revisionState(started.artifactId);
    const app = mountLive();
    const ownerRead = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(ownerId),
    });
    const ownerLive = markdownLive(ownerRead.snapshot);
    assert.equal(ownerRead.snapshot.progressSeq, 1);
    assert.equal(ownerRead.snapshot.shareableSeq, 1);
    assert.equal(ownerLive.shareable.kind, "markdown");
    assert.equal(ownerLive.shareable.text.includes("Contenido B compartido"), true);
    assert.equal(ownerLive.shareable.text.includes("PRIVADO HUMANO A"), false);
    assert.equal(ownerLive.shareable.text.includes("> [!pending] A"), true);
    assert.equal("draftSeq" in ownerLive.generation, false);
    assert.equal("publishedSeq" in ownerLive.generation, false);
    assert.equal(JSON.stringify(ownerRead.snapshot).includes("PRIVADO HUMANO A"), false);
    assert.deepEqual(
      ownerLive.generation.reservations.map((reservation) => [reservation.id, reservation.state]),
      [
        [a.id, "pending"],
        [b.id, "completed"],
      ],
    );
    for (const account of [editor, commenter, reader]) {
      const read = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
        cookie: cookieOf(account.userId),
      });
      if (account === editor) {
        assert.deepEqual(read.snapshot, ownerRead.snapshot, "an editor keeps the plan and intent");
      } else {
        assert.equal(read.snapshot.progressSeq, ownerRead.snapshot.progressSeq);
        assert.equal(read.snapshot.shareableSeq, ownerRead.snapshot.shareableSeq);
        assert.deepEqual(read.snapshot.shareable, ownerRead.snapshot.shareable);
        assert.deepEqual(read.snapshot.generation?.reservations, [], "a reader never sees the private plan");
        assert.equal(read.snapshot.generation?.currentIntent, null, "a reader never sees the private intent");
      }
    }
    const bearerRead = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      bearer: `${reader.userId}|artifacts:read`,
    });
    assert.deepEqual(bearerRead.snapshot.generation?.reservations, []);
    assert.equal(bearerRead.snapshot.generation?.currentIntent, null);
    assert.deepEqual(bearerRead.snapshot.shareable, ownerRead.snapshot.shareable);
    const missingScope = await call(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      bearer: `${reader.userId}|artifacts:write`,
    });
    assert.equal(missingScope.status, 401);
    assert.equal(((await missingScope.json()) as { error: string }).error, "insufficient_scope");
    const noAuth = await call(app, `/api/artifacts/${started.artifactId}/generation/live`);
    assert.equal(noAuth.status, 401);
    const deniedOutsider = await call(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(outsider.userId),
    });
    assert.equal(deniedOutsider.status, 404);
    const draft = await openDraft({
      store: documents,
      artifactStore: requireStorage().store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(draft.ok, true);
    if (!draft.ok) return;
    if ("doc" in draft.value) assert.fail("expected a text draft");
    assert.equal(draft.value.text.includes("PRIVADO HUMANO A"), true);
    assert.equal(draft.value.text.includes("Contenido B compartido"), true);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    const sharing = new Hono();
    sharing.route(
      "/",
      createSharingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        publicOrigin: "http://127.0.0.1:5173",
        principal: true,
      }),
    );
    const created = await call(sharing, `/api/artifacts/${started.artifactId}/links`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
      body: {},
    });
    assert.equal(created.status, 201);
    const link = (await created.json()) as { id: string; token: string };
    const publicRead = await snapshotOf(app, `/api/share/${link.token}/generation`);
    assert.equal(publicRead.response.headers.get("cache-control"), "no-store");
    assert.deepEqual(publicRead.snapshot.generation?.reservations, [], "public snapshots hide the private plan");
    assert.equal(publicRead.snapshot.generation?.currentIntent, null, "the private intent is never public");
    const publicShareable = publicRead.snapshot.shareable;
    assert.ok(
      publicShareable !== null && publicShareable.kind === "markdown",
      "the public snapshot keeps the confirmed shareable",
    );
    assert.equal(publicShareable.text.includes("Contenido B compartido"), true);
    assert.equal(publicShareable.text.includes("[!pending]"), false, "pending notes never appear publicly");
    assert.equal(
      publicShareable.blocks.some((block) => block.kind === "pending"),
      false,
    );
    assert.equal(
      publicShareable.text.includes("PRIVADO HUMANO A"),
      false,
      "public generation stays on delivered sections",
    );
    assert.equal(publicRead.response.headers.get("x-content-type-options"), "nosniff");
    const fragment = await call(app, `/api/share/${link.token}/generation/fragment`);
    assert.equal(fragment.status, 200);
    assert.equal(fragment.headers.get("cache-control"), "no-store");
    const fragmentBody = (await fragment.json()) as { progressSeq: number; shareableSeq: number; html: string };
    assert.equal(fragmentBody.shareableSeq, publicRead.snapshot.shareableSeq);
    assert.equal((fragmentBody as { current?: boolean }).current, true, "an active session's shareable is current");
    assert.equal(fragmentBody.html.includes("Contenido B compartido"), true);
    assert.equal(
      fragmentBody.html.includes("PRIVADO HUMANO A"),
      false,
      "the fragment keeps undelivered human text out",
    );
    assert.equal(fragmentBody.html.includes("[!pending]"), false, "pending reservations never render raw");
    assert.equal((await call(app, `/api/share/not-a-token/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/not-a-token/generation/fragment`)).status, 404);
    const unknownToken = "A".repeat(43);
    assert.equal((await call(app, `/api/share/${unknownToken}/generation`)).status, 404);

    const pinned = await call(sharing, `/api/artifacts/${started.artifactId}/links`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
      body: { pinnedRevisionId: revisionBefore.currentRevisionId },
    });
    assert.equal(pinned.status, 201);
    const pinnedLink = (await pinned.json()) as { id: string; token: string };
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation/events`)).status, 404);
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation/fragment`)).status, 404);
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);

    const rotated = await call(sharing, `/api/artifacts/${started.artifactId}/links/${link.id}/rotate`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
    });
    assert.equal(rotated.status, 201);
    const rotatedLink = (await rotated.json()) as { id: string; token: string };
    assert.notEqual(rotatedLink.token, link.token);
    assert.equal((await call(app, `/api/share/${link.token}/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/${link.token}/generation/fragment`)).status, 404);
    const rotatedRead = await snapshotOf(app, `/api/share/${rotatedLink.token}/generation`);
    assert.deepEqual(rotatedRead.snapshot.generation?.reservations, []);
    assert.equal(rotatedRead.snapshot.generation?.currentIntent, null);
    assert.equal(JSON.stringify(rotatedRead.snapshot).includes("[!pending]"), false);
    const revoked = await call(sharing, `/api/artifacts/${started.artifactId}/links/${rotatedLink.id}`, {
      method: "DELETE",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
    });
    assert.equal(revoked.status, 200);
    assert.equal((await call(app, `/api/share/${rotatedLink.token}/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/${rotatedLink.token}/generation/fragment`)).status, 404);
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation`)).status, 404);
  },
);

test(
  "SSE streams ordered snapshots across instances, supports late join and reconnects after gaps",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const documents = drizzleDocumentStore(requireDatabase());
    const storage = requireStorage();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-stream-start",
        kind: "markdown",
        title: "Live stream",
        outline: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }],
      }),
      "stream start",
    );
    const [a, b, c, d] = started.reservations;
    assert.ok(a && b && c && d);
    const reader = await seedAccount("stream-reader");
    await shareTo(started.artifactId, reader.userId, "reader");
    const human = await applyOperations({
      store: documents,
      artifactStore: storage.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: reader.userId,
      baseSeq: 0,
      idempotencyKey: "live-stream-private",
      ops: [{ op: "append_blocks", text: "PRIVADO STREAM" }],
    });
    assert.equal(human.ok, true);
    const revisionBefore = await revisionState(started.artifactId);
    const app1 = mountLive({ pollIntervalMs: 15, heartbeatIntervalMs: 25 });
    const app2 = new Hono();
    app2.route(
      "/",
      createGenerationLiveApp({
        database: requireDatabase(),
        store: storage.store,
        auth: authOfSessions(),
        bearerVerifier: bearerVerifierOf(),
        pollIntervalMs: 15,
        heartbeatIntervalMs: 25,
      }),
    );
    app2.route(
      "/",
      createGenerationV1App({
        database: requireDatabase(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const stream1 = await openSse(
      await call(app1, `/api/artifacts/${started.artifactId}/generation/events`, {
        cookie: cookieOf(ownerId),
      }),
    );
    const stream2 = await openSse(
      await call(app2, `/api/artifacts/${started.artifactId}/generation/events`, {
        cookie: cookieOf(reader.userId),
      }),
    );
    const initial1 = await stream1.next();
    const initial2 = await stream2.next();
    assert.equal(initial1.id, "0");
    assert.equal(initial1.snapshot.progressSeq, 0);
    assert.equal(initial1.snapshot.shareableSeq, 0);
    assert.equal(initial2.snapshot.progressSeq, initial1.snapshot.progressSeq);
    assert.deepEqual(initial2.snapshot.shareable, initial1.snapshot.shareable);
    assert.deepEqual(initial2.snapshot.generation?.reservations, []);
    assert.equal(initial2.snapshot.generation?.currentIntent, null);
    assert.equal(JSON.stringify(initial1.snapshot).includes("PRIVADO STREAM"), false);

    const intent = await call(app2, `/api/artifacts/${started.artifactId}/generation/update`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["artifacts:write"] },
      body: {
        sessionId: started.sessionId,
        idempotencyKey: "live-stream-intent",
        mutation: { kind: "intent", intent: { label: "Escribiendo A", reservationId: a.id } },
      },
    });
    assert.equal(intent.status, 200);
    const intentEvent1 = await stream1.next();
    const intentEvent2 = await stream2.next();
    assert.equal(intentEvent1.id, "1");
    assert.equal(intentEvent1.snapshot.progressSeq, 1);
    assert.equal(intentEvent1.snapshot.shareableSeq, 0);
    assert.deepEqual(intentEvent1.snapshot.generation?.currentIntent, {
      label: "Escribiendo A",
      reservationId: a.id,
    });
    assert.equal(intentEvent2.snapshot.progressSeq, intentEvent1.snapshot.progressSeq);
    assert.deepEqual(intentEvent2.snapshot.shareable, intentEvent1.snapshot.shareable);
    assert.deepEqual(intentEvent2.snapshot.generation?.reservations, []);
    assert.equal(intentEvent2.snapshot.generation?.currentIntent, null);

    const ids = [Number(initial1.id), Number(intentEvent1.id)];
    let lastEvent1: { id: string | null; snapshot: GenerationLiveSnapshot } | null = null;
    let lastEvent2: { id: string | null; snapshot: GenerationLiveSnapshot } | null = null;
    const batches = [
      {
        key: "live-stream-a",
        baseSeq: 1,
        ops: [{ op: "replace_block" as const, blockId: a.id, markdown: "Contenido A" }],
        generation: { sessionId: started.sessionId },
      },
      {
        key: "live-stream-bc",
        baseSeq: 2,
        ops: [
          { op: "replace_block" as const, blockId: b.id, markdown: "Contenido B" },
          { op: "replace_block" as const, blockId: c.id, markdown: "Contenido C" },
        ],
        generation: { sessionId: started.sessionId },
      },
      {
        key: "live-stream-d",
        baseSeq: 3,
        ops: [{ op: "replace_block" as const, blockId: d.id, markdown: "Contenido D" }],
        generation: { sessionId: started.sessionId, close: true },
      },
    ];
    for (const batch of batches) {
      const result = requireOk(
        await deliverGenerationDocument(
          { store: platforms.store, documents, artifactStore: platforms.artifactStore },
          {
            artifactId: started.artifactId,
            tabId: MAIN_TAB_ID,
            ownerId,
            authorKind: "agent",
            authorId: ownerId,
            baseSeq: batch.baseSeq,
            idempotencyKey: batch.key,
            ops: batch.ops,
            generation: batch.generation,
          },
        ),
        batch.key,
      );
      ids.push(result.generation.progressSeq);
      const event1 = await stream1.next();
      const event2 = await stream2.next();
      assert.equal(Number(event1.id), result.generation.progressSeq);
      assert.equal(event1.snapshot.progressSeq, result.generation.progressSeq);
      assert.equal(event1.snapshot.shareableSeq, result.generation.shareableSeq);
      assert.equal(event2.snapshot.progressSeq, event1.snapshot.progressSeq);
      assert.equal(event2.snapshot.shareableSeq, event1.snapshot.shareableSeq);
      assert.deepEqual(event2.snapshot.shareable, event1.snapshot.shareable);
      assert.deepEqual(event2.snapshot.generation?.reservations, []);
      assert.equal(event2.snapshot.generation?.currentIntent, null);
      assert.equal(JSON.stringify(event1.snapshot).includes("PRIVADO STREAM"), false);
      lastEvent1 = event1;
      lastEvent2 = event2;
    }
    assert.deepEqual(ids, [0, 1, 2, 3, 4]);
    if (!lastEvent1 || !lastEvent2) assert.fail("no final event");
    assert.equal(lastEvent1.id, "4");
    assert.equal(lastEvent1.snapshot.progressSeq, 4);
    assert.equal(lastEvent1.snapshot.shareableSeq, 3);
    const lastLive = markdownLive(lastEvent1.snapshot);
    assert.equal(lastLive.generation.status, "completed");
    assert.equal(lastLive.generation.activity, "idle");
    assert.equal(
      lastLive.generation.reservations.every((reservation) => reservation.state === "completed"),
      true,
    );
    for (const text of ["Contenido A", "Contenido B", "Contenido C", "Contenido D"]) {
      assert.equal(lastLive.shareable.text.includes(text), true, text);
    }
    assert.equal(lastLive.shareable.text.includes("PRIVADO STREAM"), false);
    assert.equal(lastLive.shareable.text.includes("[!pending]"), false);
    assert.deepEqual(lastEvent2.snapshot.shareable, lastEvent1.snapshot.shareable);
    assert.deepEqual(lastEvent2.snapshot.generation?.reservations, []);
    assert.equal(lastEvent2.snapshot.generation?.status, "completed");
    assert.deepEqual(await revisionState(started.artifactId), revisionBefore);
    await stream1.cancel();
    await stream2.cancel();

    const lateStream = await openSse(
      await call(app1, `/api/artifacts/${started.artifactId}/generation/events`, {
        cookie: cookieOf(ownerId),
      }),
    );
    const lateFirst = await lateStream.next();
    assert.equal(lateFirst.id, "4");
    assert.equal(lateFirst.snapshot.progressSeq, 4);
    assert.deepEqual(lateFirst.snapshot, lastEvent1.snapshot);
    await lateStream.cancel();

    const reconnectStart = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-reconnect-start",
        kind: "markdown",
        title: "Live reconnect",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "reconnect start",
    );
    const [ra, rb] = reconnectStart.reservations;
    assert.ok(ra && rb);
    const reconnectStream = await openSse(
      await call(app1, `/api/artifacts/${reconnectStart.artifactId}/generation/events`, {
        cookie: cookieOf(ownerId),
      }),
    );
    const reconnectInitial = await reconnectStream.next();
    assert.equal(reconnectInitial.id, "0");
    requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: reconnectStart.sessionId },
        idempotencyKey: "live-reconnect-intent",
        mutation: { kind: "intent", intent: { label: "Preparando", reservationId: ra.id } },
      }),
      "reconnect intent",
    );
    const firstUpdate = await reconnectStream.next();
    assert.equal(firstUpdate.id, "1");
    await reconnectStream.cancel();
    requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: reconnectStart.sessionId },
        idempotencyKey: "live-reconnect-activity",
        mutation: { kind: "activity", activity: "idle" },
      }),
      "reconnect activity",
    );
    requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents, artifactStore: platforms.artifactStore },
        {
          artifactId: reconnectStart.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 0,
          idempotencyKey: "live-reconnect-a",
          ops: [{ op: "replace_block", blockId: ra.id, markdown: "Contenido ra" }],
          generation: { sessionId: reconnectStart.sessionId },
        },
      ),
      "reconnect A",
    );
    requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents, artifactStore: platforms.artifactStore },
        {
          artifactId: reconnectStart.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 1,
          idempotencyKey: "live-reconnect-b",
          ops: [{ op: "replace_block", blockId: rb.id, markdown: "Contenido rb" }],
          generation: { sessionId: reconnectStart.sessionId, close: true },
        },
      ),
      "reconnect B",
    );
    const reconnected = await openSse(
      await call(app1, `/api/artifacts/${reconnectStart.artifactId}/generation/events?after=1`, {
        cookie: cookieOf(ownerId),
        headers: { "last-event-id": "1" },
      }),
    );
    const resync = await reconnected.next();
    assert.equal(resync.id, "4");
    assert.equal(resync.snapshot.progressSeq, 4);
    assert.equal(resync.snapshot.shareableSeq, 2);
    const resyncLive = markdownLive(resync.snapshot);
    assert.equal(resyncLive.generation.status, "completed");
    assert.equal(resyncLive.shareable.text.includes("Contenido ra"), true);
    assert.equal(resyncLive.shareable.text.includes("Contenido rb"), true);
    assert.equal(resyncLive.shareable.text.includes("[!pending]"), false);
    const tracker = new GenerationLiveTracker(1);
    const accepted = tracker.accept(resync.snapshot);
    assert.deepEqual(
      [accepted.accepted, accepted.gap, accepted.duplicate, accepted.lastEventId],
      [true, true, false, "4"],
    );
    const duplicate = tracker.accept(resync.snapshot);
    assert.deepEqual([duplicate.accepted, duplicate.duplicate, duplicate.gap], [false, true, false]);
    await reconnected.cancel();
  },
);

test(
  "revoking access or rotating a link closes open SSE streams and pinned or inactive access is refused",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-revoke-start",
        kind: "markdown",
        title: "Live revocación",
        outline: [{ label: "A" }],
      }),
      "revoke start",
    );
    const reader = await seedAccount("revoked-reader");
    await shareTo(started.artifactId, reader.userId, "reader");
    const app = mountLive({ pollIntervalMs: 15, heartbeatIntervalMs: 25 });
    const sharing = new Hono();
    sharing.route(
      "/",
      createSharingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        publicOrigin: "http://127.0.0.1:5173",
        principal: true,
      }),
    );
    const createLink = async (body: Record<string, unknown> = {}, artifactId = started.artifactId) => {
      const response = await call(sharing, `/api/artifacts/${artifactId}/links`, {
        method: "POST",
        principal: { userId: ownerId, scopes: ["shares:manage"] },
        body,
      });
      assert.equal(response.status, 201);
      return (await response.json()) as { id: string; token: string };
    };
    const link = await createLink();
    const readerStream = await openSse(
      await call(app, `/api/artifacts/${started.artifactId}/generation/events`, {
        cookie: cookieOf(reader.userId),
      }),
    );
    assert.equal((await readerStream.next()).id, "0");
    const publicStream = await openSse(await call(app, `/api/share/${link.token}/generation/events`));
    assert.equal((await publicStream.next()).id, "0");
    const rotatedStream = await openSse(await call(app, `/api/share/${link.token}/generation/events`));
    assert.equal((await rotatedStream.next()).id, "0");

    await rowsOf(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
      started.artifactId,
      reader.userId,
    ]);
    await readerStream.expectClosed();
    assert.equal(
      (await call(app, `/api/artifacts/${started.artifactId}/generation/live`, { cookie: cookieOf(reader.userId) }))
        .status,
      404,
    );
    const rotated = await call(sharing, `/api/artifacts/${started.artifactId}/links/${link.id}/rotate`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
    });
    assert.equal(rotated.status, 201);
    const nextLink = (await rotated.json()) as { id: string; token: string };
    await publicStream.expectClosed();
    await rotatedStream.expectClosed();
    assert.equal((await call(app, `/api/share/${link.token}/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/${nextLink.token}/generation`)).status, 200);
    const nextStream = await openSse(await call(app, `/api/share/${nextLink.token}/generation/events`));
    assert.equal((await nextStream.next()).id, "0");
    const revoked = await call(sharing, `/api/artifacts/${started.artifactId}/links/${nextLink.id}`, {
      method: "DELETE",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
    });
    assert.equal(revoked.status, 200);
    await nextStream.expectClosed();
    assert.equal((await call(app, `/api/share/${nextLink.token}/generation`)).status, 404);

    const canvas = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-pinned-canvas",
        kind: "canvas",
        title: "Pinned canvas",
        outline: [{ label: "A" }],
      }),
      "pinned canvas",
    );
    const canvasRevision = await revisionState(canvas.artifactId);
    const pinned = await call(sharing, `/api/artifacts/${canvas.artifactId}/links`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
      body: { pinnedRevisionId: canvasRevision.currentRevisionId },
    });
    assert.equal(pinned.status, 201);
    const pinnedLink = (await pinned.json()) as { token: string };
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation`)).status, 404);
    assert.equal((await call(app, `/api/share/${pinnedLink.token}/generation/events`)).status, 404);
    const viewerApp = new Hono();
    viewerApp.route(
      "/",
      createShareViewerApp({
        database: requireDatabase(),
        store: requireStorage().store,
      }),
    );
    const published = await call(viewerApp, `/api/share/${pinnedLink.token}/published`);
    assert.equal(published.status, 200);
    assert.deepEqual(await revisionState(canvas.artifactId), canvasRevision);

    const deleted = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-deleted-artifact",
        kind: "markdown",
        title: "Deleted live",
        outline: [{ label: "A" }],
      }),
      "deleted artifact",
    );
    const deletedLink = await createLink({}, deleted.artifactId);
    const deletedStream = await openSse(await call(app, `/api/share/${deletedLink.token}/generation/events`));
    assert.equal((await deletedStream.next()).id, "0");
    await rowsOf(`update "artifacts" set "deletedAt" = now() where id = $1`, [deleted.artifactId]);
    await deletedStream.expectClosed();
    assert.equal((await call(app, `/api/share/${deletedLink.token}/generation`)).status, 404);
    assert.equal(
      (await call(app, `/api/artifacts/${deleted.artifactId}/generation/live`, { cookie: cookieOf(ownerId) })).status,
      404,
    );

    const inactive = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-inactive-owner",
        kind: "markdown",
        title: "Inactive owner",
        outline: [{ label: "A" }],
      }),
      "inactive owner",
    );
    const inactiveLink = await createLink({}, inactive.artifactId);
    const inactiveApp = new Hono();
    inactiveApp.route(
      "/",
      createGenerationLiveApp({
        database: requireDatabase(),
        store: requireStorage().store,
        auth: authOfSessions(),
        bearerVerifier: bearerVerifierOf(),
        pollIntervalMs: 15,
        heartbeatIntervalMs: 25,
      }),
    );
    const inactiveStream = await openSse(await call(inactiveApp, `/api/share/${inactiveLink.token}/generation/events`));
    assert.equal((await inactiveStream.next()).id, "0");
    await rowsOf(`update "user" set status = 'deactivated' where id = $1`, [ownerId]);
    await inactiveStream.expectClosed();
    assert.equal((await call(inactiveApp, `/api/share/${inactiveLink.token}/generation`)).status, 404);
    assert.equal(
      (await call(inactiveApp, `/api/artifacts/${inactive.artifactId}/generation/live`, { cookie: cookieOf(ownerId) }))
        .status,
      404,
    );
    await rowsOf(`update "user" set status = 'active' where id = $1`, [ownerId]);
    assert.equal((await call(app, `/api/share/${inactiveLink.token}/generation`)).status, 200);
  },
);

test(
  "library lists an early generation artifact and v1 live routes use principal read scope",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "live-library-start",
        kind: "markdown",
        title: "Biblioteca temprana",
        outline: [{ label: "A" }],
      }),
      "library start",
    );
    const library = new Hono();
    library.route(
      "/",
      createLibraryApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: requireStorage().store,
      }),
    );
    const listed = await call(library, "/api/artifacts", { cookie: cookieOf(ownerId) });
    assert.equal(listed.status, 200);
    const listedBody = (await listed.json()) as { artifacts: { id: string; kind: string; title: string | null }[] };
    const found = listedBody.artifacts.find((artifact) => artifact.id === started.artifactId);
    assert.ok(found, "artifact created by startGeneration is listed immediately");
    assert.equal(found.kind, "markdown");
    assert.equal(found.title, "Biblioteca temprana");

    const v1Live = mountLive({ principal: true, pollIntervalMs: 15, heartbeatIntervalMs: 25 });
    const live = await snapshotOf(v1Live, `/api/artifacts/${started.artifactId}/generation/live`, {
      principal: { userId: ownerId, scopes: ["artifacts:read"] },
    });
    assert.equal(live.snapshot.progressSeq, 0);
    const noScope = await call(v1Live, `/api/artifacts/${started.artifactId}/generation/live`, {
      principal: { userId: ownerId, scopes: [] },
    });
    assert.equal(noScope.status, 401);
    const events = await openSse(
      await call(v1Live, `/api/artifacts/${started.artifactId}/generation/events`, {
        principal: { userId: ownerId, scopes: ["artifacts:read"] },
      }),
    );
    const first = await events.next();
    assert.equal(first.id, "0");
    assert.equal(first.snapshot.progressSeq, 0);
    await events.cancel();
  },
);

test(
  "document route serves confirmed shareable to readers when a generation session exists and draft to editors",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const documents = drizzleDocumentStore(requireDatabase());
    const storage = requireStorage();
    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "doc-reader-start",
        kind: "markdown",
        title: "Documento vivo",
        outline: [{ label: "A" }, { label: "B" }],
      }),
      "doc reader start",
    );
    const [a, b] = started.reservations;
    assert.ok(a && b);
    const human = await applyOperations({
      store: documents,
      artifactStore: storage.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "doc-reader-private",
      ops: [{ op: "append_blocks", text: "PRIVADO DOCUMENTO A" }],
    });
    assert.equal(human.ok, true, human.ok ? "" : human.reason);
    const delivered = requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents, artifactStore: platforms.artifactStore },
        {
          artifactId: started.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 1,
          idempotencyKey: "doc-reader-deliver-b",
          ops: [{ op: "replace_block", blockId: b.id, markdown: "Contenido B" }],
          generation: { sessionId: started.sessionId },
        },
      ),
      "deliver B",
    );
    assert.equal(delivered.generation.progressSeq, 1);
    const revisionBefore = await revisionState(started.artifactId);
    const editor = await seedAccount("doc-editor");
    const commenter = await seedAccount("doc-commenter");
    const reader = await seedAccount("doc-reader");
    await shareTo(started.artifactId, editor.userId, "editor");
    await shareTo(started.artifactId, commenter.userId, "commenter");
    await shareTo(started.artifactId, reader.userId, "reader");
    const editing = new Hono();
    editing.route(
      "/",
      createEditingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const suggestions = new Hono();
    suggestions.route(
      "/",
      createSuggestionsApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const liveApp = mountLive();
    const liveRead = await snapshotOf(liveApp, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(reader.userId),
    });
    const liveDoc = markdownLive(liveRead.snapshot);
    const shareableText = liveDoc.shareable.text;
    assert.equal(shareableText.includes("Contenido B"), true);
    assert.equal(shareableText.includes("PRIVADO DOCUMENTO A"), false);
    for (const account of [commenter.userId, reader.userId]) {
      const response = await call(suggestions, `/api/artifacts/${started.artifactId}/document-view?tabId=main`, {
        cookie: cookieOf(account),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        artifactId: string;
        seq: number;
        kind: string;
        blocks: { id: string; kind: string; text: string; intent?: string }[];
      };
      assert.equal(body.artifactId, started.artifactId);
      assert.equal(body.seq, 0);
      assert.equal(body.kind, "markdown");
      assert.deepEqual(
        body.blocks.map((block) => block.id),
        liveDoc.shareable.blocks.map((block) => block.blockId),
      );
      const viewText = body.blocks.map((block) => block.text).join("\n");
      assert.equal(viewText.includes("Contenido B"), true);
      assert.equal(viewText.includes("PRIVADO DOCUMENTO A"), false);
      assert.equal(JSON.stringify(body).includes("PRIVADO DOCUMENTO A"), false);
      const pending: { id: string; kind: string; text: string; intent?: string } | undefined = body.blocks.find(
        (block) => block.id === a.id,
      );
      assert.ok(pending);
      assert.equal(pending.kind, "pending");
      assert.equal(pending.intent, "A");
    }
    for (const account of [ownerId, editor.userId]) {
      const response = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
        cookie: cookieOf(account),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as Record<string, unknown>;
      assert.equal(typeof body.text, "string");
      assert.equal((body.text as string).includes("PRIVADO DOCUMENTO A"), true);
      assert.equal((body.text as string).includes("Contenido B"), true);
      assert.equal(typeof body.seq, "number");
      assert.notEqual(body.readOnly, true);
      const editorView = await call(suggestions, `/api/artifacts/${started.artifactId}/document-view?tabId=main`, {
        cookie: cookieOf(account),
      });
      assert.equal(editorView.status, 200);
      const editorBody = (await editorView.json()) as { seq: number; blocks: { text: string }[] };
      assert.equal(editorBody.seq, 2);
      const editorText = editorBody.blocks.map((block) => block.text).join("\n");
      assert.equal(editorText.includes("PRIVADO DOCUMENTO A"), true);
      assert.equal(editorText.includes("Contenido B"), true);
    }
    const outsider = await seedAccount("doc-outsider");
    const outsiderView = await call(suggestions, `/api/artifacts/${started.artifactId}/document-view?tabId=main`, {
      cookie: cookieOf(outsider.userId),
    });
    assert.equal(outsiderView.status, 404);
    for (const account of [commenter.userId, reader.userId]) {
      const response = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
        cookie: cookieOf(account),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as Record<string, unknown>;
      assert.equal(body.text, shareableText);
      assert.equal((body.text as string).includes("Contenido B"), true);
      assert.equal((body.text as string).includes("PRIVADO DOCUMENTO A"), false);
      assert.equal((body.text as string).includes("> [!pending] A"), true);
      assert.equal(body.readOnly, true);
      assert.equal("seq" in body, false);
      assert.equal(body.publishedSeq, 0);
      assert.equal(body.revisionId, revisionBefore.currentRevisionId);
      assert.equal(JSON.stringify(body).includes("PRIVADO DOCUMENTO A"), false);
    }
    requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: started.sessionId },
        idempotencyKey: "doc-reader-close",
        mutation: { kind: "complete" },
      }),
      "close session",
    );
    const closedReader = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(closedReader.status, 200);
    const closedBody = (await closedReader.json()) as Record<string, unknown>;
    assert.equal(closedBody.text, shareableText);
    assert.equal(closedBody.readOnly, true);
    assert.equal(JSON.stringify(closedBody).includes("PRIVADO DOCUMENTO A"), false);
    const closedView = await call(suggestions, `/api/artifacts/${started.artifactId}/document-view?tabId=main`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(closedView.status, 200);
    const closedViewBody = (await closedView.json()) as { seq: number; blocks: { text: string }[] };
    assert.equal(closedViewBody.seq, 0);
    assert.equal(
      closedViewBody.blocks
        .map((block) => block.text)
        .join("\n")
        .includes("PRIVADO DOCUMENTO A"),
      false,
    );
    const closedOwner = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(closedOwner.status, 200);
    assert.equal(((await closedOwner.json()) as { text: string }).text.includes("PRIVADO DOCUMENTO A"), true);
    const published = requireOk(
      await publish({
        store: documents,
        artifactStore: storage.store,
        artifactId: started.artifactId,
        tabId: MAIN_TAB_ID,
        now: new Date(),
      }),
      "publish after close",
    );
    assert.equal(published.publishedSeq > revisionBefore.publishedSeq, true);
    assert.notEqual(published.revisionId, revisionBefore.currentRevisionId);
    const afterPublishReader = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(afterPublishReader.status, 200);
    const afterPublishBody = (await afterPublishReader.json()) as Record<string, unknown>;
    assert.equal(afterPublishBody.readOnly, true);
    assert.equal((afterPublishBody.text as string).includes("Contenido B"), true);
    assert.equal((afterPublishBody.text as string).includes("PRIVADO DOCUMENTO A"), true);
    assert.notEqual(afterPublishBody.text, shareableText);
    assert.notEqual(afterPublishBody.revisionId, revisionBefore.currentRevisionId);
    const explicitPublished = await call(
      editing,
      `/api/artifacts/${started.artifactId}/document?revision=${published.revisionId as string}`,
      { cookie: cookieOf(reader.userId) },
    );
    assert.equal(explicitPublished.status, 200);
    assert.equal(((await explicitPublished.json()) as { text: string }).text, afterPublishBody.text);
    const afterPublishCommenter = await call(editing, `/api/artifacts/${started.artifactId}/document`, {
      cookie: cookieOf(commenter.userId),
    });
    assert.equal(afterPublishCommenter.status, 200);
    assert.equal(((await afterPublishCommenter.json()) as { text: string }).text, afterPublishBody.text);
    const pinned = await call(
      editing,
      `/api/artifacts/${started.artifactId}/document?revision=${revisionBefore.currentRevisionId ?? ""}`,
      { cookie: cookieOf(reader.userId) },
    );
    assert.equal(pinned.status, 200);
    const pinnedBody = (await pinned.json()) as { text: string; readOnly?: boolean };
    assert.equal(pinnedBody.readOnly, true);
    assert.equal(pinnedBody.text.includes("> [!pending] A"), true);
    assert.equal(pinnedBody.text.includes("> [!pending] B"), true);
    assert.equal(pinnedBody.text.includes("PRIVADO DOCUMENTO A"), false);
    assert.equal(pinnedBody.text.includes("Contenido B"), false);
    const revisionAfterPublish = await revisionState(started.artifactId);
    assert.equal(revisionAfterPublish.revisionCount, revisionBefore.revisionCount + 1);
    assert.equal(revisionAfterPublish.publishedSeq, published.publishedSeq);
    assert.equal(revisionAfterPublish.currentRevisionId, published.revisionId);
    const publishedView = await call(suggestions, `/api/artifacts/${started.artifactId}/document-view?tabId=main`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(publishedView.status, 200);
    const publishedViewBody = (await publishedView.json()) as { seq: number; blocks: { text: string }[] };
    assert.equal(publishedViewBody.seq, published.publishedSeq);
    const publishedViewText = publishedViewBody.blocks.map((block) => block.text).join("\n");
    assert.equal(publishedViewText.includes("Contenido B"), true);
    assert.equal(publishedViewText.includes("PRIVADO DOCUMENTO A"), true);
    assert.notEqual(publishedViewText, shareableText);
    const draftBeforePostPublish = await documents.readDraft(started.artifactId, MAIN_TAB_ID);
    const postPublish = await applyOperations({
      store: documents,
      artifactStore: storage.store,
      artifactId: started.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: draftBeforePostPublish?.seq ?? 2,
      idempotencyKey: "doc-reader-post-publish-private",
      ops: [{ op: "append_blocks", text: "PRIVADO POST PUBLICACION" }],
    });
    assert.equal(postPublish.ok, true, postPublish.ok ? "" : postPublish.reason);
    const viewAfterPostDraft = await call(
      suggestions,
      `/api/artifacts/${started.artifactId}/document-view?tabId=main`,
      { cookie: cookieOf(reader.userId) },
    );
    assert.equal(viewAfterPostDraft.status, 200);
    const viewAfterPostDraftBody = (await viewAfterPostDraft.json()) as {
      seq: number;
      blocks: { text: string }[];
    };
    assert.equal(viewAfterPostDraftBody.seq, published.publishedSeq);
    const postDraftText = viewAfterPostDraftBody.blocks.map((block) => block.text).join("\n");
    assert.equal(postDraftText.includes("PRIVADO POST PUBLICACION"), false);
    assert.equal(postDraftText.includes("Contenido B"), true);
    assert.deepEqual(await revisionState(started.artifactId), revisionAfterPublish);

    const historical = await writeArtifact({
      database: requireDatabase(),
      artifactStore: storage.store,
      ownerId,
      bytes: new TextEncoder().encode("# Histórico\n"),
      title: "Histórico",
      kind: "markdown",
    });
    assert.equal(historical.ok, true);
    if (!historical.ok) return;
    const historicDraft = await openDraft({
      store: documents,
      artifactStore: storage.store,
      artifactId: historical.value.artifactId,
      tabId: MAIN_TAB_ID,
      now: new Date(),
    });
    assert.equal(historicDraft.ok, true);
    const historicHuman = await applyOperations({
      store: documents,
      artifactStore: storage.store,
      artifactId: historical.value.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "doc-reader-historic-private",
      ops: [{ op: "replace_document", text: "# Histórico privado\n" }],
    });
    assert.equal(historicHuman.ok, true);
    const historicReader = await seedAccount("doc-historic-reader");
    await shareTo(historical.value.artifactId, historicReader.userId, "reader");
    const historicRead = await call(editing, `/api/artifacts/${historical.value.artifactId}/document`, {
      cookie: cookieOf(historicReader.userId),
    });
    assert.equal(historicRead.status, 200);
    const historicBody = (await historicRead.json()) as Record<string, unknown>;
    assert.equal(historicBody.text, "# Histórico privado\n");
    assert.equal(historicBody.readOnly, undefined);
    assert.equal(typeof historicBody.seq, "number");

    const activePublishedStart = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "doc-reader-active-publish-start",
        kind: "markdown",
        title: "Activo publicado",
        outline: [{ label: "A" }],
      }),
      "active publish start",
    );
    const activePrivate = await applyOperations({
      store: documents,
      artifactStore: storage.store,
      artifactId: activePublishedStart.artifactId,
      tabId: MAIN_TAB_ID,
      authorKind: "person",
      authorId: ownerId,
      baseSeq: 0,
      idempotencyKey: "doc-reader-active-private",
      ops: [{ op: "append_blocks", text: "PRIVADO ACTIVO PUBLICADO" }],
    });
    assert.equal(activePrivate.ok, true);
    const activeReader = await seedAccount("doc-active-reader");
    await shareTo(activePublishedStart.artifactId, activeReader.userId, "reader");
    const activePublished = requireOk(
      await publish({
        store: documents,
        artifactStore: storage.store,
        artifactId: activePublishedStart.artifactId,
        tabId: MAIN_TAB_ID,
        now: new Date(),
      }),
      "publish while session active",
    );
    assert.ok(activePublished.publishedSeq > 0);
    const activeLive = await snapshotOf(liveApp, `/api/artifacts/${activePublishedStart.artifactId}/generation/live`, {
      cookie: cookieOf(activeReader.userId),
    });
    const activeDocLive = markdownLive(activeLive.snapshot);
    const activeReaderDoc = await call(editing, `/api/artifacts/${activePublishedStart.artifactId}/document`, {
      cookie: cookieOf(activeReader.userId),
    });
    assert.equal(activeReaderDoc.status, 200);
    const activeReaderBody = (await activeReaderDoc.json()) as { text: string; readOnly?: boolean };
    assert.equal(activeReaderBody.text, activeDocLive.shareable.text);
    assert.equal(activeReaderBody.text.includes("PRIVADO ACTIVO PUBLICADO"), false);
    assert.equal(activeReaderBody.readOnly, true);
    requireOk(
      await updateGeneration(platforms, {
        ownerId,
        target: { sessionId: activePublishedStart.sessionId },
        idempotencyKey: "doc-reader-active-publish-close",
        mutation: { kind: "complete" },
      }),
      "close active publish session",
    );
    const activeClosedDoc = await call(editing, `/api/artifacts/${activePublishedStart.artifactId}/document`, {
      cookie: cookieOf(activeReader.userId),
    });
    assert.equal(activeClosedDoc.status, 200);
    const activeClosedBody = (await activeClosedDoc.json()) as { text: string; readOnly?: boolean };
    assert.equal(activeClosedBody.text, activeDocLive.shareable.text);
    assert.equal(activeClosedBody.text.includes("PRIVADO ACTIVO PUBLICADO"), false);
    assert.equal(activeClosedBody.readOnly, true);

    const corrupt = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "doc-reader-corrupt",
        kind: "markdown",
        title: "Corrupto",
        outline: [{ label: "A" }],
      }),
      "corrupt start",
    );
    const corruptReader = await seedAccount("doc-corrupt-reader");
    await shareTo(corrupt.artifactId, corruptReader.userId, "reader");
    await rowsOf(
      `update "generationSessions" set status = 'completed', "closedAt" = now(), shareable = '{"bad":true}'::jsonb where id = $1`,
      [corrupt.sessionId],
    );
    const corruptRead = await call(editing, `/api/artifacts/${corrupt.artifactId}/document`, {
      cookie: cookieOf(corruptReader.userId),
    });
    assert.equal(corruptRead.status, 409);
    const corruptBody = (await corruptRead.json()) as { error: string };
    assert.equal(corruptBody.error, "generation_shareable_unavailable");
  },
);

test(
  "saved canvas with legacy optional html opens, stays public and accepts edits on other frames while rejecting new truncated html",
  { timeout: 120_000 },
  async () => {
    const storage = requireStorage();
    const legacyHtml = "<h1>Hola</h1><p>Texto";
    const legacyScene = {
      formatVersion: 2,
      pages: [{ id: "page-1", name: "Page 1" }],
      frames: [
        {
          id: "legacy-frame",
          name: "Legacy",
          x: 0,
          y: 0,
          w: 390,
          h: 640,
          html: legacyHtml,
          mode: "fixed",
          page: "page-1",
        },
        {
          id: "other-frame",
          name: "Other",
          x: 430,
          y: 0,
          w: 390,
          h: 640,
          html: "<!doctype html><html><body><h1>Other</h1></body></html>",
          mode: "fixed",
          page: "page-1",
        },
      ],
    };
    const seeded = await writeArtifact({
      database: requireDatabase(),
      artifactStore: storage.store,
      ownerId,
      bytes: new TextEncoder().encode(JSON.stringify(legacyScene)),
      title: "Legacy canvas",
      kind: "canvas",
    });
    assert.equal(seeded.ok, true, seeded.ok ? "" : `${seeded.kind}/${seeded.reason}`);
    if (!seeded.ok) return;
    const artifactId = seeded.value.artifactId;
    const sceneApp = new Hono();
    sceneApp.route(
      "/",
      createSceneApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const initial = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(initial.status, 200);
    const initialBody = (await initial.json()) as {
      seq: number;
      scene: { frames: { id: string; name: string; html?: string }[] };
    };
    assert.equal(initialBody.scene.frames.find((frame) => frame.id === "legacy-frame")?.html, legacyHtml);

    const sharing = new Hono();
    sharing.route(
      "/",
      createSharingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        publicOrigin: "http://127.0.0.1:5173",
        principal: true,
      }),
    );
    const createdLink = await call(sharing, `/api/artifacts/${artifactId}/links`, {
      method: "POST",
      principal: { userId: ownerId, scopes: ["shares:manage"] },
      body: {},
    });
    assert.equal(createdLink.status, 201);
    const link = (await createdLink.json()) as { token: string };
    const viewer = new Hono();
    viewer.route(
      "/",
      createShareViewerApp({
        database: requireDatabase(),
        store: storage.store,
      }),
    );
    const publicBefore = await call(viewer, `/api/share/${link.token}/published`);
    assert.equal(publicBefore.status, 200);
    assert.equal((await publicBefore.text()).includes("Hola"), true);

    const backend = createMcpBackend(requireDatabase(), storage.store);
    const applied = await backend.sceneApply({
      artifactId,
      ownerId,
      authorKind: "agent",
      authorId: ownerId,
      baseSeq: initialBody.seq,
      idempotencyKey: "legacy-canvas-other-frame",
      ops: [{ op: "update_frame", id: "other-frame", props: { name: "Other renamed" } }],
    });
    assert.equal(applied.ok, true, applied.ok ? "" : `${applied.kind}/${applied.reason}`);
    if (!applied.ok) return;

    const afterOther = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(afterOther.status, 200);
    const afterOtherBody = (await afterOther.json()) as {
      seq: number;
      scene: { frames: { id: string; name: string; html?: string }[] };
    };
    assert.equal(afterOtherBody.seq, applied.value.seq);
    assert.equal(afterOtherBody.scene.frames.find((frame) => frame.id === "legacy-frame")?.html, legacyHtml);
    assert.equal(afterOtherBody.scene.frames.find((frame) => frame.id === "other-frame")?.name, "Other renamed");
    const publicAfter = await call(viewer, `/api/share/${link.token}/published`);
    assert.equal(publicAfter.status, 200);

    const truncatedFrame = {
      id: "truncated-frame",
      name: "Truncated",
      x: 860,
      y: 0,
      w: 390,
      h: 640,
      html: "<!doctype html><html><head><style>body{",
      mode: "fixed",
      page: "page-1",
    };
    const truncatedPut = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      method: "PUT",
      cookie: cookieOf(ownerId),
      headers: { origin: "http://127.0.0.1:5173" },
      body: {
        scene: { ...afterOtherBody.scene, frames: [...afterOtherBody.scene.frames, truncatedFrame] },
        expectedSeq: afterOtherBody.seq,
      },
    });
    assert.equal(truncatedPut.status, 409);
    const truncatedBody = (await truncatedPut.json()) as { error: string; reason?: string };
    assert.equal(truncatedBody.error, "operation_rejected");
    assert.equal(truncatedBody.reason, "invalid_artboard_html");
    const afterTruncated = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(afterTruncated.status, 200);
    const afterTruncatedBody = (await afterTruncated.json()) as {
      seq: number;
      scene: { frames: { id: string; html?: string }[] };
    };
    assert.equal(afterTruncatedBody.seq, afterOtherBody.seq);
    assert.equal(
      afterTruncatedBody.scene.frames.some((frame) => frame.id === "truncated-frame"),
      false,
    );
    assert.equal(afterTruncatedBody.scene.frames.find((frame) => frame.id === "legacy-frame")?.html, legacyHtml);

    const optionalPut = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      method: "PUT",
      cookie: cookieOf(ownerId),
      headers: { origin: "http://127.0.0.1:5173" },
      body: {
        scene: {
          ...afterTruncatedBody.scene,
          frames: [
            ...afterTruncatedBody.scene.frames,
            {
              id: "optional-frame",
              name: "Optional",
              x: 860,
              y: 0,
              w: 390,
              h: 640,
              html: "<h1>Nuevo</h1><p>Texto",
              mode: "fixed",
              page: "page-1",
            },
          ],
        },
        expectedSeq: afterTruncatedBody.seq,
      },
    });
    assert.equal(optionalPut.status, 200);
    const afterOptional = await call(sceneApp, `/api/artifacts/${artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(afterOptional.status, 200);
    const afterOptionalBody = (await afterOptional.json()) as {
      scene: { frames: { id: string; html?: string }[] };
    };
    assert.equal(
      afterOptionalBody.scene.frames.find((frame) => frame.id === "optional-frame")?.html,
      "<h1>Nuevo</h1><p>Texto",
    );
    assert.equal(afterOptionalBody.scene.frames.find((frame) => frame.id === "legacy-frame")?.html, legacyHtml);
  },
);

test(
  "restoring a legacy canvas revision with missing or truncated html answers 200 and keeps its bytes exact",
  { timeout: 120_000 },
  async () => {
    const storage = requireStorage();
    const sceneApp = new Hono();
    sceneApp.route(
      "/",
      createSceneApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const editing = new Hono();
    editing.route(
      "/",
      createEditingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        store: storage.store,
        publicOrigin: "http://127.0.0.1:5173",
      }),
    );
    const seedLegacy = async (html: string) => {
      const scene = {
        formatVersion: 2,
        pages: [{ id: "page-1", name: "Page 1" }],
        frames: [
          {
            id: "legacy",
            name: "Legacy",
            x: 0,
            y: 0,
            w: 390,
            h: 640,
            html,
            mode: "fixed",
            page: "page-1",
          },
        ],
      };
      const bytes = new TextEncoder().encode(canonicalScene(scene as never));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const stored = storage.store.putRevision(bytes, sha256);
      const written = await stored;
      assert.equal(written.ok, true, written.ok ? "" : `${written.kind}/${written.reason}`);
      if (!written.ok) throw new Error("unreachable");
      const created = await createArtifactWithRevision(requireDatabase().db, {
        ownerId,
        title: "Legacy restore",
        kind: "canvas",
        revision: {
          revision: 1,
          sizeBytes: bytes.length,
          sha256,
          storageKey: written.value.storageKey,
          observedSizeBytes: bytes.length,
        },
      });
      assert.equal(created.ok, true, created.ok ? "" : `${created.kind}/${created.reason}`);
      if (!created.ok) throw new Error("unreachable");
      return { artifactId: created.value.artifactId, revisionId: created.value.revisionId, scene };
    };
    for (const html of [
      "<!doctype html><html><body><h1>Hola</h1><p>Texto",
      "<!doctype html><html><head><style>body{",
    ]) {
      const seeded = await seedLegacy(html);
      const opened = await call(sceneApp, `/api/artifacts/${seeded.artifactId}/scene`, {
        cookie: cookieOf(ownerId),
      });
      assert.equal(opened.status, 200);
      const openedBody = (await opened.json()) as { scene: { frames: { id: string; html?: string }[] } };
      assert.equal(openedBody.scene.frames.find((frame) => frame.id === "legacy")?.html, html);
      const restored = await call(
        editing,
        `/api/artifacts/${seeded.artifactId}/revisions/${seeded.revisionId}/restore`,
        {
          method: "POST",
          cookie: cookieOf(ownerId),
          headers: { origin: "http://127.0.0.1:5173" },
          body: { expectedRevisionId: seeded.revisionId },
        },
      );
      assert.equal(restored.status, 200, `${html}: ${await restored.clone().text()}`);
      const restoredBody = (await restored.json()) as { revisionId: string; seq: number; publishedSeq: number };
      assert.deepEqual([restoredBody.seq, restoredBody.publishedSeq], [1, 1]);
      const rows = await rowsOf<{ storageKey: string; sha256: string }>(
        `select "storageKey", "sha256" from "artifactRevisions" where id = $1`,
        [restoredBody.revisionId],
      );
      assert.ok(rows[0]);
      const restoredBytes = await storage.store.getRevision(rows[0].storageKey, rows[0].sha256);
      assert.equal(restoredBytes.ok, true);
      if (restoredBytes.ok) {
        assert.equal(new TextDecoder().decode(restoredBytes.value.bytes), canonicalScene(seeded.scene as never));
      }
      const reread = await call(sceneApp, `/api/artifacts/${seeded.artifactId}/scene`, {
        cookie: cookieOf(ownerId),
      });
      assert.equal(reread.status, 200);
      const rereadBody = (await reread.json()) as { scene: { frames: { id: string; html?: string }[] } };
      assert.equal(rereadBody.scene.frames.find((frame) => frame.id === "legacy")?.html, html);
    }
    const legacyHtml = "<!doctype html><html><head><title>x</title></head><body><div><h1>Hola</h1>";
    const legacy = await seedLegacy(legacyHtml);
    const opened = await call(sceneApp, `/api/artifacts/${legacy.artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(opened.status, 200);
    const saved = await call(sceneApp, `/api/artifacts/${legacy.artifactId}/frames/legacy/html`, {
      method: "PUT",
      cookie: cookieOf(ownerId),
      headers: { origin: "http://127.0.0.1:5173" },
      body: {
        ops: [{ kind: "patch", nodeId: "0/1/0/0", ops: [{ kind: "text", value: "Chau" }] }],
        htmlDigest: sceneArtboardDigest(legacyHtml),
        expectedSeq: 0,
      },
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const savedBody = (await saved.json()) as { seq: number; applied: number; htmlDigest: string };
    const editedHtml = "<!doctype html><html><head><title>x</title></head><body><div><h1>Chau</h1>";
    assert.deepEqual([savedBody.seq, savedBody.applied], [1, 1]);
    assert.equal(savedBody.htmlDigest, sceneArtboardDigest(editedHtml));
    const reread = await call(sceneApp, `/api/artifacts/${legacy.artifactId}/scene`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(reread.status, 200);
    const rereadBody = (await reread.json()) as { scene: { frames: { id: string; html?: string }[] } };
    assert.equal(rereadBody.scene.frames.find((frame) => frame.id === "legacy")?.html, editedHtml);
  },
);

test(
  "edit announcements stay owner-only over live and stream routes while shared generation data still flows",
  { timeout: 120_000 },
  async () => {
    const platforms = realGenerationPorts();
    const announcementStore = drizzleEditAnnouncementStore(requireDatabase());
    const announcePorts = {
      announcements: announcementStore,
      documents: platforms.documents,
      artifactStore: platforms.artifactStore,
      now: () => new Date(),
      newId: () => randomUUID(),
    };
    const app = mountLive({ pollIntervalMs: 15, heartbeatIntervalMs: 25 });
    const sharing = new Hono();
    sharing.route(
      "/",
      createSharingApp({
        database: requireDatabase(),
        auth: authOfSessions(),
        publicOrigin: "http://127.0.0.1:5173",
        principal: true,
      }),
    );
    const createLink = async (artifactId: string) => {
      const response = await call(sharing, `/api/artifacts/${artifactId}/links`, {
        method: "POST",
        principal: { userId: ownerId, scopes: ["shares:manage"] },
        body: {},
      });
      assert.equal(response.status, 201);
      return (await response.json()) as { token: string };
    };
    const reader = await seedAccount("announcement-reader");

    const written = await writeArtifact({
      database: requireDatabase(),
      artifactStore: requireStorage().store,
      ownerId,
      bytes: new TextEncoder().encode("# Existing\n\nParagraph one.\n\nParagraph two.\n"),
      title: "Existing announcements",
      kind: "markdown",
    });
    assert.equal(written.ok, true);
    if (!written.ok) return;
    const existingId = written.value.artifactId;
    await shareTo(existingId, reader.userId, "reader");
    const existingLink = await createLink(existingId);
    const opened = await openDraft({
      store: platforms.documents,
      artifactStore: platforms.artifactStore,
      artifactId: existingId,
      now: new Date(),
    });
    assert.equal(opened.ok, true);
    const ledger = await ensureBlocks({ store: platforms.documents, artifactId: existingId, tabId: MAIN_TAB_ID });
    assert.equal(ledger.ok, true);
    if (!ledger.ok) return;
    const block = ledger.value.find((row) => row.deletedAt === null);
    assert.ok(block);
    const existingAnnouncement = requireOk(
      await announceArtifactEdit(announcePorts, {
        ownerId,
        artifactId: existingId,
        kind: "markdown",
        target: { kind: "replace-block", blockId: block.blockId },
      }),
      "existing artifact announcement",
    );
    const ownerExistingLive = await snapshotOf(app, `/api/artifacts/${existingId}/generation/live`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(ownerExistingLive.snapshot.announcement?.announcementId, existingAnnouncement.announcementId);
    assert.equal(
      (await call(app, `/api/artifacts/${existingId}/generation/live`, { cookie: cookieOf(reader.userId) })).status,
      404,
      "a reader gets no announcement-only snapshot",
    );
    assert.equal(
      (await call(app, `/api/artifacts/${existingId}/generation/events`, { cookie: cookieOf(reader.userId) })).status,
      404,
      "a reader gets no announcement-only stream",
    );
    assert.equal(
      (await call(app, `/api/share/${existingLink.token}/generation`)).status,
      404,
      "the public link gets no announcement-only snapshot",
    );
    assert.equal(
      (await call(app, `/api/share/${existingLink.token}/generation/events`)).status,
      404,
      "the public stream gets no announcement-only event",
    );
    const ownerExistingStream = await openSse(
      await call(app, `/api/artifacts/${existingId}/generation/events`, { cookie: cookieOf(ownerId) }),
    );
    assert.equal(
      (await ownerExistingStream.next()).snapshot.announcement?.announcementId,
      existingAnnouncement.announcementId,
    );
    const renewedExisting = requireOk(
      await announceArtifactEdit(announcePorts, {
        ownerId,
        artifactId: existingId,
        kind: "markdown",
        target: { kind: "insert-block", afterBlockId: block.blockId },
      }),
      "renew existing artifact announcement",
    );
    assert.equal(
      (await ownerExistingStream.next()).snapshot.announcement?.announcementId,
      renewedExisting.announcementId,
      "the owner stream receives a new announcement while open",
    );
    await ownerExistingStream.cancel();

    const started = requireOk(
      await startGeneration(platforms, {
        ownerId,
        idempotencyKey: "announcement-privacy-session",
        kind: "markdown",
        title: "Shared session announcements",
        outline: [{ label: "A" }],
      }),
      "privacy session start",
    );
    await shareTo(started.artifactId, reader.userId, "reader");
    const sessionLink = await createLink(started.artifactId);
    const reservation = started.reservations[0];
    assert.ok(reservation);
    const sessionAnnouncement = requireOk(
      await announceArtifactEdit(announcePorts, {
        ownerId,
        artifactId: started.artifactId,
        kind: "markdown",
        target: { kind: "replace-block", blockId: reservation.id },
      }),
      "session announcement",
    );
    const ownerSessionLive = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(ownerId),
    });
    assert.equal(ownerSessionLive.snapshot.announcement?.announcementId, sessionAnnouncement.announcementId);
    assert.equal(ownerSessionLive.snapshot.generation?.sessionId, started.sessionId);
    const readerSessionLive = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(readerSessionLive.snapshot.generation?.sessionId, started.sessionId);
    assert.deepEqual(readerSessionLive.snapshot.generation?.reservations, []);
    assert.equal(readerSessionLive.snapshot.generation?.currentIntent, null);
    assert.equal(
      readerSessionLive.snapshot.announcement,
      null,
      "a reader sees the shared session but not the announcement",
    );
    const publicSession = await snapshotOf(app, `/api/share/${sessionLink.token}/generation`);
    assert.equal(publicSession.snapshot.generation?.sessionId, started.sessionId);
    assert.equal(
      publicSession.snapshot.announcement,
      null,
      "the public link sees the shared session but not the announcement",
    );

    const publicSessionStream = await openSse(await call(app, `/api/share/${sessionLink.token}/generation/events`));
    const publicInitial = await publicSessionStream.next();
    assert.equal(publicInitial.snapshot.generation?.sessionId, started.sessionId);
    assert.equal(publicInitial.snapshot.announcement, null);
    const readerSessionStream = await openSse(
      await call(app, `/api/artifacts/${started.artifactId}/generation/events`, { cookie: cookieOf(reader.userId) }),
    );
    const readerInitial = await readerSessionStream.next();
    assert.equal(readerInitial.snapshot.generation?.sessionId, started.sessionId);
    assert.deepEqual(readerInitial.snapshot.generation?.reservations, []);
    assert.equal(readerInitial.snapshot.generation?.currentIntent, null);
    assert.equal(readerInitial.snapshot.announcement, null);

    const renewedSession = requireOk(
      await announceArtifactEdit(announcePorts, {
        ownerId,
        artifactId: started.artifactId,
        kind: "markdown",
        target: { kind: "insert-block", afterBlockId: reservation.id },
      }),
      "renew session announcement",
    );
    assert.notEqual(renewedSession.announcementId, sessionAnnouncement.announcementId);
    await assert.rejects(
      () => publicSessionStream.next(160),
      /sse_read_timeout/,
      "public stream ignores announcement updates",
    );
    await assert.rejects(
      () => readerSessionStream.next(160),
      /sse_read_timeout/,
      "reader stream ignores announcement updates",
    );

    const delivered = requireOk(
      await deliverGenerationDocument(
        { store: platforms.store, documents: platforms.documents, artifactStore: platforms.artifactStore },
        {
          artifactId: started.artifactId,
          tabId: MAIN_TAB_ID,
          ownerId,
          authorKind: "agent",
          authorId: ownerId,
          baseSeq: 0,
          idempotencyKey: "announcement-privacy-deliver",
          ops: [{ op: "replace_block", blockId: reservation.id, markdown: "Contenido compartido" }],
          generation: { sessionId: started.sessionId },
        },
      ),
      "privacy session deliver",
    );
    assert.equal(delivered.generation.progressSeq, 1);
    const publicAfter = await publicSessionStream.next();
    assert.equal(publicAfter.snapshot.progressSeq, 1);
    assert.equal(publicAfter.snapshot.announcement, null);
    assert.equal(publicAfter.snapshot.shareable?.kind, "markdown");
    if (publicAfter.snapshot.shareable?.kind === "markdown")
      assert.equal(publicAfter.snapshot.shareable.text.includes("Contenido compartido"), true);
    const readerAfter = await readerSessionStream.next();
    assert.equal(readerAfter.snapshot.progressSeq, 1);
    assert.equal(readerAfter.snapshot.announcement, null);
    await publicSessionStream.cancel();
    await readerSessionStream.cancel();
  },
);
