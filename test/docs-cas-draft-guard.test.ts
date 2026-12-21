import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import {
  createArtifactWithRevision,
  getCurrentState,
  setRevisionCas,
  type CommitFailure,
  type CommitResult,
  type RevisionInput,
} from "../apps/api/src/domain/commits.ts";
import { writeArtifact } from "../apps/api/src/domain/commit-flow.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const databaseTest = (name: string, run: () => Promise<void>): void => {
  test(name, { skip: DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local" }, run);
};
const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const MAIN = "main";
const V2_DOC_STATE = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
        content: [{ type: "text", text: "Synthetic structured draft" }],
      },
    ],
  },
};
const SCENE_STATE = {
  scene: { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [] },
};

let admin: Pool;
let pool: Pool;
let sdb: Database["db"];
let databaseName = "";
let ownerId: string;

const nextRevision = (overrides: Partial<RevisionInput> = {}): RevisionInput => ({
  revision: 1,
  sizeBytes: 8,
  sha256: DIGEST_A,
  storageKey: `artifacts/${randomUUID().replaceAll("-", "")}`,
  observedSizeBytes: 8,
  ...overrides,
});
const expectValue = <T>(result: CommitResult<T>): T =>
  result.ok ? result.value : assert.fail(`unexpected ${result.kind}: ${result.reason}`);
const expectVersionFailure = <T>(
  result: CommitResult<T>,
  reason: "version_mismatch" | "unsupported_document_version",
): CommitFailure => {
  assert.equal(result.ok, false, "the CAS publication must be refused");
  if (result.ok) assert.fail("unreachable");
  assert.equal(result.kind, "validation");
  assert.equal(result.reason, reason);
  return result;
};
const create = (kind = "doc", overrides: Partial<RevisionInput> = {}) =>
  createArtifactWithRevision(sdb, {
    ownerId,
    artifactId: `artifact-${randomUUID()}`,
    title: "Synthetic doc",
    kind,
    revision: nextRevision(overrides),
  });
const seedDraft = async (artifactId: string, formatVersion: number, state: unknown, seq = 1): Promise<void> => {
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "updatedByUserId") values ($1, $2, $3, $4, $5::jsonb, $6)`,
    [artifactId, MAIN, seq, formatVersion, JSON.stringify(state), ownerId],
  );
};
const draftRow = async (artifactId: string): Promise<unknown> => {
  const rows = await pool.query(
    `select "artifactId", "tabId", "seq", "formatVersion", "state", "updatedAt" from "documentDrafts" where "artifactId" = $1 and "tabId" = $2`,
    [artifactId, MAIN],
  );
  return rows.rows[0] ?? null;
};
const draftChecks = async (): Promise<{ conname: string; definition: string }[]> => {
  const rows = await pool.query<{ conname: string; definition: string }>(
    `select conname, pg_get_constraintdef(oid) as definition
     from pg_catalog.pg_constraint
     where conrelid = 'public."documentDrafts"'::regclass and contype = 'c'
     order by conname`,
  );
  return rows.rows;
};
const expectDraftVersionRejected = async (artifactId: string, formatVersion: number): Promise<void> => {
  await assert.rejects(
    pool.query(
      `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "updatedByUserId")
       values ($1, $2, 1, $3, $4::jsonb, $5)`,
      [artifactId, MAIN, formatVersion, JSON.stringify({ text: "# synthetic future draft" }), ownerId],
    ),
    (error: { code?: string }) => {
      assert.equal(error.code, "23514");
      return true;
    },
  );
};
const draftCheckStatement = async (
  action: "drop" | "add",
  check: { conname: string; definition: string },
): Promise<string> => {
  const rows =
    action === "drop"
      ? await pool.query<{ statement: string }>(
          `select format('alter table "documentDrafts" drop constraint %I', $1::text) as statement`,
          [check.conname],
        )
      : await pool.query<{ statement: string }>(
          `select format('alter table "documentDrafts" add constraint %I %s', $1::text, $2::text) as statement`,
          [check.conname, check.definition],
        );
  const statement = rows.rows[0]?.statement;
  assert.equal(typeof statement, "string");
  if (typeof statement !== "string") throw new Error("unreachable");
  return statement;
};
const withSuspendedDraftChecks = async <T>(run: () => Promise<T>): Promise<T> => {
  const original = await draftChecks();
  assert.ok(original.length > 0, "the disposable database exposes documentDrafts checks");
  const dropped: { conname: string; definition: string }[] = [];
  try {
    for (const check of original) {
      await pool.query(await draftCheckStatement("drop", check));
      dropped.push(check);
    }
    return await run();
  } finally {
    for (const check of dropped) await pool.query(await draftCheckStatement("add", check));
    assert.deepEqual(await draftChecks(), original, "documentDrafts checks match the pg_catalog definitions");
  }
};
const artifactRow = async (artifactId: string): Promise<unknown> => {
  const rows = await pool.query(
    `select "currentRevisionId", "observedSizeBytes", "title", "updatedAt", "deletedAt" from "artifacts" where "id" = $1`,
    [artifactId],
  );
  return rows.rows[0] ?? null;
};
const revisionRows = async (artifactId: string): Promise<unknown[]> => {
  const rows = await pool.query(
    `select "id", "revision", "sha256", "storageKey" from "artifactRevisions" where "artifactId" = $1 order by "revision"`,
    [artifactId],
  );
  return rows.rows;
};
const expectUnchanged = async (
  artifactId: string,
  artifactBefore: unknown,
  draftBefore: unknown,
  revisionsBefore: unknown[],
) => {
  assert.deepEqual(await artifactRow(artifactId), artifactBefore, "the pointer row is untouched");
  assert.deepEqual(await draftRow(artifactId), draftBefore, "the draft row is untouched");
  assert.deepEqual(await revisionRows(artifactId), revisionsBefore, "no revision row is added");
};
const cas = (artifactId: string, expectedRevisionId: string, revision = 2) =>
  setRevisionCas(sdb, {
    artifactId,
    ownerId,
    expectedRevisionId,
    next: nextRevision({ revision, sha256: DIGEST_B }),
  });

before(async () => {
  if (!DATABASE_URL) return;
  const url = new URL(DATABASE_URL);
  assert.equal(
    ["127.0.0.1", "localhost"].includes(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "test database must be loopback or ARTIFLOW_TEST_DB=1",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_cas_guard_test_${randomUUID().replaceAll("-", "")}`;
  assert.equal(/^artiflow_cas_guard_test_[0-9a-f]{32}$/.test(databaseName), true);
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const testUrl = new URL(DATABASE_URL);
  testUrl.pathname = `/${databaseName}`;
  const database = createDatabase(testUrl.toString());
  pool = database.pool;
  sdb = database.db;
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  ownerId = randomUUID();
  await pool.query(
    `insert into "user" ("id", "name", "email", "emailVerified") values ($1, 'CAS Guard Owner', $1 || '@example.test', false)`,
    [ownerId],
  );
});

after(async () => {
  if (!DATABASE_URL) return;
  await pool.end();
  const dropped = await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).then(
    () => true,
    () => false,
  );
  await admin.end();
  assert.equal(dropped, true, `Owned test database retained for manual cleanup: ${databaseName}`);
});

databaseTest("a Doc artifact with its structured v2 draft keeps bytes CAS publication working", async () => {
  const created = expectValue(await create("doc"));
  await seedDraft(created.artifactId, 2, V2_DOC_STATE, 1);
  const draftBefore = await draftRow(created.artifactId);
  const committed = expectValue(await cas(created.artifactId, created.revisionId));
  assert.equal(committed.revisionNumber, 2);
  const state = expectValue(await getCurrentState(sdb, created.artifactId, ownerId));
  assert.equal(state.currentRevisionId, committed.revisionId);
  assert.equal(state.revisionCount, 2);
  assert.deepEqual(await draftRow(created.artifactId), draftBefore, "the structured Doc draft stays untouched");
});

databaseTest(
  "a draft state that violates the artifact contract refuses bytes CAS without touching pointers, revisions or drafts",
  async () => {
    const created = expectValue(await create("doc"));
    await seedDraft(created.artifactId, 2, SCENE_STATE, 1);
    const [artifactBefore, draftBefore, revisionsBefore] = [
      await artifactRow(created.artifactId),
      await draftRow(created.artifactId),
      await revisionRows(created.artifactId),
    ];
    const failure = expectVersionFailure(await cas(created.artifactId, created.revisionId), "version_mismatch");
    assert.equal(failure.expectedFormatVersion, 2);
    assert.equal(failure.actualFormatVersion, 1);
    await expectUnchanged(created.artifactId, artifactBefore, draftBefore, revisionsBefore);
  },
);

databaseTest("an unknown draft version refuses bytes CAS typed and leaves stored state intact", async () => {
  const created = expectValue(await create());
  await expectDraftVersionRejected(created.artifactId, 3);
  await withSuspendedDraftChecks(async () => {
    try {
      await seedDraft(created.artifactId, 3, { text: "# synthetic future draft" }, 1);
      const [artifactBefore, draftBefore, revisionsBefore] = [
        await artifactRow(created.artifactId),
        await draftRow(created.artifactId),
        await revisionRows(created.artifactId),
      ];
      const failure = expectVersionFailure(
        await cas(created.artifactId, created.revisionId),
        "unsupported_document_version",
      );
      assert.equal(failure.formatVersion, 3);
      await expectUnchanged(created.artifactId, artifactBefore, draftBefore, revisionsBefore);
    } finally {
      await pool.query(`delete from "documentDrafts" where "artifactId" = $1`, [created.artifactId]);
    }
  });
  await expectDraftVersionRejected(created.artifactId, 3);
});

databaseTest("a legacy v1 draft refuses bytes CAS without touching pointers, revisions or drafts", async () => {
  const created = expectValue(await create("doc"));
  await seedDraft(created.artifactId, 1, { text: "# Synthetic v1 draft\n" }, 1);
  const [artifactBefore, draftBefore, revisionsBefore] = [
    await artifactRow(created.artifactId),
    await draftRow(created.artifactId),
    await revisionRows(created.artifactId),
  ];
  expectVersionFailure(await cas(created.artifactId, created.revisionId), "version_mismatch");
  await expectUnchanged(created.artifactId, artifactBefore, draftBefore, revisionsBefore);
});

databaseTest("a scene draft of another kind keeps bytes CAS publication working", async () => {
  const created = expectValue(await create("canvas"));
  await seedDraft(created.artifactId, 2, SCENE_STATE, 1);
  const draftBefore = await draftRow(created.artifactId);
  const committed = expectValue(await cas(created.artifactId, created.revisionId));
  const state = expectValue(await getCurrentState(sdb, created.artifactId, ownerId));
  assert.equal(committed.revisionNumber, 2);
  assert.equal(state.currentRevisionId, committed.revisionId);
  assert.equal(state.revisionCount, 2);
  assert.deepEqual(await draftRow(created.artifactId), draftBefore, "the scene draft stays untouched");
});

databaseTest(
  "commit-flow refuses a bytes write on a Doc without moving the pointer or mutating the draft",
  async () => {
    const created = expectValue(await create("doc"));
    await seedDraft(created.artifactId, 2, V2_DOC_STATE, 1);
    const [artifactBefore, draftBefore, revisionsBefore] = [
      await artifactRow(created.artifactId),
      await draftRow(created.artifactId),
      await revisionRows(created.artifactId),
    ];
    const storage = memoryStore();
    const written = await writeArtifact({
      database: { db: sdb } as unknown as Database,
      artifactStore: storage.store,
      ownerId,
      bytes: new TextEncoder().encode("# Blocks overwritten by bytes\n"),
      artifactId: created.artifactId,
      expectedRevisionId: created.revisionId,
      kind: "doc",
    });
    assert.equal(written.ok, false, "the commit-flow publication must be refused");
    if (written.ok) return;
    assert.equal(written.kind, "validation");
    assert.equal(written.reason, "document_kind_requires_document_tools");
    await expectUnchanged(created.artifactId, artifactBefore, draftBefore, revisionsBefore);
  },
);

databaseTest("a draft state change that commits while CAS waits is observed before rejecting", async () => {
  const created = expectValue(await create("doc"));
  await seedDraft(created.artifactId, 1, { text: "# Synthetic v1 draft\n" }, 1);
  const [artifactBefore, revisionsBefore] = [
    await artifactRow(created.artifactId),
    await revisionRows(created.artifactId),
  ];
  const converter = await pool.connect();
  let casSettled = false;
  let casResult: CommitResult<{ revisionId: string; revisionNumber: number; observedSizeBytes: number }> | undefined;
  try {
    await converter.query("begin");
    await converter.query(
      `update "documentDrafts" set "formatVersion" = 2, "state" = $1::jsonb where "artifactId" = $2 and "tabId" = $3`,
      [JSON.stringify(SCENE_STATE), created.artifactId, MAIN],
    );
    const pending = cas(created.artifactId, created.revisionId).then((result) => {
      casSettled = true;
      casResult = result;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(casSettled, false, "the CAS waits for the draft row lock");
    await converter.query("commit");
    const result = await pending;
    assert.equal(casSettled, true);
    assert.equal(casResult, result);
    expectVersionFailure(result, "version_mismatch");
  } finally {
    converter.release();
  }
  const draftAfter = await draftRow(created.artifactId);
  assert.equal((draftAfter as { formatVersion: number }).formatVersion, 2, "the concurrent draft state stays in place");
  assert.deepEqual(await artifactRow(created.artifactId), artifactBefore, "the pointer row is untouched");
  assert.deepEqual(await revisionRows(created.artifactId), revisionsBefore, "no revision row is added");
});
