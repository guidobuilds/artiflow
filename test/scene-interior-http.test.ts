import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { canonicalScene, type Scene, type SceneFrame, type SceneV2 } from "@artiflow/domain/scene";
import { applySceneOperations } from "@artiflow/domain/scene-operations";
import { artboardAttributeOf, parseArtboardDocument } from "@artiflow/domain/artboard-serialize";
import {
  interiorPatchFailureOf,
  interiorStyleDeclarationsOf,
  type InteriorPatchOp,
} from "@artiflow/domain/interior-edit";
import {
  interiorBorderChange,
  interiorBorderOf,
  interiorFillChange,
  interiorFillOf,
  interiorOpacityChange,
  interiorOpacityOf,
  interiorRadiusChange,
  interiorRadiusOf,
  interiorShadowChange,
  interiorShadowOf,
  interiorTextStyleChange,
  interiorTextStyleOf,
  type InteriorValueSource,
} from "@artiflow/domain/interior-values";

import { createSceneApp } from "../apps/api/src/routes/scene.ts";
import type { EditingOptions } from "../apps/api/src/routes/editing.ts";
import {
  applyOperations,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/application/documents/service.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { fetchArtboardPick } from "../apps/dashboard/src/canvas/artboard-source.ts";
import { interiorChannel, releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { htmlInspectorPatchesOf } from "../apps/dashboard/src/canvas/inspector/html-inspector-edits.ts";
import { getScene, saveScene } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { createSceneSaver } from "../apps/dashboard/src/canvas/scene-html-sync.ts";
import { memoryStore, type MemoryDriver } from "./helpers/storage-fakes.ts";

await import("./helpers/register-hook-runtime.ts");

type HookRuntime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  value: unknown;
};

const { canvasHookRuntime } = (await import(new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href)) as {
  canvasHookRuntime: HookRuntime;
};
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const { useInteriorWrites } = (await import(new URL("hooks/useInteriorWrites.ts", CANVAS).href)) as {
  useInteriorWrites: (props: unknown) => {
    readonly enqueue: (
      ops: readonly unknown[],
      fallback?: readonly unknown[] | null,
      frameId?: string,
      name?: string,
    ) => { readonly settled: Promise<boolean> };
  };
};
const { useSceneHistory } = (await import(new URL("hooks/useSceneHistory.ts", CANVAS).href)) as {
  useSceneHistory: (props: unknown) => unknown;
};
const { interiorEditHistoryStep } = (await import(new URL("interior-edit-history.ts", CANVAS).href)) as {
  interiorEditHistoryStep: (input: unknown) => unknown;
};

const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";
const DESIGN_ID = randomUUID();
const ORIGIN = "http://127.0.0.1:5173";

const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Text</p><button>Buy</button></main></body></html>';

const sceneOf = (html = HTML): SceneV2 => ({
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [{ id: "f1", name: "Home", x: 0, y: 0, w: 320, h: 200, html, mode: "fluid", page: "page-1" }],
});

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Query = Promise<unknown[]> & Record<string, unknown>;

const builder = (results: () => unknown[]) => {
  const chain = (): Query => {
    const query = Object.assign(Promise.resolve().then(results), {}) as Query;
    for (const name of [
      "select",
      "from",
      "leftJoin",
      "innerJoin",
      "where",
      "orderBy",
      "limit",
      "for",
      "set",
      "values",
      "returning",
      "insert",
      "update",
    ])
      query[name] = () => query;
    return query;
  };
  return { select: chain, insert: chain, update: chain };
};

type World = {
  artifact: {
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
  documents: DocumentStore;
  drafts: Map<string, DraftRecord>;
  operations: OperationRecord[];
  driver: MemoryDriver;
  store: ArtifactStore;
  database: () => Database;
  draftScene: () => SceneV2 | null;
  draftHtml: () => string | null;
};

function world(seed: { scene?: SceneV2; seq?: number } = {}): World {
  const scene = seed.scene ?? sceneOf();
  const bytes = new TextEncoder().encode(canonicalScene(scene));
  const { store, driver } = memoryStore();
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const sha256 = digestOf(bytes);
  const revisionId = randomUUID();
  const artifact = {
    id: DESIGN_ID,
    ownerId: OWNER_ID,
    kind: "canvas",
    title: "Home",
    revisionId,
    revisionNumber: 1,
    storageKey,
    sha256,
    publishedSeq: 0,
    access: "owner",
  };
  const revisions: (SnapshotRecord & { id: string; revision: number })[] = [
    {
      id: revisionId,
      revision: 1,
      artifactId: DESIGN_ID,
      formatVersion: 2,
      seqFrom: 0,
      seqTo: 0,
      sizeBytes: bytes.length,
      sha256,
      storageKey,
      blockIndex: null,
      createdAt: new Date(),
    },
  ];
  const drafts = new Map<string, DraftRecord>();
  drafts.set(DESIGN_ID, {
    artifactId: DESIGN_ID,
    seq: seed.seq ?? 0,
    formatVersion: 2,
    state: { formatVersion: 2, scene },
    updatedByUserId: null,
    updatedAt: new Date(),
  });
  const operations: (OperationRecord & { id: string })[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const documents: DocumentStore = {
    readArtifact: async (artifactId: string): Promise<ArtifactDocumentState | null> => {
      if (artifactId !== DESIGN_ID) return null;
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.revisionId,
        revisionCount: revisions.length,
        latestSnapshot: {
          storageKey: artifact.storageKey,
          sha256: artifact.sha256,
          formatVersion: 2,
          createdAt: new Date(),
        },
      };
    },
    readDraft: async (artifactId: string) => drafts.get(artifactId) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (artifactId: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null,
    readSnapshotAtOrBefore: async (_artifactId: string, seq: number) => {
      const row = revisions.filter((revision) => revision.seqTo <= seq).sort((a, b) => b.seqTo - a.seqTo)[0];
      return row ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: 2 } : null;
    },
    readAppliedOperations: async (artifactId: string, afterSeq: number, toSeq: number) =>
      operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((a, b) => a.seq - b.seq),
    commitOperation: (input) =>
      serial(async () => {
        if (operations.some((row) => row.idempotencyKey === input.operation.idempotencyKey))
          return { committed: false };
        if (
          input.draft &&
          operations.some(
            (row) =>
              row.artifactId === input.operation.artifactId &&
              row.result === "applied" &&
              row.seq === input.operation.seq,
          )
        )
          return { committed: false };
        operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true };
      }),
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const database = (): Database => {
    const db: Record<string, unknown> = builder(() => [artifact]);
    db.transaction = async (run: (tx: unknown) => Promise<unknown>) =>
      run(builder(() => [{ currentRevisionId: artifact.revisionId, deletedAt: null }]));
    return { db } as unknown as Database;
  };
  const draftScene = (): SceneV2 | null => {
    const record = drafts.get(DESIGN_ID);
    return record ? ((record.state as { scene: SceneV2 }).scene ?? null) : null;
  };
  return {
    artifact,
    documents,
    drafts,
    operations,
    driver,
    store,
    database,
    draftScene,
    draftHtml: () => {
      const current = draftScene();
      const frame = current?.frames.find((entry) => entry.id === "f1") as { html?: string } | undefined;
      return frame?.html ?? null;
    },
  };
}

const appOf = (target: World) =>
  createSceneApp({
    database: target.database(),
    auth: { api: { getSession: async () => ({ user: { id: OWNER_ID } }) } } as unknown as EditingOptions["auth"],
    store: target.store,
    publicOrigin: ORIGIN,
    documentStore: target.documents,
  });

const headers = { origin: ORIGIN, "content-type": "application/json" };
const htmlPath = (frameId = "f1") => `/api/artifacts/${DESIGN_ID}/frames/${frameId}/html`;

const read = (target: World, frameId = "f1", opId?: string) =>
  appOf(target).request(opId === undefined ? htmlPath(frameId) : `${htmlPath(frameId)}?opId=${opId}`, {
    method: "GET",
    headers: { origin: ORIGIN },
  });

const write = (target: World, body: unknown, frameId = "f1") =>
  appOf(target).request(htmlPath(frameId), { method: "PUT", headers, body: JSON.stringify(body) });

const json = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

const base = (target: World) => sceneArtboardDigest(target.draftHtml() ?? HTML);

const PARAGRAPH = "0/1/0/0";

test("the read reports the draft sequence and the digest of the stored artboard", async () => {
  const target = world();
  const response = await read(target);
  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), {
    artifactId: DESIGN_ID,
    frameId: "f1",
    seq: 0,
    htmlDigest: sceneArtboardDigest(HTML),
    opId: null,
    opApplied: null,
    opSeq: null,
    opHtmlDigest: null,
    publishedSeq: 0,
    publish: "published",
  });
  assert.equal(target.operations.length, 0, "a read appends no operation");
});

test("the read refuses a frame that holds no artboard", async () => {
  const target = world();
  const response = await read(target, "missing");
  assert.equal(response.status, 409);
  assert.deepEqual(await json(response), { error: "not_an_artboard" });
});

test("a typed patch writes the artboard, advances the sequence and answers the new digest", async () => {
  const target = world();
  const response = await write(target, {
    ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.seq, 1);
  assert.equal(body.applied, 1);
  assert.equal(typeof body.publishedSeq, "number", "the write reports the published sequence");
  assert.ok(["published", "pending", "failed"].includes(String(body.publish)), "the write reports the publish state");
  assert.match(String(target.draftHtml()), /<p class="lead" style="color: #ff0000">Text<\/p>/);
  assert.equal(body.htmlDigest, sceneArtboardDigest(String(target.draftHtml())));
  assert.equal(target.operations.length, 1);
  const reread = await json(await read(target));
  assert.deepEqual([reread.seq, reread.htmlDigest], [1, body.htmlDigest], "the read reconciles with the write");
  const receipt = await json(await read(target, "f1", String(body.opId)));
  assert.deepEqual(
    [receipt.opApplied, receipt.htmlDigest, receipt.opSeq, receipt.opHtmlDigest],
    [true, body.htmlDigest, body.seq, body.htmlDigest],
    "the receipt names the batch the client sent",
  );
});

test("a receipt and replay report the operation's own digest and sequence after a later change", async () => {
  const target = world();
  const firstRequest = {
    ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] }],
    htmlDigest: base(target),
    expectedSeq: 0,
    opId: "op-own-0001",
  };
  const applied = await json(await write(target, firstRequest));
  assert.equal(applied.seq, 1);
  const ownDigest = String(applied.htmlDigest);
  const later = await json(
    await write(target, {
      ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#0000ff" }] }],
      htmlDigest: ownDigest,
      expectedSeq: 1,
      opId: "op-later-0002",
    }),
  );
  assert.equal(later.seq, 2);
  const laterDigest = String(later.htmlDigest);
  const laterHtml = String(target.draftHtml());
  const receipt = await json(await read(target, "f1", "op-own-0001"));
  assert.deepEqual(
    [receipt.seq, receipt.htmlDigest, receipt.opApplied, receipt.opSeq, receipt.opHtmlDigest],
    [2, laterDigest, true, 1, ownDigest],
    "the current head and the operation's own result are separate",
  );
  const replayResponse = await write(target, firstRequest);
  assert.equal(replayResponse.status, 200);
  const replay = await json(replayResponse);
  assert.deepEqual(
    [replay.seq, replay.headSeq, replay.htmlDigest, replay.applied, replay.opId],
    [1, 2, ownDigest, 0, "op-own-0001"],
    "the replay reports the recorded sequence and digest with the current head beside them",
  );
  assert.equal(target.draftHtml(), laterHtml, "the replay never rewrites the later change");
});

test("an opId recorded for another frame does not carry its digest into this frame's receipt or replay", async () => {
  const scene = sceneOf();
  scene.frames.push({
    id: "f2",
    name: "Other",
    x: 400,
    y: 0,
    w: 320,
    h: 200,
    html: HTML.replace("Text", "Other"),
    mode: "fluid",
    page: "page-1",
  });
  const target = world({ scene });
  const otherFrameBase = sceneArtboardDigest(HTML.replace("Text", "Other"));
  const otherRequest = {
    ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#00ff00" }] }],
    htmlDigest: otherFrameBase,
    expectedSeq: 0,
    opId: "op-other-frame-0001",
  };
  const applied = await json(await write(target, otherRequest, "f2"));
  assert.equal(applied.seq, 1);
  const ownDigest = String(applied.htmlDigest);
  const receipt = await json(await read(target, "f1", "op-other-frame-0001"));
  assert.deepEqual(
    [receipt.seq, receipt.htmlDigest, receipt.opApplied, receipt.opSeq, receipt.opHtmlDigest],
    [1, sceneArtboardDigest(HTML), true, null, null],
    "another frame's applied operation is not this frame's result",
  );
  const ownReceipt = await json(await read(target, "f2", "op-other-frame-0001"));
  assert.deepEqual(
    [ownReceipt.opApplied, ownReceipt.opSeq, ownReceipt.opHtmlDigest],
    [true, 1, ownDigest],
    "its own frame still receives the operation's result",
  );
  const before = target.draftHtml();
  const replayResponse = await write(
    target,
    {
      ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] }],
      htmlDigest: sceneArtboardDigest(HTML),
      expectedSeq: 1,
      opId: "op-other-frame-0001",
    },
    "f1",
  );
  assert.equal(replayResponse.status, 409);
  const refusal = await json(replayResponse);
  assert.deepEqual([refusal.error, refusal.reason], ["edit_rejected", "request_payload_mismatch"]);
  assert.equal(target.draftHtml(), before, "the other frame's identity never applies to this frame");
});

test("a typed patch saves legacy incomplete artboard html without demanding new completeness", async () => {
  for (const [html, nodeId, expected] of [
    [
      "<!doctype html><html><head><title>x</title></head><body><div><h1>Hola</h1>",
      "0/1/0/0",
      "<!doctype html><html><head><title>x</title></head><body><div><h1>Chau</h1>",
    ],
    ["<!doctype html><html><body><h1>Hola</h1>", "0/0/0", "<!doctype html><html><body><h1>Chau</h1>"],
  ] as const) {
    const target = world({ scene: sceneOf(html) });
    const response = await write(target, {
      ops: [{ kind: "patch", nodeId, ops: [{ kind: "text", value: "Chau" }] }],
      htmlDigest: base(target),
      expectedSeq: 0,
    });
    assert.equal(response.status, 200, `${html}: ${await response.clone().text()}`);
    const body = await json(response);
    assert.equal(body.seq, 1);
    assert.equal(body.applied, 1);
    assert.equal(target.draftHtml(), expected);
    assert.equal(body.htmlDigest, sceneArtboardDigest(expected));
    const reread = await json(await read(target));
    assert.deepEqual([reread.seq, reread.htmlDigest], [1, body.htmlDigest]);
    assert.equal(target.operations.length, 1);
  }
});

test("a typed patch on a complete artboard still refuses a truncated result without mutating", async () => {
  const target = world();
  const before = target.draftHtml();
  const response = await write(target, {
    ops: [{ kind: "content", nodeId: PARAGRAPH, html: "<div>truncado" }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(response.status, 409);
  assert.equal((await json(response)).error, "edit_rejected");
  assert.equal(target.draftHtml(), before);
  assert.equal(target.operations.length, 0);
  const refused = await applyOperations({
    store: target.documents,
    artifactStore: target.store,
    artifactId: DESIGN_ID,
    authorKind: "person",
    authorId: OWNER_ID,
    baseSeq: 0,
    idempotencyKey: "update-truncated-complete-frame",
    ops: [{ op: "update_frame", id: "f1", props: { html: "<div>truncado" } }],
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.reason, "invalid_artboard_html");
  assert.equal(target.draftHtml(), before);
  assert.equal(target.operations.filter((operation) => operation.result === "applied").length, 0);
});

test("a stale digest is refused without writing anything", async () => {
  const target = world();
  const before = target.draftHtml();
  const response = await write(target, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: "0".repeat(64),
    expectedSeq: 0,
  });
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.equal(body.error, "stale_artboard");
  assert.equal(body.currentHtmlDigest, base(target));
  assert.equal(target.draftHtml(), before, "the stored artboard is untouched");
  assert.equal(target.operations.length, 0);
});

test("the same request identity replayed answers unchanged and never applies twice", async () => {
  const target = world();
  const request = {
    ops: [{ kind: "duplicate", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
    opId: "op-replay-0001",
  };
  const first = await write(target, request);
  assert.equal(first.status, 200);
  const applied = await json(first);
  assert.equal(applied.applied, 1);
  assert.equal(applied.opId, "op-replay-0001");
  const replay = await write(target, request);
  assert.equal(replay.status, 200, "a resend with the same identity is not a second write");
  const replayed = await json(replay);
  assert.deepEqual([replayed.applied, replayed.htmlDigest], [0, applied.htmlDigest]);
  assert.equal(String(target.draftHtml()).match(/<p class="lead">Text<\/p>/g)?.length, 2, "applied exactly once");
  assert.equal(target.operations.length, 1);
});

test("a request identity that is not a token is refused before the draft is opened", async () => {
  const target = world();
  const response = await write(target, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
    opId: "not a token",
  });
  assert.equal(response.status, 400);
  assert.equal((await json(response)).error, "op_id_invalid");
  assert.equal(target.operations.length, 0);
});

test("a stale sequence names the sequence and the digest the client must reconcile with", async () => {
  const target = world();
  const response = await write(target, {
    ops: [{ kind: "duplicate", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 7,
  });
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.deepEqual(
    [body.error, body.currentSeq, body.currentHtmlDigest],
    ["concurrent_edit", 0, base(target)],
    "the conflict carries both values the client needs",
  );
});

test("a stale sequence is refused without writing anything", async () => {
  const target = world();
  const before = target.draftHtml();
  const response = await write(target, {
    ops: [{ kind: "duplicate", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 7,
  });
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.deepEqual([body.error, body.currentSeq], ["concurrent_edit", 0]);
  assert.equal(target.draftHtml(), before);
  assert.equal(target.operations.length, 0);
});

test("the same operation replayed with the old digest is refused, so a duplicate never applies twice", async () => {
  const target = world();
  const request = {
    ops: [{ kind: "duplicate", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
  };
  const first = await write(target, request);
  assert.equal(first.status, 200);
  const replay = await write(target, request);
  assert.equal(replay.status, 409);
  assert.equal((await json(replay)).error, "concurrent_edit", "the sequence already moved");
  const replayAfterSeq = await write(target, { ...request, expectedSeq: 1 });
  assert.equal(replayAfterSeq.status, 409);
  assert.equal(
    (await json(replayAfterSeq)).error,
    "stale_artboard",
    "the digest already moved: it is not applied twice",
  );
  assert.equal(String(target.draftHtml()).match(/<p class="lead">Text<\/p>/g)?.length, 2, "applied once");
});

test("an operation the text surface cannot produce is refused with its reason", async () => {
  const target = world();
  const before = target.draftHtml();
  const response = await write(target, {
    ops: [{ kind: "content", nodeId: PARAGRAPH, html: "<script>alert(1)</script>" }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.deepEqual([body.error, body.reason], ["edit_rejected", "forbidden-markup"]);
  assert.equal(target.draftHtml(), before);
  assert.equal(target.operations.length, 0);
});

test("a malformed request is refused before the draft is opened", async () => {
  const target = world();
  const invalid = [
    [{ htmlDigest: base(target), expectedSeq: 0 }, "ops_required"],
    [{ ops: [], htmlDigest: base(target), expectedSeq: 0 }, "edit_invalid"],
    [{ ops: [{ kind: "remove", nodeId: PARAGRAPH }], htmlDigest: "abc", expectedSeq: 0 }, "html_digest_invalid"],
    [{ ops: [{ kind: "remove", nodeId: PARAGRAPH }], htmlDigest: base(target) }, "expected_seq_invalid"],
  ] as const;
  for (const [body, error] of invalid) {
    const response = await write(target, body);
    assert.equal(response.status, 400, error);
    assert.equal((await json(response)).error, error);
  }
  assert.equal(target.operations.length, 0);
});

test("a write to a frame that holds no artboard is refused", async () => {
  const target = world();
  const response = await write(
    target,
    { ops: [{ kind: "remove", nodeId: PARAGRAPH }], htmlDigest: base(target), expectedSeq: 0 },
    "missing",
  );
  assert.equal(response.status, 409);
  assert.equal((await json(response)).error, "not_an_artboard");
});

test("the editor route and the scene operation store the same bytes for the same element batch", async () => {
  const target = world();
  const batch = [
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#0000ff" }] },
  ];
  const response = await write(target, { ops: batch, htmlDigest: base(target), expectedSeq: 0 });
  assert.equal(response.status, 200);
  const viaScene = applySceneOperations(sceneOf(), [
    {
      op: "edit_artboard",
      frameId: "f1",
      htmlDigest: sceneArtboardDigest(HTML),
      ops: batch as never,
    },
  ]);
  assert.equal(viaScene.ok, true);
  if (!viaScene.ok) throw new Error("unreachable");
  const frame = (viaScene.value.scene as SceneV2).frames.find((entry) => entry.id === "f1");
  assert.equal(target.draftHtml(), (frame as { html: string }).html, "one implementation, one result");
  assert.equal(target.operations.length, 1);
});

test("a locked artboard refuses the interior edit and writes nothing", async () => {
  const locked = sceneOf();
  (locked.frames[0] as Record<string, unknown>).locked = true;
  const target = world({ scene: locked });
  const response = await write(target, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.deepEqual([body.error, body.reason], ["edit_rejected", "frame_locked"]);
  assert.equal(target.draftHtml(), HTML, "the locked artboard keeps its bytes");
  assert.equal(target.drafts.get(DESIGN_ID)?.seq, 0, "a refused batch never advances the sequence");
  assert.deepEqual(
    target.operations.map((operation) => operation.result),
    ["rejected"],
    "the refusal is recorded as a rejection, never as an applied write",
  );
});

test("a locked artboard refuses html text and style patches and writes nothing", async () => {
  const locked = sceneOf();
  (locked.frames[0] as Record<string, unknown>).locked = true;
  for (const op of [
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "text", value: "Approved" }] },
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] },
    { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "font-size", value: "32px" }] },
  ]) {
    const target = world({ scene: locked });
    const response = await write(target, { ops: [op], htmlDigest: base(target), expectedSeq: 0 });
    assert.equal(response.status, 409);
    const body = await json(response);
    assert.deepEqual([body.error, body.reason], ["edit_rejected", "frame_locked"]);
    assert.equal(target.draftHtml(), HTML, "the locked artboard keeps its bytes");
    assert.deepEqual(
      target.operations.map((operation) => operation.result),
      ["rejected"],
      "the refusal is recorded as a rejection",
    );
  }
});

test("a single remove answers with the removed source and restore puts it back byte-identically", async () => {
  const target = world();
  const remove = await write(target, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
    opId: "remove-source-1",
  });
  assert.equal(remove.status, 200);
  const removed = await json(remove);
  assert.deepEqual(removed.removed, {
    parentId: "0/1/0",
    index: 0,
    offset: 0,
    html: '<p class="lead">Text</p>',
  });
  const afterRemove = target.draftHtml();
  assert.equal(afterRemove, HTML.replace('<p class="lead">Text</p>', ""));
  const restore = await write(target, {
    ops: [{ kind: "restore", ...(removed.removed as Record<string, unknown>) }],
    htmlDigest: String(removed.htmlDigest),
    expectedSeq: 1,
  });
  assert.equal(restore.status, 200);
  const restored = await json(restore);
  assert.equal(target.draftHtml(), HTML, "the artboard is byte-identical to before the removal");
  assert.equal(restored.htmlDigest, sceneArtboardDigest(HTML));
  assert.equal("removed" in restored, false, "restore answers no removed location");

  const replayTarget = world();
  const first = await write(replayTarget, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(replayTarget),
    expectedSeq: 0,
    opId: "remove-replay-1",
  });
  assert.equal(first.status, 200);
  assert.ok("removed" in (await json(first)));
  const replay = await write(replayTarget, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(replayTarget),
    expectedSeq: 1,
    opId: "remove-replay-1",
  });
  assert.equal(replay.status, 200);
  const replayed = await json(replay);
  assert.equal(replayed.applied, 0);
  assert.equal("removed" in replayed, false, "a replayed operation has no removed");
});

test("restore goes through the editor, current-version, sequence and digest checks", async () => {
  const restoreOp = { kind: "restore", parentId: "0/1/0", index: 0, offset: 0, html: '<p class="lead">Text</p>' };
  for (const access of ["reader", "commenter"]) {
    const target = world();
    const removed = await write(target, {
      ops: [{ kind: "remove", nodeId: PARAGRAPH }],
      htmlDigest: base(target),
      expectedSeq: 0,
    });
    assert.equal(removed.status, 200);
    const afterRemove = target.draftHtml();
    target.artifact.access = access;
    const refused = await write(target, {
      ops: [restoreOp],
      htmlDigest: String((await json(removed)).htmlDigest),
      expectedSeq: 1,
    });
    assert.equal(refused.status, 403, access);
    assert.deepEqual(await json(refused), { error: "forbidden" });
    assert.equal(target.draftHtml(), afterRemove, `${access} writes nothing`);
    assert.equal(target.drafts.get(DESIGN_ID)?.seq, 1);
  }

  const target = world();
  const remove = await write(target, {
    ops: [{ kind: "remove", nodeId: PARAGRAPH }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(remove.status, 200);
  const removed = await json(remove);
  const afterRemove = target.draftHtml();
  const staleDigest = await write(target, {
    ops: [restoreOp],
    htmlDigest: "0".repeat(64),
    expectedSeq: 1,
  });
  assert.equal(staleDigest.status, 409);
  assert.equal((await json(staleDigest)).error, "stale_artboard");
  const staleSequence = await write(target, {
    ops: [restoreOp],
    htmlDigest: String(removed.htmlDigest),
    expectedSeq: 0,
  });
  assert.equal(staleSequence.status, 409);
  assert.equal((await json(staleSequence)).error, "concurrent_edit");
  assert.equal(target.draftHtml(), afterRemove);
  assert.equal(target.operations.filter((entry) => entry.result === "applied").length, 1);
});

const EDIT_OPS = [
  { kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#101010" }] },
];

const editInput = (target: World, overrides: Record<string, unknown> = {}) => ({
  store: target.documents,
  artifactStore: target.store,
  artifactId: DESIGN_ID,
  authorKind: "person" as const,
  authorId: OWNER_ID,
  baseSeq: 0,
  idempotencyKey: "edit-batch-0001",
  ops: [{ op: "edit_artboard", frameId: "f1", htmlDigest: sceneArtboardDigest(HTML), ops: EDIT_OPS }] as never,
  ...overrides,
});

test("an element batch replayed by identity and payload never applies twice", async () => {
  const target = world();
  const first = await applyOperations(editInput(target));
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error("unreachable");
  assert.equal(first.value.applied, 1);
  const replay = await applyOperations(editInput(target, { baseSeq: first.value.seq }));
  assert.equal(replay.ok, true);
  if (!replay.ok) throw new Error("unreachable");
  assert.deepEqual([replay.value.replayed, replay.value.applied], [true, first.value.applied]);
  assert.equal(target.operations.length, 1, "the batch is stored once");
  const mismatch = await applyOperations(
    editInput(target, {
      ops: [
        {
          op: "edit_artboard",
          frameId: "f1",
          htmlDigest: sceneArtboardDigest(HTML),
          ops: [{ kind: "tag", nodeId: PARAGRAPH, tag: "h2" }],
        },
      ] as never,
    }),
  );
  assert.equal(mismatch.ok, false);
  if (mismatch.ok) throw new Error("unreachable");
  assert.deepEqual([mismatch.kind, mismatch.reason], ["operation_rejected", "request_payload_mismatch"]);
});

const sourceOfHtml = (html: string, nodeId = PARAGRAPH): InteriorValueSource => {
  const document = parseArtboardDocument(html);
  const element = document.byPath.get(nodeId) ?? null;
  const inline = element === null ? "" : (artboardAttributeOf(element, "style")?.value ?? "");
  const styles: Record<string, string> = {};
  for (const part of interiorStyleDeclarationsOf(inline)) {
    const separator = part.indexOf(":");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).trim();
    if (name !== "" && value !== "") styles[name] = value;
  }
  return { styles, inline };
};

const saveOps = async (target: World, ops: readonly InteriorPatchOp[]): Promise<string> => {
  assert.equal(
    interiorPatchFailureOf({ nodeId: PARAGRAPH, digest: "0123456789abcdef", ops }),
    null,
    "the change passes the patch validator",
  );
  const response = await write(target, {
    ops: [{ kind: "patch", nodeId: PARAGRAPH, ops }],
    htmlDigest: base(target),
    expectedSeq: 0,
  });
  assert.equal(response.status, 200, JSON.stringify(await json(response)));
  return target.draftHtml() ?? "";
};

test("every inspector change saves to the artboard and reads back to the same value", async () => {
  const empty: InteriorValueSource = { styles: {}, inline: "" };
  const cases: {
    readonly name: string;
    readonly ops: readonly InteriorPatchOp[];
    readonly verify: (source: InteriorValueSource) => void;
  }[] = [
    {
      name: "fill",
      ops: interiorFillChange({ hex: "#ff0000", alpha: 100 }),
      verify: (source) =>
        assert.deepEqual(interiorFillOf(source), {
          state: "value",
          value: { hex: "#ff0000", alpha: 100 },
          origin: "override",
        }),
    },
    {
      name: "opacity",
      ops: interiorOpacityChange(50),
      verify: (source) =>
        assert.deepEqual(interiorOpacityOf(source), { state: "value", value: 50, origin: "override" }),
    },
    {
      name: "radius",
      ops: interiorRadiusChange(empty, { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 }),
      verify: (source) =>
        assert.deepEqual(interiorRadiusOf(source), {
          state: "value",
          value: { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
          origin: "override",
        }),
    },
    {
      name: "corners",
      ops: interiorRadiusChange(empty, { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 }),
      verify: (source) =>
        assert.deepEqual(interiorRadiusOf(source), {
          state: "value",
          value: { topLeft: 4, topRight: 8, bottomRight: 12, bottomLeft: 16 },
          origin: "override",
        }),
    },
    {
      name: "border",
      ops: interiorBorderChange(empty, {
        width: 2,
        style: "solid",
        color: { hex: "#112233", alpha: 100 },
        sides: ["top", "right", "bottom", "left"],
      }),
      verify: (source) =>
        assert.deepEqual(interiorBorderOf(source), {
          state: "value",
          value: {
            width: 2,
            style: "solid",
            color: { hex: "#112233", alpha: 100 },
            sides: ["top", "right", "bottom", "left"],
          },
          origin: "override",
        }),
    },
    {
      name: "border on two sides",
      ops: interiorBorderChange(empty, {
        width: 2,
        style: "solid",
        color: { hex: "#ff0000", alpha: 100 },
        sides: ["top", "bottom"],
      }),
      verify: (source) =>
        assert.deepEqual(interiorBorderOf(source), {
          state: "value",
          value: {
            width: 2,
            style: "solid",
            color: { hex: "#ff0000", alpha: 100 },
            sides: ["top", "bottom"],
          },
          origin: "override",
        }),
    },
    {
      name: "shadow",
      ops: interiorShadowChange({ color: { hex: "#000000", alpha: 100 }, x: 0, y: 4, blur: 12 }),
      verify: (source) =>
        assert.deepEqual(interiorShadowOf(source), {
          state: "value",
          value: { color: { hex: "#000000", alpha: 100 }, x: 0, y: 4, blur: 12 },
          origin: "override",
        }),
    },
    {
      name: "text size",
      ops: interiorTextStyleChange("size", 20),
      verify: (source) =>
        assert.deepEqual(interiorTextStyleOf(source).size, {
          state: "value",
          value: 20,
          origin: "override",
        }),
    },
    {
      name: "text weight",
      ops: interiorTextStyleChange("weight", "700"),
      verify: (source) =>
        assert.deepEqual(interiorTextStyleOf(source).weight, {
          state: "value",
          value: "700",
          origin: "override",
        }),
    },
    {
      name: "text color",
      ops: interiorTextStyleChange("color", { hex: "#112233", alpha: 100 }),
      verify: (source) =>
        assert.deepEqual(interiorTextStyleOf(source).color, {
          state: "value",
          value: { hex: "#112233", alpha: 100 },
          origin: "override",
        }),
    },
    {
      name: "text align",
      ops: interiorTextStyleChange("align", "center"),
      verify: (source) =>
        assert.deepEqual(interiorTextStyleOf(source).align, {
          state: "value",
          value: "center",
          origin: "override",
        }),
    },
  ];
  for (const entry of cases) {
    const target = world();
    const html = await saveOps(target, entry.ops);
    entry.verify(sourceOfHtml(html));
  }
});

const STYLED_INLINE =
  "width: 100px; height: 40px; flex-direction: row; gap: 8px; align-items: flex-start; justify-content: flex-start; padding-top: 4px; padding-right: 4px; padding-bottom: 4px; padding-left: 2px; font-size: 16px; font-weight: 400; color: #000000; text-align: left; background-color: #ffffff; border-width: 1px; border-style: solid; border-color: #000000; border-radius: 4px; opacity: 1; box-shadow: 0px 1px 2px #000000";
const STYLED_HTML = `<!doctype html><html><head><title>Home</title></head><body><main><p class="lead" style="${STYLED_INLINE}">Text</p><button>Buy</button></main></body></html>`;

test("every panel patch passes the real validator and saves through the real server path", async () => {
  const node = {
    id: PARAGRAPH,
    tag: "p",
    role: "column",
    box: { x: 0, y: 0, width: 100, height: 40 },
    text: "Text",
    styles: {
      width: "100px",
      height: "40px",
      "flex-direction": "row",
      gap: "8px",
      "align-items": "flex-start",
      "justify-content": "flex-start",
      "padding-top": "4px",
      "padding-right": "4px",
      "padding-bottom": "4px",
      "padding-left": "2px",
      "font-size": "16px",
      "font-weight": "400",
      color: "#000000",
      "text-align": "left",
      "background-color": "#ffffff",
      "border-width": "1px",
      "border-style": "solid",
      "border-color": "#000000",
      "border-radius": "4px",
      opacity: "1",
      "box-shadow": "0px 1px 2px #000000",
    },
    inline: STYLED_INLINE,
    children: [],
  };
  const cases = htmlInspectorPatchesOf(node as never);
  const names = new Set(cases.map((entry) => entry.name));
  for (const required of [
    "width",
    "height",
    "direction",
    "gap",
    "align",
    "justify",
    "padding top",
    "padding right",
    "padding bottom",
    "padding left",
    "font size",
    "font weight",
    "text color",
    "text align",
    "fill",
    "border",
    "radius",
    "radius corners",
    "opacity",
    "shadow",
    "content",
    "reset fill",
    "reset border",
    "reset shadow",
  ]) {
    assert.equal(names.has(required), true, `the panel builds ${required}`);
  }
  for (const entry of cases) {
    assert.equal(
      interiorPatchFailureOf({ nodeId: PARAGRAPH, digest: "0123456789abcdef", ops: entry.ops }),
      null,
      `${entry.name} passes the real patch validator`,
    );
    const target = world({ scene: sceneOf(STYLED_HTML) });
    const response = await write(target, {
      ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: entry.ops }],
      htmlDigest: base(target),
      expectedSeq: 0,
    });
    assert.equal(response.status, 200, `${entry.name}: ${JSON.stringify(await response.clone().json())}`);
    const body = await json(response);
    assert.equal(body.applied, 1, `${entry.name} applied`);
    assert.equal(body.htmlDigest, sceneArtboardDigest(String(target.draftHtml())));
    const saved = String(target.draftHtml());
    if (entry.name === "content") assert.match(saved, />Edited text</);
    if (entry.name === "fill") assert.match(saved, /background-color: #ff0000/);
    if (entry.name === "width") assert.match(saved, /width: 320px/);
    if (entry.name === "gap") assert.match(saved, /gap: 12px/);
    if (entry.name === "reset fill") assert.doesNotMatch(saved, /background-color/);
    if (entry.name === "reset shadow") assert.doesNotMatch(saved, /box-shadow/);
    if (entry.name === "reset border") assert.equal(/border(?:-width|-style|-color)?:/.test(saved), false);
  }
});

test("an edit made before the first artboard read lands on the server and the artboard reads back with it", async () => {
  const target = world();
  const app = appOf(target);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    app.request(String(input), {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), origin: ORIGIN },
    });
  const frame = {
    id: "f1",
    name: "Home",
    x: 0,
    y: 0,
    w: 320,
    h: 200,
    html: HTML,
    mode: "fluid",
    page: "page-1",
  } as unknown as SceneFrame;
  const scene = sceneOf();
  const state = {
    scene,
    seq: 0,
    status: "saved",
    dirty: false,
    publish: "published",
    publishFailure: null,
    revisionId: "r1",
    headSeq: 0,
    publishedSeq: 0,
  };
  const session = {
    current: {
      state,
      savedBase: scene,
      hold: () => {},
      release: () => {},
      flush: async () => {},
      retryNow: async () => {},
      adoptSeq: (seq: number) => {
        state.seq = Math.max(state.seq, seq);
      },
    },
  };
  const props = {
    artifactId: DESIGN_ID,
    frame,
    session,
    frameOf: (id: string) => (id === frame.id ? frame : null),
  };
  canvasHookRuntime.mount(((given: unknown) => useInteriorWrites(given)) as never, props);
  try {
    const writes = canvasHookRuntime.value as {
      readonly enqueue: (
        ops: readonly unknown[],
        fallback?: readonly unknown[] | null,
        frameId?: string,
        name?: string,
      ) => { readonly settled: Promise<boolean> };
    };
    const result = writes.enqueue(
      [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#ff0000" }] }],
      null,
      "f1",
      "Home",
    );
    assert.equal(await result.settled, true, "the edit settles after the first read and write");
    assert.equal(target.draftHtml(), HTML.replace('<p class="lead">', '<p class="lead" style="color: #ff0000">'));
    const reread = await app.request(`/api/artifacts/${DESIGN_ID}/frames/f1/pick`, {
      method: "GET",
      headers: { origin: ORIGIN },
    });
    assert.equal(reread.status, 200);
    const payload = await json(reread);
    assert.match(String(payload.html), /<p class="lead" style="color: #ff0000">Text<\/p>/);
    assert.equal(payload.htmlSha256, sceneArtboardDigest(String(target.draftHtml())));
  } finally {
    globalThis.fetch = realFetch;
    canvasHookRuntime.unmount();
    releaseInteriorChannel(DESIGN_ID);
  }
});

type RealStep = {
  readonly frameId: string;
  readonly undo: () => Promise<boolean | "conflict">;
  readonly redo: () => Promise<boolean | "conflict">;
  readonly settled?: Promise<boolean>;
  readonly forget?: () => void;
};

type RealHistory = {
  readonly editScene: (next: Scene) => void;
  readonly commitEdit: (before: Scene) => void;
  readonly recordInteriorStep: (step: RealStep) => void;
  readonly undo: () => Promise<boolean | "conflict">;
  readonly redo: () => Promise<boolean | "conflict">;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyNotice: { readonly message: string; readonly discard: boolean } | null;
  readonly discardHistoryStep: () => void;
};

type RealWrites = {
  readonly enqueue: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: {
      readonly recorded?: boolean;
      readonly retain?: boolean;
      readonly baseDigest?: string;
      readonly restores?: string;
    },
  ) => {
    readonly settled: Promise<boolean>;
    readonly outcome?: Promise<"saved" | "conflict" | "dropped">;
    readonly digest?: Promise<string | null>;
    readonly baseDigest?: Promise<string | null>;
  };
  readonly bindPick: (frameId: string, htmlSha256: string | null, html: string | null) => void;
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly forgetLineage?: (frameId: string) => void;
};

type RealEvent = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
  readonly result: "saved" | "dropped";
  readonly reason?: string;
  readonly htmlDigest?: string;
};

const mountRealCanvas = (target: World) => {
  const app = appOf(target);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    app.request(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), origin: ORIGIN },
    });
  const scene = target.draftScene() as unknown as Scene;
  const seq = target.drafts.get(DESIGN_ID)?.seq ?? 0;
  const events: RealEvent[] = [];
  let session: SceneAutosave;
  const saver = createSceneSaver({
    htmlBehind: () => interiorChannel(DESIGN_ID).written.size > 0,
    savedBase: () => session.savedBase,
    read: () => getScene(DESIGN_ID),
    save: (next, expectedSeq, requestId) => saveScene(DESIGN_ID, next, expectedSeq, requestId),
  });
  session = new SceneAutosave(
    { revisionId: target.artifact.revisionId, seq, publishedSeq: 0, scene },
    saver,
    () => {},
    () => {},
  );
  const sessionRef = { current: session };
  const props = {
    artifactId: DESIGN_ID,
    sessionRef,
    onBatchSettled: (event: RealEvent) => events.push(event),
  };
  const render = () => canvasHookRuntime.render();
  const Harness = (given: typeof props) => {
    const current = given.sessionRef.current;
    const frame = current.state.scene.frames.find((entry) => entry.id === "f1") ?? null;
    const writes = useInteriorWrites({
      artifactId: given.artifactId,
      frame,
      session: given.sessionRef,
      frameOf: (id: string) => current.state.scene.frames.find((entry) => entry.id === id) ?? null,
      canEdit: () => true,
      onBatchSettled: given.onBatchSettled,
    }) as RealWrites;
    const history = useSceneHistory({
      session: given.sessionRef,
      scene: current.state.scene,
      sceneWrites: true,
      selectedNode: null,
      update: (next: Scene) => {
        current.change(next);
        render();
      },
    }) as RealHistory;
    return { writes, history };
  };
  canvasHookRuntime.mount(Harness as never, props);
  const view = () => canvasHookRuntime.value as { readonly writes: RealWrites; readonly history: RealHistory };
  const bind = async () => {
    const pick = await fetchArtboardPick(DESIGN_ID, "f1");
    assert.ok(pick !== null, "the real pick route answered");
    view().writes.bindPick(pick.frameId, pick.htmlSha256, pick.html);
    return pick;
  };
  const edit = async (
    ops: readonly ArtboardOp[],
    before: Readonly<Record<string, string | null>>,
    after: Readonly<Record<string, string | null>>,
  ) => {
    const writes = view().writes;
    const result = writes.enqueue(ops, null, "f1", "<p> in Home", { recorded: true });
    const step = interiorEditHistoryStep({
      frameId: "f1",
      nodeId: PARAGRAPH,
      queue: writes,
      name: "<p> in Home",
      settled: result.settled,
      digest: result.digest ?? null,
      beforeDigest: result.baseDigest ?? null,
      kind: "property",
      before,
      after,
    }) as RealStep;
    view().history.recordInteriorStep(step);
    assert.equal(await result.settled, true, "the property edit saved");
    return result;
  };
  const cleanup = () => {
    session.dispose();
    canvasHookRuntime.unmount();
    globalThis.fetch = realFetch;
    releaseInteriorChannel(DESIGN_ID);
  };
  return { view, session: () => session, events, bind, edit, render, cleanup };
};

const opacityOps = (percent: number): readonly ArtboardOp[] => [
  { kind: "patch", nodeId: PARAGRAPH, ops: interiorOpacityChange(percent) as never },
];

const radiusOps = (): readonly ArtboardOp[] => [
  {
    kind: "patch",
    nodeId: PARAGRAPH,
    ops: interiorRadiusChange(
      { styles: {}, inline: "" },
      { topLeft: 8, topRight: 8, bottomRight: 8, bottomLeft: 8 },
    ) as never,
  },
];

const assertSavedSources = (events: readonly RealEvent[], count: number): void => {
  const saved = events.filter((event) => event.result === "saved");
  assert.equal(saved.length, count);
  for (const event of saved) {
    assert.notEqual(event.source, null, "the saved write reports its exact source");
    assert.equal(sceneArtboardDigest(event.source ?? ""), event.baseDigest, "the source has the base digest");
  }
};

test("three inspector edits undo to the original bytes and redo to the last bytes through the real pick route", async () => {
  const target = world();
  const mounted = mountRealCanvas(target);
  try {
    const original = String(target.draftHtml());
    const pick = await mounted.bind();
    assert.notEqual(pick.html, original, "the pick page is composed");
    assert.equal(pick.htmlSha256, sceneArtboardDigest(original));
    await mounted.edit(opacityOps(70), { opacity: null }, { opacity: "0.7" });
    await mounted.edit(opacityOps(60), { opacity: "0.7" }, { opacity: "0.6" });
    await mounted.edit(radiusOps(), { "border-radius": null }, { "border-radius": "8px" });
    const last = String(target.draftHtml());
    assert.notEqual(last, original);
    assertSavedSources(mounted.events, 3);
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.undo(), true, `undo ${index + 1}`);
    assert.equal(target.draftHtml(), original, "undo restores the original bytes");
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.redo(), true, `redo ${index + 1}`);
    assert.equal(target.draftHtml(), last, "redo restores the last bytes");
    assertSavedSources(mounted.events, 9);
  } finally {
    mounted.cleanup();
  }
});

test("the same undo and redo work after the scene reloads mid-sequence", async () => {
  const target = world();
  const mounted = mountRealCanvas(target);
  try {
    const original = String(target.draftHtml());
    await mounted.bind();
    await mounted.edit(opacityOps(70), { opacity: null }, { opacity: "0.7" });
    const draft = await getScene(DESIGN_ID);
    assert.equal(draft.ok, true, "the scene read from the real route");
    if (!draft.ok) return;
    const reloadedHtml = draft.value.scene.frames.find((entry) => entry.id === "f1")?.html ?? "";
    assert.equal(reloadedHtml, String(target.draftHtml()));
    interiorChannel(DESIGN_ID).exact.delete(`f1\u0000${sceneArtboardDigest(reloadedHtml)}`);
    mounted.session().replace(draft.value as never);
    mounted.render();
    await mounted.bind();
    assert.equal(
      interiorChannel(DESIGN_ID).exact.get(`f1\u0000${sceneArtboardDigest(reloadedHtml)}`),
      reloadedHtml,
      "the reloaded scene fills the exact store",
    );
    await mounted.edit(opacityOps(60), { opacity: "0.7" }, { opacity: "0.6" });
    await mounted.edit(radiusOps(), { "border-radius": null }, { "border-radius": "8px" });
    const last = String(target.draftHtml());
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.undo(), true, `undo ${index + 1}`);
    assert.equal(target.draftHtml(), original, "undo restores the original bytes");
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.redo(), true, `redo ${index + 1}`);
    assert.equal(target.draftHtml(), last, "redo restores the last bytes");
  } finally {
    mounted.cleanup();
  }
});

test("a native move before the inspector edits keeps exact undo and redo bytes", async () => {
  const target = world();
  const mounted = mountRealCanvas(target);
  try {
    const original = String(target.draftHtml());
    await mounted.bind();
    const scene = mounted.session().state.scene;
    mounted.view().history.editScene({
      ...scene,
      frames: scene.frames.map((entry) => (entry.id === "f1" ? ({ ...entry, x: 40 } as SceneFrame) : entry)),
    } as Scene);
    await mounted.session().flush();
    await mounted.edit(opacityOps(70), { opacity: null }, { opacity: "0.7" });
    await mounted.edit(opacityOps(60), { opacity: "0.7" }, { opacity: "0.6" });
    await mounted.edit(radiusOps(), { "border-radius": null }, { "border-radius": "8px" });
    const last = String(target.draftHtml());
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.undo(), true, `undo ${index + 1}`);
    assert.equal(target.draftHtml(), original, "undo restores the original bytes");
    const moved = target.draftScene()?.frames.find((entry) => entry.id === "f1") as { x?: number } | undefined;
    assert.equal(moved?.x, 40, "the native move stays in the scene");
    for (let index = 0; index < 3; index += 1)
      assert.equal(await mounted.view().history.redo(), true, `redo ${index + 1}`);
    assert.equal(target.draftHtml(), last, "redo restores the last bytes");
  } finally {
    mounted.cleanup();
  }
});

test("an edit by another person makes a local undo conflict and lose nothing", async () => {
  const target = world();
  const mounted = mountRealCanvas(target);
  try {
    const original = String(target.draftHtml());
    await mounted.bind();
    await mounted.edit(opacityOps(70), { opacity: null }, { opacity: "0.7" });
    const afterLocal = String(target.draftHtml());
    assert.notEqual(afterLocal, original);
    const otherResponse = await write(target, {
      ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "inline-style", name: "color", value: "#00ff00" }] }],
      htmlDigest: sceneArtboardDigest(afterLocal),
      expectedSeq: target.drafts.get(DESIGN_ID)?.seq ?? 0,
    });
    assert.equal(otherResponse.status, 200);
    const otherBytes = String(target.draftHtml());
    assert.notEqual(otherBytes, afterLocal);
    assert.equal(await mounted.view().history.undo(), "conflict", "the undo ends in conflict");
    assert.equal(target.draftHtml(), otherBytes, "the other person's bytes are kept");
    assert.equal(mounted.view().history.canUndo, true, "the local step is kept for discard");
    assert.equal(mounted.view().history.historyNotice?.discard, true, "the conflict offers Discard this step");
    const dropped = mounted.events.at(-1);
    assert.equal(dropped?.result, "dropped");
    assert.equal(dropped?.reason, "conflict");
    assert.equal(dropped?.source, afterLocal, "the dropped undo keeps its exact source");
  } finally {
    mounted.cleanup();
  }
});

test("an opacity change leaves a gradient, border and shadow byte-identical", async () => {
  const inline =
    "background-image: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)); border: 2px solid #112233; box-shadow: 0px 4px 12px #000000";
  const decorated = `<!doctype html><html><head><title>Home</title></head><body><main><p class="lead" style="${inline}">Text</p></main></body></html>`;
  const target = world({ scene: sceneOf(decorated) });
  const ops = interiorOpacityChange(50);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops, [{ kind: "inline-style", name: "opacity", value: "0.5" }]);
  const html = await saveOps(target, ops);
  const before = sourceOfHtml(decorated).inline;
  const after = sourceOfHtml(html).inline;
  for (const text of [
    "background-image: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))",
    "border: 2px solid #112233",
    "box-shadow: 0px 4px 12px #000000",
  ]) {
    assert.ok(before.includes(text), text);
    assert.ok(after.includes(text), text);
  }
  assert.equal(after, `${before}; opacity: 0.5`);
});

test("a refused element batch stores a rejection, keeps the draft and replays as a rejection", async () => {
  const target = world();
  const stale = editInput(target, { htmlDigest: "0".repeat(64) } as never);
  const refused = await applyOperations({
    ...stale,
    ops: [{ op: "edit_artboard", frameId: "f1", htmlDigest: "0".repeat(64), ops: EDIT_OPS }] as never,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) throw new Error("unreachable");
  assert.deepEqual([refused.kind, refused.reason], ["operation_rejected", "stale_artboard"]);
  assert.equal(refused.currentHtmlDigest, sceneArtboardDigest(HTML), "the refusal names the digest to reconcile with");
  assert.equal(target.draftHtml(), HTML);
  assert.equal(target.drafts.get(DESIGN_ID)?.seq, 0, "no sequence advance without a write");
  assert.deepEqual(
    target.operations.map((operation) => operation.result),
    ["rejected"],
  );
  const replayed = await applyOperations({
    ...stale,
    ops: [{ op: "edit_artboard", frameId: "f1", htmlDigest: "0".repeat(64), ops: EDIT_OPS }] as never,
  });
  assert.equal(replayed.ok, false);
  if (replayed.ok) throw new Error("unreachable");
  assert.equal(replayed.reason, "replayed_rejection");
});
