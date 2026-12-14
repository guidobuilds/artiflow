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
import type { McpClaims } from "@artiflow/mcp-server/claims";
import type { McpBearerVerifier } from "../apps/api/src/http/bearer.ts";
import type { createAuth } from "../apps/api/src/auth.ts";
import { createGenerationV1App } from "../apps/api/src/routes/v1/generation.ts";
import { createGenerationLiveApp } from "../apps/api/src/routes/generation-live.ts";
import { createShareViewerApp, createSharingApp } from "../apps/api/src/routes/sharing.ts";
import { createLibraryApp } from "../apps/api/src/routes/library.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import { MAIN_TAB_ID, applyOperations, openDraft, publish } from "../apps/api/src/domain/documents/service.ts";
import { deliverGenerationDocument } from "../apps/api/src/domain/generation/delivery.ts";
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
    assert.equal(ownerRead.snapshot.progressSeq, 1);
    assert.equal(ownerRead.snapshot.shareableSeq, 1);
    assert.equal(ownerRead.snapshot.shareable.kind, "markdown");
    if (ownerRead.snapshot.shareable.kind !== "markdown") assert.fail("expected markdown shareable");
    assert.equal(ownerRead.snapshot.shareable.text.includes("Contenido B compartido"), true);
    assert.equal(ownerRead.snapshot.shareable.text.includes("PRIVADO HUMANO A"), false);
    assert.equal(ownerRead.snapshot.shareable.text.includes("> [!pending] A"), true);
    assert.equal("draftSeq" in ownerRead.snapshot.generation, false);
    assert.equal("publishedSeq" in ownerRead.snapshot.generation, false);
    assert.equal(JSON.stringify(ownerRead.snapshot).includes("PRIVADO HUMANO A"), false);
    assert.deepEqual(
      ownerRead.snapshot.generation.reservations.map((reservation) => [reservation.id, reservation.state]),
      [
        [a.id, "pending"],
        [b.id, "completed"],
      ],
    );
    for (const account of [editor, commenter, reader]) {
      const read = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
        cookie: cookieOf(account.userId),
      });
      assert.deepEqual(read.snapshot, ownerRead.snapshot);
    }
    const bearerRead = await snapshotOf(app, `/api/artifacts/${started.artifactId}/generation/live`, {
      bearer: `${reader.userId}|artifacts:read`,
    });
    assert.deepEqual(bearerRead.snapshot, ownerRead.snapshot);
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
    assert.deepEqual(publicRead.snapshot, ownerRead.snapshot);
    assert.equal(publicRead.response.headers.get("cache-control"), "no-store");
    assert.equal(publicRead.response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(JSON.stringify(publicRead.snapshot).includes("PRIVADO HUMANO A"), false);
    const fragment = await call(app, `/api/share/${link.token}/generation/fragment`);
    assert.equal(fragment.status, 200);
    assert.equal(fragment.headers.get("cache-control"), "no-store");
    const fragmentBody = (await fragment.json()) as { progressSeq: number; shareableSeq: number; html: string };
    assert.equal(fragmentBody.shareableSeq, publicRead.snapshot.shareableSeq);
    assert.equal((fragmentBody as { current?: boolean }).current, true, "an active session's shareable is current");
    assert.equal(fragmentBody.html.includes("Contenido B compartido"), true);
    assert.equal(fragmentBody.html.includes("PRIVADO HUMANO A"), false, "the fragment never carries the private draft");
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
    assert.deepEqual(rotatedRead.snapshot, ownerRead.snapshot);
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
    assert.deepEqual(initial2.snapshot, initial1.snapshot);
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
    assert.deepEqual(intentEvent1.snapshot.generation.currentIntent, {
      label: "Escribiendo A",
      reservationId: a.id,
    });
    assert.deepEqual(intentEvent2.snapshot, intentEvent1.snapshot);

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
      assert.deepEqual(event2.snapshot, event1.snapshot);
      assert.equal(JSON.stringify(event1.snapshot).includes("PRIVADO STREAM"), false);
      lastEvent1 = event1;
      lastEvent2 = event2;
    }
    assert.deepEqual(ids, [0, 1, 2, 3, 4]);
    if (!lastEvent1 || !lastEvent2) assert.fail("no final event");
    assert.equal(lastEvent1.id, "4");
    assert.equal(lastEvent1.snapshot.progressSeq, 4);
    assert.equal(lastEvent1.snapshot.shareableSeq, 3);
    assert.equal(lastEvent1.snapshot.generation.status, "completed");
    assert.equal(lastEvent1.snapshot.generation.activity, "idle");
    assert.equal(
      lastEvent1.snapshot.generation.reservations.every((reservation) => reservation.state === "completed"),
      true,
    );
    if (lastEvent1.snapshot.shareable.kind === "markdown") {
      for (const text of ["Contenido A", "Contenido B", "Contenido C", "Contenido D"]) {
        assert.equal(lastEvent1.snapshot.shareable.text.includes(text), true, text);
      }
      assert.equal(lastEvent1.snapshot.shareable.text.includes("PRIVADO STREAM"), false);
      assert.equal(lastEvent1.snapshot.shareable.text.includes("[!pending]"), false);
    }
    assert.deepEqual(lastEvent2.snapshot, lastEvent1.snapshot);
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
    assert.equal(resync.snapshot.generation.status, "completed");
    if (resync.snapshot.shareable.kind === "markdown") {
      assert.equal(resync.snapshot.shareable.text.includes("Contenido ra"), true);
      assert.equal(resync.snapshot.shareable.text.includes("Contenido rb"), true);
      assert.equal(resync.snapshot.shareable.text.includes("[!pending]"), false);
    }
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
    const liveApp = mountLive();
    const liveRead = await snapshotOf(liveApp, `/api/artifacts/${started.artifactId}/generation/live`, {
      cookie: cookieOf(reader.userId),
    });
    assert.equal(liveRead.snapshot.shareable.kind, "markdown");
    if (liveRead.snapshot.shareable.kind !== "markdown") return;
    const shareableText = liveRead.snapshot.shareable.text;
    assert.equal(shareableText.includes("Contenido B"), true);
    assert.equal(shareableText.includes("PRIVADO DOCUMENTO A"), false);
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
    }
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
    assert.equal(activeLive.snapshot.shareable.kind, "markdown");
    if (activeLive.snapshot.shareable.kind !== "markdown") return;
    const activeReaderDoc = await call(editing, `/api/artifacts/${activePublishedStart.artifactId}/document`, {
      cookie: cookieOf(activeReader.userId),
    });
    assert.equal(activeReaderDoc.status, 200);
    const activeReaderBody = (await activeReaderDoc.json()) as { text: string; readOnly?: boolean };
    assert.equal(activeReaderBody.text, activeLive.snapshot.shareable.text);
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
    assert.equal(activeClosedBody.text, activeLive.snapshot.shareable.text);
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
