import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { embedSessionCodes, embedSessions } from "../apps/api/src/adapters/postgres/db/embed-session-schema.ts";
import { user } from "../apps/api/src/adapters/postgres/db/schema.ts";
import {
  createEmbedSessions,
  EMBED_CODE_TTL_MS,
  EMBED_SESSION_TTL_MS,
} from "../apps/api/src/application/embed-sessions.ts";

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_FOLDER = join(PROJECT_ROOT, "drizzle");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const integration = (name: string, run: () => Promise<void>) => test(name, { timeout: 30_000 }, run);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function resolvedUser(sessions: ReturnType<typeof createEmbedSessions>, token: string): Promise<string | null> {
  return (await sessions.resolve(token))?.userId ?? null;
}

async function seedUser(
  database: Database,
  options: { status?: "active" | "deactivated"; banned?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const now = new Date();
  const values = {
    id,
    name: "Embed Owner",
    email: `embed-${id}@example.test`,
    emailVerified: true,
    status: options.status ?? "active",
    banned: options.banned ?? false,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof user.$inferInsert;
  await database.db.insert(user).values(values);
  return id;
}

let database: Database;
let admin: Pool;
let databaseName: string;

before(async () => {
  const raw = process.env.DATABASE_URL ?? "";
  const url = new URL(raw);
  assert.equal(LOOPBACK_HOSTS.has(url.hostname), true, "the test database must be a loopback PostgreSQL instance");
  assert.equal(
    decodeURIComponent(url.pathname.replace(/^\//, "")),
    "artiflow",
    "the test database must be the fixture",
  );

  admin = new Pool({ connectionString: raw, max: 1, connectionTimeoutMillis: 5000 });
  await admin.query("SELECT 1");
  databaseName = `artiflow_embed_sessions_test_${randomUUID().replaceAll("-", "")}`;
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const testUrl = new URL(raw);
  testUrl.pathname = `/${databaseName}`;
  database = createDatabase(testUrl.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS_FOLDER });
});

after(async () => {
  await database?.close().catch(() => undefined);
  await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
  await admin?.end().catch(() => undefined);
});

beforeEach(async () => {
  await database.pool.query('truncate table "embedSessionCodes", "embedSessions"');
});

integration("mint issues a high-entropy opaque code and exchange returns a session token", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  assert.equal(typeof code, "string");
  assert.equal(code.length, 43, "a 32 byte base64url value is 43 characters");
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(code, await sessions.mint(userId), "two mints do not repeat the code");

  const token = await sessions.exchange(code);
  assert.equal(typeof token, "string");
  assert.ok(token !== null);
  assert.equal(token.length, 43);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  const resolved = await sessions.resolve(token);
  assert.ok(resolved !== null);
  assert.equal(resolved.userId, userId);
  assert.equal(typeof resolved.id, "string");
  assert.ok(resolved.id.length > 0);
});

integration("the exchange stores only the sha256 of the code and the token", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  const token = await sessions.exchange(code);
  assert.ok(token !== null);

  const codeRows = await database.db.select().from(embedSessionCodes).where(eq(embedSessionCodes.userId, userId));
  assert.equal(codeRows.length, 0, "an exchanged code row is consumed");
  const sessionRows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, userId));
  assert.equal(sessionRows.length, 1);
  assert.equal(sessionRows[0]?.tokenHash, sha256Hex(token));
  assert.equal(sessionRows[0]?.tokenHash.length, 64);
  assert.equal(sessionRows[0]?.tokenHash.includes(token), false, "the raw token never reaches the row");
});

integration("a code is single use: the second exchange is refused", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  const first = await sessions.exchange(code);
  assert.ok(first !== null);
  const second = await sessions.exchange(code);
  assert.equal(second, null);
  assert.equal(await resolvedUser(sessions, first), userId);
});

integration("concurrent exchanges of the same code grant exactly one session", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  const [first, second] = await Promise.all([sessions.exchange(code), sessions.exchange(code)]);
  const granted = [first, second].filter((token): token is string => token !== null);
  assert.equal(granted.length, 1, "only one concurrent exchange wins");
  const sessionRows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, userId));
  assert.equal(sessionRows.length, 1);
});

integration("a code that has expired cannot be exchanged", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  await database.db
    .update(embedSessionCodes)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(embedSessionCodes.userId, userId));
  assert.equal(await sessions.exchange(code), null);
});

integration("a session that has expired no longer resolves", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const token = await sessions.exchange(await sessions.mint(userId));
  assert.ok(token !== null);
  const session = await sessions.resolve(token);
  assert.ok(session !== null);
  assert.equal(session.userId, userId);
  assert.deepEqual(await sessions.resolveById(session.id), session);
  await database.db
    .update(embedSessions)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(embedSessions.userId, userId));
  assert.equal(await sessions.resolve(token), null);
  assert.equal(await sessions.resolveById(session.id), null);
});

integration("the code and session carry the expected time to live", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const code = await sessions.mint(userId);
  const codeRows = await database.db.select().from(embedSessionCodes).where(eq(embedSessionCodes.userId, userId));
  assert.equal(codeRows.length, 1);
  const codeRow = codeRows[0];
  assert.ok(codeRow !== undefined);
  assert.ok(
    Math.abs(codeRow.expiresAt.getTime() - codeRow.createdAt.getTime() - EMBED_CODE_TTL_MS) <= 5000,
    "the code carries the expected time to live",
  );

  const token = await sessions.exchange(code);
  assert.ok(token !== null);
  const sessionRows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, userId));
  const sessionRow = sessionRows[0];
  assert.ok(sessionRow !== undefined);
  assert.ok(
    Math.abs(sessionRow.expiresAt.getTime() - sessionRow.createdAt.getTime() - EMBED_SESSION_TTL_MS) <= 5000,
    "the session carries the expected time to live",
  );
});

integration("sessions are bound to origin and purpose, not to an artifact", async () => {
  const firstOrigin = createEmbedSessions(database.db, "https://one.example");
  const secondOrigin = createEmbedSessions(database.db, "https://two.example");
  const userId = await seedUser(database);

  const code = await firstOrigin.mint(userId);
  assert.equal(await secondOrigin.exchange(code), null, "a code minted for one origin is not exchanged by another");
  const token = await firstOrigin.exchange(code);
  assert.ok(token !== null);

  const rows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, userId));
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.ok(row !== undefined);
  assert.equal(row.origin, "https://one.example");
  assert.equal(row.purpose, "embed");
  assert.equal("artifactId" in row, false, "the session row has no artifact binding");

  assert.equal(await secondOrigin.resolve(token), null, "another origin cannot resolve the session");
  const session = await firstOrigin.resolve(token);
  assert.ok(session !== null);
  assert.equal(session.userId, userId);
  assert.equal(await secondOrigin.resolveById(session.id), null, "another origin cannot resolve the session by id");
  assert.deepEqual(await firstOrigin.resolveById(session.id), session);
});

integration("resolve refuses a deactivated user", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const token = await sessions.exchange(await sessions.mint(userId));
  assert.ok(token !== null);
  const session = await sessions.resolve(token);
  assert.ok(session !== null);
  assert.equal(session.userId, userId);
  assert.deepEqual(await sessions.resolveById(session.id), session);

  await database.db.update(user).set({ status: "deactivated" }).where(eq(user.id, userId));
  assert.equal(await sessions.resolve(token), null);
  assert.equal(await sessions.resolveById(session.id), null);
});

integration("resolve refuses a banned user", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const token = await sessions.exchange(await sessions.mint(userId));
  assert.ok(token !== null);
  const session = await sessions.resolve(token);
  assert.ok(session !== null);
  assert.equal(session.userId, userId);
  assert.deepEqual(await sessions.resolveById(session.id), session);

  await database.db.update(user).set({ banned: true }).where(eq(user.id, userId));
  assert.equal(await sessions.resolve(token), null);
  assert.equal(await sessions.resolveById(session.id), null);
});

integration("revoke invalidates sessions and pending codes for the user", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const other = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);
  const otherUserId = await seedUser(database);

  const pendingCode = await sessions.mint(userId);
  const token = await sessions.exchange(await sessions.mint(userId));
  assert.ok(token !== null);
  const otherToken = await other.exchange(await other.mint(otherUserId));
  assert.ok(otherToken !== null);

  const revokedSession = await sessions.resolve(token);
  assert.ok(revokedSession !== null);
  await sessions.revoke(userId);
  assert.equal(await sessions.resolve(token), null, "a revoked session no longer resolves");
  assert.equal(await sessions.resolveById(revokedSession.id), null, "a revoked session no longer resolves by id");
  assert.equal(await sessions.exchange(pendingCode), null, "a pending code is revoked with the user");
  assert.equal(await resolvedUser(other, otherToken), otherUserId, "another user's sessions survive");

  const userIdRows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, userId));
  assert.equal(userIdRows.length, 0);
  const codeRows = await database.db.select().from(embedSessionCodes).where(eq(embedSessionCodes.userId, userId));
  assert.equal(codeRows.length, 0);
});

integration("the next mint sweeps expired codes and sessions", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const expiredUser = await seedUser(database);
  const activeUser = await seedUser(database);

  const code = await sessions.mint(expiredUser);
  await database.db
    .update(embedSessionCodes)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(embedSessionCodes.userId, expiredUser));
  assert.equal(code.length > 0, true);

  const staleToken = await sessions.exchange(await sessions.mint(expiredUser));
  assert.ok(staleToken !== null);
  await database.db
    .update(embedSessions)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(embedSessions.userId, expiredUser));

  const activeToken = await sessions.exchange(await sessions.mint(activeUser));
  assert.ok(activeToken !== null);

  const codeRows = await database.db.select().from(embedSessionCodes).where(eq(embedSessionCodes.userId, expiredUser));
  assert.equal(codeRows.length, 0, "the expired code row is swept");
  const sessionRows = await database.db.select().from(embedSessions).where(eq(embedSessions.userId, expiredUser));
  assert.equal(sessionRows.length, 0, "the expired session row is swept");
  assert.equal(await resolvedUser(sessions, activeToken), activeUser, "the live session survives the sweep");
});

integration("resolve returns null for an unknown token", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  assert.equal(await sessions.resolve("not-a-real-token"), null);
  assert.equal(await sessions.resolveById(randomUUID()), null);
  assert.equal(await sessions.resolveById("not-a-uuid"), null);
  assert.equal(await sessions.exchange("not-a-real-code"), null);
});

integration("resolveById returns the session record for a live session of the same scope", async () => {
  const sessions = createEmbedSessions(database.db, "https://embed.example");
  const userId = await seedUser(database);

  const token = await sessions.exchange(await sessions.mint(userId));
  assert.ok(token !== null);
  const resolved = await sessions.resolve(token);
  assert.ok(resolved !== null);
  assert.equal(resolved.userId, userId);
  assert.deepEqual(await sessions.resolveById(resolved.id), { id: resolved.id, userId });
  assert.equal(await sessions.resolveById(randomUUID()), null);
});
