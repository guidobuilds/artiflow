import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";

import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import type {
  ArtifactDocumentState,
  DocumentStore,
  DraftRecord,
  OperationRecord,
  SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";

const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const DASHBOARD_ORIGIN = "http://127.0.0.1:5173";
const CANVAS_ID = randomUUID();
const SOURCE_ID = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const SOURCE_HTML = "<!doctype html><html><body><h1>Screen</h1></body></html>";
const UNREADABLE_HTML = "<h1>Secret screen</h1>";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const providerError = (status: number): Error =>
  Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });

type FakeStorage = Storage & { objects: Map<string, Uint8Array> };

function fakeStorage(seed: Record<string, Uint8Array> = {}): FakeStorage {
  const objects = new Map<string, Uint8Array>(Object.entries(seed));
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
      const name = command.constructor.name;
      const key = String(command.input.Key ?? "");
      const stored = objects.get(key);
      if (name === "HeadObjectCommand") {
        if (!stored) throw providerError(404);
        return { ContentLength: stored.length };
      }
      if (name === "PutObjectCommand") {
        objects.set(key, Uint8Array.from(command.input.Body as Uint8Array));
        return {};
      }
      if (name === "GetObjectCommand") {
        if (!stored) throw providerError(404);
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield stored;
          })(),
        };
      }
      if (name === "DeleteObjectCommand") {
        objects.delete(key);
        return {};
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return {
    client: client as unknown as Storage["client"],
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => undefined,
    destroy: (): void => undefined,
    objects,
  };
}

const fontedFrame = (id: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  x: 0,
  y: 0,
  w: 320,
  h: 240,
  html: SOURCE_HTML,
  mode: "fixed",
  page: "page-1",
  ...extra,
});

const sceneWith = (frames: Record<string, unknown>[], delivery?: Record<string, unknown>): Scene =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames,
    ...(delivery === undefined ? {} : { delivery }),
  }) as unknown as Scene;

const DELIVERY_SCENE = sceneWith(
  [
    fontedFrame("home", "Home", { delivery: "approved" }),
    fontedFrame("promo", "Promo", { delivery: "exploratory" }),
    fontedFrame("draft", "Draft"),
  ],
  { startFrameId: "home", notes: "Home approved; Promo exploratory." },
);

type RouteArtifact = {
  id: string;
  ownerId: string;
  kind: string;
  title: string;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sha256: string;
  publishedSeq: number;
  access: string;
};

type Query = Promise<unknown[]> & Record<string, unknown>;

const builder = (results: () => unknown[]) => {
  const chain = (): Query => {
    const methods: Record<string, unknown> = {};
    const query = Object.assign(Promise.resolve().then(results), methods) as unknown as Query;
    for (const name of ["select", "from", "leftJoin", "innerJoin", "where", "orderBy", "limit", "for"])
      query[name] = () => query;
    return query;
  };
  return { select: chain, insert: chain, update: chain };
};

type WorldOptions = {
  access?: string;
  kind?: string;
  scene?: Scene;
  sources?: "ready" | "unreadable";
  user?: string;
  retiredFormat?: boolean;
};

const RETIRED_SCENE = {
  formatVersion: 1,
  pages: [{ id: "page-v1", name: "V1" }],
  frames: [{ id: "frame-v1", name: "V1", x: 0, y: 0, w: 320, h: 200, page: "page-v1", nodes: [] }],
};

function worldOf(options: WorldOptions = {}) {
  const scene = options.scene ?? DELIVERY_SCENE;
  const designBytes = new TextEncoder().encode(canonicalScene(scene));
  const sourceBytes = new TextEncoder().encode(SOURCE_HTML);
  const storage = fakeStorage();
  const designKey = "artifacts/design-1";
  const sourceKey = "artifacts/source-1";
  storage.objects.set(designKey, designBytes);
  storage.objects.set(sourceKey, sourceBytes);
  const designSha = digestOf(designBytes);
  const sourceSha = digestOf(sourceBytes);
  const revisionId = randomUUID();
  const artifact: RouteArtifact = {
    id: CANVAS_ID,
    ownerId: OWNER_ID,
    kind: options.kind ?? "canvas",
    title: "Onboarding",
    revisionId,
    revisionNumber: 7,
    storageKey: designKey,
    sha256: designSha,
    publishedSeq: 0,
    access: options.access ?? "owner",
  };
  const sourceRow = {
    artifactId: SOURCE_ID,
    kind: "html",
    deletedAt: null,
    revisionId: SOURCE_REVISION,
    revisionNumber: 3,
    sizeBytes: sourceBytes.length,
    storageKey: sourceKey,
    sha256: sourceSha,
  };
  const revision: SnapshotRecord & { id: string; revision: number } = {
    id: revisionId,
    revision: 7,
    artifactId: CANVAS_ID,
    seqFrom: 0,
    seqTo: 0,
    sizeBytes: designBytes.length,
    sha256: designSha,
    storageKey: designKey,
    formatVersion: SCENE_FORMAT_VERSION,
    blockIndex: null,
    createdAt: new Date("2026-11-28T10:00:00.000Z"),
  };
  const draft: DraftRecord = {
    artifactId: CANVAS_ID,
    seq: 12,
    formatVersion: options.retiredFormat === true ? 1 : SCENE_FORMAT_VERSION,
    state:
      options.retiredFormat === true
        ? ({ formatVersion: 1, scene: RETIRED_SCENE } as unknown as DraftRecord["state"])
        : { formatVersion: SCENE_FORMAT_VERSION, scene },
    updatedByUserId: null,
    updatedAt: new Date("2026-11-28T10:05:00.000Z"),
  };
  const documents: DocumentStore = {
    readArtifact: async (artifactId: string): Promise<ArtifactDocumentState | null> =>
      artifactId === CANVAS_ID
        ? {
            artifactId,
            kind: artifact.kind,
            publishedSeq: artifact.publishedSeq,
            currentRevisionId: revision.id,
            revisionCount: 1,
            latestSnapshot: {
              storageKey: revision.storageKey,
              sha256: revision.sha256,
              formatVersion: revision.formatVersion,
              createdAt: revision.createdAt,
            },
          }
        : null,
    readDraft: async (artifactId: string) => (artifactId === CANVAS_ID ? draft : null),
    insertDraftIfAbsent: async (record: DraftRecord) => record,
    readOperation: async () => null,
    readSnapshotAtOrBefore: async () => ({
      seqTo: revision.seqTo,
      storageKey: revision.storageKey,
      sha256: revision.sha256,
      formatVersion: revision.formatVersion,
    }),
    readAppliedOperations: async (): Promise<OperationRecord[]> => [],
    commitOperation: async () => ({ committed: false }),
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const rows = (): unknown[][] =>
    options.sources === "unreadable" ? [[artifact]] : [[artifact], [sourceRow], [sourceRow]];
  let index = 0;
  const next = (): unknown[] => {
    const all = rows();
    return all[index++] ?? [];
  };
  const database = { db: builder(next) } as unknown as Database;
  return { artifact, scene, storage, documents, database, revisionId, sourceSha, user: options.user ?? OWNER_ID };
}

type World = ReturnType<typeof worldOf>;

const sessionFor = (userId: string) =>
  ({ api: { getSession: async () => ({ user: { id: userId } }) } }) as unknown as EditingOptions["auth"];

const delivery = (world: World, query = "", options: Partial<EditingOptions> = {}) =>
  createSceneApp({
    database: world.database,
    auth: sessionFor(world.user),
    storage: world.storage,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
    ...options,
  }).request(`/api/artifacts/${CANVAS_ID}/delivery${query}`, {
    method: "GET",
    headers: { origin: DASHBOARD_ORIGIN },
  });

const bodyOf = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

test("an editor reads the manifest and the portable summary of the delivery", async () => {
  const world = worldOf();
  const response = await delivery(world);
  assert.equal(response.status, 200);
  const body = await bodyOf(response);
  assert.deepEqual(Object.keys(body).sort(), [
    "artifactId",
    "manifest",
    "revisionId",
    "revisionNumber",
    "seq",
    "summary",
    "title",
  ]);
  const manifest = body.manifest as Record<string, unknown>;
  assert.equal(manifest.format, "artiflow.delivery/1");
  assert.deepEqual(
    (manifest.frames as Record<string, unknown>[]).map((frame) => [frame.frameId, frame.status]),
    [
      ["home", "approved"],
      ["promo", "exploratory"],
    ],
    "only the marked frames are part of the delivery",
  );
  assert.equal((manifest.frames as Record<string, unknown>[])[0]?.source, null, "an inline artboard names no artifact");
  assert.equal(
    (manifest.frames as Record<string, unknown>[])[0]?.htmlSha256,
    digestOf(new TextEncoder().encode(SOURCE_HTML)),
    "the manifest carries the digest of the html that travels inside the design",
  );
  const summary = body.summary as Record<string, unknown>;
  assert.equal(summary.startFrameId, "home");
  assert.equal(summary.notes, "Home approved; Promo exploratory.");
  assert.deepEqual(summary.tally, { approved: 1, exploratory: 1, undecided: 0 });
  assert.equal(
    summary.text,
    [
      "# Delivery: Home",
      "",
      "Approved 1, exploratory 1, undecided 0.",
      "Start frame: home.",
      "",
      "Home approved; Promo exploratory.",
      "",
      "## Decisions",
      "",
      "- Home (home): approved",
      "- Promo (promo): exploratory",
      "",
      "## Pinned revisions",
      "",
      "- none",
      "",
    ].join("\n"),
  );
});

test("the html copy downloads as one sealed attachment", async () => {
  const world = worldOf();
  const response = await delivery(world, "?format=html");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="onboarding-delivery.html"');
  assert.equal(response.headers.get("cache-control"), "no-store");
  const html = await response.text();
  assert.equal(html.includes('class="chip chip-approved">Approved<'), true);
  assert.equal(html.includes('class="chip chip-exploratory">Exploratory<'), true);
  assert.equal(html.includes("Starts here"), true);
  assert.equal(html.includes(">Draft<"), false, "an unmarked frame never reaches the copy");
  assert.equal(html.includes('id="artiflow-delivery-manifest"'), true);
  assert.equal(html.includes("http://127.0.0.1"), false, "the copy carries no instance link");
  assert.equal(html.includes("data:text/html;base64,"), true);
});

test("a reader or a commenter cannot export", async () => {
  for (const access of ["viewer", "commenter", "none"]) {
    const response = await delivery(worldOf({ access }));
    assert.equal(response.status, 403, `${access} is not an editor`);
    assert.deepEqual(await bodyOf(response), { error: "forbidden" });
  }
  const copy = await delivery(worldOf({ access: "viewer" }), "?format=html");
  assert.equal(copy.status, 403);
});

test("the export reads the inline html and never another artifact", async () => {
  const response = await delivery(worldOf({ sources: "unreadable" }));
  assert.equal(response.status, 200, "an inline artboard needs no source read");
  const body = await bodyOf(response);
  const manifest = body.manifest as Record<string, unknown>;
  assert.equal((manifest.frames as Record<string, unknown>[])[0]?.htmlSha256 !== null, true);
  assert.equal(JSON.stringify(body).includes(UNREADABLE_HTML), false);

  const copy = await delivery(worldOf({ sources: "unreadable" }), "?format=html");
  assert.equal(copy.status, 200);
  assert.equal((await copy.text()).includes(UNREADABLE_HTML), false);
});

test("a stored handoff that names an unmarked frame refuses instead of pointing elsewhere", async () => {
  const stored = sceneWith([fontedFrame("home", "Home", { delivery: "approved" }), fontedFrame("draft", "Draft")], {
    startFrameId: "draft",
    notes: "Legacy handoff.",
  });
  const response = await delivery(worldOf({ scene: stored }), "?format=html");
  assert.equal(response.status, 409);
  assert.deepEqual(await bodyOf(response), {
    error: "delivery_scene_invalid",
    reason: "delivery_start_frame_unmarked",
  });
  assert.equal((await delivery(worldOf({ scene: stored }))).status, 409);
});

test("a marked frame that is not an artboard refuses by name", async () => {
  const scene = sceneWith([
    { id: "hand", name: "Hand drawn", x: 0, y: 0, w: 100, h: 100, nodes: [], delivery: "approved" },
  ]);
  const response = await delivery(worldOf({ scene }));
  assert.equal(response.status, 409);
  assert.deepEqual(await bodyOf(response), { error: "delivery_frame_not_an_artboard", frameId: "hand" });
});

test("only a canvas exports a delivery", async () => {
  const response = await delivery(worldOf({ kind: "markdown" }));
  assert.equal(response.status, 409);
  assert.deepEqual(await bodyOf(response), { error: "wrong_kind" });
});

test("a persisted draft keeps both marks and the handoff for the export", async () => {
  const world = worldOf();
  const sceneResponse = await createSceneApp({
    database: world.database,
    auth: sessionFor(world.user),
    storage: world.storage,
    publicOrigin: DASHBOARD_ORIGIN,
    documentStore: world.documents,
  }).request(`/api/artifacts/${CANVAS_ID}/scene`, { method: "GET", headers: { origin: DASHBOARD_ORIGIN } });
  assert.equal(sceneResponse.status, 200);
  const stored = (await bodyOf(sceneResponse)).scene as UnknownScene;
  assert.deepEqual(
    stored.frames.map((frame) => [frame.id, frame.delivery]),
    [
      ["home", "approved"],
      ["promo", "exploratory"],
      ["draft", undefined],
    ],
  );
  assert.deepEqual(stored.delivery, { startFrameId: "home", notes: "Home approved; Promo exploratory." });
});

type UnknownScene = { frames: { id: string; delivery?: string }[]; delivery?: unknown };

test("a discontinued scene format refuses the delivery with the scene read's typed error", async () => {
  const response = await delivery(worldOf({ retiredFormat: true }));
  assert.equal(response.status, 409, "a retired draft is not a server failure");
  assert.equal(response.headers.get("content-type")?.includes("application/json"), true);
  assert.deepEqual(await bodyOf(response), {
    error: "unsupported_scene_format",
    reason: "unsupported_scene_format",
  });

  const copy = await delivery(worldOf({ retiredFormat: true }), "?format=html");
  assert.equal(copy.status, 409, "the export refuses the same way");
  assert.equal((await copy.text()).includes("<!doctype html>"), false);
});
