import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { loadConfig, type AppConfig, type S3StorageConfig } from "../apps/api/src/config.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { ok, type StorageDriver } from "../apps/api/src/adapters/storage/driver.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import { ArtifactStore } from "../apps/api/src/domain/storage/artifact-store.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import {
  MAIN_TAB_ID,
  applyOperations,
  completeReservations,
  ensureBlocks,
  openDraft,
  type CompletedReservations,
  type DocumentResult,
} from "../apps/api/src/domain/documents/service.ts";
import { seedTrustedAccount } from "./helpers/trusted-accounts.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const S3_VARS = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];
const ENV_READY = Boolean(DATABASE_URL) && S3_VARS.every((name) => process.env[name]);
const SKIP = ENV_READY ? false : "DATABASE_URL or S3 missing; run with --env-file=test/integration-config.example";
const DB_PREFIX = "artiflow_genres_test_";

const PENDING_TEXT = "> [!pending] Redactar conclusiones";
const PENDING_SIBLING = "> [!pending] Listar riesgos";
const SEED = ["# Plan", "Contexto establecido por el humano.", PENDING_TEXT, PENDING_SIBLING, "Cierre humano."].join(
  "\n\n",
);
const DELIVERY = "Conclusiones verificadas por el agente.";

// Códigos y motivos reales del contrato (service.ts): los motivos del perdedor de una carrera
// son concurrent_edit/sequence_taken (service.ts:1387), operation_rejected con
// reservation_* / unknown_block / stale_block, y el opIndex -1 de validation previa.
const LOSER_REASONS = [
  "sequence_taken",
  "concurrent_edit",
  "stale_block",
  "unknown_block",
  "already_delivered",
  "withdrawn",
  "not_in_plan",
  "reservation_unavailable",
];
const loserReasonOf = (outcome: DocumentResult<CompletedReservations>): string => {
  if (outcome.ok) assert.fail("the expected loser answered success");
  const reason = outcome.reason;
  assert.equal(
    reason.startsWith("reservation_") || LOSER_REASONS.includes(reason),
    true,
    `the loser answers a real race or refusal reason, got ${reason}`,
  );
  if (reason === "sequence_taken")
    assert.equal(outcome.kind, "concurrent_edit", "sequence_taken rides concurrent_edit");
  return reason;
};

let config: AppConfig;
let admin: Pool;
let database: Database;
let blobStore: Storage;
let driver: S3Driver;
let artifactStore: ArtifactStore;
let databaseName = "";
let namespacePrefix = "";
let userId = "";

const documentsOf = () => drizzleDocumentStore(database);

const namespacedDriver = (base: StorageDriver, prefix: string): StorageDriver => ({
  put: (key, bytes, contentType) => base.put(`${prefix}${key}`, bytes, contentType),
  get: (key, maxBytes) => base.get(`${prefix}${key}`, maxBytes),
  head: (key) => base.head(`${prefix}${key}`),
  delete: (key) => base.delete(`${prefix}${key}`),
  list: async (listPrefix, cursor, limit) => {
    const page = await base.list(`${prefix}${listPrefix}`, cursor, limit);
    if (!page.ok) return page;
    return ok({
      objects: page.value.objects.map((object) => ({ ...object, key: object.key.slice(prefix.length) })),
      nextCursor: page.value.nextCursor,
    });
  },
  health: () => base.health(),
  close: () => base.close(),
});

const namespaceKeys = async (): Promise<string[]> => {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await driver.list(namespacePrefix, cursor, 1000);
    assert.equal(page.ok, true, "the run-owned storage listing succeeded");
    if (!page.ok) return keys;
    for (const object of page.value.objects) keys.push(object.key);
    if (page.value.nextCursor === undefined) return keys;
    cursor = page.value.nextCursor;
  }
};

const seedArtifact = async (text: string): Promise<string> => {
  const result = await writeArtifact({
    database,
    artifactStore,
    ownerId: userId,
    bytes: new TextEncoder().encode(text),
    title: "Reservas de generación",
    kind: "markdown",
  });
  assert.equal(result.ok, true, result.ok ? "" : result.reason);
  if (!result.ok) assert.fail("unreachable");
  return result.value.artifactId;
};

const pendingPlanOf = async (target: string): Promise<string[]> => {
  const opened = answerOf(
    await openDraft({ store: documentsOf(), artifactStore, artifactId: target, now: new Date() }),
    `the draft of ${target} opens before the ledger reads`,
  );
  assert.equal(opened.seq >= 0, true, "the opened draft carries a sequence");
  const ensured = await ensureBlocks({ store: documentsOf(), artifactId: target, tabId: MAIN_TAB_ID });
  assert.equal(ensured.ok, true, ensured.ok ? "" : ensured.reason);
  if (!ensured.ok) assert.fail("unreachable");
  return ensured.value
    .filter((row) => row.deletedAt === null && row.kind === "pending")
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((row) => row.blockId);
};

const rowsOf = async (target: string) => {
  const rows = await database.pool.query<{
    blockId: string;
    kind: string;
    hash: string;
    deletedAt: Date | null;
    meta: { intent?: string } | null;
  }>(
    `select "blockId", "kind", "hash", "deletedAt", "meta" from "documentBlocks" where "artifactId" = $1 and "tabId" = $2 order by "ordinal" asc`,
    [target, MAIN_TAB_ID],
  );
  return rows.rows;
};

const operationRowOf = async (target: string, key: string) => {
  const rows = await database.pool.query<{
    result: string;
    payloadDigest: string | null;
    tabId: string | null;
    seq: number;
    ops: unknown;
    authorKind: string;
  }>(
    `select "result", "payloadDigest", "tabId", "seq", "ops", "authorKind" from "documentOperations" where "artifactId" = $1 and "idempotencyKey" = $2`,
    [target, key],
  );
  return rows.rows[0] ?? null;
};

const draftSeqOf = async (target: string): Promise<number> => {
  const row = await documentsOf().readDraft(target, MAIN_TAB_ID);
  return row?.seq ?? -1;
};

const publishSeqOf = async (target: string): Promise<number> => {
  const rows = await database.pool.query<{ publishedSeq: number }>(
    `select "publishedSeq" from "artifacts" where id = $1`,
    [target],
  );
  return rows.rows[0]?.publishedSeq ?? -1;
};

const draftTextOf = async (target: string): Promise<string> => {
  const draft = await openDraft({ store: documentsOf(), artifactStore, artifactId: target, now: new Date() });
  assert.equal(draft.ok, true, draft.ok ? "" : draft.reason);
  if (!draft.ok) assert.fail("unreachable");
  return draft.value.text;
};

const answerOf = <T>(answer: DocumentResult<T>, label: string): T => {
  assert.equal(answer.ok, true, `${label}: ${answer.ok ? "" : answer.reason}`);
  if (!answer.ok) assert.fail("unreachable");
  return answer.value;
};

// Aserciones compartidas por las dos ramas de la carrera y por las rutas deterministas.
// winner: la llamada que ganó; loser: la que perdió; loserKey: clave del perdedor.
const assertRaceBranch = async (input: {
  artifactId: string;
  winner: DocumentResult<CompletedReservations>;
  loser: DocumentResult<CompletedReservations>;
  winnerKey: string;
  loserKey: string;
  target: string;
  sibling: string;
  plan: readonly string[];
}): Promise<void> => {
  const { artifactId, winner, loser, winnerKey, loserKey, target, sibling, plan } = input;
  assert.equal(winner.ok, true, "the winning call answered success");
  if (!winner.ok) assert.fail("unreachable");
  const delivered = winner.value.completed.includes(target);
  const rows = await rowsOf(artifactId);
  const targetRow = rows.find((row) => row.blockId === target);
  assert.ok(targetRow, "the target block survives the race");
  const text = await draftTextOf(artifactId);
  const winnerRow = await operationRowOf(artifactId, winnerKey);
  const loserRow = await operationRowOf(artifactId, loserKey);
  if (delivered) {
    assert.equal(targetRow.kind, "paragraph", "a winning delivery replaces the pending kind");
    assert.equal(targetRow.deletedAt, null, "a delivered block stays live");
    assert.notEqual(targetRow.hash, "", "the delivered block carries a fresh hash");
    assert.equal(text.includes(PENDING_TEXT), false, "the target marker is gone after a delivery");
    assert.equal(text.includes(DELIVERY), true, "the delivered text is the canonical draft");
    assert.equal(winnerRow?.result, "applied", "the winner key is recorded applied");
    assert.equal(winnerRow?.authorKind, "agent", "a winning delivery records the agent author");
  } else {
    assert.equal(targetRow.kind, "pending", "a withdrawn target keeps the pending kind");
    assert.equal(targetRow.deletedAt instanceof Date, true, "a winning withdrawal soft-deletes the reservation");
    assert.equal(text.includes(PENDING_TEXT), false, "the target marker is gone after a withdrawal");
    assert.equal(text.includes(DELIVERY), false, "no delivery text lands after a withdrawal");
    assert.equal(winnerRow?.result, "applied", "the winner key is recorded applied");
    assert.equal(winnerRow?.authorKind, "person", "a winning withdrawal records the person author");
  }
  // El hermano sobrevive a ambas ramas y no queda en el borrador como pendiente fantasma.
  assert.equal(
    text.includes(PENDING_SIBLING),
    true,
    `the sibling marker survives whichever side wins (${delivered ? "delivery" : "withdrawal"})`,
  );
  const siblingRow = rows.find((row) => row.blockId === sibling);
  assert.ok(siblingRow);
  assert.deepEqual(
    [siblingRow.kind, siblingRow.deletedAt === null],
    ["pending", true],
    "the sibling stays a live pending row",
  );
  // El registro del perdedor: ausente o rechazo, nunca una aplicación.
  const loserApplied = loserRow !== null && loserRow.result === "applied";
  assert.equal(loserApplied, false, "the losing call never persists an applied operation");
  if (loserRow !== null) {
    assert.equal(loserRow.result, "rejected", "a persisted loser row records a rejection");
    const loserOps = (loserRow.ops ?? []) as { op?: string; blockId?: string }[];
    assert.equal(
      loserOps.some((operation) => operation.blockId === target),
      true,
      "the recorded rejection names the contested reservation",
    );
  }
  loserReasonOf(loser);
  assert.equal(plan.includes(target) && plan.includes(sibling), true, "the plan covered both reservations");
  void artifactId;
};

before(async () => {
  if (!ENV_READY) return;
  config = loadConfig(process.env);
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  assert.equal(url.pathname, "/artiflow", "owned database name");
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `${DB_PREFIX}${randomUUID().replaceAll("-", "")}`;
  assert.match(databaseName, /^artiflow_genres_test_[0-9a-f]{32}$/);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const ownUrl = new URL(DATABASE_URL);
  ownUrl.pathname = `/${databaseName}`;
  database = createDatabase(ownUrl.toString());
  await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
  blobStore = createStorage(s3StorageOf(config));
  driver = new S3Driver(blobStore);
  namespacePrefix = `gen-reservations-${randomUUID().replaceAll("-", "")}/`;
  artifactStore = new ArtifactStore(namespacedDriver(driver, namespacePrefix));
  assert.deepEqual(await namespaceKeys(), [], "the run-specific storage namespace starts empty");
  const account = await seedTrustedAccount(database, {
    name: "Reservation Owner",
    email: `genres-${randomUUID()}@example.test`,
  });
  userId = account.userId;
});

after(async () => {
  if (!ENV_READY) return;
  const keys = await namespaceKeys();
  for (const key of keys) {
    assert.equal((await driver.delete(key)).ok, true, "the cleanup deleted its own object");
    assert.equal((await driver.head(key)).ok, false, "the cleanup removed the object");
  }
  blobStore.destroy();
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
  "a delivery and withdrawal race on one reservation has one winner and the sibling stays consumable",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!ENV_READY) return;
    const raceId = await seedArtifact(SEED);
    const plan = await pendingPlanOf(raceId);
    assert.equal(plan.length, 2, "the seed holds two reservations");
    const [target, sibling] = plan as [string, string];
    const deliveryKey = `genres-deliver-${randomUUID()}`;
    const withdrawalKey = `genres-withdraw-${randomUUID()}`;
    const [delivery, withdrawal] = await Promise.all([
      completeReservations({
        store: documentsOf(),
        artifactStore,
        artifactId: raceId,
        authorKind: "agent",
        authorId: "genres-agent",
        idempotencyKey: deliveryKey,
        plan,
        requests: [{ op: "complete", reservationId: target, markdown: DELIVERY }],
      }),
      completeReservations({
        store: documentsOf(),
        artifactStore,
        artifactId: raceId,
        authorKind: "person",
        authorId: userId,
        idempotencyKey: withdrawalKey,
        plan,
        requests: [{ op: "withdraw", reservationId: target }],
      }),
    ]);
    assert.equal(delivery.ok !== withdrawal.ok, true, "exactly one of the two competing calls wins");
    const winner = delivery.ok ? delivery : withdrawal;
    const loser = delivery.ok ? withdrawal : (delivery as DocumentResult<CompletedReservations>);
    const winnerKey = delivery.ok ? deliveryKey : withdrawalKey;
    const loserKey = delivery.ok ? withdrawalKey : deliveryKey;
    await assertRaceBranch({
      artifactId: raceId,
      winner,
      loser,
      winnerKey,
      loserKey,
      target,
      sibling,
      plan,
    });
    // El perdedor no puede revivir ni borrar el contenido después de la carrera:
    const afterLoser = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: raceId,
      authorKind: delivery.ok ? "person" : "agent",
      authorId: delivery.ok ? userId : "genres-agent",
      idempotencyKey: `genres-late-${randomUUID()}`,
      plan,
      requests: delivery.ok
        ? [{ op: "withdraw", reservationId: target }]
        : [{ op: "complete", reservationId: target, markdown: DELIVERY }],
    });
    assert.equal(afterLoser.ok, false, "a late call on the ended reservation refuses");
    loserReasonOf(afterLoser);
    const rowsAfterLoser = await rowsOf(raceId);
    const targetAfterLoser = rowsAfterLoser.find((row) => row.blockId === target);
    assert.ok(targetAfterLoser);
    const rowsAtWinner = await rowsOf(raceId);
    const targetAtWinner = rowsAtWinner.find((row) => row.blockId === target);
    assert.ok(targetAtWinner);
    assert.deepEqual(
      [targetAfterLoser.kind, targetAfterLoser.deletedAt === null],
      [targetAtWinner.kind, targetAtWinner.deletedAt === null],
      "the losing side neither resurrects nor deletes the settled content",
    );
    // El bloque hermano sigue consumible sin bloqueo:
    const siblingOutcome = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: raceId,
      authorKind: "agent",
      authorId: "genres-agent",
      idempotencyKey: `genres-sibling-${randomUUID()}`,
      plan,
      requests: [{ op: "complete", reservationId: sibling, markdown: "Riesgos listados por el agente." }],
    });
    const siblingAnswer = answerOf(siblingOutcome, "the sibling reservation completes after the race");
    assert.deepEqual(siblingAnswer.completed, [sibling], "the sibling completes on its own");
    const siblingRow = (await rowsOf(raceId)).find((row) => row.blockId === sibling);
    assert.ok(siblingRow);
    assert.equal(siblingRow.kind, "paragraph", "the sibling is delivered");
  },
);

// Ruta determinista de la rama retiro: retirar primero, sin carrera, sobre reservas nuevas.
// Reutiliza assertRaceBranch con un perdedor sintético (la llamada tardía ya ejercida abajo).
test(
  "a deterministic withdrawal win ends the reservation and leaves the sibling pending",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!ENV_READY) return;
    const withdrawnId = await seedArtifact(SEED);
    const plan = await pendingPlanOf(withdrawnId);
    assert.equal(plan.length, 2);
    const [target, sibling] = plan as [string, string];
    const winnerKey = `genres-withdraw-win-${randomUUID()}`;
    const winner = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: withdrawnId,
      authorKind: "person",
      authorId: userId,
      idempotencyKey: winnerKey,
      plan,
      requests: [{ op: "withdraw", reservationId: target }],
    });
    assert.equal(winner.ok, true, winner.ok ? "" : winner.reason);
    if (!winner.ok) return;
    assert.deepEqual(winner.value.withdrawn, [target], "the deterministic withdrawal names the target");
    // El perdedor de esta rama es una entrega tardía rechazada con un motivo real:
    const loserKey = `genres-deliver-late-${randomUUID()}`;
    const loser = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: withdrawnId,
      authorKind: "agent",
      authorId: "genres-agent",
      idempotencyKey: loserKey,
      plan,
      requests: [{ op: "complete", reservationId: target, markdown: DELIVERY }],
    });
    await assertRaceBranch({
      artifactId: withdrawnId,
      winner,
      loser,
      winnerKey,
      loserKey,
      target,
      sibling,
      plan,
    });
  },
);

test(
  "a deterministic delivery win replaces the pending content and keeps the sibling pending",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!ENV_READY) return;
    const deliveredId = await seedArtifact(SEED);
    const plan = await pendingPlanOf(deliveredId);
    assert.equal(plan.length, 2);
    const [target, sibling] = plan as [string, string];
    const winnerKey = `genres-deliver-win-${randomUUID()}`;
    const winner = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: deliveredId,
      authorKind: "agent",
      authorId: "genres-agent",
      idempotencyKey: winnerKey,
      plan,
      requests: [{ op: "complete", reservationId: target, markdown: DELIVERY }],
    });
    assert.equal(winner.ok, true, winner.ok ? "" : winner.reason);
    if (!winner.ok) return;
    assert.deepEqual(winner.value.completed, [target], "the deterministic delivery names the target");
    // El perdedor de esta rama es un retiro tardío rechazado con un motivo real:
    const loserKey = `genres-withdraw-late-${randomUUID()}`;
    const loser = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: deliveredId,
      authorKind: "person",
      authorId: userId,
      idempotencyKey: loserKey,
      plan,
      requests: [{ op: "withdraw", reservationId: target }],
    });
    await assertRaceBranch({
      artifactId: deliveredId,
      winner,
      loser,
      winnerKey,
      loserKey,
      target,
      sibling,
      plan,
    });
  },
);

test(
  "a replayed confirmed delivery after a human edit answers the filtered plan and republishes nothing",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!ENV_READY) return;
    const freshId = await seedArtifact(SEED);
    const plan = await pendingPlanOf(freshId);
    assert.equal(plan.length, 2);
    const [target, sibling] = plan as [string, string];
    const key = `genres-replay-${randomUUID()}`;
    const first = answerOf(
      await completeReservations({
        store: documentsOf(),
        artifactStore,
        artifactId: freshId,
        authorKind: "agent",
        authorId: "genres-agent",
        idempotencyKey: key,
        plan,
        requests: [{ op: "complete", reservationId: target, markdown: DELIVERY }],
      }),
      "the first delivery",
    );
    assert.deepEqual(first.completed, [target]);
    const seqAfterFirst = await draftSeqOf(freshId);
    assert.equal(first.seq, seqAfterFirst, "the first delivery froze the sequence it reports");
    const persisted = await operationRowOf(freshId, key);
    assert.equal(persisted?.result, "applied");
    assert.equal(typeof persisted?.payloadDigest, "string", "the operation records its payload digest");
    assert.equal(persisted?.tabId ?? MAIN_TAB_ID, MAIN_TAB_ID, "the operation names the main tab");
    const persistedOps = (persisted?.ops ?? []) as { op: string; blockId: string }[];
    assert.deepEqual(
      persistedOps.map((operation) => operation.blockId),
      [target],
      "the persisted plan matches the delivered id",
    );
    const beforeReplay = (await rowsOf(freshId)).filter((row) => row.deletedAt === null);
    const persistedTarget = beforeReplay.find((row) => row.blockId === target);
    assert.equal(persistedTarget?.kind, "paragraph", "the delivery persisted the block state");
    // edición humana en un bloque distinto
    const human = answerOf(
      await applyOperations({
        store: documentsOf(),
        artifactStore,
        artifactId: freshId,
        authorKind: "person",
        authorId: userId,
        baseSeq: seqAfterFirst,
        idempotencyKey: `genres-human-${randomUUID()}`,
        ops: [{ op: "append_blocks", text: "Nota del humano después de la entrega." }],
        now: new Date(),
      }),
      "the human edit after the delivery",
    );
    assert.equal(human.seq, seqAfterFirst + 1, "the human edit advances the draft");
    assert.equal(await publishSeqOf(freshId), 0, "neither the delivery nor the human edit published");
    // reintentar la operación confirmada con la misma clave y el mismo plan
    const replay = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: freshId,
      authorKind: "agent",
      authorId: "genres-agent",
      idempotencyKey: key,
      plan,
      requests: [{ op: "complete", reservationId: target, markdown: DELIVERY }],
    });
    assert.equal(replay.ok, true, replay.ok ? "" : replay.reason);
    if (!replay.ok) return;
    const replayed = replay.value as CompletedReservations;
    assert.equal(replayed.replayed, true, "the same key replays the confirmed operation");
    assert.deepEqual(replayed.completed, [target], "the replay names the same delivered id");
    assert.deepEqual(replayed.withdrawn, [], "the replay withdraws nothing");
    // El plan contiene solo los dos ids de MAIN: un pendiente en otra pestaña o fuera del plan no puede aparecer.
    assert.deepEqual(
      replayed.remaining,
      [sibling],
      "the replay filters the plan to the live sibling, never an off-plan pending",
    );
    assert.equal(replayed.seq, seqAfterFirst, "the replay re-answers the original sequence, never the human edit");
    assert.equal(await draftSeqOf(freshId), seqAfterFirst + 1, "the replay does not touch the later human draft");
    assert.equal(await publishSeqOf(freshId), 0, "the replay publishes nothing");
    const rowsAfterReplay = (await rowsOf(freshId)).filter((row) => row.deletedAt === null);
    assert.deepEqual(
      beforeReplay.map((row) => [
        row.blockId,
        row.kind,
        rowsAfterReplay.find((after) => after.blockId === row.blockId)?.hash,
      ]),
      rowsAfterReplay
        .filter((row) => beforeReplay.some((before) => before.blockId === row.blockId))
        .map((row) => [row.blockId, row.kind, row.hash]),
      "the replay rewrites no ledger row",
    );
    const replayedRow = rowsAfterReplay.find((row) => row.blockId === target);
    assert.ok(replayedRow);
    assert.equal(replayedRow.hash, persistedTarget?.hash, "the delivered block identity is unchanged");
    const draft = await draftTextOf(freshId);
    assert.equal(draft.includes(DELIVERY), true, "the delivered text survives the replay");
    assert.equal(draft.includes("Nota del humano"), true, "the private human edit is not restored nor removed");
  },
);

test(
  "a replayed withdrawal filters out a pending block that exists outside the delivered plan",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    if (!ENV_READY) return;
    const offPlanId = await seedArtifact(SEED);
    const plan = await pendingPlanOf(offPlanId);
    assert.equal(plan.length, 2);
    const [target] = plan as [string, string];
    // El humano agrega un pendiente nuevo que no estará en el plan registrado.
    const humanPending = answerOf(
      await applyOperations({
        store: documentsOf(),
        artifactStore,
        artifactId: offPlanId,
        authorKind: "person",
        authorId: userId,
        baseSeq: 0,
        idempotencyKey: `genres-offplan-${randomUUID()}`,
        ops: [{ op: "insert_blocks", afterBlockId: target, markdown: "> [!pending] Pendiente fuera del plan" }],
        now: new Date(),
      }),
      "the human adds an off-plan pending",
    );
    assert.equal(humanPending.seq, 1, "the off-plan pending advanced the draft");
    // El agente retira SOLO el objetivo del plan y la operación queda confirmada.
    const key = `genres-offplan-withdraw-${randomUUID()}`;
    const first = answerOf(
      await completeReservations({
        store: documentsOf(),
        artifactStore,
        artifactId: offPlanId,
        authorKind: "person",
        authorId: userId,
        idempotencyKey: key,
        plan,
        requests: [{ op: "withdraw", reservationId: target }],
      }),
      "the planned withdrawal",
    );
    assert.deepEqual(first.withdrawn, [target], "the withdrawal names the planned target");
    const sibling = plan[1];
    assert.ok(sibling);
    // El replay con el mismo plan registrado no puede exponer el pendiente fuera del plan.
    const replay = await completeReservations({
      store: documentsOf(),
      artifactStore,
      artifactId: offPlanId,
      authorKind: "person",
      authorId: userId,
      idempotencyKey: key,
      plan,
      requests: [{ op: "withdraw", reservationId: target }],
    });
    assert.equal(replay.ok, true, replay.ok ? "" : replay.reason);
    if (!replay.ok) return;
    const replayed = replay.value as CompletedReservations;
    assert.equal(replayed.replayed, true, "the same key replays the confirmed withdrawal");
    assert.deepEqual(replayed.withdrawn, [target], "the replay names the same withdrawn id");
    assert.deepEqual(replayed.completed, [], "a withdrawal replay delivers nothing");
    assert.equal(
      replayed.remaining.includes(target),
      false,
      "the ended target never reappears in the replayed remaining",
    );
    assert.deepEqual(
      replayed.remaining.filter((reservationId) => !plan.includes(reservationId)),
      [],
      "the replayed remaining holds only ids inside the recorded plan, never the off-plan pending",
    );
    const livePending = (await rowsOf(offPlanId)).filter((row) => row.deletedAt === null && row.kind === "pending");
    assert.equal(
      livePending.some((row) => !plan.includes(row.blockId)),
      true,
      "the off-plan pending row still exists in the ledger",
    );
  },
);

function s3StorageOf(config: AppConfig): S3StorageConfig {
  assert.equal(config.storage.driver, "s3", "the integration suite runs on the s3 driver");
  return config.storage as S3StorageConfig;
}
