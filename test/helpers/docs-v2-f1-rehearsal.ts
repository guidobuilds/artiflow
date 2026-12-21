import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { createDatabase, type Database } from "../../apps/api/src/adapters/postgres/db/client.ts";
import { assertMigrationsReady, PendingMigrationsError } from "../../apps/api/src/adapters/postgres/db/migrations.ts";
import { postgresDocV2Store } from "../../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { drizzleDocumentStore } from "../../apps/api/src/adapters/postgres/documents-store.ts";
import { createStorage } from "../../apps/api/src/adapters/storage/client.ts";
import { S3Driver } from "../../apps/api/src/adapters/storage/s3-driver.ts";
import { authorizeDocV2Access } from "@artiflow/domain/doc-v2-permissions";
import { reviewDocV2Provenance } from "../../apps/api/src/domain/documents/doc-v2-provenance.ts";
import { setRevisionCas } from "../../apps/api/src/domain/commits.ts";
import {
  canonicalConversionMapDigest,
  cutDocV2V1Conversion,
  rollbackDocV2V1Conversion,
  validateDocV2ConversionCutMap,
} from "../../apps/api/src/domain/documents/doc-v2-v1-cut.ts";
import { createDocV2OperationApplier } from "../../apps/api/src/domain/documents/doc-v2-persistence.ts";
import {
  applyOperations,
  ensureBlocks,
  openDraft,
  publish,
  textAt,
} from "../../apps/api/src/domain/documents/service.ts";
import { ArtifactStore, newRevisionStorageKey } from "../../apps/api/src/domain/storage/artifact-store.ts";
import {
  convertGfmMarkdownToDocV2,
  projectMarkdown,
  validateDocV2ConversionMap,
} from "@artiflow/domain/doc-v2-markdown";
import { readRevisionBytes } from "@artiflow/domain/doc-readers";
import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";

import { createDisposableBucket, disposeBucket, listBucketKeys, newDisposableBucketName } from "./disposable-bucket.ts";
import { memoryStore } from "./storage-fakes.ts";

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));
const GARAGE_CONFIG = fileURLToPath(new URL("../../docker/security-sandbox/garage.toml", import.meta.url));
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const execFileAsync = promisify(execFile);
const GARAGE_KEY_ID = "GK0123456789abcdef0123456789";
const GARAGE_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextEncoder();

export type RehearsalReport = {
  ok: true;
  checks: Record<string, unknown>;
  evidence: Record<string, unknown>;
  cleanup: { databaseDropped: boolean; bucketDisposed: boolean };
};

type RehearsalOptions = {
  databaseUrl: string;
  env?: NodeJS.ProcessEnv;
  artifactStore?: ArtifactStore;
  bucketName?: string;
  s3Mode?: "ephemeral-garage" | "env-bucket" | "memory";
};

type EphemeralGarage = {
  name: string;
  port: number;
  endpoint: string;
  bucket: string;
  portFreeBeforeStart: boolean;
};

const freeLoopbackPort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = (address as { port: number }).port;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
};

const portIsFree = async (port: number): Promise<boolean> => {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve());
    });
    return true;
  } catch {
    return false;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
};

const startEphemeralGarage = async (): Promise<EphemeralGarage> => {
  assert.equal(existsSync(GARAGE_CONFIG), true, "the repository garage config exists");
  const port = await freeLoopbackPort();
  const portFreeBeforeStart = await portIsFree(port);
  assert.equal(portFreeBeforeStart, true, "the chosen garage port is free before starting");
  const name = `artiflow-f1-garage-${randomUUID().slice(0, 8)}`;
  const bucket = `artiflow-f1-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await execFileAsync(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-p",
      `127.0.0.1:${port}:9000`,
      "-e",
      "GARAGE_CONFIG_FILE=/etc/garage.toml",
      "-e",
      `GARAGE_DEFAULT_ACCESS_KEY=${GARAGE_KEY_ID}`,
      "-e",
      `GARAGE_DEFAULT_SECRET_KEY=${GARAGE_SECRET}`,
      "-e",
      `GARAGE_DEFAULT_BUCKET=${bucket}`,
      "-v",
      `${GARAGE_CONFIG}:/etc/garage.toml:ro`,
      "dxflrs/garage:v2.4.1",
      "/garage",
      "server",
      "--single-node",
      "--default-bucket",
    ],
    { timeout: 15_000 },
  );
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      await execFileAsync("docker", ["exec", name, "/garage", "health", "--quiet"], { timeout: 5_000 });
      const probe = createStorage({
        endpoint: `http://127.0.0.1:${port}`,
        region: "us-east-1",
        bucket,
        accessKeyId: GARAGE_KEY_ID,
        secretAccessKey: GARAGE_SECRET,
        forcePathStyle: true,
      });
      try {
        await probe.checkBucket();
        ready = true;
      } finally {
        probe.destroy();
      }
      if (ready) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  if (!ready) {
    await execFileAsync("docker", ["rm", "-f", name], { timeout: 10_000 }).catch(() => undefined);
    throw new Error("disposable garage did not become healthy before the timeout");
  }
  return { name, port, endpoint: `http://127.0.0.1:${port}`, bucket, portFreeBeforeStart };
};

const assertLoopback = (url: URL, label: string): void => {
  assert.equal(
    LOOPBACK.has(url.hostname) || process.env.ARTIFLOW_TEST_DB === "1" || process.env.ARTIFLOW_TEST_S3 === "1",
    true,
    `${label} must be loopback or explicitly marked disposable`,
  );
};

const stageMigrationsBeforeProvenance = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "artiflow-f1-migrations-"));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: Array<{ idx: number; tag: string }>;
  };
  journal.entries = journal.entries.filter((entry) => entry.idx < 39);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
};

const insertUser = async (pool: Pool, label: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    label,
    `${label.toLowerCase().replaceAll(" ", "-")}-${id}@example.test`,
  ]);
  return id;
};

const dbState = async (pool: Pool, artifactId: string): Promise<unknown> => {
  const queries = {
    artifacts: `select "id","ownerId","title","kind","publishedSeq","currentRevisionId","observedSizeBytes","deletedAt" from artifacts where "id"=$1`,
    tabs: `select "tabId","name","position","publishedSeq","currentRevisionId" from "documentTabs" where "artifactId"=$1 order by "tabId"`,
    drafts: `select "tabId","seq","formatVersion","state","anchors","anchorMap","protectedNodes","provenance","updatedByUserId" from "documentDrafts" where "artifactId"=$1 order by "tabId"`,
    revisions: `select "id","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey","blockIndex" from "artifactRevisions" where "artifactId"=$1 order by "tabId","revision"`,
    maps: `select "artifactId","formatVersion","kind","schemaVersion","map" from "documentConversionMaps" where "artifactId"=$1`,
    comments: `select "id","tabId","parentId","anchor","body","resolvedAt" from "artifactComments" where "artifactId"=$1 order by "id"`,
    suggestions: `select "id","tabId","baseSeq","baseRev","authorKind","authorId","status","asOf" from "documentSuggestions" where "artifactId"=$1 order by "id"`,
    suggestionOps: `select "suggestionId","opIndex","blockId","ifHash","op" from "documentSuggestionOps" where "suggestionId" in (select "id" from "documentSuggestions" where "artifactId"=$1) order by "suggestionId","opIndex"`,
    links: `select "id","name","revokedAt","showComments","pinnedRevisionId","tabs","pinnedRevisions","pinnedTitle","downloads","showGeneration" from "artifactPublicLinks" where "artifactId"=$1 order by "id"`,
    shares: `select "sharedWithUserId","grantedByUserId","role" from "artifactShares" where "artifactId"=$1 order by "sharedWithUserId"`,
    blocks: `select "tabId","blockId","kind","ordinal","line","endLine","hash","seq","rev" from "documentBlocks" where "artifactId"=$1 and "deletedAt" is null order by "tabId","ordinal"`,
  };
  const out: Record<string, unknown> = {};
  for (const [name, sql] of Object.entries(queries)) {
    const result = await pool.query(sql, [artifactId]);
    out[name] = result.rows;
  }
  return JSON.parse(JSON.stringify(out)) as unknown;
};

const permissionMatrixOf = async (
  store: ReturnType<typeof postgresDocV2Store>,
  artifactId: string,
  users: Array<{ label: string; id: string }>,
): Promise<unknown> => {
  const matrix: Record<string, unknown> = {};
  for (const user of users) {
    const access = await store.readDocV2Access({ artifactId, authorId: user.id });
    const decisions: Record<string, unknown> = {};
    for (const surface of ["web", "api", "mcp", "plugin"] as const) {
      for (const mode of ["read", "write"] as const) {
        const scopes =
          surface === "web"
            ? undefined
            : surface === "api"
              ? ["artifacts:read", "artifacts:write"]
              : ["artifacts:read"];
        decisions[`${surface}:${mode}`] = authorizeDocV2Access({
          actor: {
            authorId: user.id,
            authorKind: surface === "web" ? "person" : "agent",
            surface,
            ...(scopes === undefined ? {} : { scopes }),
          },
          role: access?.role ?? "none",
          mode,
          ...(scopes === undefined ? {} : { scopes }),
        });
      }
    }
    matrix[user.label] = { access, decisions };
  }
  return matrix;
};

type Seeded = {
  artifactId: string;
  oldV2ArtifactId: string;
  ownerId: string;
  editorId: string;
  readerId: string;
  commenterId: string;
  outsiderId: string;
  users: Array<{ label: string; id: string }>;
  initialText: string;
  mainText: string;
  notasText: string;
  mainRevision1Id: string;
  commentIds: { main: string; notas: string };
  suggestionId: string;
};

const seedFixture = async (pool: Pool, artifactStore: ArtifactStore): Promise<Seeded> => {
  const ownerId = await insertUser(pool, "F1 Owner");
  const editorId = await insertUser(pool, "F1 Editor");
  const readerId = await insertUser(pool, "F1 Reader");
  const commenterId = await insertUser(pool, "F1 Commenter");
  const outsiderId = await insertUser(pool, "F1 Outsider");
  const users = [
    { label: "owner", id: ownerId },
    { label: "editor", id: editorId },
    { label: "reader", id: readerId },
    { label: "commenter", id: commenterId },
    { label: "outsider", id: outsiderId },
  ];
  const artifactId = randomUUID();
  const initialText = "# Synthetic v1\n\nInitial paragraph.\n";
  const mainText = "# Synthetic v1\n\nTexto previo a la frontera.\n\nSegundo bloque.\n";
  const notasText = "# Notas\n\nDetalle sintético.\n";
  await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,'markdown')`, [
    artifactId,
    ownerId,
    "F1 synthetic migration rehearsal",
  ]);
  const initialBytes = utf8.encode(initialText);
  const initialKey = newRevisionStorageKey();
  const initialStored = await artifactStore.putRevisionAtKey(initialKey, initialBytes, sha256Hex(initialBytes));
  assert.equal(initialStored.ok, true);
  const mainRevision1Id = randomUUID();
  await pool.query(
    `insert into "artifactRevisions"
      ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey","blockIndex","createdAt")
     values ($1,$2,'main',1,1,1,1,$3,$4,$5,null,now())`,
    [mainRevision1Id, artifactId, initialBytes.length, sha256Hex(initialBytes), initialKey],
  );
  await pool.query(
    `insert into "documentTabs" ("artifactId","tabId","name","position","publishedSeq","currentRevisionId")
     values ($1,'main','Main',0,1,$2)`,
    [artifactId, mainRevision1Id],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","updatedByUserId")
     values ($1,'main',1,1,$2::jsonb,$3)`,
    [artifactId, JSON.stringify({ formatVersion: 1, text: initialText }), ownerId],
  );
  await pool.query(
    `update artifacts set "currentRevisionId"=$2, "publishedSeq"=1, "observedSizeBytes"=$3 where "id"=$1`,
    [artifactId, mainRevision1Id, initialBytes.length],
  );
  for (const [userId, role] of [
    [editorId, "editor"],
    [readerId, "reader"],
    [commenterId, "commenter"],
  ] as const) {
    await pool.query(
      `insert into "artifactShares" ("artifactId","sharedWithUserId","grantedByUserId","role") values ($1,$2,$3,$4)`,
      [artifactId, userId, ownerId, role],
    );
  }
  const oldV2ArtifactId = randomUUID();
  await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,'markdown')`, [
    oldV2ArtifactId,
    ownerId,
    "F1 legacy v2 draft review",
  ]);
  return {
    artifactId,
    oldV2ArtifactId,
    ownerId,
    editorId,
    readerId,
    commenterId,
    outsiderId,
    users,
    initialText,
    mainText,
    notasText,
    mainRevision1Id,
    commentIds: { main: "", notas: "" },
    suggestionId: "",
  };
};

const seedNotesTab = async (
  pool: Pool,
  store: ReturnType<typeof drizzleDocumentStore>,
  artifactStore: ArtifactStore,
  seeded: Seeded,
): Promise<void> => {
  const bytes = utf8.encode(seeded.notasText);
  const key = newRevisionStorageKey();
  const stored = await artifactStore.putRevisionAtKey(key, bytes, sha256Hex(bytes));
  assert.equal(stored.ok, true, "notas snapshot is stored");
  const revId = randomUUID();
  await pool.query(
    `insert into "documentTabs" ("artifactId","tabId","name","position","publishedSeq","currentRevisionId")
     values ($1,'notas','Notas',1,2,null)`,
    [seeded.artifactId],
  );
  await pool.query(
    `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","updatedByUserId")
     values ($1,'notas',2,1,$2::jsonb,$3)`,
    [seeded.artifactId, JSON.stringify({ formatVersion: 1, text: seeded.notasText }), seeded.ownerId],
  );
  const ensured = await ensureBlocks({ store, artifactId: seeded.artifactId, tabId: "notas" });
  assert.equal(ensured.ok, true, JSON.stringify(ensured));
  if (!ensured.ok) throw new Error("ensureBlocks failed");
  const blockIndex: Record<string, { line: number; column: number; kind: string }> = {};
  for (const row of ensured.value) {
    if (row.deletedAt !== null) continue;
    blockIndex[row.blockId] = { line: row.line, column: 1, kind: row.kind };
  }
  await pool.query(
    `insert into "artifactRevisions"
      ("id","artifactId","tabId","revision","formatVersion","seqFrom","seqTo","sizeBytes","sha256","storageKey","blockIndex","createdAt")
     values ($1,$2,'notas',1,1,1,2,$3,$4,$5,$6::jsonb,now())`,
    [revId, seeded.artifactId, bytes.length, sha256Hex(bytes), key, JSON.stringify(blockIndex)],
  );
  await pool.query(`update "documentTabs" set "currentRevisionId"=$3 where "artifactId"=$1 and "tabId"=$2`, [
    seeded.artifactId,
    "notas",
    revId,
  ]);
};

const blockRowOf = async (
  pool: Pool,
  artifactId: string,
  tabId: string,
  needle: string,
): Promise<{
  tabId: string;
  blockId: string;
  kind: string;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
}> => {
  const rows = await pool.query<{
    tabId: string;
    blockId: string;
    kind: string;
    ordinal: number;
    line: number;
    endLine: number;
    hash: string;
  }>(
    `select "tabId","blockId","kind","ordinal","line","endLine","hash" from "documentBlocks"
     where "artifactId"=$1 and "tabId"=$2 and "deletedAt" is null order by "ordinal"`,
    [artifactId, tabId],
  );
  const textRows = await pool.query<{ text: string }>(
    `select "state"->>'text' as text from "documentDrafts" where "artifactId"=$1 and "tabId"=$2`,
    [artifactId, tabId],
  );
  const lines = (textRows.rows[0]?.text ?? "").split("\n");
  const found = rows.rows.find((row) => {
    const content = lines.slice(Math.max(0, row.line - 1), Math.max(row.line, row.endLine)).join("\n");
    return content.includes(needle);
  });
  assert.ok(found, `block containing ${needle} exists in ${tabId}`);
  if (!found) throw new Error("missing block");
  return found;
};

const seedConversationAndLinks = async (pool: Pool, seeded: Seeded): Promise<void> => {
  const mainBlock = await blockRowOf(pool, seeded.artifactId, "main", "Texto previo a la frontera.");
  const notasBlock = await blockRowOf(pool, seeded.artifactId, "notas", "Detalle sintético.");
  const mainCommentId = randomUUID();
  const notasCommentId = randomUUID();
  const replyId = randomUUID();
  await pool.query(
    `insert into "artifactComments" ("id","artifactId","authorId","parentId","anchor","tabId","revisionId","body")
     values ($1,$2,$3,null,$4::jsonb,'main',null,'Comentario sintético principal'), ($5,$2,$3,null,$6::jsonb,'notas',null,'Comentario sintético en notas')`,
    [
      mainCommentId,
      seeded.artifactId,
      seeded.editorId,
      JSON.stringify({ kind: "block", blockId: mainBlock.blockId, offset: 0, quotedText: "Texto" }),
      notasCommentId,
      JSON.stringify({ kind: "block", blockId: notasBlock.blockId, offset: 0, quotedText: "Detalle" }),
    ],
  );
  await pool.query(
    `insert into "artifactComments" ("id","artifactId","authorId","parentId","anchor","tabId","revisionId","body")
     values ($1,$2,$3,$4,null,null,null,'Respuesta sintética')`,
    [replyId, seeded.artifactId, seeded.readerId, mainCommentId],
  );
  seeded.commentIds = { main: mainCommentId, notas: notasCommentId };
  const suggestionId = "sg_f1synthetic1";
  await pool.query(
    `insert into "documentSuggestions" ("id","artifactId","tabId","baseSeq","baseRev","authorKind","authorId","status","asOf")
     values ($1,$2,'main',2,2,'person',$3,'open',$4)`,
    [suggestionId, seeded.artifactId, seeded.editorId, "c".repeat(64)],
  );
  await pool.query(
    `insert into "documentSuggestionOps" ("suggestionId","opIndex","blockId","ifHash","op")
     values ($1,0,$2,$3,$4::jsonb)`,
    [
      suggestionId,
      mainBlock.blockId,
      mainBlock.hash,
      JSON.stringify({ op: "replace_block", blockId: mainBlock.blockId, markdown: "Texto corregido." }),
    ],
  );
  seeded.suggestionId = suggestionId;
  const liveHash = sha256Hex(utf8.encode(`token-live-${randomUUID()}`));
  const pinnedHash = sha256Hex(utf8.encode(`token-pinned-${randomUUID()}`));
  await pool.query(
    `insert into "artifactPublicLinks" ("artifactId","tokenHash","name","tabs","pinnedTitle","downloads","showGeneration")
     values ($1,$2,'live synthetic link',$3::jsonb,'Synthetic v1',true,true)`,
    [seeded.artifactId, liveHash, JSON.stringify(["main", "notas"])],
  );
  await pool.query(
    `insert into "artifactPublicLinks" ("artifactId","tokenHash","name","pinnedRevisionId","tabs","pinnedRevisions","pinnedTitle")
     values ($1,$2,'historical pinned synthetic link',$3,$4::jsonb,$5::jsonb,'Synthetic v1 pinned')`,
    [
      seeded.artifactId,
      pinnedHash,
      seeded.mainRevision1Id,
      JSON.stringify(["main"]),
      JSON.stringify({ main: seeded.mainRevision1Id }),
    ],
  );
};

export async function runDocsV2F1Rehearsal(options: RehearsalOptions): Promise<RehearsalReport> {
  const rawDb = new URL(options.databaseUrl);
  assertLoopback(rawDb, "DATABASE_URL");
  const env = options.env ?? process.env;
  const admin = new Pool({ connectionString: options.databaseUrl, max: 1, connectionTimeoutMillis: 5000 });
  const databaseName = `artiflow_f1_rehearsal_${randomUUID().replaceAll("-", "")}`;
  let database: Database | null = null;
  let storage: ReturnType<typeof createStorage> | null = null;
  let bucketName: string | null = null;
  let artifactStore: ArtifactStore;
  let ownsBucket = false;
  let ownsGarage: EphemeralGarage | null = null;
  const s3Mode = options.artifactStore !== undefined ? "memory" : (options.s3Mode ?? "ephemeral-garage");
  const report: Record<string, unknown> = {};
  const checks: Record<string, unknown> = {};
  let result: RehearsalReport | null = null;
  let cleanup = { databaseDropped: false, bucketDisposed: false };
  try {
    await admin.query("select 1");
    const unused = await admin.query("select 1 from pg_database where datname=$1", [databaseName]);
    assert.equal(unused.rowCount, 0, "disposable database name is unused before creation");
    await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
    const ownUrl = new URL(options.databaseUrl);
    ownUrl.pathname = `/${databaseName}`;
    database = createDatabase(ownUrl.toString());
    const pool = database.pool;
    const current = await pool.query<{ name: string }>("select current_database() as name");
    assert.equal(current.rows[0]?.name, databaseName, "the rehearsal runs on its own database");
    if (options.artifactStore !== undefined || s3Mode === "memory") {
      artifactStore = options.artifactStore ?? memoryStore().store;
    } else if (s3Mode === "ephemeral-garage") {
      ownsGarage = await startEphemeralGarage();
      bucketName = ownsGarage.bucket;
      storage = createStorage({
        endpoint: ownsGarage.endpoint,
        region: "us-east-1",
        bucket: bucketName,
        accessKeyId: GARAGE_KEY_ID,
        secretAccessKey: GARAGE_SECRET,
        forcePathStyle: true,
      });
      await storage.checkBucket();
      artifactStore = new ArtifactStore(new S3Driver(storage));
    } else {
      const endpointRaw = (env.ARTIFLOW_S3_ENDPOINT ?? "").trim();
      assert.notEqual(endpointRaw, "", "ARTIFLOW_S3_ENDPOINT is required for a disposable S3 rehearsal");
      const endpoint = new URL(endpointRaw);
      assertLoopback(endpoint, "ARTIFLOW_S3_ENDPOINT");
      bucketName = options.bucketName ?? newDisposableBucketName("artiflow-f1");
      storage = createStorage({
        endpoint: endpoint.origin,
        region: (env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
        bucket: bucketName,
        accessKeyId: env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
        secretAccessKey: env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
        forcePathStyle: true,
      });
      await createDisposableBucket(storage.client, bucketName);
      ownsBucket = true;
      artifactStore = new ArtifactStore(new S3Driver(storage));
    }
    const staged = stageMigrationsBeforeProvenance();
    try {
      await migrate(drizzle(pool), { migrationsFolder: staged });
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }
    const readyBefore = await assertMigrationsReady(pool).then(
      () => null,
      (error: unknown) => error,
    );
    assert.ok(readyBefore instanceof PendingMigrationsError, "pending migrations are reported before serving traffic");
    const pendingTags = readyBefore.readiness.pending.map((entry) => entry.tag);
    assert.deepEqual(pendingTags, [
      "0039_docs_v2_provenance",
      "0040_docs_v2_tab_trash",
      "0041_docs_v2_comments",
      "0042_docs_v2_history",
      "0043_docs_v2_suggestions",
      "0044_docs_v2_delivery_names",
      "0045_docs_v2_notifications",
    ]);
    assert.match(readyBefore.message, /before serving traffic/);
    assert.match(readyBefore.message, /apply them in order/);
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
    const readyAfter = await assertMigrationsReady(pool);
    assert.equal(readyAfter.pending.length, 0);
    checks.migrations = {
      stagedThrough: "0038",
      pendingBeforeOrder: pendingTags,
      message: readyBefore.message,
      totalAfter: readyAfter.total,
      appliedAfter: readyAfter.applied,
    };
    const store = drizzleDocumentStore(database);
    const docV2Store = postgresDocV2Store(database);
    const seeded = await seedFixture(pool, artifactStore);
    const saved = await applyOperations({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      authorKind: "person",
      authorId: seeded.ownerId,
      baseSeq: 1,
      idempotencyKey: "f1-v1-save-after-upgrade",
      ops: [{ op: "replace_document", text: seeded.mainText }],
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    if (!saved.ok) throw new Error("v1 save after upgrade failed");
    const openedAfterUpgrade = await openDraft({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
    });
    assert.equal(openedAfterUpgrade.ok, true);
    if (!openedAfterUpgrade.ok) throw new Error("v1 read after upgrade failed");
    assert.equal(openedAfterUpgrade.value.formatVersion, 1);
    assert.equal(openedAfterUpgrade.value.text, seeded.mainText);
    const frozen = await publish({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      force: true,
    });
    assert.equal(frozen.ok, true, JSON.stringify(frozen));
    await seedNotesTab(pool, store, artifactStore, seeded);
    await seedConversationAndLinks(pool, seeded);
    checks.v1AfterUpgrade = {
      saveSeq: 2,
      readFormatVersion: 1,
      readMatches: openedAfterUpgrade.value.text === seeded.mainText,
      frozenRevisionId: frozen.ok ? frozen.value.revisionId : null,
    };
    const preDb = await dbState(pool, seeded.artifactId);
    const prePermissions = await permissionMatrixOf(docV2Store, seeded.artifactId, seeded.users);
    const noMainArtifactId = randomUUID();
    const noMainText = "# Sin main\n\nTexto sin pestaña main.\n";
    await pool.query(`insert into artifacts ("id","ownerId","title","kind") values ($1,$2,$3,'markdown')`, [
      noMainArtifactId,
      seeded.ownerId,
      "F1 synthetic without main",
    ]);
    await pool.query(
      `insert into "documentTabs" ("artifactId","tabId","name","position","publishedSeq") values ($1,'sola','Sola',0,1)`,
      [noMainArtifactId],
    );
    await pool.query(
      `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","updatedByUserId")
       values ($1,'sola',1,1,$2::jsonb,$3)`,
      [noMainArtifactId, JSON.stringify({ formatVersion: 1, text: noMainText }), seeded.ownerId],
    );
    const noMainBlocks = await ensureBlocks({ store, artifactId: noMainArtifactId, tabId: "sola" });
    assert.equal(noMainBlocks.ok, true, JSON.stringify(noMainBlocks));
    const noMainCut = await cutDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: noMainArtifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
      expected: { sola: { seq: 1, formatVersion: 1 } },
    });
    assert.equal(noMainCut.ok, true, JSON.stringify(noMainCut));
    if (!noMainCut.ok) throw new Error("cut without main failed");
    assert.equal(noMainCut.value.status, "cut");
    assert.equal(noMainCut.value.map.tabs.sola?.boundary.boundarySeq, 2);
    const noMainRead = await openDraft({
      store,
      artifactStore,
      artifactId: noMainArtifactId,
      tabId: "sola",
    });
    assert.equal(noMainRead.ok, true);
    if (noMainRead.ok) assert.equal(noMainRead.value.formatVersion, 2);
    const noMainRollback = await rollbackDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: noMainArtifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    assert.equal(noMainRollback.ok, true, JSON.stringify(noMainRollback));
    if (!noMainRollback.ok) throw new Error("rollback without main failed");
    const noMainRestored = await openDraft({
      store,
      artifactStore,
      artifactId: noMainArtifactId,
      tabId: "sola",
    });
    assert.equal(noMainRestored.ok, true);
    if (noMainRestored.ok) {
      assert.equal(noMainRestored.value.formatVersion, 1);
      assert.equal(noMainRestored.value.text, noMainText);
    }
    checks.absenceOfMain = {
      cutStatus: noMainCut.value.status,
      rollbackStatus: noMainRollback.value.status,
      restored: true,
    };
    const mainBlocks = (
      await pool.query<{ blockId: string; kind: string; line: number; endLine: number; hash: string }>(
        `select "blockId","kind","line","endLine","hash" from "documentBlocks"
         where "artifactId"=$1 and "tabId"='main' and "deletedAt" is null order by "ordinal"`,
        [seeded.artifactId],
      )
    ).rows;
    const mainBlockRows = mainBlocks.map((row) => row.kind);
    const mappedBlocks = mainBlocks
      .filter((row) => row.kind !== "table")
      .map((row) => {
        const lines = seeded.mainText.split("\n");
        return {
          id: row.blockId,
          kind: row.kind,
          content: lines.slice(Math.max(0, row.line - 1), Math.max(row.line, row.endLine)).join("\n"),
        };
      });
    const prematureConverted = convertGfmMarkdownToDocV2(
      {
        artifactId: seeded.artifactId,
        tabId: "main",
        document: { formatVersion: 1, text: seeded.mainText },
        blocks: mappedBlocks,
        sourceSeq: null,
        boundarySeq: null,
      },
      {},
    );
    assert.equal(prematureConverted.ok, true);
    if (!prematureConverted.ok) throw new Error("premature map fixture conversion failed");
    const prematureValidation = validateDocV2ConversionCutMap(prematureConverted.value.map, seeded.artifactId, [
      { tabId: "main", sourceSeq: 2, boundarySeq: 3 },
    ]);
    assert.equal(prematureValidation.ok, false);
    if (!prematureValidation.ok) assert.equal(prematureValidation.reason, "premature_conversion_map");
    const prematureWrite = await docV2Store.writeConversionMap({
      artifactId: seeded.artifactId,
      map: prematureConverted.value.map,
    });
    assert.equal(prematureWrite.saved, false);
    if (!prematureWrite.saved) assert.equal(prematureWrite.detail, "explicit_source_seq_required");
    const invalidTabMap = {
      ...prematureConverted.value.map,
      tabs: { "Main.Tab": { ...prematureConverted.value.map.tabs.main, tabId: "Main.Tab" } },
    };
    const invalidTabValidation = validateDocV2ConversionCutMap(invalidTabMap, seeded.artifactId, [
      { tabId: "main", sourceSeq: 2, boundarySeq: 3 },
    ]);
    assert.equal(invalidTabValidation.ok, false);
    const unknownTab = validateDocV2ConversionCutMap(prematureConverted.value.map, seeded.artifactId, [
      { tabId: "main", sourceSeq: 2, boundarySeq: 3 },
      { tabId: "notas", sourceSeq: 2, boundarySeq: 3 },
    ]);
    assert.equal(unknownTab.ok, false);
    const preDbAfterPremature = await dbState(pool, seeded.artifactId);
    assert.deepEqual(preDbAfterPremature, preDb, "premature and invalid maps never mutate the artifact");
    checks.rejectedMapsWithoutMutation = {
      premature: prematureWrite,
      invalidTabReason: invalidTabValidation.ok ? null : invalidTabValidation.reason,
      missingTabReason: unknownTab.ok ? null : unknownTab.reason,
    };
    const expectedRace = await cutDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
      expected: { main: { seq: 1, formatVersion: 1 }, notas: { seq: 2, formatVersion: 1 } },
    });
    assert.equal(expectedRace.ok, false);
    if (!expectedRace.ok) assert.equal(expectedRace.reason, "draft_changed_before_cut");
    assert.deepEqual(await dbState(pool, seeded.artifactId), preDb, "a stale expected base never mutates");
    const failingStore = Object.create(artifactStore) as ArtifactStore & { deletedKeys: string[] };
    failingStore.deletedKeys = [];
    let putCount = 0;
    failingStore.putRevisionAtKey = async (storageKey, bytes, sha256) => {
      putCount += 1;
      if (putCount === 2) return { ok: false, kind: "conflict", reason: "injected_storage_failure" };
      return artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
    };
    failingStore.deleteRevision = async (storageKey) => {
      failingStore.deletedKeys.push(storageKey);
      return artifactStore.deleteRevision(storageKey);
    };
    const storageFailure = await cutDocV2V1Conversion({
      database,
      artifactStore: failingStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    assert.equal(storageFailure.ok, false);
    if (!storageFailure.ok) {
      assert.equal(storageFailure.kind, "storage");
      assert.equal(storageFailure.reason, "injected_storage_failure");
    }
    assert.equal(putCount, 2);
    assert.equal(failingStore.deletedKeys.length >= 1, true, "uploaded boundary bytes are cleaned on storage failure");
    assert.deepEqual(await dbState(pool, seeded.artifactId), preDb, "storage failure leaves the database untouched");
    await pool.query(
      `create or replace function f1_injected_fail() returns trigger language plpgsql as $$
       begin
         if new."artifactId" = current_setting('f1.injected_artifact', true) then
           raise exception 'f1_injected_failure';
         end if;
         return new;
       end;
       $$`,
    );
    await pool.query("select set_config('f1.injected_artifact', $1, false)", [seeded.artifactId]);
    await pool.query(
      `create trigger f1_injected_fail_trg before update on "documentTabs" for each row execute function f1_injected_fail()`,
    );
    const midFailure = await cutDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    await pool.query(`drop trigger if exists f1_injected_fail_trg on "documentTabs"`);
    await pool.query(`drop function if exists f1_injected_fail()`);
    assert.equal(midFailure.ok, false);
    if (!midFailure.ok) {
      assert.equal(midFailure.reason, "conversion_cut_failed");
      assert.match(midFailure.detail ?? "", /f1_injected_failure/);
    }
    assert.deepEqual(await dbState(pool, seeded.artifactId), preDb, "mid-transaction failure rolls back fully");
    checks.isolatedFailures = {
      staleBase: { reason: expectedRace.ok ? null : expectedRace.reason, mutated: false },
      storagePut: {
        reason: storageFailure.ok ? null : storageFailure.reason,
        uploadedDeleted: failingStore.deletedKeys.length,
        mutated: false,
      },
      midTransaction: {
        reason: midFailure.ok ? null : midFailure.detail,
        mutated: false,
      },
    };
    let releaseCut: () => void = () => undefined;
    let signalLocked: () => void = () => undefined;
    const cutGate = new Promise<void>((resolve) => {
      releaseCut = resolve;
    });
    const lockedGate = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const expectedRevisionId = frozen.ok ? frozen.value.revisionId : null;
    let casSettled = false;
    let casResult: Awaited<ReturnType<typeof setRevisionCas>> | undefined;
    let csCas: Promise<Awaited<ReturnType<typeof setRevisionCas>>> | null = null;
    const cutPromise = cutDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
      expected: { main: { seq: 2, formatVersion: 1 }, notas: { seq: 2, formatVersion: 1 } },
      steps: {
        beforeCommit: async () => {
          signalLocked();
          await cutGate;
        },
      },
    });
    await lockedGate;
    csCas = setRevisionCas(database.db, {
      artifactId: seeded.artifactId,
      ownerId: seeded.ownerId,
      expectedRevisionId,
      next: {
        revision: 9,
        sizeBytes: 8,
        sha256: "b".repeat(64),
        storageKey: newRevisionStorageKey(),
        observedSizeBytes: 8,
      },
    }).then((result) => {
      casSettled = true;
      casResult = result;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const settledDuringCut = casSettled;
    releaseCut();
    const cut = await cutPromise;
    assert.ok(csCas);
    const racedCas = await (csCas as Promise<Awaited<ReturnType<typeof setRevisionCas>>>);
    assert.equal(settledDuringCut, false, "the concurrent CAS waits on the conversion transaction locks");
    assert.equal(racedCas.ok, false, "the concurrent CAS is refused after conversion commits");
    if (!racedCas.ok) assert.match(racedCas.reason, /version_mismatch|current_revision_changed/);
    assert.equal(casResult, racedCas);
    assert.equal(cut.ok, true, JSON.stringify(cut));
    if (!cut.ok) throw new Error("cut failed");
    assert.equal(cut.value.status, "cut");
    assert.equal(cut.value.map.tabs.main?.boundary.sourceSeq, 2);
    assert.equal(cut.value.map.tabs.main?.boundary.boundarySeq, 3);
    assert.equal(cut.value.map.tabs.notas?.boundary.sourceSeq, 2);
    assert.equal(cut.value.map.tabs.notas?.boundary.boundarySeq, 3);
    const rowsAfterCut = await pool.query<{
      tabId: string;
      seq: number;
      formatVersion: number;
      state: unknown;
      anchors: unknown;
      anchorMap: unknown;
      provenance: unknown;
    }>(
      `select "tabId","seq","formatVersion","state","anchors","anchorMap","provenance" from "documentDrafts" where "artifactId"=$1 order by "tabId"`,
      [seeded.artifactId],
    );
    for (const row of rowsAfterCut.rows) {
      assert.equal(row.formatVersion, 2);
      assert.equal(row.seq, 3);
      const validated = validateDocV2State(row.state, { tabId: row.tabId });
      assert.equal(validated.ok, true, JSON.stringify(validated));
    }
    const mainV2State = rowsAfterCut.rows.find((row) => row.tabId === "main")?.state as DocV2State;
    const notasV2State = rowsAfterCut.rows.find((row) => row.tabId === "notas")?.state as DocV2State;
    assert.equal(projectMarkdown(mainV2State).markdown.trimEnd(), seeded.mainText.trimEnd());
    assert.equal(projectMarkdown(notasV2State).markdown.trimEnd(), seeded.notasText.trimEnd());
    const commentsAfterCut = await pool.query<{ id: string; anchor: Record<string, unknown> }>(
      `select "id","anchor" from "artifactComments" where "artifactId"=$1 and "parentId" is null order by "id"`,
      [seeded.artifactId],
    );
    for (const row of commentsAfterCut.rows) {
      assert.equal(row.anchor.kind, "doc-v2", `comment ${row.id} carries a doc-v2 anchor`);
      assert.match(String(row.anchor.nodeId), /^n_[0-9a-f]{32}$/);
    }
    const mapStored = await docV2Store.readConversionMap({ artifactId: seeded.artifactId });
    assert.deepEqual(validateDocV2ConversionMap(mapStored).ok, true);
    const mapDigest = compactDigest(mapStored);
    const persistedMap = validateDocV2ConversionMap(mapStored);
    assert.equal(persistedMap.ok, true);
    if (!persistedMap.ok) throw new Error("persisted map invalid");
    assert.equal(canonicalConversionMapDigest(persistedMap.value), mapDigest);
    const afterCutDb = await dbState(pool, seeded.artifactId);
    const afterCutPermissions = await permissionMatrixOf(docV2Store, seeded.artifactId, seeded.users);
    assert.deepEqual(afterCutPermissions, prePermissions, "permission matrix survives conversion");
    const afterCutState = JSON.parse(JSON.stringify(afterCutDb)) as Record<string, Array<Record<string, unknown>>>;
    const beforeState = JSON.parse(JSON.stringify(preDb)) as Record<string, Array<Record<string, unknown>>>;
    assert.deepEqual(afterCutState.suggestions, beforeState.suggestions, "v1 suggestions are preserved untouched");
    assert.deepEqual(afterCutState.suggestionOps, beforeState.suggestionOps, "v1 suggestion ops are preserved");
    assert.deepEqual(afterCutState.links, beforeState.links, "historical and live links are preserved");
    assert.deepEqual(afterCutState.shares, beforeState.shares, "shares are preserved");
    assert.deepEqual(afterCutState.blocks, beforeState.blocks, "block ledger is preserved for rollback");
    const dualAfterCutV1 = await textAt({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      seq: 2,
      applyDocV2Operations: createDocV2OperationApplier(),
    });
    assert.equal(dualAfterCutV1.ok, true, JSON.stringify(dualAfterCutV1));
    if (dualAfterCutV1.ok) {
      assert.equal(dualAfterCutV1.value.formatVersion, 1);
      assert.equal(dualAfterCutV1.value.text, seeded.mainText);
    }
    const dualAfterCutV2 = await textAt({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      seq: 3,
      applyDocV2Operations: createDocV2OperationApplier(),
    });
    assert.equal(dualAfterCutV2.ok, true, JSON.stringify(dualAfterCutV2));
    if (dualAfterCutV2.ok) assert.equal(dualAfterCutV2.value.formatVersion, 2);
    const replayCut = await cutDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    assert.equal(replayCut.ok, true, JSON.stringify(replayCut));
    if (replayCut.ok) assert.equal(replayCut.value.status, "replayed");
    assert.deepEqual(
      await dbState(pool, seeded.artifactId),
      afterCutDb,
      "retry after commit adds no duplicate revision or draft",
    );
    const pinnedRevision = await pool.query<{ storageKey: string; sha256: string; formatVersion: number }>(
      `select "storageKey","sha256","formatVersion" from "artifactRevisions" where "id"=$1`,
      [seeded.mainRevision1Id],
    );
    const pinnedRow = pinnedRevision.rows[0];
    assert.ok(pinnedRow);
    if (pinnedRow) {
      const bytes = await artifactStore.getRevision(pinnedRow.storageKey, pinnedRow.sha256);
      assert.equal(bytes.ok, true);
      if (bytes.ok) {
        const decoded = readRevisionBytes(bytes.value.bytes, pinnedRow.formatVersion, { tabId: "main" });
        assert.equal(decoded.ok, true);
        if (decoded.ok) assert.equal(decoded.value.formatVersion, 1);
      }
    }
    checks.casRace = {
      casWaitedOnConversionLocks: !settledDuringCut,
      casRefusedReason: racedCas.ok ? null : racedCas.reason,
      conversionStatus: cut.value.status,
    };
    checks.conversion = {
      status: cut.value.status,
      boundaryByTab: {
        main: cut.value.map.tabs.main?.boundary,
        notas: cut.value.map.tabs.notas?.boundary,
      },
      mapDigest,
      commentsConverted: commentsAfterCut.rows.length,
      contentMatches: true,
      permissionsEqual: true,
      linksEqual: true,
      suggestionsEqual: true,
      dualReaders: { v1AtSourceSeq: true, v2AtBoundarySeq: true },
      crashBetweenCommitAndProjection: {
        simulated: "retry_after_commit_before_projection_ack",
        replayStatus: replayCut.ok ? replayCut.value.status : null,
        duplicateRevisions: 0,
      },
    };
    const rollback = await rollbackDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    assert.equal(rollback.ok, true, JSON.stringify(rollback));
    if (!rollback.ok) throw new Error("rollback failed");
    assert.equal(rollback.value.status, "rolled_back");
    const rowsAfterRollback = await pool.query<{
      tabId: string;
      seq: number;
      formatVersion: number;
      state: unknown;
      anchors: unknown;
    }>(
      `select "tabId","seq","formatVersion","state","anchors" from "documentDrafts" where "artifactId"=$1 order by "tabId"`,
      [seeded.artifactId],
    );
    for (const row of rowsAfterRollback.rows) {
      assert.equal(row.formatVersion, 1);
      assert.equal(row.seq, 4);
      const state = row.state as { formatVersion: number; text: string };
      assert.equal(state.formatVersion, 1);
      assert.equal(state.text, row.tabId === "main" ? seeded.mainText : seeded.notasText);
      assert.deepEqual(row.anchors, []);
    }
    const commentsAfterRollback = await pool.query<{ id: string; anchor: Record<string, unknown> }>(
      `select "id","anchor" from "artifactComments" where "artifactId"=$1 and "parentId" is null order by "id"`,
      [seeded.artifactId],
    );
    for (const row of commentsAfterRollback.rows)
      assert.equal(row.anchor.kind, "block", `comment ${row.id} restored to block anchor`);
    const afterRollbackDb = await dbState(pool, seeded.artifactId);
    const afterRollbackState = JSON.parse(JSON.stringify(afterRollbackDb)) as Record<
      string,
      Array<Record<string, unknown>>
    >;
    assert.deepEqual(afterRollbackState.suggestions, beforeState.suggestions, "suggestions survive rollback");
    assert.deepEqual(afterRollbackState.suggestionOps, beforeState.suggestionOps, "suggestion ops survive rollback");
    assert.deepEqual(afterRollbackState.links, beforeState.links, "links survive rollback");
    assert.deepEqual(afterRollbackState.shares, beforeState.shares, "shares survive rollback");
    assert.deepEqual(afterRollbackState.blocks, beforeState.blocks, "block ledger survives rollback");
    assert.deepEqual(
      await permissionMatrixOf(docV2Store, seeded.artifactId, seeded.users),
      prePermissions,
      "permission matrix survives rollback",
    );
    const replayRollback = await rollbackDocV2V1Conversion({
      database,
      artifactStore,
      artifactId: seeded.artifactId,
      actor: { authorId: seeded.ownerId, authorKind: "person" },
    });
    assert.equal(replayRollback.ok, true, JSON.stringify(replayRollback));
    if (replayRollback.ok) assert.equal(replayRollback.value.status, "replayed");
    const rolledBackDb = await dbState(pool, seeded.artifactId);
    assert.deepEqual(rolledBackDb, afterRollbackDb, "rollback retry adds no duplicate revision");
    const dualAfterRollbackV1Boundary = await textAt({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      seq: 3,
      applyDocV2Operations: createDocV2OperationApplier(),
    });
    assert.equal(dualAfterRollbackV1Boundary.ok, true, JSON.stringify(dualAfterRollbackV1Boundary));
    if (dualAfterRollbackV1Boundary.ok) assert.equal(dualAfterRollbackV1Boundary.value.formatVersion, 2);
    const dualAfterRollbackV1Source = await textAt({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      seq: 2,
      applyDocV2Operations: createDocV2OperationApplier(),
    });
    assert.equal(dualAfterRollbackV1Source.ok, true);
    if (dualAfterRollbackV1Source.ok) {
      assert.equal(dualAfterRollbackV1Source.value.formatVersion, 1);
      assert.equal(dualAfterRollbackV1Source.value.text, seeded.mainText);
    }
    const postRollbackText = "# Synthetic v1\n\nGuardado v1 tras rollback.\n";
    const savedAfterRollback = await applyOperations({
      store,
      artifactStore,
      artifactId: seeded.artifactId,
      tabId: "main",
      authorKind: "person",
      authorId: seeded.ownerId,
      baseSeq: 4,
      idempotencyKey: "f1-v1-save-after-rollback",
      ops: [{ op: "replace_document", text: postRollbackText }],
    });
    assert.equal(savedAfterRollback.ok, true, JSON.stringify(savedAfterRollback));
    const openedAfterRollback = await openDraft({ store, artifactStore, artifactId: seeded.artifactId, tabId: "main" });
    assert.equal(openedAfterRollback.ok, true);
    if (openedAfterRollback.ok) {
      assert.equal(openedAfterRollback.value.formatVersion, 1);
      assert.equal(openedAfterRollback.value.text, postRollbackText);
    }
    checks.rollback = {
      status: rollback.value.status,
      restoreSeq: rollback.value.tabs.map((tab) => tab.restoreSeq),
      commentsRestored: commentsAfterRollback.rows.length,
      permissionsEqual: true,
      linksEqual: true,
      suggestionsEqual: true,
      dualReaders: { v2BoundaryStillReadable: true, v1SourceStillReadable: true, v1DraftReadable: true },
      replayStatus: replayRollback.ok ? replayRollback.value.status : null,
      v1SaveAfterRollback: { seq: savedAfterRollback.ok ? savedAfterRollback.value.seq : null, readMatches: true },
    };
    const legacyDeliveredNode = "n_0123456789abcdef0123456789abcdef";
    const legacyEmptyNode = "n_fedcba9876543210fedcba9876543210";
    const legacyStateRaw = {
      formatVersion: 2,
      kind: "doc",
      doc: {
        type: "doc",
        attrs: { schemaVersion: 1 },
        content: [
          { type: "paragraph", attrs: { nodeId: legacyDeliveredNode }, content: [{ type: "text", text: "Entregado" }] },
          { type: "paragraph", attrs: { nodeId: legacyEmptyNode }, content: [] },
        ],
      },
    };
    const legacyValidated = validateDocV2State(legacyStateRaw, { tabId: "main" });
    assert.equal(legacyValidated.ok, true);
    if (!legacyValidated.ok) throw new Error("legacy v2 state invalid");
    const legacyProvenance = {
      version: 1,
      nodes: {
        [legacyEmptyNode]: [{ roots: [legacyDeliveredNode], length: 0 }],
      },
    };
    await pool.query(
      `insert into "documentTabs" ("artifactId","tabId","name","position","publishedSeq")
       values ($1,'main','Main',0,5)`,
      [seeded.oldV2ArtifactId],
    );
    await pool.query(
      `insert into "documentDrafts" ("artifactId","tabId","seq","formatVersion","state","anchors","anchorMap","protectedNodes","provenance","updatedByUserId")
       values ($1,'main',5,2,$2::jsonb,$3::jsonb,$4::jsonb,'[]'::jsonb,$5::jsonb,$6)`,
      [
        seeded.oldV2ArtifactId,
        JSON.stringify(legacyStateRaw),
        JSON.stringify([]),
        JSON.stringify({}),
        JSON.stringify(legacyProvenance),
        seeded.ownerId,
      ],
    );
    const legacyDraftRow = await pool.query<{ state: unknown; provenance: unknown }>(
      `select "state","provenance" from "documentDrafts" where "artifactId"=$1 and "tabId"='main'`,
      [seeded.oldV2ArtifactId],
    );
    const legacyReview = reviewDocV2Provenance({
      state: legacyValidated.value,
      provenance: legacyDraftRow.rows[0]?.provenance,
    });
    assert.equal(legacyReview.needsReview, true);
    assert.equal(legacyReview.publishable, false);
    assert.equal(
      legacyReview.issues.some((issue) => issue.reason === "empty_owned_segment"),
      true,
      "legacy split provenance on an empty part is flagged",
    );
    const sanitizedReview = reviewDocV2Provenance({
      state: legacyValidated.value,
      provenance: legacyReview.sanitized,
    });
    assert.equal(sanitizedReview.publishable, true);
    const recalculatedReview = reviewDocV2Provenance({
      state: legacyValidated.value,
      provenance: legacyReview.recalculated,
    });
    assert.equal(recalculatedReview.publishable, true);
    checks.legacyV2Provenance = {
      needsReview: legacyReview.needsReview,
      publishable: legacyReview.publishable,
      issues: legacyReview.issues,
      sanitizedPublishable: sanitizedReview.publishable,
      recalculatedPublishable: recalculatedReview.publishable,
    };
    report.network = {
      portsBound: ownsGarage === null ? 0 : 1,
      garage:
        ownsGarage === null ? null : { port: ownsGarage.port, portFreeBeforeStart: ownsGarage.portFreeBeforeStart },
      cdpUsed: false,
      reason: "domain rehearsal against disposable Postgres and S3 only",
    };
    report.storageMode = s3Mode;
    report.fixture = {
      artifactId: seeded.artifactId,
      tabs: ["main", "notas"],
      mainBlocks: mainBlockRows,
      commentIds: seeded.commentIds,
      suggestionId: seeded.suggestionId,
      historicalPinnedRevisionId: seeded.mainRevision1Id,
    };
    report.storageKeys = bucketName === null ? null : await listBucketKeys(storage!.client, bucketName);
    result = {
      ok: true,
      checks,
      evidence: report,
      cleanup,
    };
  } finally {
    if (database !== null) await database.close().catch(() => undefined);
    const dropped = await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).then(
      () => true,
      () => false,
    );
    const check = await admin
      .query("select 1 from pg_database where datname=$1", [databaseName])
      .then((response) => response.rowCount === 0)
      .catch(() => false);
    let bucketDisposed = true;
    if (ownsGarage !== null) {
      await execFileAsync("docker", ["rm", "-f", ownsGarage.name], { timeout: 15_000 }).catch(() => {
        bucketDisposed = false;
      });
      if (storage !== null) storage.destroy();
    } else if (ownsBucket && bucketName !== null && storage !== null) {
      await disposeBucket(storage.client, bucketName).catch(() => {
        bucketDisposed = false;
      });
      storage.destroy();
    }
    await admin.end().catch(() => undefined);
    cleanup = { databaseDropped: dropped && check, bucketDisposed };
  }
  if (result === null) throw new Error("the rehearsal did not produce a report");
  if (!cleanup.databaseDropped) throw new Error(`disposable database cleanup failed for ${databaseName}`);
  if (!cleanup.bucketDisposed) throw new Error("disposable bucket cleanup failed");
  result.cleanup = cleanup;
  return result;
}

const compactDigest = (map: unknown): string => {
  const validated = validateDocV2ConversionMap(map);
  if (!validated.ok) return sha256Hex(utf8.encode("invalid-map"));
  return canonicalConversionMapDigest(validated.value);
};
