import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  SCENE_FORMAT_VERSION,
  SCENE_MAX_ARTBOARD_HTML_BYTES,
  canonicalScene,
  type Scene,
  type SceneArtboardFrame,
  type SceneV2NodeFrame,
} from "@artiflow/domain/scene";

import { artboardOverridesStatusOf } from "@artiflow/domain/scene-overrides";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/adapters/storage/s3.ts";
import {
  migrateDesignDraft,
  pinnedArtboardHtmlReader,
  pinnedHtmlOf,
  sha256Hex,
  sourceRefusalOf,
  type ArtboardSourceRefusal,
  type PinnedArtboardHtmlReader,
} from "../apps/api/src/domain/design-migration.ts";
import type { ArtifactDocumentState, DocumentStore, DraftRecord } from "../apps/api/src/domain/documents/service.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const DESIGN_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_A = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_B = "1e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const REVISION_A = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const REVISION_B = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

const HTML_A = '\ufeff<!doctype html>\n<html lang="en"><body><h1>Caf\u00e9 \u2615</h1></body></html>\n';
const HTML_B = "<!doctype html>\n<html><body><h1>Checkout</h1><p>Total 42</p></body></html>";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type FakeStorage = Storage & { objects: Map<string, Uint8Array> };

const providerError = (status: number): Error =>
  Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });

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
      if (name === "GetObjectCommand") {
        if (!stored) throw providerError(404);
        return {
          Body: (async function* (): AsyncIterable<Uint8Array> {
            yield stored;
          })(),
        };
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

type Row = Record<string, unknown>;

const chainOf = (rows: Row[]) => {
  const query = Object.assign(Promise.resolve(rows), {}) as Promise<Row[]> & Record<string, unknown>;
  for (const name of ["select", "from", "leftJoin", "innerJoin", "where", "orderBy", "limit", "$dynamic"])
    query[name] = () => query;
  return query;
};

const databaseOf = (...pages: Row[][]): Database["db"] => {
  let index = 0;
  const db = { select: () => chainOf(pages[index++] ?? []) };
  return db as unknown as Database["db"];
};

const sourceOf = (overrides: Row = {}): Parameters<PinnedArtboardHtmlReader>[0] =>
  ({
    artifactId: SOURCE_A,
    revisionId: REVISION_A,
    mode: "fixed",
    ...overrides,
  }) as Parameters<PinnedArtboardHtmlReader>[0];

const documentRow = (overrides: Row = {}): Row => ({
  id: SOURCE_A,
  ownerId: USER,
  kind: "html",
  deletedAt: null,
  access: "owner",
  ...overrides,
});

type ReaderWorld = {
  document?: Row[];
  revision?: Row[];
  bytes?: Uint8Array;
};

const readerIn = (world: ReaderWorld = {}): PinnedArtboardHtmlReader => {
  const storageKey = newRevisionStorageKey();
  const bytes = world.bytes ?? new TextEncoder().encode(HTML_A);
  const storage = fakeStorage({ [storageKey]: bytes });
  const revision = world.revision ?? [{ storageKey, sha256: digestOf(bytes), sizeBytes: bytes.length }];
  const db = databaseOf(world.document ?? [documentRow()], revision);
  return pinnedArtboardHtmlReader({ db, storage, userId: USER });
};

test("the pinned reader returns the stored html byte for byte, including a bom", async () => {
  const read = await readerIn()(sourceOf(), "artboard-a");
  assert.equal(read.ok, true, read.ok ? "" : read.reason);
  if (!read.ok) throw new Error("unreachable");
  assert.equal(read.html, HTML_A);
  assert.equal(read.html.charCodeAt(0), 0xfeff);
});

const READER_REFUSALS: readonly [string, ReaderWorld, ArtboardSourceRefusal][] = [
  ["a source artifact the migrating user cannot read", { document: [] }, "source_not_readable"],
  ["a source artifact with another kind", { document: [documentRow({ kind: "canvas" })] }, "source_wrong_kind"],
  ["a source artifact that was deleted", { document: [documentRow({ deletedAt: new Date() })] }, "source_not_readable"],
  ["a pinned revision that no longer exists", { revision: [] }, "source_revision_missing"],
  [
    "a stored revision over the artboard cap",
    {
      revision: [
        { storageKey: newRevisionStorageKey(), sha256: "a".repeat(64), sizeBytes: SCENE_MAX_ARTBOARD_HTML_BYTES + 1 },
      ],
    },
    "source_html_too_large",
  ],
  ["bytes that are not utf-8", { bytes: Uint8Array.from([0xff, 0xfe, 0x00]) }, "source_not_utf8"],
  ["empty stored bytes", { bytes: new Uint8Array() }, "source_not_readable"],
];

for (const [label, world, reason] of READER_REFUSALS)
  test(`the pinned reader refuses ${label} with ${reason}`, async () => {
    const read = await readerIn(world)(sourceOf(), "artboard-a");
    assert.equal(read.ok, false, "the read was expected to be refused");
    if (!read.ok) assert.equal(read.reason, reason);
  });

test("pure source decisions name the refusal without touching storage", () => {
  assert.equal(sourceRefusalOf(undefined, undefined), "source_not_readable");
  assert.equal(sourceRefusalOf({ kind: "html", deletedAt: null }, undefined), "source_revision_missing");
  assert.equal(
    sourceRefusalOf({ kind: "html", deletedAt: null }, { storageKey: "k", sha256: "a", sizeBytes: 10 }),
    null,
  );
  assert.deepEqual(pinnedHtmlOf(new TextEncoder().encode("<p>ok</p>")), { ok: true, html: "<p>ok</p>" });
  assert.deepEqual(pinnedHtmlOf(new Uint8Array()), { ok: true, html: "" });
});

const ARTBOARD_A = { artifactId: SOURCE_A, revisionId: REVISION_A, mode: "fixed" } as const;
const ARTBOARD_B = { artifactId: SOURCE_B, revisionId: REVISION_B, mode: "fluid" } as const;

const draftScene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [
    {
      id: "artboard-a",
      name: "Proposal A",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      nodes: [],
      source: ARTBOARD_A,
      overrides: { sourceRevisionId: REVISION_A, entries: [] },
    },
    {
      id: "artboard-b",
      name: "Proposal B",
      x: 430,
      y: 0,
      w: 390,
      h: 640,
      nodes: [],
      source: ARTBOARD_B,
    },
    {
      id: "frame-c",
      name: "Legacy",
      x: 860,
      y: 0,
      w: 390,
      h: 640,
      nodes: [{ id: "c1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
    },
  ],
});

const readerOf =
  (html: Record<string, string>): PinnedArtboardHtmlReader =>
  async (source) => {
    const found = html[source.revisionId];
    return found === undefined ? { ok: false, reason: "source_not_readable" } : { ok: true, html: found };
  };

type World = {
  kind: string;
  artifact: ArtifactDocumentState;
  draft: DraftRecord | null;
  writes: number;
  committed: DraftRecord[];
};

const worldOf = (scene: Scene, overrides: { kind?: string; draft?: boolean } = {}): World => ({
  kind: overrides.kind ?? "canvas",
  artifact: {
    artifactId: DESIGN_ID,
    kind: overrides.kind ?? "canvas",
    publishedSeq: 4,
    currentRevisionId: null,
    revisionCount: 0,
    latestSnapshot: null,
  },
  draft:
    overrides.draft === false
      ? null
      : {
          artifactId: DESIGN_ID,
          seq: 4,
          formatVersion: SCENE_FORMAT_VERSION,
          state: { formatVersion: SCENE_FORMAT_VERSION, scene },
          updatedByUserId: null,
          updatedAt: new Date(0),
        },
  writes: 0,
  committed: [],
});

const draftSceneOf = (world: World): Scene => (world.draft as DraftRecord).state as Scene;

const storeOf = (world: World): DocumentStore => ({
  readArtifact: async () => world.artifact,
  readDraft: async () => world.draft,
  insertDraftIfAbsent: async (record) => {
    world.writes += 1;
    world.draft = world.draft ?? record;
    return world.draft;
  },
  readOperation: async () => null,
  readSnapshotAtOrBefore: async () => null,
  readAppliedOperations: async () => [],
  commitOperation: async (input) => {
    world.writes += 1;
    if (input.draft) world.committed.push(input.draft);
    return { committed: true };
  },
  commitSnapshot: async () => {
    world.writes += 1;
    return { committed: false, revisionId: null, revisionNumber: null };
  },
});

test("a design draft migrates both sources, keeps the node frame and opens a default page", async () => {
  const world = worldOf(draftScene());
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({ [REVISION_A]: HTML_A, [REVISION_B]: HTML_B }),
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.reason} ${result.frameId ?? ""}`);
  if (!result.ok) throw new Error("unreachable");
  assert.deepEqual(
    result.value.scene.pages.map((page) => page.id),
    ["page-1"],
  );
  assert.equal(result.value.artboards, 2);
  assert.equal(result.value.formatVersion, 2);
  assert.equal(result.value.baseSeq, 4);
  assert.equal(result.value.seq, 5);
  const first = result.value.scene.frames[0] as SceneArtboardFrame;
  const second = result.value.scene.frames[1] as SceneArtboardFrame;
  const third = result.value.scene.frames[2] as SceneV2NodeFrame;
  assert.equal(first.html, HTML_A);
  assert.equal(first.mode, "fixed");
  assert.equal("source" in first, false);
  assert.equal(second.mode, "fluid");
  assert.equal(third.nodes.length, 1);
  assert.equal(first.overrides?.htmlDigest, sha256Hex(HTML_A));
  assert.equal(artboardOverridesStatusOf(first, sha256Hex), "current");
  assert.equal(result.value.canonical, canonicalScene(result.value.scene));
  assert.equal(result.value.sizeBytes, new TextEncoder().encode(result.value.canonical).length);
  assert.equal(world.writes, 0);
  assert.deepEqual(world.committed, []);
});

test("a source read failure refuses the migration naming the frame and writes nothing", async () => {
  const world = worldOf(draftScene());
  const before = canonicalScene(draftSceneOf(world));
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({ [REVISION_A]: HTML_A }),
  });
  assert.equal(result.ok, false, "the migration was expected to be refused");
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.reason, "source_not_readable");
  assert.equal(result.frameId, "artboard-b");
  assert.equal(world.writes, 0);
  assert.equal(canonicalScene(draftSceneOf(world)), before);
});

test("migrating twice yields the same bytes and the same base sequence", async () => {
  const world = worldOf(draftScene());
  const input = {
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({ [REVISION_A]: HTML_A, [REVISION_B]: HTML_B }),
  };
  const first = await migrateDesignDraft(input);
  const second = await migrateDesignDraft(input);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) throw new Error("unreachable");
  assert.equal(second.value.canonical, first.value.canonical);
  assert.equal(second.value.baseSeq, first.value.baseSeq);
  assert.equal(world.writes, 0);
});

test("a design whose migrated revision exceeds the cap is refused as revision_too_large", async () => {
  const megabyte = "x".repeat(SCENE_MAX_ARTBOARD_HTML_BYTES);
  const frames = Array.from({ length: 8 }, (_, index) => ({
    id: `artboard-${index}`,
    name: `Artboard ${index}`,
    x: index * 400,
    y: 0,
    w: 390,
    h: 640,
    nodes: [],
    source: ARTBOARD_A,
  }));
  const scene: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    frames: [
      ...frames,
      {
        id: "frame-heavy",
        name: "Heavy",
        x: 0,
        y: 1000,
        w: 390,
        h: 640,
        nodes: [{ id: "heavy", type: "text", x: 0, y: 0, w: 10, h: 10, text: "y".repeat(9 * 1024 * 1024) }],
      },
    ],
  };
  const world = worldOf(scene);
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({ [REVISION_A]: megabyte }),
  });
  assert.equal(result.ok, false, "the migration was expected to be refused");
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.reason, "revision_too_large");
  assert.equal(result.maxBytes, 16_777_216);
  assert.equal(world.writes, 0);
});

test("a design whose html is empty is refused naming the frame", async () => {
  const world = worldOf(draftScene());
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({ [REVISION_A]: "", [REVISION_B]: HTML_B }),
  });
  assert.equal(result.ok, false, "the migration was expected to be refused");
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.reason, "invalid_artboard_html");
  assert.equal(result.frameId, "artboard-a");
});

test("an artifact that is not a design is refused before reading any source", async () => {
  const world = worldOf(draftScene(), { kind: "html" });
  let reads = 0;
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: async () => {
      reads += 1;
      return { ok: true, html: HTML_A };
    },
  });
  assert.equal(result.ok, false, "the migration was expected to be refused");
  if (!result.ok) assert.equal(result.reason, "not_a_design");
  assert.equal(reads, 0);
});

test("an unknown artifact is refused as artifact_not_found", async () => {
  const world = worldOf(draftScene(), { draft: false });
  world.artifact = null as unknown as ArtifactDocumentState;
  const result = await migrateDesignDraft({
    store: storeOf(world),
    storage: fakeStorage(),
    artifactId: DESIGN_ID,
    reader: readerOf({}),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "artifact_not_found");
});
