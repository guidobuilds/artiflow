import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import type { SceneOperation } from "@artiflow/domain/scene-operations";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Hono } from "hono";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { artifactPublicLinks, artifactShares } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { postgresGenerationPorts } from "../apps/api/src/adapters/postgres/generation-service.ts";
import { deliverGenerationScene } from "../apps/api/src/application/generation/scene-delivery.ts";
import { startGeneration, updateGeneration } from "../apps/api/src/application/generation/service.ts";
import { applyOperations } from "../apps/api/src/application/documents/service.ts";
import { createGenerationLiveApp, type GenerationLiveOptions } from "../apps/api/src/routes/generation-live.ts";
import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import { createShareViewerApp } from "../apps/api/src/routes/sharing.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount } from "./helpers/trusted-accounts.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SKIP = DATABASE_URL ? false : "DATABASE_URL missing; run with --env-file=test/integration-config.example";
const ORIGIN = "http://127.0.0.1:5173";
const HOSTILE = `<img src=x onerror=alert(1)>`;
const PRIVATE_X = -4321;

const { store } = memoryStore();
let admin: Pool;
let database: Database;
let databaseName = "";
let live: Hono;
let scene: Hono;
let share: Hono;
let owner = "";
let reader = "";
let stranger = "";

const auth = {
  api: {
    getSession: async ({ headers }: { headers: Headers }) => {
      const id = headers.get("x-test-user");
      return id === null ? null : { user: { id }, session: { id: `session-${id}`, userId: id } };
    },
  },
} as unknown as GenerationLiveOptions["auth"];

const portsOf = () => postgresGenerationPorts({ database, artifactStore: store });

before(async () => {
  if (SKIP) return;
  databaseName = `artiflow_gencanvas_test_${randomBytes(6).toString("hex")}`;
  admin = new Pool({ connectionString: DATABASE_URL });
  await admin.query(`create database ${escapeIdentifier(databaseName)}`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${databaseName}`;
  const pool = new Pool({ connectionString: url.href });
  await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  await pool.end();
  database = createDatabase(url.href);
  owner = (await seedTrustedAccount(database)).userId;
  reader = (await seedTrustedAccount(database)).userId;
  stranger = (await seedTrustedAccount(database)).userId;
  live = createGenerationLiveApp({ database, store, auth, publicOrigin: ORIGIN });
  scene = createSceneApp({ database, store, auth, publicOrigin: ORIGIN } as Parameters<typeof createSceneApp>[0]);
  share = createShareViewerApp({ database, store });
});

after(async () => {
  if (SKIP) return;
  await database?.close();
  await admin?.query(`drop database if exists ${escapeIdentifier(databaseName)} with (force)`);
  await admin?.end();
});

const linkTo = async (artifactId: string, pinnedRevisionId?: string): Promise<string> => {
  const token = randomBytes(32).toString("base64url");
  await database.db.insert(artifactPublicLinks).values({
    artifactId,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    ...(pinnedRevisionId === undefined ? {} : { pinnedRevisionId }),
  });
  return token;
};

const startCanvas = async () => {
  const placement = (x: number) => ({ pageId: "page-1", x, y: 0, w: 1280, h: 800 });
  const started = await startGeneration(portsOf(), {
    ownerId: owner,
    idempotencyKey: `start-${randomUUID()}`,
    kind: "canvas",
    title: "Flow",
    outline: [
      { label: "Home", placement: placement(0) },
      { label: HOSTILE, placement: placement(1400) },
    ],
  });
  assert.equal(started.ok, true);
  if (!started.ok) assert.fail("unreachable");
  const { artifactId, sessionId, reservations } = started.value;
  const [first, second] = reservations;
  assert.ok(first && second);
  await database.db
    .insert(artifactShares)
    .values({ artifactId, sharedWithUserId: reader, grantedByUserId: owner } as typeof artifactShares.$inferInsert);
  const deliver = async (id: string, x: number, baseSeq: number) => {
    const result = await deliverGenerationScene(portsOf(), {
      artifactId,
      ownerId: owner,
      authorKind: "agent",
      authorId: owner,
      baseSeq,
      idempotencyKey: `deliver-${randomUUID()}`,
      ops: [
        {
          op: "add_frame",
          frame: { id, name: "Home", ...placement(x), page: "page-1", mode: "fixed", html: "<!doctype html><p>Hi</p>" },
        } as unknown as SceneOperation,
      ],
      generation: { sessionId },
    });
    assert.equal("ok" in result && result.ok, true, JSON.stringify(result));
  };
  return { artifactId, first, second, deliver };
};

const withdraw = (artifactId: string, body: unknown, user: string | null, headers: Record<string, string> = {}) =>
  live.request(`/api/artifacts/${artifactId}/generation/withdraw`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...(user === null ? {} : { "x-test-user": user }),
      ...headers,
    },
    body: JSON.stringify(body),
  });

const bodyFor = (reservationId: string) => ({ reservationId, idempotencyKey: `key-${randomUUID()}` });

test("only the owner, from the dashboard, can remove a reserved screen", { skip: SKIP }, async () => {
  const { artifactId, first } = await startCanvas();
  const body = bodyFor(first.id);
  const statusOf = async (reply: Response | Promise<Response>) => (await reply).status;
  assert.equal(await statusOf(withdraw(artifactId, body, owner, { origin: "https://elsewhere.test" })), 403);
  assert.equal(await statusOf(withdraw(artifactId, body, owner, { "content-type": "text/plain" })), 415);
  assert.equal(await statusOf(withdraw(artifactId, body, null)), 401);
  assert.equal(await statusOf(withdraw(artifactId, body, stranger)), 404);
  assert.equal(await statusOf(withdraw(artifactId, body, reader)), 403);
  assert.equal(await statusOf(withdraw(artifactId, { reservationId: first.id }, owner)), 400);
  const noOrigin = createGenerationLiveApp({ database, store, auth });
  const unconfigured = await noOrigin.request(`/api/artifacts/${artifactId}/generation/withdraw`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": owner },
    body: JSON.stringify(body),
  });
  assert.equal(unconfigured.status, 403, "a server without a known origin refuses the write");
});

test("removing a screen answers with the new state and a delivered screen refuses", { skip: SKIP }, async () => {
  const { artifactId, first, second, deliver } = await startCanvas();
  const body = bodyFor(second.id);
  const removed = await withdraw(artifactId, body, owner);
  assert.equal(removed.status, 200);
  const snapshot = (await removed.json()) as { generation: { reservations: { id: string; state: string }[] } };
  assert.equal(snapshot.generation.reservations.find(({ id }) => id === second.id)?.state, "withdrawn");
  assert.equal((await withdraw(artifactId, body, owner)).status, 200, "repeating the same request is safe");
  await deliver(first.id, 0, 0);
  const late = await withdraw(artifactId, bodyFor(first.id), owner);
  assert.equal(late.status, 409);
});

test("readers and the public link see deliveries and never the private draft", { skip: SKIP }, async () => {
  const { artifactId, first, second, deliver } = await startCanvas();
  const token = await linkTo(artifactId);
  await deliver(first.id, 0, 0);
  const edited = await applyOperations({
    store: portsOf().documents,
    artifactStore: store,
    artifactId,
    authorKind: "person",
    authorId: owner,
    baseSeq: 1,
    idempotencyKey: `private-${randomUUID()}`,
    ops: [{ op: "update_frame", id: first.id, props: { x: PRIVATE_X } } as never],
    now: new Date(),
  });
  assert.equal(edited.ok, true, JSON.stringify(edited));

  const published = await scene.request(`/api/artifacts/${artifactId}/published`, {
    headers: { "x-test-user": reader },
  });
  const publishedText = await published.text();
  assert.equal(published.status, 200, publishedText);
  assert.equal(publishedText.includes(first.id), true);
  assert.equal(publishedText.includes(String(PRIVATE_X)), false);

  const page = await share.request(`/share/${token}`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /id="share-live-config"/);
  assert.equal(html.includes(first.id), true, "the delivered screen is in the first paint");
  assert.equal(html.includes(second.id), false, "a pending reservation is never disclosed publicly");
  assert.equal(html.includes(String(PRIVATE_X)), false);

  const fragment = await live.request(`/api/share/${token}/generation/fragment`);
  const parts = (await fragment.json()) as { surface: string; current: boolean; shareableSeq: number };
  assert.equal(fragment.status, 200);
  assert.equal(parts.current, true);
  assert.equal(parts.shareableSeq, 1);
  assert.equal(parts.surface.includes(`data-frame-id="${first.id}"`), true);
  assert.equal(parts.surface.includes(`data-reservation-id="${second.id}"`), false, "reservations stay private");
  assert.equal(parts.surface.includes("data-reservation-id"), false, "no reservation placeholder is delivered");
  assert.equal(parts.surface.includes(HOSTILE), false);
  assert.equal(parts.surface.includes(String(PRIVATE_X)), false);
});

test("a pinned link stays on its version and a revoked link serves nothing", { skip: SKIP }, async () => {
  const { artifactId, first, deliver } = await startCanvas();
  const revision = await database.pool.query<{ id: string }>(
    `select "id" from "artifactRevisions" where "artifactId" = $1`,
    [artifactId],
  );
  const pinned = await linkTo(artifactId, revision.rows[0]!.id);
  const open = await linkTo(artifactId);
  await deliver(first.id, 0, 0);
  const html = await (await share.request(`/share/${pinned}`)).text();
  assert.equal(html.includes("share-live-config"), false);
  assert.equal(html.includes(first.id), false);
  assert.equal((await live.request(`/api/share/${pinned}/generation/fragment`)).status, 404);
  assert.equal((await live.request(`/api/share/${open}/generation/fragment`)).status, 200);
  await database.pool.query(`update "artifactPublicLinks" set "revokedAt" = now() where "artifactId" = $1`, [
    artifactId,
  ]);
  assert.equal((await live.request(`/api/share/${open}/generation/fragment`)).status, 404);
  assert.equal((await share.request(`/share/${open}`)).status, 404);
});

test("a closed session keeps the delivered screens without placeholders or live code", { skip: SKIP }, async () => {
  const { artifactId, first, second, deliver } = await startCanvas();
  const token = await linkTo(artifactId);
  await deliver(first.id, 0, 0);
  const closed = await updateGeneration(portsOf(), {
    ownerId: owner,
    target: { artifactId },
    idempotencyKey: `cancel-${randomUUID()}`,
    mutation: { kind: "cancel" },
  });
  assert.equal(closed.ok, true);
  const html = await (await share.request(`/share/${token}`)).text();
  assert.equal(html.includes(first.id), true);
  assert.equal(html.includes(second.id), false);
  assert.equal(html.includes("share-live-config"), false);
});
