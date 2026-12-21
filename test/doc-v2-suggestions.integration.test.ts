import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { buildAnchorMap, type DocV2Anchor, type DocV2DocumentOperation } from "@artiflow/domain/doc-v2-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createDocV2SyncAuthority } from "../apps/api/src/collab/doc-v2-sync.ts";
import { createDocV2SuggestionHandlers } from "../apps/api/src/domain/documents/doc-v2-suggestions.ts";
import { persistDocV2DocumentBatch, type DocV2Actor } from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const DRIZZLE = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SKIP = DATABASE_URL ? false : "DATABASE_URL not provided; run with --env-file=.env.local";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const ids = { heading: nodeId(1), price: nodeId(2), note: nodeId(3), inserted: nodeId(4) } as const;
const WRITER_SCOPES = ["artifacts:read", "artifacts:write"];

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId: id },
  content: text === "" ? [] : [{ type: "text" as const, text }],
});

const heading = (id: string, text: string) => ({
  type: "heading" as const,
  attrs: { nodeId: id, level: 1 },
  content: [{ type: "text" as const, text }],
});

const okState = (content: unknown[]): DocV2State => {
  const checked = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(checked.ok, true, checked.ok ? "" : `${checked.error.reason} at ${checked.error.pointer}`);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const fixtureState = (): DocV2State =>
  okState([
    heading(ids.heading, "Presupuesto"),
    paragraph(ids.price, "El precio es $15.000 por mes."),
    paragraph(ids.note, "Nota de alcance."),
  ]);

const textOf = (state: DocV2State, target: string): string => {
  const visit = (node: unknown): string | null => {
    if (typeof node !== "object" || node === null) return null;
    const record = node as Record<string, unknown>;
    const attrs = record.attrs as Record<string, unknown> | undefined;
    if (attrs?.nodeId === target)
      return Array.isArray(record.content)
        ? record.content
            .map((child) =>
              typeof child === "object" && child !== null && (child as { type?: unknown }).type === "text"
                ? String((child as { text?: unknown }).text ?? "")
                : "",
            )
            .join("")
        : "";
    if (!Array.isArray(record.content)) return null;
    for (const child of record.content) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  return visit(state.doc) ?? "";
};

const withDisposableDatabase = async (
  prefix: string,
  body: (input: { pool: Pool; url: string }) => Promise<void>,
): Promise<void> => {
  const raw = new URL(DATABASE_URL);
  assert.equal(
    LOOPBACK_HOSTS.has(raw.hostname) || process.env.ARTIFLOW_TEST_DB === "1",
    true,
    "the suggestions test needs a disposable loopback database",
  );
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const name = `artiflow_${prefix}_${randomUUID().replaceAll("-", "")}`;
  try {
    await admin.query("SELECT 1");
    await admin.query("CREATE DATABASE " + escapeIdentifier(name));
    const url = new URL(raw.toString());
    url.pathname = `/${name}`;
    await body({ pool: admin, url: url.toString() });
  } finally {
    await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(name)).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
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

const seedArtifact = async (pool: Pool, ownerId: string): Promise<string> => {
  const artifactId = randomUUID();
  await pool.query(
    `insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, 'D5 Sugerencias', 'markdown')`,
    [artifactId, ownerId],
  );
  await pool.query(
    `insert into "documentTabs" ("artifactId", "tabId", "name", "position") values ($1, 'main', 'main', 0)`,
    [artifactId],
  );
  const anchors: DocV2Anchor[] = [];
  await pool.query(
    `insert into "documentDrafts" ("artifactId", "tabId", "seq", "formatVersion", "state", "anchors", "anchorMap", "protectedNodes")
     values ($1, 'main', 0, 2, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb)`,
    [
      artifactId,
      JSON.stringify(fixtureState()),
      JSON.stringify(anchors),
      JSON.stringify(buildAnchorMap(anchors)),
      JSON.stringify([ids.note]),
    ],
  );
  return artifactId;
};

const insertShare = async (pool: Pool, artifactId: string, ownerId: string, userId: string, role: string) => {
  await pool.query(
    `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, $4)`,
    [artifactId, userId, ownerId, role],
  );
};

const readDraft = async (database: Database, artifactId: string): Promise<{ seq: number; state: DocV2State }> => {
  const context = await postgresDocV2Store(database).readDocV2Drafts({ artifactId });
  const draft = context.drafts.find((candidate) => candidate.tabId === "main");
  assert.ok(draft);
  const checked = validateDocV2State(draft.state);
  assert.equal(checked.ok, true);
  if (!checked.ok) throw new Error("invalid draft");
  return { seq: draft.seq, state: checked.value };
};

const webActor = (userId: string): DocV2Actor => ({
  authorId: userId,
  authorKind: "person",
  surface: "web",
  sessionId: "d5-web-session",
  incarnation: "d5-web-incarnation",
});

const replaceText = (
  node: string,
  start: number,
  end: number,
  text: string,
  baseSeq: number,
): Extract<DocV2DocumentOperation, { kind: "tab_batch" }> => ({
  kind: "tab_batch",
  tabId: "main",
  baseSeq,
  operations: [
    {
      op: "replace_range",
      target: { nodeId: node },
      start,
      end,
      content: [{ type: "text", text }],
    },
  ],
});

const proposeOps = (node: string, text: string) => ({
  ops: [
    {
      op: "replace_range",
      target: { nodeId: node },
      start: 13,
      end: 20,
      content: [{ type: "text", text }],
    },
  ],
});

const connectTools = async (input: {
  database: Database;
  handlers: ReturnType<typeof createDocV2SuggestionHandlers>;
  userId: string;
  scopes: string[];
}) => {
  const backend = createMcpBackend(input.database, {} as never);
  const server = createArtifactTools({
    backend: backend as McpBackend,
    database: input.database,
    store: memoryStore().store,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    docV2Suggestions: input.handlers,
  })({ userId: input.userId, scopes: input.scopes });
  const client = new Client({ name: "d5-mcp-test", version: "0.0.0" });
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
  const refused = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    const payload = jsonPayloadOf(result);
    assert.equal(result.isError, true, `expected refusal, got ${JSON.stringify(payload)}`);
    return payload;
  };
  return { ok, refused, close: () => client.close() };
};

test(
  "D5 two MCP sessions: authorship, grouped review, atomic group accept and replay, divergence, permissions and accept/reject race",
  { skip: SKIP, timeout: 180_000 },
  async () => {
    await withDisposableDatabase("d5_suggestions", async ({ url }) => {
      const database = createDatabase(url);
      const pool = database.pool;
      try {
        await migrate(drizzle(pool), { migrationsFolder: DRIZZLE });
        const ownerId = await insertUser(pool, "D5 Owner");
        const editorId = await insertUser(pool, "D5 Editor");
        const commenterId = await insertUser(pool, "D5 Commenter");
        const readerId = await insertUser(pool, "D5 Reader");
        const artifactId = await seedArtifact(pool, ownerId);
        await insertShare(pool, artifactId, ownerId, editorId, "editor");
        await insertShare(pool, artifactId, ownerId, commenterId, "commenter");
        await insertShare(pool, artifactId, ownerId, readerId, "reader");

        const store = postgresDocV2Store(database);
        const authority = createDocV2SyncAuthority({ store, log: () => undefined });
        const handlers = createDocV2SuggestionHandlers({
          store,
          surface: "mcp",
          applyExternal: (external) => authority.applyExternal(external),
        });
        const commenter = await connectTools({ database, handlers, userId: commenterId, scopes: WRITER_SCOPES });
        const editor = await connectTools({ database, handlers, userId: editorId, scopes: WRITER_SCOPES });
        const reader = await connectTools({ database, handlers, userId: readerId, scopes: WRITER_SCOPES });
        try {
          const initial = await readDraft(database, artifactId);

          const textSuggestion = await commenter.ok("document_v2_suggest", {
            artifactId,
            tabId: "main",
            intervention: "mcp-batch-1",
            ...proposeOps(ids.price, "$18.000"),
          });
          assert.equal(textSuggestion.status, "open");
          assert.equal(textSuggestion.category, "text");
          assert.deepEqual(textSuggestion.author, {
            authorId: commenterId,
            authorKind: "agent",
            surface: "mcp",
            authorName: "D5 Commenter",
          });
          const textId = String(textSuggestion.id);
          const previews = textSuggestion.original as { nodeId: string; text: string }[];
          assert.equal(previews[0]?.text, "El precio es $15.000 por mes.");
          assert.equal((textSuggestion.proposed as { text: string }[])[0]?.text, "El precio es $18.000 por mes.");

          const structureSuggestion = await commenter.ok("document_v2_suggest", {
            artifactId,
            tabId: "main",
            intervention: "mcp-batch-1",
            ops: [
              {
                op: "insert_nodes",
                parent: "doc",
                index: 3,
                nodes: [paragraph(ids.inserted, "Bloque nuevo")],
              },
            ],
          });
          assert.equal(structureSuggestion.category, "structure");
          const structureId = String(structureSuggestion.id);

          const unauthored = await handlers.create({
            artifactId,
            tabId: "main",
            authorId: ownerId,
            caller: { userId: commenterId, scopes: WRITER_SCOPES },
            ...proposeOps(ids.price, "$16.000"),
          });
          assert.equal(unauthored.ok, false);
          if (!unauthored.ok) assert.equal(unauthored.refusal.message, "client_authorship_not_allowed");

          const readerRefused = await reader.refused("document_v2_suggest", {
            artifactId,
            tabId: "main",
            ...proposeOps(ids.price, "$16.000"),
          });
          assert.equal(readerRefused.error, "forbidden");

          const listed = await editor.ok("document_v2_suggestions", {
            artifactId,
            tabId: "main",
            groupBy: "intervention",
          });
          assert.equal((listed.suggestions as unknown[]).length, 2);
          const groups = listed.groups as { groupKey: string; openCount: number }[];
          assert.equal(groups.length, 1);
          assert.equal(groups[0]?.groupKey, "intervention:mcp-batch-1");
          assert.equal(groups[0]?.openCount, 2);

          const bySection = await editor.ok("document_v2_suggestions", {
            artifactId,
            tabId: "main",
            groupBy: "section",
          });
          const sections = bySection.groups as { groupKey: string; count: number }[];
          assert.equal(
            sections.some((group) => group.groupKey === `section:${ids.heading}` && group.count === 1),
            true,
          );

          const commenterAccept = await commenter.refused("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: textId,
            verdict: "accept",
            idempotencyKey: `commenter-accept-${randomUUID()}`,
          });
          assert.equal(commenterAccept.error, "forbidden");

          const acceptKey = `group-accept-${randomUUID()}`;
          const acceptInput = {
            artifactId,
            tabId: "main",
            groupBy: "intervention",
            groupKey: "intervention:mcp-batch-1",
            verdict: "accept",
            idempotencyKey: acceptKey,
          };
          const accepted = await editor.ok("document_v2_decide", acceptInput);
          assert.equal(accepted.replayed, false);
          assert.equal(accepted.verdict, "accept");
          const decided = accepted.suggestions as { id: string; status: string; decidedAuthor: unknown }[];
          assert.equal(
            decided.every((entry) => entry.status === "accepted"),
            true,
          );
          assert.equal(
            decided.some((entry) => entry.id === structureId),
            true,
          );
          assert.deepEqual(decided.find((entry) => entry.id === textId)?.decidedAuthor, {
            authorId: editorId,
            authorKind: "agent",
            surface: "mcp",
            authorName: null,
          });
          const applied = accepted.applied as { seq: number; appliedOps: number };
          assert.equal(applied.appliedOps, 2);
          const afterAccept = await readDraft(database, artifactId);
          assert.equal(afterAccept.seq, applied.seq);
          assert.equal(afterAccept.seq > initial.seq, true);
          assert.equal(textOf(afterAccept.state, ids.price), "El precio es $18.000 por mes.");
          assert.equal(textOf(afterAccept.state, ids.inserted), "Bloque nuevo");

          const replayed = await editor.ok("document_v2_decide", acceptInput);
          assert.equal(replayed.replayed, true);
          const replayedApplied = replayed.applied as { seq: number };
          assert.equal(replayedApplied.seq, applied.seq);
          const afterReplay = await readDraft(database, artifactId);
          assert.equal(afterReplay.seq, afterAccept.seq);
          assert.equal(textOf(afterReplay.state, ids.price), "El precio es $18.000 por mes.");
          assert.equal(textOf(afterReplay.state, ids.inserted), "Bloque nuevo");

          const diverging = await commenter.ok("document_v2_suggest", {
            artifactId,
            tabId: "main",
            ...proposeOps(ids.price, "$20.000"),
          });
          const divergingId = String(diverging.id);
          const editKey = `edit-before-accept-${randomUUID()}`;
          const edited = await persistDocV2DocumentBatch({
            store,
            artifactId,
            requestKey: editKey,
            actor: webActor(editorId),
            operations: [replaceText(ids.price, 13, 20, "$17.500", afterReplay.seq)],
          });
          assert.equal(edited.ok, true, edited.ok ? "" : JSON.stringify(edited));
          const divergentDecision = await editor.refused("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: divergingId,
            verdict: "accept",
            idempotencyKey: `divergent-accept-${randomUUID()}`,
          });
          assert.equal(divergentDecision.message, "suggestion_diverged");
          assert.equal(Array.isArray(divergentDecision.original), true);
          assert.equal(Array.isArray(divergentDecision.proposed), true);
          assert.equal(Array.isArray(divergentDecision.current), true);
          assert.equal((divergentDecision.current as { text: string }[])[0]?.text, "El precio es $17.500 por mes.");
          const afterDivergent = await readDraft(database, artifactId);
          assert.equal(textOf(afterDivergent.state, ids.price), "El precio es $17.500 por mes.");
          assert.equal((await store.readDocV2Suggestion?.(divergingId))?.status, "open");
          const rejected = await editor.ok("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: divergingId,
            verdict: "reject",
            idempotencyKey: `divergent-reject-${randomUUID()}`,
          });
          assert.equal((rejected.suggestions as { status: string }[])[0]?.status, "rejected");

          const raced = await commenter.ok("document_v2_suggest", {
            artifactId,
            tabId: "main",
            ...proposeOps(ids.price, "$19.000"),
          });
          const racedId = String(raced.id);
          const [acceptOutcome, rejectOutcome] = await Promise.all([
            handlers.decide({
              artifactId,
              tabId: "main",
              suggestionId: racedId,
              verdict: "accept",
              idempotencyKey: `race-accept-${randomUUID()}`,
              caller: { userId: editorId, scopes: WRITER_SCOPES },
            }),
            handlers.decide({
              artifactId,
              tabId: "main",
              suggestionId: racedId,
              verdict: "reject",
              idempotencyKey: `race-reject-${randomUUID()}`,
              caller: { userId: editorId, scopes: WRITER_SCOPES },
            }),
          ]);
          const winners = [acceptOutcome, rejectOutcome].filter((outcome) => outcome.ok);
          assert.equal(winners.length, 1, JSON.stringify([acceptOutcome, rejectOutcome]));
          const loser = [acceptOutcome, rejectOutcome].find((outcome) => !outcome.ok);
          assert.ok(loser && !loser.ok);
          if (loser && !loser.ok) assert.equal(loser.refusal.message, "suggestion_is_not_open");
          const raceRow = await store.readDocV2Suggestion?.(racedId);
          const raceDraft = await readDraft(database, artifactId);
          if (acceptOutcome.ok) {
            assert.equal(raceRow?.status, "accepted");
            assert.equal(textOf(raceDraft.state, ids.price), "El precio es $19.000 por mes.");
          } else {
            assert.equal(raceRow?.status, "rejected");
            assert.equal(textOf(raceDraft.state, ids.price), "El precio es $17.500 por mes.");
          }

          const protectedSuggestion = await commenter.ok("document_v2_suggest", {
            artifactId,
            tabId: "main",
            ops: [
              {
                op: "replace_range",
                target: { nodeId: ids.note },
                start: 0,
                end: 4,
                content: [{ type: "text", text: "Otra" }],
              },
            ],
          });
          const protectedId = String(protectedSuggestion.id);
          const editorWithdraw = await editor.refused("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: protectedId,
            verdict: "withdraw",
            idempotencyKey: `foreign-withdraw-${randomUUID()}`,
          });
          assert.equal(editorWithdraw.message, "suggestion_author_required");
          const protectedAccept = await editor.refused("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: protectedId,
            verdict: "accept",
            idempotencyKey: `protected-accept-${randomUUID()}`,
          });
          assert.equal(protectedAccept.message, "block_protected");
          assert.equal((await store.readDocV2Suggestion?.(protectedId))?.status, "open");
          assert.equal(textOf((await readDraft(database, artifactId)).state, ids.note), "Nota de alcance.");
          const withdrawn = await commenter.ok("document_v2_decide", {
            artifactId,
            tabId: "main",
            suggestionId: protectedId,
            verdict: "withdraw",
            idempotencyKey: `own-withdraw-${randomUUID()}`,
          });
          assert.equal((withdrawn.suggestions as { status: string }[])[0]?.status, "withdrawn");
        } finally {
          await commenter.close();
          await editor.close();
          await reader.close();
        }
      } finally {
        await database.close().catch(() => undefined);
      }
    });
  },
);
