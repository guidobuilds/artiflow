import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Hono } from "hono";

import { canonicalScene, SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { canonicalDocBytes, validateDocState } from "@artiflow/domain/doc";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { createApiApp, type ApiAppDeps } from "../apps/api/src/app.ts";
import type { AppConfig } from "../apps/api/src/config.ts";
import {
  artifactPublicLinks,
  artifactRevisions,
  artifacts,
  assets,
  generationSessions,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import {
  assetStorageKey,
  newRevisionStorageKey,
  type ArtifactStore,
} from "../apps/api/src/application/storage/artifact-store.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";
import { createAssetsApp, type AssetsOptions } from "../apps/api/src/routes/assets.ts";
import { hashLinkToken } from "../apps/api/src/application/public-links/link.ts";

const ORIGIN = "http://127.0.0.1:5173";
const OWNER_ID = "user-owner";
const RECIPIENT_ID = "user-recipient";
const STRANGER_ID = "user-stranger";
const ARTIFACT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ARTIFACT_ID = "22222222-2222-4222-8222-222222222222";
const TOKEN = "t".repeat(43);

const png = (size = 128): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(Math.max(0, size - 8), 3),
  ]);
const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Statement = { table: unknown; sql: string; params: unknown[] };
type ArtifactRecord = {
  id: string;
  ownerId: string;
  kind: string;
  currentRevisionId: string | null;
  deletedAt: Date | null;
};
type LinkRecord = {
  artifactId: string;
  tokenHash: string;
  revokedAt: Date | null;
  pinnedRevisionId: string | null;
  renewed: boolean;
};
type RevisionRecord = {
  id: string;
  artifactId: string;
  storageKey: string;
  sha256: string;
  formatVersion: number;
  revisionNumber: number;
  sizeBytes: number;
  createdAt: Date;
};
type World = {
  artifacts: Record<string, ArtifactRecord>;
  revisions: Record<string, RevisionRecord>;
  shares: { artifactId: string; userId: string; role: string }[];
  links: LinkRecord[];
  assets: Map<string, { storageKey: string; contentType: string; sizeBytes: number }>;
  references: { artifactId: string; assetSha256: string }[];
  generation: Map<string, unknown>;
  statements: Statement[];
  driver: MemoryDriver;
  store: ArtifactStore;
  reads: number;
};

type Chain = Promise<unknown[]> & {
  from: (next: unknown) => Chain;
  leftJoin: () => Chain;
  innerJoin: () => Chain;
  orderBy: () => Chain;
  limit: () => Chain;
  where: (expression: unknown) => Chain;
  for: () => Chain;
};

const dialect = new PgDialect();

function world(): World {
  const counts = { reads: 0 };
  const { store, driver } = memoryStore({
    onGet: () => {
      counts.reads += 1;
    },
    onHead: () => {
      counts.reads += 1;
    },
  });
  return {
    get reads(): number {
      return counts.reads;
    },
    artifacts: {
      [ARTIFACT_ID]: {
        id: ARTIFACT_ID,
        ownerId: OWNER_ID,
        kind: "canvas",
        currentRevisionId: null,
        deletedAt: null,
      },
      [OTHER_ARTIFACT_ID]: {
        id: OTHER_ARTIFACT_ID,
        ownerId: OWNER_ID,
        kind: "canvas",
        currentRevisionId: null,
        deletedAt: null,
      },
    },
    revisions: {},
    shares: [],
    links: [],
    assets: new Map(),
    references: [],
    generation: new Map(),
    statements: [],
    driver,
    store,
  };
}

const imageNode = (assetId: string, index = 0) => ({
  id: `img-${index}`,
  type: "image",
  x: 0,
  y: 0,
  w: 16,
  h: 16,
  assetId,
});

const imageScene = (assetIds: readonly string[]): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "f1",
        name: "Home",
        x: 0,
        y: 0,
        w: 300,
        h: 200,
        page: "page-1",
        nodes: assetIds.map((assetId, index) => imageNode(assetId, index)),
      },
    ],
  }) as unknown as Scene;

const looseImageScene = (assetId: string): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [],
    nodes: [{ ...imageNode(assetId), page: "page-1" }],
  }) as unknown as Scene;

const artboardFrameOf = (html: string) => ({
  id: "artboard-1",
  name: "Visible artboard",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  page: "page-1",
  html,
  mode: "fixed",
});

const artboardSceneOf = (html: string): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [artboardFrameOf(html)],
  }) as unknown as Scene;

const mixedArtboardAndLooseScene = (looseAssetId: string, html: string): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [artboardFrameOf(html)],
    nodes: [{ ...imageNode(looseAssetId), page: "page-1" }],
  }) as unknown as Scene;

const seedRevisionBytes = (state: World, bytes: Uint8Array, artifactId = ARTIFACT_ID, formatVersion = 1): string => {
  const storageKey = newRevisionStorageKey();
  const id = randomUUID();
  state.driver.seed(storageKey, bytes);
  state.revisions[id] = {
    id,
    artifactId,
    storageKey,
    sha256: digestOf(bytes),
    formatVersion,
    revisionNumber: 1,
    sizeBytes: bytes.length,
    createdAt: new Date(),
  };
  const artifact = state.artifacts[artifactId];
  assert.ok(artifact, "the seeded artifact exists");
  artifact.currentRevisionId = id;
  return id;
};

const seedRevision = (state: World, scene: Scene, artifactId = ARTIFACT_ID): string =>
  seedRevisionBytes(state, new TextEncoder().encode(canonicalScene(scene)), artifactId);

const addLink = (
  state: World,
  input: { token?: string; artifactId?: string; pinnedRevisionId?: string | null } = {},
): LinkRecord => {
  const link: LinkRecord = {
    artifactId: input.artifactId ?? ARTIFACT_ID,
    tokenHash: hashLinkToken(input.token ?? TOKEN),
    revokedAt: null,
    pinnedRevisionId: input.pinnedRevisionId ?? null,
    renewed: false,
  };
  state.links.push(link);
  return link;
};

const allowedUser = (state: World, artifactId: string, identity: unknown[]): boolean => {
  const artifact = state.artifacts[artifactId];
  if (artifact === undefined || artifact.deletedAt !== null) return false;
  return (
    artifact.ownerId === String(identity[0]) ||
    state.shares.some((row) => row.artifactId === artifactId && row.userId === String(identity[0]))
  );
};

const rowsFor = (state: World, table: unknown, statement: Statement): unknown[] => {
  if (table === assets) {
    const artifactId = String(statement.params[0]);
    const sha256 = String(statement.params[1]);
    const identity = statement.params.slice(2);
    const stored = state.assets.get(sha256);
    if (!stored) return [];
    if (!state.references.some((row) => row.artifactId === artifactId && row.assetSha256 === sha256)) return [];
    if (statement.sql.includes(`"artifactShares"`)) return allowedUser(state, artifactId, identity) ? [stored] : [];
    if (statement.sql.includes(`"artifactPublicLinks"`)) {
      const linked = state.links.some(
        (row) => row.artifactId === artifactId && row.tokenHash === String(identity[0]) && row.revokedAt === null,
      );
      return linked ? [stored] : [];
    }
    return state.artifacts[artifactId]?.deletedAt === null ? [stored] : [];
  }
  if (table === artifactPublicLinks) {
    const tokenHash = statement.params.find((value) => state.links.some((row) => row.tokenHash === String(value)));
    const link = state.links.find((row) => row.tokenHash === String(tokenHash));
    if (link === undefined) return [];
    const artifact = state.artifacts[link.artifactId];
    if (artifact === undefined) return [];
    const current = artifact.currentRevisionId === null ? undefined : state.revisions[artifact.currentRevisionId];
    const pinned = link.pinnedRevisionId === null ? undefined : state.revisions[link.pinnedRevisionId];
    return [
      {
        artifactId: link.artifactId,
        revokedAt: link.revokedAt,
        renewed: link.renewed,
        deletedAt: artifact.deletedAt,
        ownerId: artifact.ownerId,
        kind: artifact.kind,
        title: null,
        showComments: false,
        pinnedRevisionId: link.pinnedRevisionId,
        pinnedRevisions: null,
        pinnedTitle: null,
        tabs: null,
        downloads: false,
        showGeneration: true,
        currentRevisionId: artifact.currentRevisionId,
        storageKey: current?.storageKey ?? null,
        sha256: current?.sha256 ?? null,
        revisionNumber: current?.revisionNumber ?? null,
        revisionId: current?.id ?? null,
        sizeBytes: current?.sizeBytes ?? null,
        formatVersion: current?.formatVersion ?? null,
        revisionCreatedAt: current?.createdAt ?? null,
        currentStorageKey: current?.storageKey ?? null,
        currentSha256: current?.sha256 ?? null,
        currentRevisionNumber: current?.revisionNumber ?? null,
        currentSizeBytes: current?.sizeBytes ?? null,
        currentFormatVersion: current?.formatVersion ?? null,
        currentRevisionCreatedAt: current?.createdAt ?? null,
        pinnedStorageKey: pinned?.storageKey ?? null,
        pinnedSha256: pinned?.sha256 ?? null,
        pinnedRevisionNumber: pinned?.revisionNumber ?? null,
        pinnedSizeBytes: pinned?.sizeBytes ?? null,
        pinnedFormatVersion: pinned?.formatVersion ?? null,
        pinnedRevisionCreatedAt: pinned?.createdAt ?? null,
      },
    ];
  }
  if (table === generationSessions) {
    const found = [...state.generation.entries()].find(([key]) => {
      const [artifactId, tabId] = key.split("\u0000");
      return statement.params.includes(artifactId) && statement.params.includes(tabId);
    });
    return found === undefined ? [] : [{ shareable: found[1] }];
  }
  if (table === artifacts || table === artifactRevisions) return [];
  return [];
};

function databaseOf(state: World): Database {
  const select = (): Chain => {
    let table: unknown = null;
    let rows: unknown[] = [];
    const query: Chain = Object.assign(
      Promise.resolve().then(() => rows),
      {
        from: (next: unknown) => {
          table = next;
          return query;
        },
        leftJoin: () => query,
        innerJoin: () => query,
        orderBy: () => query,
        limit: () => query,
        for: () => query,
        where: (expression: unknown) => {
          const compiled = dialect.sqlToQuery(expression as SQL);
          const statement = { table, sql: compiled.sql, params: compiled.params };
          state.statements.push(statement);
          rows = rowsFor(state, table, statement);
          return query;
        },
      },
    );
    return query;
  };
  return { db: { select } } as unknown as Database;
}

const sessionAuth = (userId: string | null) =>
  ({
    api: { getSession: async () => (userId === null ? null : { user: { id: userId } }) },
  }) as unknown as AssetsOptions["auth"];

const appOf = (state: World, userId: string | null): Hono => {
  const app = new Hono();
  app.route(
    "/",
    createAssetsApp({
      database: databaseOf(state),
      auth: sessionAuth(userId),
      store: state.store,
      publicOrigin: ORIGIN,
    }),
  );
  return app;
};

const delivered = (state: World, userId: string | null, path: string) => appOf(state, userId).request(path);

const seed = (state: World, bytes: Uint8Array, artifactId = ARTIFACT_ID): string => {
  const sha256 = digestOf(bytes);
  const storageKey = assetStorageKey(sha256);
  state.assets.set(sha256, { storageKey, contentType: "image/png", sizeBytes: bytes.length });
  state.references.push({ artifactId, assetSha256: sha256 });
  state.driver.seed(storageKey, bytes);
  return sha256;
};

const assetPath = (sha256: string, artifactId = ARTIFACT_ID, query = ""): string =>
  `/artifact/${artifactId}/asset/${sha256}${query}`;

test("the owner receives the stored bytes with the immutable caching contract", async () => {
  const state = world();
  const bytes = png();
  const sha256 = seed(state, bytes);
  const response = await delivered(state, OWNER_ID, assetPath(sha256));
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, "the bytes are identical");
  assert.deepEqual(
    [
      response.headers.get("content-type"),
      response.headers.get("cache-control"),
      response.headers.get("x-content-type-options"),
      response.headers.get("x-robots-tag"),
    ],
    ["image/png", "public, max-age=31536000, immutable", "nosniff", "noindex"],
  );
  const statement = state.statements[0];
  assert.equal(
    statement?.sql,
    `("artifactAssets"."artifactId" = $1 and "assets"."sha256" = $2 and ("artifacts"."deletedAt" is null and ("artifacts"."ownerId" = $3 or exists (select 1 from "artifactShares" where "artifactShares"."artifactId" = "artifacts"."id" and "artifactShares"."sharedWithUserId" = $4))))`,
    "delivery is bound to this artifact, this digest and the readable predicate",
  );
  assert.deepEqual(statement?.params, [ARTIFACT_ID, sha256, OWNER_ID, OWNER_ID]);
});

test("a recipient with a read grant receives the same bytes", async () => {
  const state = world();
  state.shares.push({ artifactId: ARTIFACT_ID, userId: RECIPIENT_ID, role: "reader" });
  const bytes = png(200);
  const sha256 = seed(state, bytes);
  const response = await delivered(state, RECIPIENT_ID, assetPath(sha256));
  assert.deepEqual([response.status, Buffer.from(await response.arrayBuffer()).length], [200, bytes.length]);
  assert.deepEqual(state.statements[0]?.params, [ARTIFACT_ID, sha256, RECIPIENT_ID, RECIPIENT_ID]);
});

test("a public link token holder receives the delivered bytes without public caching, and a revoked link does not", async () => {
  const state = world();
  const bytes = png(64);
  const sha256 = seed(state, bytes);
  seedRevision(state, imageScene([sha256]));
  const link = addLink(state);
  const response = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, "no session is needed with a live token");
  assert.deepEqual(
    [
      response.headers.get("content-type"),
      response.headers.get("cache-control"),
      response.headers.get("x-content-type-options"),
      response.headers.get("x-robots-tag"),
    ],
    ["image/png", "no-store", "nosniff", "noindex"],
    "a revocable public resource is never cached as immutable",
  );
  assert.equal(
    state.statements.some((statement) => statement.table === artifactPublicLinks),
    true,
    "the token is matched against a live link for this artifact",
  );

  link.revokedAt = new Date();
  const revoked = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.deepEqual([revoked.status, await revoked.json()], [404, { error: "not_found" }], "a revoked link is gone");
});

test("a public token cannot read an asset that is only an artifact reference and not in the delivered scene", async () => {
  const state = world();
  const shown = seed(state, png(64));
  const hidden = seed(state, png(96));
  seedRevision(state, imageScene([shown]));
  addLink(state);
  const visible = await delivered(state, null, assetPath(shown, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(visible.status, 200);
  const refused = await delivered(state, null, assetPath(hidden, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(refused.status, 404, "an unpublished or private-draft asset does not ride on an artifact reference");
  assert.deepEqual(await refused.json(), { error: "not_found" });
});

test("a public token serves an image loose node that belongs to the delivered scene", async () => {
  const state = world();
  const bytes = png(60);
  const sha256 = seed(state, bytes);
  seedRevision(state, looseImageScene(sha256));
  addLink(state);
  const response = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(response.status, 200, "scene.nodes image nodes are part of the delivered view");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(state.generation.size, 0, "no generation fallback masks the delivered-scene collector");
});

test("a public token serves an own asset referenced by the HTML of a visible artboard", async () => {
  const state = world();
  const bytes = png(76);
  const sha256 = seed(state, bytes);
  const html = `<!doctype html><html><body><img src="/artifact/${ARTIFACT_ID}/asset/${sha256}"></body></html>`;
  seedRevision(state, artboardSceneOf(html));
  addLink(state);
  const response = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(response.status, 200, "an inline artboard can load its own delivered asset");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(state.generation.size, 0, "no generation fallback masks the artboard collector");
});

test("loose nodes and artboard HTML only authorize assets of the delivered revision and own artifact", async () => {
  const state = world();
  const oldSha = seed(state, png(52));
  const newLooseSha = seed(state, png(84));
  const newHtmlSha = seed(state, png(116));
  const foreignPathSha = seed(state, png(148));
  const oldRevision = seedRevision(state, looseImageScene(oldSha));
  addLink(state, { pinnedRevisionId: oldRevision });
  seedRevision(
    state,
    mixedArtboardAndLooseScene(newLooseSha, `<img src="/artifact/${ARTIFACT_ID}/asset/${newHtmlSha}">`),
  );
  const pinnedOld = await delivered(state, null, assetPath(oldSha, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(pinnedOld.status, 200, "the pinned revision loose node stays readable");
  for (const excluded of [newLooseSha, newHtmlSha]) {
    const refused = await delivered(state, null, assetPath(excluded, ARTIFACT_ID, `?token=${TOKEN}`));
    assert.equal(refused.status, 404, "another revision never expands the pinned scope");
    assert.deepEqual(await refused.json(), { error: "not_found" });
  }
  const liveToken = "l".repeat(43);
  addLink(state, { token: liveToken });
  const liveOld = await delivered(state, null, assetPath(oldSha, ARTIFACT_ID, `?token=${liveToken}`));
  assert.equal(liveOld.status, 404, "the live revision dropped the old loose node");
  for (const included of [newLooseSha, newHtmlSha]) {
    const allowed = await delivered(state, null, assetPath(included, ARTIFACT_ID, `?token=${liveToken}`));
    assert.equal(allowed.status, 200, "the delivered revision loose node and artboard resource stay readable");
  }
  seedRevision(state, artboardSceneOf(`<img src="/artifact/${OTHER_ARTIFACT_ID}/asset/${foreignPathSha}">`));
  const foreign = await delivered(state, null, assetPath(foreignPathSha, ARTIFACT_ID, `?token=${liveToken}`));
  assert.equal(foreign.status, 404, "another artifact asset path is not an own delivered resource");
});

test("a loose node or artboard reference still requires artifact membership", async () => {
  const state = world();
  const bytes = png(92);
  const sha256 = digestOf(bytes);
  const storageKey = assetStorageKey(sha256);
  state.assets.set(sha256, { storageKey, contentType: "image/png", sizeBytes: bytes.length });
  state.driver.seed(storageKey, bytes);
  seedRevision(state, looseImageScene(sha256));
  addLink(state);
  const loose = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(loose.status, 404, "a scene reference without artifactAssets membership is not delivered");
  seedRevision(state, artboardSceneOf(`<img src="/artifact/${ARTIFACT_ID}/asset/${sha256}">`));
  const artboard = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(artboard.status, 404, "an artboard reference without artifactAssets membership is not delivered");
});

test("a public token serves a Doc asset only when the delivered revision references it", async () => {
  const state = world();
  state.artifacts[ARTIFACT_ID]!.kind = "doc";
  const bytes = png(56);
  const shown = seed(state, bytes);
  const hidden = seed(state, png(88));
  const checked = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "image",
          attrs: {
            nodeId: "n_00000000000000000000000000000001",
            kind: "asset",
            sha256: shown,
            alt: "shot",
            caption: null,
            width: 100,
            alignment: null,
          },
        },
      ],
    },
  });
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  seedRevisionBytes(state, canonicalDocBytes(checked.value), ARTIFACT_ID, 2);
  addLink(state);
  const allowed = await delivered(state, null, assetPath(shown, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(allowed.status, 200);
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), bytes);
  const refused = await delivered(state, null, assetPath(hidden, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(refused.status, 404);
  assert.deepEqual(await refused.json(), { error: "not_found" });
});

test("a pinned public link serves only its pinned revision assets", async () => {
  const state = world();
  const oldBytes = png(64);
  const newBytes = png(128);
  const oldSha = seed(state, oldBytes);
  const newSha = seed(state, newBytes);
  const oldRevision = seedRevision(state, imageScene([oldSha]));
  addLink(state, { pinnedRevisionId: oldRevision });
  seedRevision(state, imageScene([newSha]));
  const liveToken = "l".repeat(43);
  addLink(state, { token: liveToken });
  const oldAllowed = await delivered(state, null, assetPath(oldSha, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(oldAllowed.status, 200, "the pinned revision asset stays readable");
  const newerRefused = await delivered(state, null, assetPath(newSha, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(newerRefused.status, 404);
  assert.deepEqual(await newerRefused.json(), { error: "not_found" });
  const liveNew = await delivered(state, null, assetPath(newSha, ARTIFACT_ID, `?token=${liveToken}`));
  assert.equal(liveNew.status, 200, "an unpinned link follows the current revision");
  const liveOld = await delivered(state, null, assetPath(oldSha, ARTIFACT_ID, `?token=${liveToken}`));
  assert.equal(liveOld.status, 404);
  assert.deepEqual(await liveOld.json(), { error: "not_found" });
});

test("a public token cannot read assets of a deleted artifact or a superseded link", async () => {
  const state = world();
  const sha = seed(state, png(72));
  seedRevision(state, imageScene([sha]));
  const link = addLink(state);
  state.artifacts[ARTIFACT_ID]!.deletedAt = new Date();
  const deleted = await delivered(state, null, assetPath(sha, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(deleted.status, 404);
  assert.deepEqual(await deleted.json(), { error: "not_found" });
  state.artifacts[ARTIFACT_ID]!.deletedAt = null;
  link.renewed = true;
  const renewed = await delivered(state, null, assetPath(sha, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(renewed.status, 404);
  assert.deepEqual(await renewed.json(), { error: "not_found" });
});

test("a public token may read an asset referenced by the main live shareable, never by another tab", async () => {
  const state = world();
  const published = seed(state, png(48));
  const liveAsset = seed(state, png(80));
  const otherTab = seed(state, png(112));
  seedRevision(state, imageScene([published]));
  addLink(state);
  state.generation.set(`${ARTIFACT_ID}\u0000main`, {
    kind: "canvas",
    scene: imageScene([liveAsset]),
    frames: [],
  });
  state.generation.set(`${ARTIFACT_ID}\u0000private-tab`, {
    kind: "canvas",
    scene: looseImageScene(otherTab),
    frames: [],
  });
  const live = await delivered(state, null, assetPath(liveAsset, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(live.status, 200, "the main shareable view keeps its own image");
  const foreign = await delivered(state, null, assetPath(otherTab, ARTIFACT_ID, `?token=${TOKEN}`));
  assert.equal(foreign.status, 404);
  assert.deepEqual(await foreign.json(), { error: "not_found" });
});

test("an anonymous caller with no token is refused, and a bad token is not a token", async () => {
  const state = world();
  const sha256 = seed(state, png());
  const anonymous = await delivered(state, null, assetPath(sha256));
  assert.deepEqual([anonymous.status, await anonymous.json()], [401, { error: "unauthorized" }]);
  const malformed = await delivered(state, null, assetPath(sha256, ARTIFACT_ID, "?token=short"));
  assert.deepEqual([malformed.status, await malformed.json()], [401, { error: "unauthorized" }]);
  assert.deepEqual(state.statements.length, 0, "no query runs for a caller with no identity at all");
});

test("a caller who may not read the artifact gets the same 404 as a missing asset", async () => {
  const state = world();
  const bytes = png();
  const sha256 = seed(state, bytes);
  const stranger = await delivered(state, STRANGER_ID, assetPath(sha256));
  const missing = await delivered(state, OWNER_ID, assetPath("f".repeat(64)));
  assert.deepEqual(
    [stranger.status, await stranger.json(), missing.status, await missing.json()],
    [404, { error: "not_found" }, 404, { error: "not_found" }],
  );
  assert.deepEqual(
    [stranger.headers.get("cache-control"), stranger.headers.get("x-content-type-options")],
    ["no-store", "nosniff"],
    "the refusal is not cacheable and not sniffable",
  );
  assert.equal(state.reads, 0, "no bytes are read for a refused caller");
});

test("an asset referenced by another artifact is not reachable through this one", async () => {
  const state = world();
  const bytes = png();
  const sha256 = seed(state, bytes, OTHER_ARTIFACT_ID);
  const probing = await delivered(state, OWNER_ID, assetPath(sha256, ARTIFACT_ID));
  assert.deepEqual(
    [probing.status, await probing.json()],
    [404, { error: "not_found" }],
    "an asset id is not a document id",
  );
  const reachable = await delivered(state, OWNER_ID, assetPath(sha256, OTHER_ARTIFACT_ID));
  assert.deepEqual([reachable.status, Buffer.from(await reachable.arrayBuffer()).length], [200, bytes.length]);
  assert.deepEqual(
    state.statements.map((statement) => statement.params[0]),
    [ARTIFACT_ID, OTHER_ARTIFACT_ID],
    "the reference is the artifact named in the path, never another one",
  );
});

test("a referenced row whose bytes are gone answers 404, never a broken 200", async () => {
  const state = world();
  const sha256 = seed(state, png());
  state.driver.objects.delete(assetStorageKey(sha256));
  const response = await delivered(state, OWNER_ID, assetPath(sha256));
  assert.deepEqual([response.status, await response.json()], [404, { error: "not_found" }]);
});

test("a malformed artifact id or digest is a 404 before any query", async () => {
  const state = world();
  for (const path of [`/artifact/not-a-uuid/asset/${"a".repeat(64)}`, `/artifact/${ARTIFACT_ID}/asset/not-a-digest`]) {
    const response = await delivered(state, OWNER_ID, path);
    assert.deepEqual([path, response.status, await response.json()], [path, 404, { error: "not_found" }]);
  }
  assert.deepEqual(state.statements.length, 0);
});

const apiConfig = (): AppConfig => ({
  nodeEnv: "test",
  apiHost: "127.0.0.1",
  apiPort: 0,
  publicOrigin: ORIGIN,
  allowedHosts: [],
  internalOrigin: ORIGIN,
  demoAuth: false,
  authSecret: "x".repeat(32),
  authProviders: {},
  databaseUrl: "postgres://stub",
  storage: {
    driver: "s3",
    endpoint: "http://127.0.0.1:9000",
    region: "us-east-1",
    bucket: "stub",
    accessKeyId: "stub",
    secretAccessKey: "stub",
    forcePathStyle: true,
  },
});

const apiDeps = (): ApiAppDeps => ({
  config: apiConfig(),
  database: { db: {}, check: async (): Promise<void> => undefined } as unknown as ApiAppDeps["database"],
  store: memoryStore().store,
});

test("the mount reaches the asset routes before the library's method guard", async () => {
  const app = createApiApp(apiDeps());
  const upload = await app.fetch(
    new Request(`${ORIGIN}/api/artifacts/${ARTIFACT_ID}/assets`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "image/png", "content-length": "8" },
      body: "",
    }),
  );
  assert.deepEqual(
    [upload.status, await upload.json()],
    [403, { error: "origin_not_allowed" }],
    "the upload guard answers, not the library's 405",
  );
  const delivery = await app.fetch(new Request(`${ORIGIN}/artifact/${ARTIFACT_ID}/asset/${"a".repeat(64)}`));
  assert.deepEqual(
    [delivery.status, await delivery.json()],
    [401, { error: "unauthorized" }],
    "the asset route answers before the artifact wildcard",
  );
});
