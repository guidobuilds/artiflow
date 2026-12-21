import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { Hono } from "hono";

import { validateDocV2State } from "@artiflow/domain/doc-v2";
import { docV2StateToEditorJson } from "@artiflow/domain/doc-v2-editor";
import { ConfigError, loadConfig } from "../apps/api/src/config.ts";
import { createDatabase } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createDocV2Artifact } from "../apps/api/src/domain/documents/doc-v2-create.ts";
import {
  createManualArtifactsApp,
  type ManualArtifactWriteInput,
  type ManualArtifactWriteResult,
} from "../apps/api/src/routes/manual-artifacts.ts";
import { createEditingApp } from "../apps/api/src/routes/editing.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";
const ORIGIN = "http://127.0.0.1:5173";

const TEST_SECRET = "test-only-fixed-nonsecret-value-0123456789";

function validConfigEnv(): Record<string, string> {
  return {
    NODE_ENV: "development",
    ARTIFLOW_API_HOST: "127.0.0.1",
    ARTIFLOW_API_PORT: "8787",
    ARTIFLOW_PUBLIC_ORIGIN: ORIGIN,
    ARTIFLOW_DEMO_AUTH: "1",
    ARTIFLOW_AUTH_SECRET: TEST_SECRET,
    DATABASE_URL: "postgres://artiflow:local@127.0.0.1:5432/artiflow",
    ARTIFLOW_S3_ENDPOINT: "http://127.0.0.1:9000",
    ARTIFLOW_S3_REGION: "us-east-1",
    ARTIFLOW_S3_BUCKET: "artiflow-local",
    ARTIFLOW_S3_ACCESS_KEY_ID: "local-access-key",
    ARTIFLOW_S3_SECRET_ACCESS_KEY: "local-secret-key",
  };
}

test("Doc v2 new-document activation is off by default and accepts only 0 or 1", () => {
  assert.equal(loadConfig(validConfigEnv()).docV2NewDocs, false);
  assert.equal(loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_NEW_DOCS: "0" }).docV2NewDocs, false);
  assert.equal(loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_NEW_DOCS: "1" }).docV2NewDocs, true);
  assert.throws(
    () => loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_NEW_DOCS: "yes" }),
    (error: unknown) => error instanceof ConfigError && error.message.includes("ARTIFLOW_DOC_V2_NEW_DOCS"),
  );
});

test("Docs v2 automatic history retention limit defaults to 100 and accepts only a bounded positive integer", () => {
  assert.equal(loadConfig(validConfigEnv()).docV2HistoryAutomaticLimit, 100);
  assert.equal(
    loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT: "7" }).docV2HistoryAutomaticLimit,
    7,
  );
  assert.equal(
    loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT: "5000" }).docV2HistoryAutomaticLimit,
    5000,
  );
  for (const invalid of ["0", "-1", "abc", "5001", "1.5"]) {
    assert.throws(
      () => loadConfig({ ...validConfigEnv(), ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT: invalid }),
      (error: unknown) =>
        error instanceof ConfigError && error.message.includes("ARTIFLOW_DOC_V2_HISTORY_AUTOMATIC_LIMIT"),
      invalid,
    );
  }
});

test("manual creation uses the v2 writer only for markdown when provided and keeps v1 otherwise", async () => {
  const calls: { v1: ManualArtifactWriteInput[]; v2: { ownerId: string; title: string }[] } = { v1: [], v2: [] };
  const v1Writer = async (input: ManualArtifactWriteInput): Promise<ManualArtifactWriteResult> => {
    calls.v1.push(input);
    return { ok: true, artifactId: "artifact-v1", revisionId: "revision-v1" };
  };
  const v2Writer = async (input: { ownerId: string; title: string }): Promise<ManualArtifactWriteResult> => {
    calls.v2.push(input);
    return { ok: true, artifactId: "artifact-v2", revisionId: "revision-v2", formatVersion: 2 };
  };
  const auth = {
    api: { getSession: async () => ({ user: { id: "user-one" }, session: { id: "session-one" } }) },
  } as unknown as Parameters<typeof createManualArtifactsApp>[0]["auth"];
  const app = new Hono();
  app.route("/", createManualArtifactsApp({ auth, publicOrigin: ORIGIN, writer: v1Writer, docV2Writer: v2Writer }));
  const request = (kind: string) =>
    app.request("/api/artifacts/new", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ kind }),
    });
  const markdown = await request("markdown");
  assert.equal(markdown.status, 201);
  assert.deepEqual(await markdown.json(), {
    artifactId: "artifact-v2",
    kind: "markdown",
    title: "Untitled document",
    revisionId: "revision-v2",
    formatVersion: 2,
  });
  assert.equal(calls.v2.length, 1);
  assert.equal(calls.v1.length, 0);
  const canvas = await request("canvas");
  assert.equal(canvas.status, 201);
  const canvasBody = (await canvas.json()) as Record<string, unknown>;
  assert.equal(canvasBody.artifactId, "artifact-v1");
  assert.equal("formatVersion" in canvasBody, false);
  assert.equal(calls.v1.length, 1);
  assert.equal(calls.v1[0]?.kind, "canvas");

  const legacyApp = new Hono();
  legacyApp.route("/", createManualArtifactsApp({ auth, publicOrigin: ORIGIN, writer: v1Writer }));
  const legacy = await legacyApp.request("/api/artifacts/new", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ kind: "markdown" }),
  });
  assert.equal(legacy.status, 201);
  assert.equal(calls.v1.length, 2);
  assert.deepEqual(calls.v1[1]?.bytes, new TextEncoder().encode("# Untitled document\n"));
});

test(
  "v2 creation persists draft and initial snapshot atomically and HTTP reads and protects it",
  { skip: SKIP, timeout: 60_000 },
  async () => {
    const rawUrl = new URL(DATABASE_URL);
    assert.equal(
      LOOPBACK_HOSTS.has(rawUrl.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
      true,
      "test database must be loopback",
    );
    const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
    const name = `artiflow_c1_api_${randomUUID().replaceAll("-", "")}`;
    let database: ReturnType<typeof createDatabase> | null = null;
    try {
      await admin.query("CREATE DATABASE " + escapeIdentifier(name));
      const testUrl = new URL(rawUrl.toString());
      testUrl.pathname = `/${name}`;
      const migratePool = new Pool({ connectionString: testUrl.toString(), max: 1 });
      try {
        await migrate(drizzle(migratePool), { migrationsFolder: MIGRATIONS });
      } finally {
        await migratePool.end();
      }
      database = createDatabase(testUrl.toString());
      const ownerId = randomUUID();
      const readerId = randomUUID();
      for (const [label, id] of [
        ["owner", ownerId],
        ["reader", readerId],
      ] as const) {
        await database.pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
          id,
          label,
          `${label}-${id}@example.test`,
        ]);
      }
      const artifacts = memoryStore();
      const created = await createDocV2Artifact({
        database,
        artifactStore: artifacts.store,
        ownerId,
        title: "Untitled document",
      });
      assert.equal(created.ok, true, created.ok ? "" : created.reason);
      if (!created.ok) return;
      const artifactId = created.value.artifactId;
      const revisionId = created.value.revisionId;
      const revisionRows = await database.pool.query<{
        id: string;
        formatVersion: number;
        revision: number;
        tabId: string;
        storageKey: string;
        sha256: string;
      }>(
        `select id, "formatVersion", revision, "tabId", "storageKey", sha256 from "artifactRevisions" where "artifactId" = $1`,
        [artifactId],
      );
      assert.equal(revisionRows.rows.length, 1);
      const revision = revisionRows.rows[0];
      assert.equal(revision?.id, revisionId);
      assert.equal(revision?.formatVersion, 2);
      assert.equal(revision?.revision, 1);
      assert.equal(revision?.tabId, "main");
      const draftRows = await database.pool.query<{
        tabId: string;
        seq: number;
        formatVersion: number;
        state: unknown;
        anchors: unknown;
        protectedNodes: unknown;
      }>(
        `select "tabId", seq, "formatVersion", state, anchors, "protectedNodes" from "documentDrafts" where "artifactId" = $1`,
        [artifactId],
      );
      assert.equal(draftRows.rows.length, 1);
      const draft = draftRows.rows[0];
      assert.equal(draft?.seq, 0);
      assert.equal(draft?.formatVersion, 2);
      assert.deepEqual(draft?.anchors, []);
      assert.deepEqual(draft?.protectedNodes, []);
      const validated = validateDocV2State(draft?.state);
      assert.equal(validated.ok, true);
      if (!validated.ok) return;
      const tabRows = await database.pool.query<{ tabId: string; currentRevisionId: string }>(
        `select "tabId", "currentRevisionId" from "documentTabs" where "artifactId" = $1`,
        [artifactId],
      );
      assert.deepEqual(tabRows.rows, [{ tabId: "main", currentRevisionId: revisionId }]);
      const artifactRows = await database.pool.query<{ currentRevisionId: string; observedSizeBytes: number }>(
        `select "currentRevisionId", "observedSizeBytes" from artifacts where id = $1`,
        [artifactId],
      );
      assert.equal(artifactRows.rows[0]?.currentRevisionId, revisionId);
      assert.equal(artifactRows.rows[0]?.observedSizeBytes, created.value.sizeBytes);
      const storedBytes = await artifacts.store.getRevision(revision?.storageKey ?? "", revision?.sha256 ?? "");
      assert.equal(storedBytes.ok, true);
      if (storedBytes.ok) {
        assert.equal(createHash("sha256").update(storedBytes.value.bytes).digest("hex"), revision?.sha256);
        const parsed = validateDocV2State(JSON.parse(new TextDecoder().decode(storedBytes.value.bytes)) as unknown);
        assert.equal(parsed.ok, true);
        if (parsed.ok)
          assert.equal(JSON.stringify(docV2StateToEditorJson(parsed.value)).includes("Untitled document"), true);
      }
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role)
         values ($1, $2, $3, 'reader')`,
        [artifactId, readerId, ownerId],
      );
      const auth = {
        api: {
          getSession: async ({ headers }: { headers: Headers }) => {
            const id = headers.get("x-test-user");
            return id === null ? null : { user: { id }, session: { id: `session-${id}` } };
          },
        },
      } as unknown as Parameters<typeof createEditingApp>[0]["auth"];
      const app = new Hono();
      app.route("/", createEditingApp({ database, auth, store: artifacts.store, publicOrigin: ORIGIN }));
      const request = (path: string, init: RequestInit, userId: string) =>
        app.request(`${ORIGIN}${path}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string> | undefined), "x-test-user": userId },
        });
      const document = await request(`/api/artifacts/${artifactId}/document`, {}, ownerId);
      assert.equal(document.status, 200);
      const body = (await document.json()) as Record<string, unknown>;
      assert.equal(body.formatVersion, 2);
      assert.equal(body.schemaVersion, 1);
      assert.equal(body.seq, 0);
      assert.deepEqual(body.protectedNodes, []);
      assert.equal("text" in body, false);
      const docBody = validateDocV2State({ formatVersion: 2, kind: "doc", doc: body.doc });
      assert.equal(docBody.ok, true, JSON.stringify({ error: docBody.ok ? null : docBody.error }));
      if (docBody.ok) {
        assert.equal(JSON.stringify(docBody.value.doc.content[0]).includes("Untitled document"), true);
      }

      const asReader = await request(`/api/artifacts/${artifactId}/document`, {}, readerId);
      assert.equal(asReader.status, 200);
      const headingId = (validated.value.doc.content[0] as { attrs: { nodeId: string } }).attrs.nodeId;
      const forbidden = await request(
        `/api/artifacts/${artifactId}/doc-v2/protection`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ tabId: "main", add: [headingId] }),
        },
        readerId,
      );
      assert.equal(forbidden.status, 403);
      const protectedReply = await request(
        `/api/artifacts/${artifactId}/doc-v2/protection`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ tabId: "main", add: [headingId] }),
        },
        ownerId,
      );
      assert.equal(protectedReply.status, 200, await protectedReply.clone().text());
      const protectedBody = (await protectedReply.json()) as { protectedNodes: string[] };
      assert.deepEqual(protectedBody.protectedNodes, [headingId]);
      const afterProtection = await request(`/api/artifacts/${artifactId}/document`, {}, ownerId);
      assert.equal(afterProtection.status, 200);
      const afterBody = (await afterProtection.json()) as { protectedNodes: string[] };
      assert.deepEqual(afterBody.protectedNodes, [headingId]);
      const unprotectedReply = await request(
        `/api/artifacts/${artifactId}/doc-v2/protection`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ tabId: "main", remove: [headingId], expectedSeq: 0 }),
        },
        ownerId,
      );
      assert.equal(unprotectedReply.status, 200);
      const outsiderReply = await request(
        `/api/artifacts/${artifactId}/doc-v2/protection`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ tabId: "main", add: [headingId] }),
        },
        randomUUID(),
      );
      assert.equal(outsiderReply.status, 404);
    } finally {
      await database?.close().catch(() => undefined);
      await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);
