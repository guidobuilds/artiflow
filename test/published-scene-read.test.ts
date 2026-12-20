import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { Hono } from "hono";

import { publishedSceneResponseSchema } from "@artiflow/contracts/scene";
import { canonicalScene, type Scene } from "@artiflow/domain/scene";

import {
  artifactPublicLinks,
  artifactRevisions,
  artifacts,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/domain/storage/artifact-store.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import type { DocumentStore } from "../apps/api/src/domain/documents/service.ts";
import type { McpClaims } from "../apps/api/src/mcp/mount.ts";
import { createSceneApp, type SceneOptions } from "../apps/api/src/routes/scene.ts";
import { createShareViewerApp } from "../apps/api/src/routes/sharing.ts";
import { artboardFrame, v2Scene } from "./scene-fixtures.ts";

const ORIGIN = "http://127.0.0.1:5173";
const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const READER_ID = "33333333-4444-4555-8666-777777777777";
const STRANGER_ID = "44444444-5555-4666-8777-888888888888";
const ARTIFACT_ID = randomUUID();
const CURRENT_REV = randomUUID();
const OLDER_REV = randomUUID();
const OTHER_REV = randomUUID();
const MISSING_REV = randomUUID();
const TOKEN = "a".repeat(43);
const REVOKED_TOKEN = "b".repeat(43);
const UNKNOWN_TOKEN = "c".repeat(43);

const HOME_HTML = "<!doctype html><html><body><h1>published home</h1></body></html>";
const ABOUT_HTML = "<!doctype html><html><body><h1>published about</h1></body></html>";
const OLDER_HTML = "<!doctype html><html><body><h1>older home</h1></body></html>";
const DRAFT_HTML = "<!doctype html><html><body><h1>unpublished draft home</h1></body></html>";

const PUBLISHED = v2Scene([
  artboardFrame({ id: "home", name: "Home", html: HOME_HTML }),
  artboardFrame({ id: "about", name: "About", html: ABOUT_HTML }),
]);
const OLDER = v2Scene([artboardFrame({ id: "home", name: "Home", html: OLDER_HTML })]);
const DRAFTED = v2Scene([artboardFrame({ id: "home", name: "Home", html: DRAFT_HTML })]);
const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Stored = { key: string; sha256: string };
type Reply = { status: number; json: Record<string, unknown> | null; headers: Headers; text: string };

const stored = (driver: MemoryDriver, scene: Scene): Stored => {
  const bytes = new TextEncoder().encode(canonicalScene(scene));
  const key = newRevisionStorageKey();
  driver.seed(key, bytes);
  return { key, sha256: digestOf(bytes) };
};

type WorldOptions = {
  access?: string;
  visible?: boolean;
  kind?: string;
  scene?: Scene;
  text?: string;
  formatVersion?: number;
  showComments?: boolean;
  link?: "none" | "valid" | "revoked" | "pinned" | "dangling";
};

type LinkRow = {
  artifactId: string;
  ownerId: string;
  title: string;
  showComments: boolean;
  pinnedRevisionId: string | null;
  storageKey: string;
  sha256: string;
  revisionNumber: number;
  revisionId: string;
  sizeBytes: number;
  kind: string;
  formatVersion: number;
};

type Chain = Promise<unknown[]> & Record<string, (argument?: unknown) => Chain>;

const paramsOf = (fragment: unknown): unknown[] => {
  const chunks = (fragment as { queryChunks?: unknown[] } | undefined)?.queryChunks ?? [];
  return chunks.flatMap((chunk) => {
    const value = (chunk as { value?: unknown } | undefined)?.value;
    return value === undefined ? paramsOf(chunk) : [value];
  });
};

const chainOf = (read: (where?: unknown) => unknown[]): Chain =>
  Object.assign(
    Promise.resolve().then(() => read()),
    {
      leftJoin: (): Chain => chainOf(read),
      innerJoin: (): Chain => chainOf(read),
      where: (where?: unknown): Chain => chainOf(() => read(where)),
      orderBy: (): Chain => chainOf(read),
      limit: (): Chain => chainOf(read),
      for: (): Chain => chainOf(read),
      $dynamic: (): Chain => chainOf(read),
    },
  ) as unknown as Chain;

const worldOf = (options: WorldOptions = {}) => {
  const { store, driver } = memoryStore();
  const kind = options.kind ?? "canvas";
  const storedText = (text: string): Stored => {
    const bytes = new TextEncoder().encode(text);
    const key = newRevisionStorageKey();
    driver.seed(key, bytes);
    return { key, sha256: digestOf(bytes) };
  };
  const older = options.text === undefined ? stored(driver, OLDER) : storedText(options.text);
  const current = options.text === undefined ? stored(driver, options.scene ?? PUBLISHED) : storedText(options.text);
  const draftReads = { count: 0 };
  const draftStore = {
    readDraft: async () => {
      draftReads.count += 1;
      return {
        artifactId: ARTIFACT_ID,
        seq: 4,
        formatVersion: 2,
        state: { formatVersion: 2, scene: DRAFTED },
        updatedByUserId: null,
        updatedAt: new Date(),
      };
    },
  } as unknown as DocumentStore;
  const artifactRows =
    options.visible === false
      ? []
      : [
          {
            id: ARTIFACT_ID,
            ownerId: OWNER_ID,
            kind,
            title: "Home",
            revisionId: CURRENT_REV,
            revisionNumber: 2,
            storageKey: current.key,
            sha256: current.sha256,
            publishedSeq: 0,
            access: options.access ?? "owner",
          },
        ];
  const formatVersion = options.formatVersion ?? (kind === "markdown" ? 1 : 2);
  const revisionRows = [
    {
      id: CURRENT_REV,
      revisionNumber: 2,
      sizeBytes: 1,
      storageKey: current.key,
      sha256: current.sha256,
      formatVersion,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    },
    {
      id: OLDER_REV,
      revisionNumber: 1,
      sizeBytes: 1,
      storageKey: older.key,
      sha256: older.sha256,
      formatVersion,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  ];
  const linkRow = (pinnedRevisionId: string | null): LinkRow => ({
    artifactId: ARTIFACT_ID,
    ownerId: OWNER_ID,
    title: "Home",
    showComments: options.showComments ?? false,
    pinnedRevisionId,
    storageKey: current.key,
    sha256: current.sha256,
    revisionNumber: 2,
    revisionId: CURRENT_REV,
    sizeBytes: 1,
    kind,
    formatVersion,
  });
  const linkRows = (): LinkRow[] => {
    if (options.link === "valid") return [linkRow(null)];
    if (options.link === "pinned") return [linkRow(OLDER_REV)];
    if (options.link === "dangling") return [linkRow(MISSING_REV)];
    return [];
  };
  const revisionRowsFor = (where?: unknown): unknown[] => {
    const ids = new Set(paramsOf(where).filter((value) => typeof value === "string"));
    return ids.size === 0 ? revisionRows : revisionRows.filter((row) => ids.has(row.id));
  };
  const database = {
    db: {
      select: () => ({
        from: (table: unknown) => {
          const read = (where?: unknown): unknown[] => {
            if (table === artifacts) return artifactRows;
            if (table === artifactRevisions) return revisionRowsFor(where);
            if (table === artifactPublicLinks) return linkRows();
            return [];
          };
          return chainOf(read);
        },
      }),
    },
  } as unknown as Database;
  return { database, store, documents: draftStore, draftReads };
};

type World = ReturnType<typeof worldOf>;

const sessionAuth = (userId: string | null) =>
  ({
    api: { getSession: async () => (userId === null ? null : { user: { id: userId } }) },
  }) as unknown as SceneOptions["auth"];

const bearerOf =
  (claims: McpClaims): NonNullable<SceneOptions["bearerVerifier"]> =>
  async (request, handler) =>
    handler(request, claims);

const sceneOptions = (world: World, userId: string | null, bearerVerifier?: McpClaims): SceneOptions => ({
  database: world.database,
  auth: sessionAuth(userId),
  store: world.store,
  publicOrigin: ORIGIN,
  documentStore: world.documents,
  ...(bearerVerifier === undefined ? {} : { bearerVerifier: bearerOf(bearerVerifier) }),
});

const sessionApp = (world: World, userId: string | null = OWNER_ID): Hono => {
  const app = new Hono();
  app.route("/", createSceneApp(sceneOptions(world, userId)));
  return app;
};

const shareApp = (world: World): Hono => {
  const app = new Hono();
  app.route("/", createShareViewerApp({ database: world.database, store: world.store }));
  return app;
};

const get = async (app: Hono, path: string, headers: Record<string, string> = {}): Promise<Reply> => {
  const response = await app.request(path, { method: "GET", headers });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : null,
    headers: response.headers,
  };
};

const scenePath = (suffix = ""): string => `/api/artifacts/${ARTIFACT_ID}/published${suffix}`;

const framesOf = (body: Record<string, unknown>): Record<string, unknown>[] =>
  (body.scene as { frames: Record<string, unknown>[] }).frames;

const htmlByFrame = (body: Record<string, unknown>): Record<string, unknown> => {
  const byFrame: Record<string, unknown> = {};
  for (const frame of framesOf(body)) byFrame[String(frame.id)] = frame.html;
  return byFrame;
};

const publicHeaders = (reply: Reply): Array<string | null> => [
  reply.headers.get("cache-control"),
  reply.headers.get("x-robots-tag"),
  reply.headers.get("x-content-type-options"),
];

test("the owner reads the published scene of a canvas through the session", async () => {
  const reply = await get(sessionApp(worldOf({ access: "owner" })), scenePath());
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(Object.keys(reply.json ?? {}).sort(), [
    "access",
    "artifactId",
    "kind",
    "revisionId",
    "revisionNumber",
    "scene",
  ]);
  assert.deepEqual(
    [reply.json?.kind, reply.json?.artifactId, reply.json?.revisionId, reply.json?.revisionNumber, reply.json?.access],
    ["canvas", ARTIFACT_ID, CURRENT_REV, 2, "edit"],
  );
  assert.deepEqual(publishedSceneResponseSchema.parse(reply.json), reply.json, "the read matches the wire contract");
  assert.equal(reply.headers.get("cache-control"), "no-store");
});

test("the access the reader is served follows the share role", async () => {
  for (const [access, expected] of [
    ["owner", "edit"],
    ["editor", "edit"],
    ["commenter", "comment"],
    ["reader", "view"],
  ] as const) {
    const reply = await get(sessionApp(worldOf({ access })), scenePath());
    assert.equal(reply.status, 200, `${access}: ${reply.text}`);
    assert.equal(reply.json?.access, expected, access);
  }
});

test("a user outside the artifact reads nothing and an anonymous request is unauthorized", async () => {
  const invisible = await get(sessionApp(worldOf({ visible: false }), STRANGER_ID), scenePath());
  assert.equal(invisible.status, 404);
  assert.deepEqual(invisible.json, { error: "not_found" });
  const anonymous = await get(sessionApp(worldOf(), null), scenePath());
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.json, { error: "unauthorized" });
});

test("a reader picks the published artboard and a stranger learns nothing", async () => {
  const world = worldOf({ access: "reader" });
  const reader = await get(sessionApp(world, READER_ID), `${scenePath()}/frames/home/pick`);
  assert.equal(reader.status, 200, reader.text);
  assert.match(String(reader.json?.html), /published home/);
  assert.equal(String(reader.json?.html).includes("unpublished draft"), false);
  assert.equal(String(reader.json?.html).includes("allow-same-origin"), false);
  assert.equal(reader.headers.get("cache-control"), "no-store");
  assert.equal(world.draftReads.count, 0, "a published pick never opens the draft");
  const stranger = await get(sessionApp(worldOf({ visible: false }), STRANGER_ID), `${scenePath()}/frames/home/pick`);
  assert.equal(stranger.status, 404);
  assert.deepEqual(stranger.json, { error: "not_found" });
});

test("the reader is served the published revision, never the unpublished draft", async () => {
  const world = worldOf({ access: "reader" });
  const reply = await get(sessionApp(world, READER_ID), scenePath());
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(htmlByFrame(reply.json ?? {}), { home: HOME_HTML, about: ABOUT_HTML });
  assert.equal(reply.json?.revisionId, CURRENT_REV, "the revision pointer is the published one");
  assert.equal(world.draftReads.count, 0, "the draft is never consulted");
});

test("the published scene carries every artboard's html", async () => {
  const reply = await get(sessionApp(worldOf({ access: "reader" }), READER_ID), scenePath());
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(htmlByFrame(reply.json ?? {}), { home: HOME_HTML, about: ABOUT_HTML });
});

test("a revision of this artifact can be read explicitly and anything else is not found", async () => {
  const app = sessionApp(worldOf({ access: "reader" }), READER_ID);
  const pinned = await get(app, scenePath(`?revision=${OLDER_REV}`));
  assert.equal(pinned.status, 200, pinned.text);
  assert.deepEqual([pinned.json?.revisionId, pinned.json?.revisionNumber], [OLDER_REV, 1]);
  assert.deepEqual(htmlByFrame(pinned.json ?? {}), { home: OLDER_HTML });
  for (const wanted of [MISSING_REV, OTHER_REV, "not-a-uuid", ARTIFACT_ID]) {
    const other = await get(app, scenePath(`?revision=${wanted}`));
    assert.equal(other.status, 404, wanted);
    assert.deepEqual(other.json, { error: "not_found" }, wanted);
  }
});

test("a bearer token with the read scope reads the published scene", async () => {
  const world = worldOf({ access: "reader" });
  const withScope = await get(
    new Hono().route("/", createSceneApp(sceneOptions(world, null, { userId: READER_ID, scopes: ["artifacts:read"] }))),
    scenePath(),
    { authorization: "Bearer test" },
  );
  assert.equal(withScope.status, 200, withScope.text);
  assert.equal(withScope.json?.access, "view");

  const withoutScope = await get(
    new Hono().route(
      "/",
      createSceneApp(sceneOptions(world, null, { userId: READER_ID, scopes: ["artifacts:write"] })),
    ),
    scenePath(),
    { authorization: "Bearer test" },
  );
  assert.equal(withoutScope.status, 401);
  assert.deepEqual(withoutScope.json, { error: "insufficient_scope" });

  const noVerifier = await get(sessionApp(world, null), scenePath(), { authorization: "Bearer test" });
  assert.equal(noVerifier.status, 401);
  assert.deepEqual(noVerifier.json, { error: "unauthorized" });
});

test("a non-canvas artifact is refused with the wrong kind", async () => {
  const session = await get(sessionApp(worldOf({ kind: "html" })), scenePath());
  assert.equal(session.status, 409);
  assert.deepEqual(session.json, { error: "wrong_kind" });
  const share = await get(shareApp(worldOf({ kind: "markdown", link: "valid" })), `/api/share/${TOKEN}/published`);
  assert.equal(share.status, 409);
  assert.deepEqual(share.json, { error: "wrong_kind" });
});

test("a public link reads the published scene without a session", async () => {
  const reply = await get(shareApp(worldOf({ link: "valid" })), `/api/share/${TOKEN}/published`);
  assert.equal(reply.status, 200, reply.text);
  assert.equal(reply.json?.access, "view");
  assert.equal(reply.json?.revisionId, CURRENT_REV);
  assert.deepEqual(htmlByFrame(reply.json ?? {}), { home: HOME_HTML, about: ABOUT_HTML });
  assert.deepEqual(publishedSceneResponseSchema.parse(reply.json), reply.json);
  assert.deepEqual(publicHeaders(reply), ["no-store", "noindex", "nosniff"]);
});

test("a pinned link reads its pinned revision", async () => {
  const reply = await get(shareApp(worldOf({ link: "pinned" })), `/api/share/${TOKEN}/published`);
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual([reply.json?.revisionId, reply.json?.revisionNumber], [OLDER_REV, 1]);
  assert.deepEqual(htmlByFrame(reply.json ?? {}), { home: OLDER_HTML });
  assert.deepEqual(publicHeaders(reply), ["no-store", "noindex", "nosniff"]);
});

test("an unknown, revoked, rotated or malformed link is not found with the public headers", async () => {
  const cases: Array<[World, string]> = [
    [worldOf({ link: "none" }), UNKNOWN_TOKEN],
    [worldOf({ link: "revoked" }), REVOKED_TOKEN],
    [worldOf({ link: "dangling" }), TOKEN],
    [worldOf({ link: "valid" }), "short"],
    [worldOf({ link: "valid" }), `${"a".repeat(42)}!`],
  ];
  for (const [world, token] of cases) {
    const reply = await get(shareApp(world), `/api/share/${token}/published`);
    assert.equal(reply.status, 404, token);
    assert.deepEqual(reply.json, { error: "not_found" }, token);
    assert.deepEqual(publicHeaders(reply), ["no-store", "noindex", "nosniff"], token);
  }
});

const V2_SHARE_DOC = JSON.stringify({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
        content: [{ type: "text", text: "Contenido v2 privado" }],
      },
    ],
  },
});

test("a public link to a v2 markdown revision refuses the page and comments without leaking content", async () => {
  const world = worldOf({
    kind: "markdown",
    link: "valid",
    formatVersion: 2,
    text: V2_SHARE_DOC,
    showComments: true,
  });
  const page = await get(shareApp(world), `/share/${TOKEN}`);
  assert.equal(page.status, 409);
  assert.deepEqual(page.json, { error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: 2 });
  assert.equal(page.text.includes("Contenido v2 privado"), false, "no structured content is degraded into markdown");
  const comments = await get(shareApp(world), `/share/${TOKEN}/comments`);
  assert.equal(comments.status, 409);
  assert.deepEqual(comments.json, { error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: 2 });
  assert.deepEqual(publicHeaders(page), ["no-store", "noindex", "nosniff"]);
  assert.deepEqual(publicHeaders(comments), ["no-store", "noindex", "nosniff"]);
});

test("unknown versions refuse markdown public pages, comments and scene publications typed", async () => {
  const markdown = worldOf({
    kind: "markdown",
    link: "valid",
    formatVersion: 3,
    text: V2_SHARE_DOC,
    showComments: true,
  });
  const page = await get(shareApp(markdown), `/share/${TOKEN}`);
  assert.equal(page.status, 409);
  assert.deepEqual(page.json, { error: "unsupported_document_version", formatVersion: 3 });
  const comments = await get(shareApp(markdown), `/share/${TOKEN}/comments`);
  assert.equal(comments.status, 409);
  assert.deepEqual(comments.json, { error: "unsupported_document_version", formatVersion: 3 });
  assert.equal(page.text.includes("Contenido v2 privado"), false);

  const scene = worldOf({ link: "valid", formatVersion: 3 });
  const published = await get(shareApp(scene), `/api/share/${TOKEN}/published`);
  assert.equal(published.status, 409);
  assert.deepEqual(published.json, { error: "unsupported_document_version", formatVersion: 3 });
  const scenePage = await get(shareApp(scene), `/share/${TOKEN}`);
  assert.equal(scenePage.status, 409);
  assert.deepEqual(scenePage.json, { error: "unsupported_document_version", formatVersion: 3 });
});
