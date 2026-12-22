import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Hono } from "hono";

import {
  artifactPublicLinks,
  artifactRevisions,
  artifacts,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { createLibraryApp, type LibraryOptions } from "../apps/api/src/routes/library.ts";
import { publicLinkState } from "../apps/api/src/application/public-links/link.ts";
import { createShareViewerApp } from "../apps/api/src/routes/sharing.ts";
import { NOT_FOUND_CSP, NOT_FOUND_PAGE } from "../apps/api/src/viewer/html.ts";

const ARTIFACT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REV1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REV2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MISSING_REV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TITLE = "Top secret title";
const OWNER = { userId: "owner-1", email: "owner@example.test" };
const READER = { userId: "reader-1", email: "reader@example.test" };
const COMMENTER = { userId: "commenter-1", email: "commenter@example.test" };
const EDITOR = { userId: "editor-1", email: "editor@example.test" };
const STRANGER = { userId: "stranger-1", email: "stranger@example.test" };
const TOKEN = "a".repeat(43);
const TOKEN_HASH = createHash("sha256").update(TOKEN).digest("hex");

type Account = { userId: string; email: string };

type LinkRow = {
  artifactId: string;
  ownerId: string;
  title: string;
  kind: string;
  showComments: boolean;
  pinnedRevisionId: string | null;
  storageKey: string | null;
  sha256: string | null;
  revisionNumber: number | null;
  revisionId: string | null;
  sizeBytes: number | null;
  generationKind: string | null;
  tokenHash: string;
  revokedAt: Date | null;
  renewed: boolean;
  deletedAt: Date | null;
};

type ArtifactRow = {
  id: string;
  ownerId: string;
  title: string;
  kind: string;
  deletedAt: Date | null;
  currentRevisionId: string | null;
  revisionId: string | null;
  revisionNumber: number | null;
  sha256: string | null;
  sizeBytes: number | null;
  storageKey: string | null;
};

type RevisionRow = {
  id: string;
  artifactId: string;
  revision: number;
  revisionNumber: number;
  sha256: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: Date;
};

type World = {
  artifact: ArtifactRow | null;
  revisions: RevisionRow[];
  shares: Array<{ artifactId: string; sharedWithUserId: string }>;
  links: LinkRow[];
  bytes: Record<string, Uint8Array>;
};

const revisionOf = (id: string, number: number, bytes: string): RevisionRow => ({
  id,
  artifactId: ARTIFACT,
  revision: number,
  revisionNumber: number,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  sizeBytes: Buffer.byteLength(bytes),
  storageKey: `revisions/${id}`,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
});

const worldOf = (
  input: {
    artifact?: Partial<ArtifactRow> | null;
    kind?: string;
    revisions?: RevisionRow[];
    shares?: Array<{ artifactId: string; sharedWithUserId: string }>;
    links?: LinkRow[];
    bytes?: Record<string, Uint8Array>;
  } = {},
): World => {
  const bytes = input.bytes ?? { "revisions/one": new TextEncoder().encode("<!doctype html><p>page</p>") };
  const revisions = input.revisions ?? [revisionOf(REV1, 1, "<!doctype html><p>page</p>")];
  const revision = revisions[0];
  const base: ArtifactRow = {
    id: ARTIFACT,
    ownerId: OWNER.userId,
    title: TITLE,
    kind: input.kind ?? "html",
    deletedAt: null,
    currentRevisionId: revision?.id ?? null,
    revisionId: revision?.id ?? null,
    revisionNumber: revision?.revisionNumber ?? null,
    sha256: revision?.sha256 ?? null,
    sizeBytes: revision?.sizeBytes ?? null,
    storageKey: revision?.storageKey ?? null,
  };
  const artifact =
    input.artifact === null || input.artifact === undefined
      ? input.artifact === null
        ? null
        : base
      : {
          ...base,
          ...input.artifact,
        };
  return { artifact, revisions, shares: input.shares ?? [], links: input.links ?? [], bytes };
};

const linkOf = (world: World, overrides: Partial<LinkRow> = {}): LinkRow => {
  const artifact = world.artifact;
  return {
    artifactId: artifact?.id ?? ARTIFACT,
    ownerId: artifact?.ownerId ?? OWNER.userId,
    title: artifact?.title ?? TITLE,
    kind: artifact?.kind ?? "html",
    showComments: false,
    pinnedRevisionId: null,
    storageKey: artifact?.storageKey ?? null,
    sha256: artifact?.sha256 ?? null,
    revisionNumber: artifact?.revisionNumber ?? null,
    revisionId: artifact?.revisionId ?? null,
    sizeBytes: artifact?.sizeBytes ?? null,
    generationKind: null,
    tokenHash: TOKEN_HASH,
    revokedAt: null,
    renewed: false,
    deletedAt: artifact?.deletedAt ?? null,
    ...overrides,
  };
};

type Equality = { column: string; value: unknown };

const equalitiesOf = (condition: unknown): Equality[] => {
  const items: Array<{ column?: string; value?: unknown }> = [];
  const walk = (chunk: unknown): void => {
    if (chunk === null || typeof chunk !== "object") return;
    const record = chunk as { queryChunks?: unknown[]; value?: unknown; name?: unknown };
    if (Array.isArray(record.queryChunks)) {
      for (const next of record.queryChunks) walk(next);
      return;
    }
    if (typeof record.name === "string") {
      items.push({ column: record.name });
      return;
    }
    if (Array.isArray(record.value)) return;
    if ("value" in record) items.push({ value: record.value });
  };
  walk(condition);
  const pairs: Equality[] = [];
  for (let index = 0; index + 1 < items.length; index += 1) {
    const left = items[index];
    const right = items[index + 1];
    if (left?.column === undefined || right === undefined || right.value === undefined) continue;
    pairs.push({ column: left.column, value: right.value });
    index += 1;
  }
  return pairs;
};

type Chain = Promise<unknown[]> & {
  leftJoin: (table: unknown) => Chain;
  innerJoin: (table: unknown) => Chain;
  where: (condition?: unknown) => Chain;
  orderBy: () => Chain;
  limit: () => Chain;
  for: () => Chain;
  $dynamic: () => Chain;
};

const readable = (world: World, viewerId: string): boolean =>
  world.artifact !== null &&
  world.artifact.deletedAt === null &&
  (world.artifact.ownerId === viewerId ||
    world.shares.some((share) => share.artifactId === world.artifact?.id && share.sharedWithUserId === viewerId));

const dbFor = (world: World, viewerId: string | null): Database => {
  const rowsFor = (tables: ReadonlySet<unknown>, conditions: unknown[]): unknown[] => {
    const equalities = conditions.flatMap(equalitiesOf);
    const valueOf = (column: string): unknown => equalities.find((entry) => entry.column === column)?.value;
    if (tables.has(artifactPublicLinks)) {
      const tokenHash = valueOf("tokenHash");
      return world.links.filter((link) => tokenHash === undefined || link.tokenHash === tokenHash);
    }
    if (tables.has(artifacts) && tables.has(artifactRevisions)) {
      if (viewerId === null || !readable(world, viewerId)) return [];
      const wanted = valueOf("id");
      if (wanted !== undefined && world.artifact?.id !== wanted) return [];
      const artifact = world.artifact;
      if (artifact === null) return [];
      const revision = world.revisions.find((entry) => entry.id === artifact.revisionId);
      return [
        {
          id: artifact.id,
          ownerId: artifact.ownerId,
          title: artifact.title,
          kind: artifact.kind,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-02T00:00:00.000Z"),
          observedSizeBytes: artifact.sizeBytes,
          currentRevisionId: artifact.currentRevisionId,
          revisionId: artifact.revisionId,
          revisionNumber: artifact.revisionNumber,
          sha256: artifact.sha256,
          sizeBytes: artifact.sizeBytes,
          storageKey: artifact.storageKey,
          storageKeyForRevision: revision?.storageKey,
          revisionCount: world.revisions.length,
          access: artifact.ownerId === viewerId ? "owner" : "reader",
          deletedAt: artifact.deletedAt,
        },
      ];
    }
    if (tables.has(artifacts)) {
      const wanted = valueOf("id");
      const artifact = world.artifact;
      if (artifact === null || artifact.deletedAt !== null) return [];
      return wanted === undefined || artifact.id === wanted ? [{ id: artifact.id }] : [];
    }
    if (tables.has(artifactRevisions)) {
      const id = valueOf("id");
      const artifactId = valueOf("artifactId");
      return world.revisions.filter(
        (revision) =>
          (id === undefined || revision.id === id) && (artifactId === undefined || revision.artifactId === artifactId),
      );
    }
    return [];
  };
  return {
    db: {
      select: () => ({
        from: (table: unknown) => {
          const tables = new Set<unknown>([table]);
          const conditions: unknown[] = [];
          const query = Object.assign(
            Promise.resolve().then(() => rowsFor(tables, conditions)),
            {
              leftJoin: (joined: unknown) => {
                tables.add(joined);
                return query;
              },
              innerJoin: (joined: unknown) => {
                tables.add(joined);
                return query;
              },
              where: (condition?: unknown) => {
                if (condition !== undefined) conditions.push(condition);
                return query;
              },
              orderBy: () => query,
              limit: () => query,
              for: () => query,
              $dynamic: () => query,
            },
          ) as unknown as Chain;
          return query;
        },
      }),
    },
  } as unknown as Database;
};

const authFor = (account: Account | null): LibraryOptions["auth"] =>
  ({
    api: {
      getSession: async () =>
        account === null ? null : { user: { id: account.userId, email: account.email }, session: { id: "s-1" } },
    },
  }) as unknown as LibraryOptions["auth"];

const storeFor = (world: World) => {
  const { store, driver } = memoryStore();
  for (const [key, bytes] of Object.entries(world.bytes)) driver.seed(key, bytes);
  return store;
};

const appFor = (
  world: World,
  options: { account?: Account | null; bearer?: Account; viewerId?: string } = {},
): Hono => {
  const account = options.account === undefined ? null : options.account;
  const viewerId = options.viewerId ?? account?.userId ?? null;
  const app = new Hono();
  app.route(
    "/",
    createLibraryApp({
      database: dbFor(world, viewerId),
      auth: authFor(account),
      store: storeFor(world),
      ...(options.bearer === undefined
        ? {}
        : {
            bearerVerifier: (async (
              request: Request,
              handler: (request: Request, claims: { userId: string; scopes: string[] }) => Promise<Response>,
            ) =>
              handler(request, {
                userId: options.bearer!.userId,
                scopes: ["artifacts:read"],
              })) as unknown as LibraryOptions["bearerVerifier"],
          }),
    }),
  );
  return app;
};

const shareAppFor = (world: World): Hono => {
  const app = new Hono();
  app.route("/", createShareViewerApp({ database: dbFor(world, null), store: storeFor(world) }));
  return app;
};

type Reply = {
  status: number;
  text: string;
  json: Record<string, unknown> | null;
  headers: Headers;
};

const request = async (app: Hono, path: string, init: RequestInit = {}): Promise<Reply> => {
  const response = await app.request(path, init);
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};

const htmlHeaders = { accept: "text/html" };
const jsonHeaders = { accept: "application/json" };
const bearerHeaders = { accept: "text/html", authorization: "Bearer one" };

const assertPage = (reply: Reply, status: number, title: string, vary = true): void => {
  assert.equal(reply.status, status, reply.text.slice(0, 200));
  assert.match(reply.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(reply.headers.get("cache-control"), "no-store");
  if (vary) assert.match(reply.headers.get("vary") ?? "", /accept/i);
  else assert.equal(reply.headers.get("vary"), null, "the share route does not vary by accept");
  assert.equal(reply.headers.get("content-security-policy"), NOT_FOUND_CSP);
  assert.equal(reply.headers.get("x-content-type-options"), "nosniff");
  assert.equal(reply.text.includes("<script"), false, "no page ships a script");
  assert.equal(reply.text.includes("http://") || reply.text.includes("https://"), false);
  assert.ok(reply.text.includes(`<h1>${title}</h1>`), `page carries the ${title} heading`);
  assert.ok(reply.text.includes('<span class="logo">artiflow</span>'));
  assert.ok(reply.text.includes("margin-bottom:17.5px"), "the server screen keeps the drawn icon gap");
  assert.ok(reply.text.includes("margin:14px 0 0"), "the server screen keeps the drawn text gap");
  assert.ok(reply.text.includes("margin-top:24.5px"), "the server screen keeps the drawn action gap");
};

test("GET /api/artifacts/:id/access answers allowed, denied and missing for a browser session only", async () => {
  const base = worldOf({
    shares: [
      { artifactId: ARTIFACT, sharedWithUserId: READER.userId },
      { artifactId: ARTIFACT, sharedWithUserId: COMMENTER.userId },
      { artifactId: ARTIFACT, sharedWithUserId: EDITOR.userId },
    ],
  });
  for (const account of [OWNER, READER, COMMENTER, EDITOR]) {
    const reply = await request(appFor(base, { account }), `/api/artifacts/${ARTIFACT}/access`, {
      headers: { cookie: "session=1" },
    });
    assert.deepEqual([reply.status, reply.json], [200, { access: "allowed" }], account.email);
    assert.equal(reply.headers.get("cache-control"), "no-store");
  }
  const stranger = await request(appFor(base, { account: STRANGER }), `/api/artifacts/${ARTIFACT}/access`);
  assert.deepEqual([stranger.status, stranger.json], [200, { access: "denied" }]);

  const missing = await request(appFor(base, { account: OWNER }), `/api/artifacts/${OTHER}/access`);
  assert.deepEqual([missing.status, missing.json], [200, { access: "missing" }]);

  const deletedWorld = worldOf({ artifact: { deletedAt: new Date("2026-02-01T00:00:00.000Z") } });
  const deleted = await request(appFor(deletedWorld, { account: OWNER }), `/api/artifacts/${ARTIFACT}/access`);
  assert.deepEqual([deleted.status, deleted.json], [200, { access: "missing" }]);

  const malformed = await request(appFor(base, { account: OWNER }), `/api/artifacts/not-a-uuid/access`);
  assert.deepEqual([malformed.status, malformed.json], [200, { access: "missing" }]);

  for (const [label, account] of [
    ["no session", null],
    ["bearer", OWNER],
  ] as const) {
    const reply = await request(appFor(base, { account }), `/api/artifacts/${ARTIFACT}/access`, {
      headers: account === null ? {} : { authorization: "Bearer one", cookie: "session=1" },
    });
    assert.deepEqual([reply.status, reply.json], [401, { error: "unauthorized" }], label);
    assert.equal(reply.headers.get("cache-control"), "no-store");
  }

  const foreignDetail = await request(appFor(base, { account: STRANGER }), `/api/artifacts/${ARTIFACT}`);
  const missingDetail = await request(appFor(base, { account: STRANGER }), `/api/artifacts/${OTHER}`);
  assert.deepEqual(
    [foreignDetail.status, foreignDetail.text, missingDetail.status, missingDetail.text],
    [404, '{"error":"not_found"}', 404, '{"error":"not_found"}'],
    "other routes still answer 404 for both cases",
  );
});

test("the artifact route shows login without a session, keeps JSON for clients, and never differs by existence", async () => {
  const existing = worldOf();
  const missing = worldOf({ artifact: null });
  for (const { path, query } of [
    { path: `/artifact/${ARTIFACT}`, query: "" },
    { path: `/artifact/${ARTIFACT}?revision=${MISSING_REV}&view=focus`, query: `?revision=${MISSING_REV}&view=focus` },
    { path: `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${REV2}`, query: `?from=${REV1}&to=${REV2}` },
  ]) {
    const pageExisting = await request(appFor(existing), path, { headers: htmlHeaders });
    const pageMissing = await request(appFor(missing), path, { headers: htmlHeaders });
    assertPage(pageExisting, 401, "Sign in to open this");
    assert.equal(pageExisting.text, pageMissing.text, "without a session existence changes nothing");
    assert.equal(pageExisting.text.includes("Back to library"), false, "login hides the back button");
    assert.ok(pageExisting.text.includes("You’ll come straight back here."));
    const target = `/login?return=${encodeURIComponent(path)}`;
    assert.ok(pageExisting.text.includes(`href="${target}"`), `return address keeps the path and query: ${query}`);

    const json = await request(appFor(existing), path, { headers: jsonHeaders });
    assert.deepEqual([json.status, json.json], [401, { error: "unauthorized" }]);
    const bare = await request(appFor(existing), path);
    assert.deepEqual([bare.status, bare.json], [401, { error: "unauthorized" }]);
  }

  const loginWithHash = await request(appFor(existing), `/artifact/${ARTIFACT}`, {
    headers: { ...htmlHeaders },
  });
  assert.ok(loginWithHash.text.includes(`href="/login?return=${encodeURIComponent(`/artifact/${ARTIFACT}`)}"`));
  const externalPath = ["", "", "evil.example", "a"].join("/");
  const externalQuery = await request(appFor(existing), `/artifact/${ARTIFACT}?next=${externalPath}`, {
    headers: htmlHeaders,
  });
  const href = /href="(\/login\?return=[^"]+)"/.exec(externalQuery.text)?.[1] ?? "";
  assert.ok(href !== "");
  const returned = new URLSearchParams(href.split("?")[1] ?? "").get("return") ?? "";
  assert.equal(returned, `/artifact/${ARTIFACT}?next=${externalPath}`);
  assert.equal(returned.startsWith("/artifact/"), true, "the return address stays on this origin");
  assert.equal(new URL(returned, "https://artiflow.test").origin, "https://artiflow.test");
});

test("a signed-in browser gets denied, missing, version and server pages; clients keep JSON", async () => {
  const world = worldOf();
  const owner = appFor(world, { account: OWNER });
  const denied = await request(appFor(world, { account: STRANGER }), `/artifact/${ARTIFACT}`, {
    headers: jsonHeaders,
  });
  assertPage(denied, 403, "You don’t have access");
  assert.ok(denied.text.includes("You’re signed in as stranger@example.test."));
  assert.equal(denied.text.includes("Switch account"), true);
  assert.equal(denied.text.includes("Go to library"), true);
  assert.equal(denied.text.includes(TITLE), false);
  assert.equal(denied.text.includes(OWNER.email), false);
  assert.ok(denied.text.includes('aria-label="Back to library"'));

  const deniedCompare = await request(appFor(world, { account: STRANGER }), `/artifact/${ARTIFACT}/compare`, {
    headers: htmlHeaders,
  });
  assertPage(deniedCompare, 403, "You don’t have access");

  const missingWorld = worldOf({ artifact: null });
  const missing = await request(appFor(missingWorld, { account: OWNER }), `/artifact/${ARTIFACT}`, {
    headers: htmlHeaders,
  });
  assertPage(missing, 404, "This artifact doesn’t exist");
  assert.equal(missing.text.includes(ARTIFACT), false);
  assert.equal(missing.text.includes("Go to library"), true);
  assert.ok(missing.text.includes('href="/library"'));

  const deletedWorld = worldOf({ artifact: { deletedAt: new Date("2026-02-01T00:00:00.000Z") } });
  const deleted = await request(appFor(deletedWorld, { account: OWNER }), `/artifact/${ARTIFACT}`, {
    headers: htmlHeaders,
  });
  assertPage(deleted, 404, "This artifact doesn’t exist");
  const malformedArtifact = await request(owner, "/artifact/not-a-uuid", { headers: htmlHeaders });
  assertPage(malformedArtifact, 404, "This artifact doesn’t exist");

  const missingRevision = await request(owner, `/artifact/${ARTIFACT}?revision=${MISSING_REV}`, {
    headers: jsonHeaders,
  });
  assertPage(missingRevision, 404, "That version doesn’t exist");
  assert.ok(missingRevision.text.includes("The artifact still exists. That version doesn’t."));
  assert.ok(missingRevision.text.includes(`href="/artifact/${ARTIFACT}"`), "open current drops revision");
  assert.ok(missingRevision.text.includes("Open the current version"));
  assert.equal(missingRevision.text.includes(TITLE), false);

  const malformedRevision = await request(owner, `/artifact/${ARTIFACT}?revision=not-a-revision`, {
    headers: htmlHeaders,
  });
  assertPage(malformedRevision, 404, "That version doesn’t exist");

  const existingRevision = await request(owner, `/artifact/${ARTIFACT}?revision=${REV1}`);
  assert.deepEqual(
    [existingRevision.status, existingRevision.headers.get("location")],
    [302, `/view/${ARTIFACT}?revision=${REV1}`],
  );

  const sceneWorld = worldOf({
    kind: "canvas",
    revisions: [revisionOf(REV1, 1, "one"), revisionOf(REV2, 2, "two")],
    artifact: { currentRevisionId: REV2, revisionId: REV2, revisionNumber: 2 },
  });
  const sceneOwner = appFor(sceneWorld, { account: OWNER });
  const compareMissing = await request(sceneOwner, `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${MISSING_REV}`, {
    headers: htmlHeaders,
  });
  assertPage(compareMissing, 404, "That version doesn’t exist");
  assert.ok(compareMissing.text.includes(`href="/artifact/${ARTIFACT}"`), "open current drops compare and pins");
  const compareMalformed = await request(sceneOwner, `/artifact/${ARTIFACT}/compare?from=bad&to=${REV2}`, {
    headers: htmlHeaders,
  });
  assertPage(compareMalformed, 404, "That version doesn’t exist");

  const noCurrentWorld = worldOf({
    artifact: {
      currentRevisionId: null,
      revisionId: null,
      revisionNumber: null,
      sha256: null,
      sizeBytes: null,
      storageKey: null,
    },
  });
  const noCurrent = appFor(noCurrentWorld, { account: OWNER });
  const noCurrentPage = await request(noCurrent, `/artifact/${ARTIFACT}?embed=1`, { headers: htmlHeaders });
  assertPage(noCurrentPage, 409, "Something broke on our side");
  assert.equal(noCurrentPage.text.includes(TITLE), false);
  const noCurrentJson = await request(noCurrent, `/artifact/${ARTIFACT}?embed=1`, { headers: jsonHeaders });
  assert.deepEqual([noCurrentJson.status, noCurrentJson.json], [409, { error: "no_current_revision" }]);

  const unavailableWorld = worldOf({ bytes: {}, kind: "template" });
  const unavailable = appFor(unavailableWorld, { account: OWNER });
  const unavailablePage = await request(unavailable, `/artifact/${ARTIFACT}?embed=1`, { headers: htmlHeaders });
  assertPage(unavailablePage, 500, "Something broke on our side");
  assert.equal(unavailablePage.text.includes(TITLE), false);
  assert.ok(unavailablePage.text.includes("Try again"));
  const unavailableJson = await request(unavailable, `/artifact/${ARTIFACT}?embed=1`, { headers: jsonHeaders });
  assert.deepEqual([unavailableJson.status, unavailableJson.json], [500, { error: "artifact_unavailable" }]);

  const sceneUnavailable = appFor(
    worldOf({
      kind: "canvas",
      revisions: [revisionOf(REV1, 1, "one"), revisionOf(REV2, 2, "two")],
      artifact: { currentRevisionId: REV2, revisionId: REV2, revisionNumber: 2 },
      bytes: {},
    }),
    { account: OWNER },
  );
  const compareUnavailablePage = await request(
    sceneUnavailable,
    `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${REV2}`,
    { headers: htmlHeaders },
  );
  assertPage(compareUnavailablePage, 500, "Something broke on our side");
  const compareUnavailableJson = await request(
    sceneUnavailable,
    `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${REV2}`,
    { headers: jsonHeaders },
  );
  assert.deepEqual(
    [compareUnavailableJson.status, compareUnavailableJson.json],
    [500, { error: "artifact_unavailable" }],
  );
});

test("a bearer token keeps its existing answers and never becomes a login page", async () => {
  const world = worldOf();
  const bearerApp = appFor(world, { bearer: OWNER, viewerId: OWNER.userId });
  const missingBearer = await request(appFor(worldOf({ artifact: null }), { bearer: OWNER }), `/artifact/${ARTIFACT}`, {
    headers: bearerHeaders,
  });
  assert.equal(missingBearer.status, 404);
  assert.equal(missingBearer.text, NOT_FOUND_PAGE);
  assert.equal(missingBearer.text.includes("Sign in to open this"), false);

  const noCurrentWorld = worldOf({
    artifact: {
      currentRevisionId: null,
      revisionId: null,
      revisionNumber: null,
      sha256: null,
      sizeBytes: null,
      storageKey: null,
    },
  });
  const bearerNoCurrent = await request(
    appFor(noCurrentWorld, { bearer: OWNER, viewerId: OWNER.userId }),
    `/artifact/${ARTIFACT}`,
    { headers: bearerHeaders },
  );
  assert.deepEqual([bearerNoCurrent.status, bearerNoCurrent.json], [409, { error: "no_current_revision" }]);

  const compareBearer = await request(
    appFor(world, { bearer: OWNER }),
    `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${REV2}`,
    { headers: bearerHeaders },
  );
  assert.deepEqual([compareBearer.status, compareBearer.json], [401, { error: "unauthorized" }]);
  const compareBearerWithSession = await request(bearerApp, `/artifact/${ARTIFACT}/compare?from=${REV1}&to=${REV2}`, {
    headers: bearerHeaders,
  });
  assert.equal(compareBearerWithSession.status, 401);
});

test("public share refusals distinguish a turned-off or renewed link from anything missing", async () => {
  const base = worldOf();
  const revokedWorld = worldOf({ links: [linkOf(base, { revokedAt: new Date("2026-01-05T00:00:00.000Z") })] });
  const revoked = await request(shareAppFor(revokedWorld), `/share/${TOKEN}`);
  assertPage(revoked, 404, "This link was turned off", false);
  assert.equal(revoked.text.includes("Back to library"), false, "link hides the back button");
  assert.ok(revoked.text.includes('href="/login"'));
  assert.equal(revoked.text.includes("/login?return="), false);
  assert.equal(revoked.text.includes(TITLE), false);
  assert.equal(revoked.text.includes(ARTIFACT), false);
  assert.equal(revoked.text.includes(OWNER.email), false);
  assert.equal(revoked.text.includes("Access this design"), false);

  const revokedMeta = await request(shareAppFor(revokedWorld), `/share/${TOKEN}?meta=1`);
  assert.equal(revokedMeta.status, 404);
  assert.equal(revokedMeta.text, revoked.text);

  const renewedWorld = worldOf({ links: [linkOf(base, { renewed: true })] });
  const renewed = await request(shareAppFor(renewedWorld), `/share/${TOKEN}`);
  assertPage(renewed, 404, "This link was turned off", false);

  const missingPages = [NOT_FOUND_PAGE];
  const unknown = await request(shareAppFor(base), `/share/${"b".repeat(43)}`);
  assertPage(unknown, 404, "This artifact doesn’t exist", false);
  missingPages.push(unknown.text);
  const malformed = await request(shareAppFor(base), "/share/short");
  assertPage(malformed, 404, "This artifact doesn’t exist", false);
  missingPages.push(malformed.text);
  const deletedWorld = worldOf({
    artifact: { deletedAt: new Date("2026-02-01T00:00:00.000Z") },
    links: [],
  });
  deletedWorld.links = [linkOf(deletedWorld)];
  const deleted = await request(shareAppFor(deletedWorld), `/share/${TOKEN}`);
  assertPage(deleted, 404, "This artifact doesn’t exist", false);
  missingPages.push(deleted.text);
  const pinnedWorld = worldOf({ links: [linkOf(base, { pinnedRevisionId: MISSING_REV })] });
  const orphan = await request(shareAppFor(pinnedWorld), `/share/${TOKEN}`);
  assertPage(orphan, 404, "This artifact doesn’t exist", false);
  missingPages.push(orphan.text);
  assert.deepEqual(new Set(missingPages).size, 1, "every missing share case is the same page");
  for (const page of missingPages) {
    assert.equal(page.includes(TITLE), false);
    assert.equal(page.includes(ARTIFACT), false);
    assert.equal(page.includes(OWNER.email), false);
    assert.ok(page.includes('aria-label="Back to library"'));
  }
  const unknownMeta = await request(shareAppFor(base), `/share/${"b".repeat(43)}?meta=1`);
  assert.equal(unknownMeta.status, 404);
  assert.equal(unknownMeta.text, NOT_FOUND_PAGE);
});

test("the share state decision names a turned-off link before anything missing", () => {
  assert.equal(publicLinkState(undefined), "missing");
  assert.equal(publicLinkState({ revokedAt: null, renewed: false, deletedAt: null }), "live");
  assert.equal(publicLinkState({ revokedAt: new Date(), renewed: false, deletedAt: null }), "link");
  assert.equal(publicLinkState({ revokedAt: null, renewed: true, deletedAt: null }), "link");
  assert.equal(publicLinkState({ revokedAt: new Date(), renewed: false, deletedAt: new Date() }), "link");
  assert.equal(publicLinkState({ revokedAt: null, renewed: false, deletedAt: new Date() }), "missing");
});
