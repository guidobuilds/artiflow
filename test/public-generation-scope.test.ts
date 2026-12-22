import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Hono } from "hono";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createGenerationLiveApp, type GenerationLiveOptions } from "../apps/api/src/routes/generation-live.ts";
import { hashLinkToken } from "../apps/api/src/application/public-links/link.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const ORIGIN = "http://127.0.0.1:5173";
const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const ARTIFACT_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "t".repeat(43);
const OTHER_TOKEN = "o".repeat(43);
const NOW = new Date("2026-11-21T12:00:00.000Z");

type SessionSeed = {
  id: string;
  artifactId: string;
  ownerId: string;
  tabId: string;
  kind: string;
  status: string;
  activity: string;
  shareable: unknown;
  progressSeq: number;
  shareableSeq: number;
};

type LinkSeed = {
  artifactId: string;
  tokenHash: string;
  revokedAt: Date | null;
  pinnedRevisionId: string | null;
  renewed: boolean;
};

type World = {
  links: LinkSeed[];
  sessions: SessionSeed[];
  assetRefs: { artifactId: string; sha256: string }[];
  publishedAt: Date;
  linkQueries: number;
  sessionQueries: number;
};

type Statement = { table: string; sql: string; params: unknown[] };

const dialect = new PgDialect();

const sceneOf = (text: string) => ({
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "f1",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 220,
      page: "page-1",
      nodes: [{ id: "n1", type: "text", x: 12, y: 12, w: 240, h: 24, text }],
    },
  ],
});

const sessionOf = (input: {
  tabId: string;
  text: string;
  status?: string;
  shareableKind?: "canvas" | "markdown";
}): SessionSeed => {
  if (input.shareableKind === "markdown") {
    return {
      id: randomUUID(),
      artifactId: ARTIFACT_ID,
      ownerId: OWNER_ID,
      tabId: input.tabId,
      kind: "doc",
      status: input.status ?? "active",
      activity: "working",
      progressSeq: 1,
      shareableSeq: 1,
      shareable: {
        kind: "doc",
        formatVersion: 1,
        text: input.text,
        blocks: [],
      },
    };
  }
  return {
    id: randomUUID(),
    artifactId: ARTIFACT_ID,
    ownerId: OWNER_ID,
    tabId: input.tabId,
    kind: "canvas",
    status: input.status ?? "active",
    activity: "working",
    progressSeq: 1,
    shareableSeq: 1,
    shareable: {
      kind: "canvas",
      scene: sceneOf(input.text),
      frames: [],
    },
  };
};

const worldOf = (input: { links?: LinkSeed[]; sessions: SessionSeed[]; assetRefs?: World["assetRefs"] }): World => ({
  links: input.links ?? [
    {
      artifactId: ARTIFACT_ID,
      tokenHash: hashLinkToken(TOKEN),
      revokedAt: null,
      pinnedRevisionId: null,
      renewed: false,
    },
  ],
  sessions: input.sessions,
  assetRefs: input.assetRefs ?? [],
  publishedAt: new Date("2026-11-20T00:00:00.000Z"),
  linkQueries: 0,
  sessionQueries: 0,
});

type Chain = Promise<unknown[]> & {
  from: (table: unknown) => Chain;
  innerJoin: () => Chain;
  leftJoin: () => Chain;
  where: (expression: unknown) => Chain;
  orderBy: () => Chain;
  limit: () => Chain;
  for: () => Chain;
};

const rowsFor = (state: World, statement: Statement): unknown[] => {
  const { table, sql, params } = statement;
  if (table === "artifactPublicLinks") {
    state.linkQueries += 1;
    const tokenHash = params.find((value) => state.links.some((link) => link.tokenHash === String(value)));
    const link = state.links.find((row) => row.tokenHash === String(tokenHash));
    if (link === undefined) return [];
    if (link.revokedAt !== null) return [];
    return [
      {
        artifactId: link.artifactId,
        ownerId: OWNER_ID,
        ownerStatus: "active",
        pinnedRevisionId: link.pinnedRevisionId,
        revokedAt: link.revokedAt,
        renewed: link.renewed,
        deletedAt: null,
      },
    ];
  }
  if (table === "generationSessions") {
    state.sessionQueries += 1;
    const session = state.sessions.find(
      (row) => params.includes(row.artifactId) && params.includes(row.tabId) && params.includes(row.ownerId),
    );
    if (session === undefined) return [];
    return [
      {
        ...session,
        title: "Generated",
        currentIntent: null,
        plan: [],
        lastActivityAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        closedAt: null,
      },
    ];
  }
  if (table === "artifactAssets") {
    return state.assetRefs.filter((row) => params.includes(row.artifactId)).map((row) => ({ sha256: row.sha256 }));
  }
  if (sql.includes('"artifactRevisions"')) return [{ createdAt: state.publishedAt }];
  return [];
};

const tableNameOf = (table: unknown): string => {
  const candidate = table as Record<PropertyKey, unknown>;
  const name = candidate[Symbol.for("drizzle:Name")];
  return typeof name === "string" ? name : "";
};

const databaseOf = (state: World): Database => {
  const select = (): Chain => {
    let statement: Statement = { table: "", sql: "", params: [] };
    const query: Chain = Object.assign(
      Promise.resolve().then(() => rowsFor(state, statement)),
      {
        from: (table: unknown): Chain => {
          statement = { ...statement, table: tableNameOf(table) };
          return query;
        },
        innerJoin: (): Chain => query,
        leftJoin: (): Chain => query,
        where: (expression: unknown): Chain => {
          const compiled = dialect.sqlToQuery(expression as SQL);
          statement = { ...statement, sql: compiled.sql, params: compiled.params };
          return query;
        },
        orderBy: (): Chain => query,
        limit: (): Chain => query,
        for: (): Chain => query,
      },
    ) as Chain;
    return query;
  };
  return { db: { select } } as unknown as Database;
};

const appOf = (state: World, options: { pollIntervalMs?: number } = {}): Hono => {
  const { store } = memoryStore();
  const app = new Hono();
  app.route(
    "/",
    createGenerationLiveApp({
      database: databaseOf(state),
      store,
      auth: {} as GenerationLiveOptions["auth"],
      publicOrigin: ORIGIN,
      pollIntervalMs: options.pollIntervalMs ?? 10,
      heartbeatIntervalMs: 100_000,
    }),
  );
  return app;
};

const get = async (app: Hono, path: string): Promise<{ status: number; headers: Headers; text: string }> => {
  const response = await app.request(`${ORIGIN}${path}`, { headers: { accept: "application/json" } });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
};

test("the public generation snapshot refuses another tab and keeps the delivered main tab", async () => {
  const state = worldOf({
    sessions: [
      sessionOf({ tabId: "main", text: "MAIN-SHARE" }),
      sessionOf({ tabId: "private-tab", text: "OTHER-TAB-SECRET" }),
    ],
  });
  const app = appOf(state);
  const main = await get(app, `/api/share/${TOKEN}/generation`);
  assert.equal(main.status, 200);
  assert.equal(main.text.includes("MAIN-SHARE"), true);
  assert.equal(main.text.includes("OTHER-TAB-SECRET"), false);
  const other = await get(app, `/api/share/${TOKEN}/generation?tab=private-tab`);
  assert.equal(other.status, 404, "a current link only authorizes the main tab");
  assert.deepEqual(JSON.parse(other.text), { error: "not_found" });
  assert.equal(other.text.includes("OTHER-TAB-SECRET"), false);
  const alias = await get(app, `/api/share/${TOKEN}/generation?tabId=private-tab`);
  assert.equal(alias.status, 404, "tabId is not a bypass");
});

test("the public generation fragment refuses another tab and serves only the main tab shareable", async () => {
  const state = worldOf({
    sessions: [
      sessionOf({ tabId: "main", text: "MAIN-FRAGMENT" }),
      sessionOf({ tabId: "private-tab", text: "OTHER-FRAGMENT-SECRET" }),
    ],
  });
  const app = appOf(state);
  const main = await get(app, `/api/share/${TOKEN}/generation/fragment`);
  assert.equal(main.status, 200);
  assert.equal(main.text.includes("MAIN-FRAGMENT"), true);
  assert.equal(main.text.includes("OTHER-FRAGMENT-SECRET"), false);
  const other = await get(app, `/api/share/${TOKEN}/generation/fragment?tab=private-tab`);
  assert.equal(other.status, 404, "fragments never resolve a tab outside the link scope");
  assert.deepEqual(JSON.parse(other.text), { error: "not_found" });
  assert.equal(other.text.includes("OTHER-FRAGMENT-SECRET"), false);
});

test("the public generation stream refuses another tab before opening an event stream", async () => {
  const state = worldOf({
    sessions: [
      sessionOf({ tabId: "main", text: "MAIN-EVENTS" }),
      sessionOf({ tabId: "private-tab", text: "OTHER-EVENTS-SECRET" }),
    ],
  });
  const app = appOf(state);
  const main = await app.request(`${ORIGIN}/api/share/${TOKEN}/generation/events`, {
    headers: { accept: "text/event-stream" },
  });
  assert.equal(main.status, 200);
  assert.match(main.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = main.body?.getReader();
  assert.ok(reader);
  await reader.read();
  await reader.cancel();
  const other = await app.request(`${ORIGIN}/api/share/${TOKEN}/generation/events?tab=private-tab`, {
    headers: { accept: "text/event-stream" },
  });
  assert.equal(other.status, 404, "streams follow the same tab scope as snapshots and fragments");
  assert.deepEqual(await other.json(), { error: "not_found" });
  assert.equal((other.headers.get("content-type") ?? "").includes("text/event-stream"), false);
});

test("a public generation stream closes when its link is revoked during polling", async () => {
  const state = worldOf({ sessions: [sessionOf({ tabId: "main", text: "MAIN-LIVE" })] });
  const app = appOf(state, { pollIntervalMs: 5 });
  const response = await app.request(`${ORIGIN}/api/share/${TOKEN}/generation/events`, {
    headers: { accept: "text/event-stream" },
  });
  assert.equal(response.status, 200);
  const reader = response.body?.getReader();
  assert.ok(reader);
  const first = await reader.read();
  assert.equal(first.done, false);
  state.links[0]!.revokedAt = new Date(NOW.getTime() + 1000);
  const deadline = Date.now() + 1500;
  let closed = false;
  while (Date.now() < deadline) {
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: boolean }>((resolve) => setTimeout(() => resolve({ done: false }), 50)),
    ]);
    if (next.done === true) {
      closed = true;
      break;
    }
  }
  assert.equal(closed, true, "the next poll revalidates the live link and ends the stream");
  await reader.cancel().catch(() => undefined);
});

test("pinned links refuse public generation endpoints and rotated links are not live", async () => {
  const pinned = worldOf({
    links: [
      {
        artifactId: ARTIFACT_ID,
        tokenHash: hashLinkToken(TOKEN),
        revokedAt: null,
        pinnedRevisionId: randomUUID(),
        renewed: false,
      },
    ],
    sessions: [sessionOf({ tabId: "main", text: "PINNED-SECRET" })],
  });
  const pinnedApp = appOf(pinned);
  for (const path of ["generation", "generation/fragment", "generation/events"]) {
    const response = await get(pinnedApp, `/api/share/${TOKEN}/${path}`);
    assert.equal(response.status, 404, path);
  }
  const rotated = worldOf({
    links: [
      {
        artifactId: ARTIFACT_ID,
        tokenHash: hashLinkToken(OTHER_TOKEN),
        revokedAt: null,
        pinnedRevisionId: null,
        renewed: true,
      },
    ],
    sessions: [sessionOf({ tabId: "main", text: "ROTATED-SECRET" })],
  });
  const rotatedApp = appOf(rotated);
  const refused = await get(rotatedApp, `/api/share/${OTHER_TOKEN}/generation`);
  assert.equal(refused.status, 404, "a superseded link row is not a live grant");
  assert.equal(refused.text.includes("ROTATED-SECRET"), false);
});

test("public generation keeps the legacy malformed tab refusal", async () => {
  const state = worldOf({ sessions: [sessionOf({ tabId: "main", text: "MAIN" })] });
  const app = appOf(state);
  const malformed = await get(app, `/api/share/${TOKEN}/generation?tab=Bad!`);
  assert.equal(malformed.status, 400);
  assert.deepEqual(JSON.parse(malformed.text), { error: "tab_id_invalid" });
});

test("the public generation route never queries a non-main session", async () => {
  const state = worldOf({
    sessions: [sessionOf({ tabId: "main", text: "MAIN-ONLY" }), sessionOf({ tabId: "other", text: "OTHER-ONLY" })],
    assetRefs: [{ artifactId: ARTIFACT_ID, sha256: createHash("sha256").update("x").digest("hex") }],
  });
  const app = appOf(state);
  const response = await get(app, `/api/share/${TOKEN}/generation?tab=other`);
  assert.equal(response.status, 404);
  assert.equal(state.sessionQueries, 0, "a refused tab never opens a generation session");
});
