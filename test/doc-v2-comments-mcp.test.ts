import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { Hono } from "hono";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor } from "@artiflow/domain/doc-v2-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createCommentsApp } from "../apps/api/src/routes/comments.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";
const ORIGIN = "http://127.0.0.1:5173";
const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const nodes = {
  paragraph: nodeIdOf(1),
  code: nodeIdOf(2),
  table: nodeIdOf(3),
  headerRow: nodeIdOf(4),
  header: nodeIdOf(5),
  bodyRow: nodeIdOf(6),
  price: nodeIdOf(7),
  priceParagraph: nodeIdOf(8),
  image: nodeIdOf(9),
} as const;

const docState = (): DocV2State => {
  const checked = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: nodes.paragraph },
          content: [{ type: "text", text: "Una palabra y otra palabra." }],
        },
        {
          type: "codeBlock",
          attrs: { nodeId: nodes.code, language: "ts" },
          content: [{ type: "text", text: "line one\nline two" }],
        },
        {
          type: "table",
          attrs: { nodeId: nodes.table, columns: [{ key: "price", label: "Price", type: "text", formula: null }] },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: nodes.headerRow },
              content: [
                {
                  type: "tableHeader",
                  attrs: { nodeId: nodes.header },
                  content: [
                    { type: "paragraph", attrs: { nodeId: nodeIdOf(10) }, content: [{ type: "text", text: "Price" }] },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              attrs: { nodeId: nodes.bodyRow },
              content: [
                {
                  type: "tableCell",
                  attrs: { nodeId: nodes.price },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { nodeId: nodes.priceParagraph },
                      content: [{ type: "text", text: "$15.000" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "image",
          attrs: {
            nodeId: nodes.image,
            kind: "asset",
            sha256: "b".repeat(64),
            alt: "Cafeteria",
            caption: null,
            width: 640,
            alignment: null,
          },
        },
      ],
    },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

type Seeded = { ownerId: string; commenterId: string; readerId: string; outsiderId: string; artifactId: string };

const insertUser = async (pool: Pool, label: string): Promise<string> => {
  const id = randomUUID();
  await pool.query(`insert into "user" ("id", "name", "email") values ($1, $2, $3)`, [
    id,
    label,
    `${label.toLowerCase().replaceAll(" ", "-")}-${id}@example.test`,
  ]);
  return id;
};

const insertShare = async (pool: Pool, artifactId: string, ownerId: string, userId: string, role: string) => {
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, $4)`,
    [artifactId, userId, ownerId, role],
  );
};

let admin: Pool;
let database: Database;
let pool: Pool;
let databaseName = "";
let workspace: ReturnType<typeof memoryStore>;
let seeded: Seeded;

const seedWorld = async (): Promise<Seeded> => {
  const ownerId = await insertUser(pool, "D4 Owner");
  const commenterId = await insertUser(pool, "D4 Commenter");
  const readerId = await insertUser(pool, "D4 Reader");
  const outsiderId = await insertUser(pool, "D4 Outsider");
  const artifactId = randomUUID();
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'Comments MCP', 'markdown')`,
    [artifactId, ownerId],
  );
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, 'main', 'main', 0)`,
    [artifactId],
  );
  const anchors: DocV2Anchor[] = [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 2, 2, $2::jsonb, $3::jsonb, $4::jsonb, '[]'::jsonb)`,
    [artifactId, JSON.stringify(docState()), JSON.stringify(anchors), JSON.stringify(buildAnchorMap(anchors))],
  );
  await insertShare(pool, artifactId, ownerId, commenterId, "commenter");
  await insertShare(pool, artifactId, ownerId, readerId, "reader");
  return { ownerId, commenterId, readerId, outsiderId, artifactId };
};

const connectMcp = async (userId: string) => {
  const backend = createMcpBackend(database, workspace.store);
  const server = createArtifactTools({
    backend: backend as McpBackend,
    database,
    store: workspace.store,
    publicOrigin: ORIGIN,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
  })({ userId, scopes: ["artifacts:write", "artifacts:read"] });
  const client = new Client({ name: "doc-v2-comments-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; content?: unknown }>;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError ?? false, false, JSON.stringify(payload));
    return payload;
  };
  const refused = async (name: string, args: Record<string, unknown>, error: string) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError, true, `expected ${error}, got ${JSON.stringify(payload)}`);
    assert.equal(payload.error, error, JSON.stringify(payload));
    return payload;
  };
  return { call, ok, refused, close: () => client.close() };
};

const app = () => {
  const hono = new Hono();
  hono.route(
    "/",
    createCommentsApp({
      database,
      auth: {} as never,
      store: workspace.store,
      publicOrigin: ORIGIN,
      principal: true,
    }),
  );
  return hono;
};

const httpCall = async (userId: string, method: string, path: string, body?: unknown) => {
  const response = await app().request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "x-artiflow-principal": JSON.stringify({ userId, scopes: ["artifacts:write", "comments:write"] }),
      "content-type": "application/json",
      origin: ORIGIN,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
};

const commentsOf = async (artifactId: string) =>
  (
    await pool.query<{
      id: string;
      authorId: string;
      anchor: Record<string, unknown>;
      tabId: string | null;
      mentions: string[];
      body: string;
    }>(
      `select "id", "authorId", "anchor", "tabId", "mentions", "body" from "artifactComments" where "artifactId" = $1 order by "createdAt", "id"`,
      [artifactId],
    )
  ).rows;

const draftAnchorsOf = async (artifactId: string) => {
  const result = await pool.query<{ anchors: DocV2Anchor[]; anchorMap: Record<string, string[]> }>(
    `select "anchors", "anchorMap" from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
    [artifactId],
  );
  return result.rows[0] ?? { anchors: [], anchorMap: {} };
};

before(async () => {
  if (!DATABASE_URL) return;
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the MCP comments test needs a disposable loopback database",
  );
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_docv2_comments_mcp_${randomUUID().replaceAll("-", "")}`;
  await admin.query("SELECT 1");
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const url = new URL(raw.toString());
  url.pathname = `/${databaseName}`;
  database = createDatabase(url.toString());
  pool = database.pool;
  workspace = memoryStore();
  const migrations = fileURLToPath(new URL("../drizzle", import.meta.url));
  await migrate(drizzle(pool), { migrationsFolder: migrations });
  seeded = await seedWorld();
});

after(async () => {
  if (database) await database.close().catch(() => undefined);
  if (admin) {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
});

test(
  "MCP Docs v2 comments validate every anchor kind, persist anchors and stay visible in the HTTP panel",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    assert.ok(database, "database was prepared");
    const world = seeded;
    const mcp = await connectMcp(world.ownerId);
    try {
      const validAnchors = [
        {
          anchor: {
            kind: "doc-v2",
            tabId: "main",
            nodeId: nodes.paragraph,
            targetKind: "text",
            start: 4,
            end: 11,
            quotedText: "palabra",
          },
          target: { kind: "text", nodeId: nodes.paragraph, start: 4, end: 11 },
        },
        {
          anchor: {
            kind: "doc-v2",
            tabId: "main",
            nodeId: nodes.code,
            targetKind: "line",
            line: 2,
            quotedText: "line two",
          },
          target: { kind: "node", nodeId: nodes.code },
        },
        {
          anchor: {
            kind: "doc-v2",
            tabId: "main",
            nodeId: nodes.price,
            targetKind: "cell",
            quotedText: "$15.000",
          },
          target: { kind: "node", nodeId: nodes.price },
        },
        {
          anchor: {
            kind: "doc-v2",
            tabId: "main",
            nodeId: nodes.image,
            targetKind: "image",
            region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
            quotedText: "Cafeteria",
          },
          target: { kind: "node", nodeId: nodes.image },
        },
        {
          anchor: {
            kind: "doc-v2",
            tabId: "main",
            nodeId: nodes.paragraph,
            targetKind: "block",
            quotedText: "Una palabra y otra palabra.",
          },
          target: { kind: "node", nodeId: nodes.paragraph },
        },
      ] as const;
      const createdIds: string[] = [];
      for (const [index, entry] of validAnchors.entries()) {
        const added = await mcp.ok("artifact_add_comment", {
          artifactId: world.artifactId,
          anchor: entry.anchor,
          body: `Docs v2 ${index}`,
        });
        assert.equal(typeof added.id, "string");
        createdIds.push(String(added.id));
      }
      const rows = await commentsOf(world.artifactId);
      assert.equal(rows.length, validAnchors.length);
      for (const [index, row] of rows.entries()) {
        assert.equal(row.authorId, world.ownerId);
        assert.equal(row.tabId, null, "main tab comments store a null tabId like HTTP");
        assert.equal(row.anchor.kind, "doc-v2");
        assert.equal(row.anchor.tabId, "main");
        assert.equal(row.anchor.targetKind, validAnchors[index]!.anchor.targetKind);
        assert.equal(row.anchor.quotedText, validAnchors[index]!.anchor.quotedText);
      }
      const lineRow = rows[1]!;
      assert.equal(lineRow.anchor.line, 2);
      assert.equal(lineRow.anchor.start, 0);
      assert.equal(lineRow.anchor.end, 8);
      assert.deepEqual(rows[3]!.anchor.region, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });

      const draft = await draftAnchorsOf(world.artifactId);
      assert.equal(draft.anchors.length, validAnchors.length);
      assert.deepEqual(draft.anchors.map((entry) => entry.id).sort(), [...createdIds].sort());
      for (const [index, entry] of validAnchors.entries()) {
        const saved = draft.anchors.find((candidate) => candidate.id === createdIds[index]);
        assert.deepEqual(saved?.target, entry.target);
      }
      for (const [index, entry] of validAnchors.entries()) {
        const saved = draft.anchors.find((candidate) => candidate.id === createdIds[index]);
        assert.equal(draft.anchorMap[entry.target.nodeId]?.includes(createdIds[index]!), true);
        assert.equal(saved?.tabId, "main");
      }

      const listed = await httpCall(world.ownerId, "GET", `/api/artifacts/${world.artifactId}/comments?tab=main`);
      assert.equal(listed.status, 200);
      const threads = listed.json.comments as Array<{
        id: string;
        anchor: Record<string, unknown>;
        orphaned?: boolean;
        tabId: string;
      }>;
      assert.equal(threads.length, validAnchors.length);
      for (const thread of threads) {
        assert.equal(thread.anchor.kind, "doc-v2");
        assert.equal(thread.orphaned, false);
        assert.equal(thread.tabId, "main");
      }

      const beforeInvalid = await commentsOf(world.artifactId);
      await mcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor: { ...validAnchors[0]!.anchor, quotedText: "otra" },
          body: "stale",
        },
        "anchor_mismatch",
      );
      await mcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor: { ...validAnchors[0]!.anchor, nodeId: nodeIdOf(99) },
          body: "missing node",
        },
        "unknown_node",
      );
      await mcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor: { ...validAnchors[2]!.anchor, nodeId: nodes.paragraph },
          body: "cell on paragraph",
        },
        "invalid_anchor",
      );
      await mcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor: { ...validAnchors[1]!.anchor, nodeId: nodes.paragraph },
          body: "line on paragraph",
        },
        "invalid_anchor",
      );
      await mcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor: { ...validAnchors[0]!.anchor, nodeId: nodes.image },
          body: "text on image",
        },
        "invalid_anchor",
      );
      const malformedRegion = await mcp.call("artifact_add_comment", {
        artifactId: world.artifactId,
        anchor: {
          ...validAnchors[3]!.anchor,
          region: { x: 0.9, y: 0, width: 0.3, height: 0.2 },
        },
        body: "region outside",
      });
      assert.equal(malformedRegion.isError, true, "an out-of-bounds region never reaches the handler");
      assert.equal((await commentsOf(world.artifactId)).length, beforeInvalid.length);
      assert.deepEqual(await draftAnchorsOf(world.artifactId), draft);

      const httpAnchor = {
        kind: "doc-v2",
        tabId: "main",
        nodeId: nodes.code,
        targetKind: "line",
        line: 1,
        quotedText: "line one",
      };
      const httpCreated = await httpCall(world.ownerId, "POST", `/api/artifacts/${world.artifactId}/comments`, {
        anchor: httpAnchor,
        body: "HTTP parity",
      });
      assert.equal(httpCreated.status, 201, JSON.stringify(httpCreated.json));
      const afterHttp = await draftAnchorsOf(world.artifactId);
      assert.equal(afterHttp.anchors.length, validAnchors.length + 1);
      assert.equal(
        afterHttp.anchors.some((entry) => entry.id === httpCreated.json.id),
        true,
      );

      await mcp.close();
      const fresh = await connectMcp(world.ownerId);
      try {
        const listedAgain = await fresh.ok("artifact_list_comments", { artifactId: world.artifactId });
        const listedThreads = listedAgain.comments as Array<{ id: string; anchor: Record<string, unknown> }>;
        assert.equal(listedThreads.length, validAnchors.length + 1);
        assert.equal(
          listedThreads.some((thread) => thread.id === httpCreated.json.id),
          true,
        );
      } finally {
        await fresh.close();
      }
    } finally {
      await mcp.close().catch(() => undefined);
    }
  },
);

test(
  "MCP Docs v2 comments follow B6 permissions, record MCP channel mentions and never widen shares",
  { skip: SKIP, timeout: 120_000 },
  async () => {
    assert.ok(database, "database was prepared");
    const world = await seedWorld();
    const anchor = {
      kind: "doc-v2",
      tabId: "main",
      nodeId: nodes.paragraph,
      targetKind: "text",
      start: 4,
      end: 11,
      quotedText: "palabra",
    };
    const ownerMcp = await connectMcp(world.ownerId);
    const commenterMcp = await connectMcp(world.commenterId);
    const readerMcp = await connectMcp(world.readerId);
    const outsiderMcp = await connectMcp(world.outsiderId);
    try {
      const sharesBefore = await pool.query(
        `select "sharedWithUserId", "role" from "artifactShares" where "artifactId" = $1 order by "sharedWithUserId"`,
        [world.artifactId],
      );
      const ownerMention = await ownerMcp.ok("artifact_add_comment", {
        artifactId: world.artifactId,
        anchor,
        body: `Hola @[D4 Commenter](mention:${world.commenterId})`,
      });
      const ownerRows = await commentsOf(world.artifactId);
      const ownerComment = ownerRows.find((row) => row.id === ownerMention.id);
      assert.deepEqual(ownerComment?.mentions, [world.commenterId]);
      const ownerNotification = await pool.query<{
        recipientId: string;
        kind: string;
        surface: string;
        actorId: string;
        actorKind: string;
        target: Record<string, unknown>;
      }>(
        `select "recipientId", "kind", "surface", "actorId", "actorKind", "target" from "documentV2Notifications" where "artifactId" = $1`,
        [world.artifactId],
      );
      assert.equal(ownerNotification.rows.length, 1);
      assert.equal(ownerNotification.rows[0]?.recipientId, world.commenterId);
      assert.equal(ownerNotification.rows[0]?.kind, "mention");
      assert.equal(ownerNotification.rows[0]?.surface, "mcp");
      assert.equal(ownerNotification.rows[0]?.actorKind, "agent");
      assert.equal(ownerNotification.rows[0]?.actorId, world.ownerId);
      assert.equal(ownerNotification.rows[0]?.target.commentId, ownerMention.id);

      const commenterAdded = await commenterMcp.ok("artifact_add_comment", {
        artifactId: world.artifactId,
        anchor,
        body: `Respuesta @[D4 Owner](mention:${world.ownerId})`,
      });
      const commenterComment = (await commentsOf(world.artifactId)).find((row) => row.id === commenterAdded.id);
      assert.equal(commenterComment?.authorId, world.commenterId);
      const ownerNotice = await pool.query(
        `select "kind", "surface", "actorKind" from "documentV2Notifications" where "artifactId" = $1 and "recipientId" = $2`,
        [world.artifactId, world.ownerId],
      );
      assert.deepEqual(ownerNotice.rows, [{ kind: "mention", surface: "mcp", actorKind: "agent" }]);

      await readerMcp.refused(
        "artifact_add_comment",
        { artifactId: world.artifactId, anchor, body: "Reader cannot comment" },
        "forbidden",
      );
      await outsiderMcp.refused(
        "artifact_add_comment",
        { artifactId: world.artifactId, anchor, body: "Outsider cannot comment" },
        "not_found",
      );
      await ownerMcp.refused(
        "artifact_add_comment",
        {
          artifactId: world.artifactId,
          anchor,
          body: `Hola @[Nadie](mention:${randomUUID()})`,
        },
        "unknown_mention",
      );
      assert.equal((await commentsOf(world.artifactId)).length, 2);

      const httpCommenter = await httpCall(world.commenterId, "POST", `/api/artifacts/${world.artifactId}/comments`, {
        anchor: { ...anchor, start: 19, end: 26 },
        body: `Web @[D4 Owner](mention:${world.ownerId})`,
      });
      assert.equal(httpCommenter.status, 201, JSON.stringify(httpCommenter.json));
      const webNotice = await pool.query(
        `select "surface", "actorKind", "actorId" from "documentV2Notifications" where "artifactId" = $1 and "recipientId" = $2 and "surface" = 'web'`,
        [world.artifactId, world.ownerId],
      );
      assert.deepEqual(webNotice.rows, [{ surface: "web", actorKind: "person", actorId: world.commenterId }]);
      const httpReader = await httpCall(world.readerId, "POST", `/api/artifacts/${world.artifactId}/comments`, {
        anchor,
        body: "Reader cannot comment",
      });
      assert.equal(httpReader.status, 403);
      const httpOutsider = await httpCall(world.outsiderId, "POST", `/api/artifacts/${world.artifactId}/comments`, {
        anchor,
        body: "Outsider cannot comment",
      });
      assert.equal(httpOutsider.status, 404);

      const sharesAfter = await pool.query(
        `select "sharedWithUserId", "role" from "artifactShares" where "artifactId" = $1 order by "sharedWithUserId"`,
        [world.artifactId],
      );
      assert.deepEqual(sharesAfter.rows, sharesBefore.rows, "comments never widen artifact shares");
    } finally {
      await Promise.all([
        ownerMcp.close().catch(() => undefined),
        commenterMcp.close().catch(() => undefined),
        readerMcp.close().catch(() => undefined),
        outsiderMcp.close().catch(() => undefined),
      ]);
    }
  },
);
