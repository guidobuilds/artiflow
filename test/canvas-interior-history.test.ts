import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { canonicalScene, SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";
import type { ArtboardOp } from "@artiflow/domain/artboard-edits";

import { interiorChannel, releaseInteriorChannel } from "../apps/dashboard/src/canvas/interior-retention.ts";
import { parseInteriorWriteStateValue, parseInteriorWriteValue } from "../apps/dashboard/src/canvas/interior-write.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { createSceneSaver } from "../apps/dashboard/src/canvas/scene-html-sync.ts";
import {
  openDraft,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
  type ArtifactDocumentState,
} from "../apps/api/src/application/documents/service.ts";
import { editScene } from "../apps/api/src/application/scene/edit-scene.ts";
import { editFrameHtml } from "../apps/api/src/application/scene/edit-frame-html.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../apps/api/src/application/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

const { useSceneHistory } = await canvasModule<{ useSceneHistory: (props: unknown) => History }>(
  "hooks/useSceneHistory.ts",
);
const { useInteriorWrites } = await canvasModule<{ useInteriorWrites: (props: unknown) => Writes }>(
  "hooks/useInteriorWrites.ts",
);
const { interiorEditHistoryStep } = await canvasModule<{
  interiorEditHistoryStep: (input: unknown) => InteriorStep;
}>("interior-edit-history.ts");

const HTML = '<!doctype html><html><body><main><p style="color: #111111; width: 10px">Hi</p></main></body></html>';
const LOGIN = "0/0/0/0";
const DIGEST = sceneArtboardDigest(HTML);
const MOVED = sceneArtboardDigest(`${HTML} `);

type Outcome = boolean | "conflict";

type InteriorStep = {
  readonly frameId: string;
  readonly undo: () => Promise<Outcome>;
  readonly redo: () => Promise<Outcome>;
  readonly settled?: Promise<boolean>;
};

type History = {
  readonly editScene: (next: Scene) => void;
  readonly commitEdit: (before: Scene) => void;
  readonly recordInteriorStep: (step: InteriorStep) => void;
  readonly canEditFrame: (frameId: string) => boolean;
  readonly undo: () => Promise<Outcome>;
  readonly redo: () => Promise<Outcome>;
  readonly discardHistoryStep: () => void;
  readonly forgetHistory: () => void;
  readonly rebaseHistory: (transform: (scene: Scene) => Scene) => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyBusy: boolean;
  readonly historyNotice: { readonly message: string; readonly discard: boolean } | null;
};

type EnqueueOptions = {
  readonly retain?: boolean;
  readonly baseDigest?: string;
  readonly baseHtml?: string | null;
};

type Writes = {
  readonly status: string;
  readonly notice: string | null;
  readonly enqueue: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: EnqueueOptions,
  ) => { readonly settled: Promise<boolean> };
  readonly bindPick: (frameId: string, htmlSha256: string | null, html?: string | null) => void;
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly retry: () => Promise<void>;
  readonly reset: () => void;
  readonly dropRemoved: (htmlOf: (frameId: string) => string | null) => boolean;
  readonly htmlOf: (frameId: string) => string | null;
  readonly refreshHtml: (frameId: string) => Promise<string | null>;
  readonly refreshPick?: (
    frameId: string,
  ) => Promise<{ readonly html: string; readonly digest: string; readonly mismatch: boolean } | null>;
  readonly reloadRemote?: (frameId: string) => void;
};

type BatchEvent = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
  readonly result: "saved" | "dropped";
  readonly htmlDigest?: string;
  readonly removed?: unknown;
};

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
};

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async (count = 20): Promise<void> => {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
};

const sceneOf = (
  options: {
    name?: string;
    x?: number;
    html?: string;
    locked?: boolean;
    deleted?: boolean;
    htmlDigest?: string;
  } = {},
): Scene => {
  const frame = {
    id: "board",
    name: options.name ?? "Board",
    x: options.x ?? 0,
    y: 0,
    w: 390,
    h: 320,
    page: "page-1",
    html: options.html ?? HTML,
    mode: "fixed",
    ...(options.locked ? { locked: true } : {}),
    ...(options.htmlDigest === undefined ? {} : { overrides: { htmlDigest: options.htmlDigest, entries: [] } }),
  } as unknown as SceneFrame;
  return {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: options.deleted ? [] : [frame],
  } as unknown as Scene;
};

const mountHistory = (
  options: {
    scene?: Scene;
    sceneWrites?: boolean;
    editableVersion?: boolean;
    readOnly?: boolean;
    seq?: number;
    prepareFrameLock?: (frameIds: readonly string[]) => Promise<boolean>;
    htmlOf?: (frameId: string) => string | null;
  } = {},
) => {
  const state = {
    scene: options.scene ?? sceneOf(),
    seq: options.seq ?? 4,
    status: "saved",
    dirty: false,
    publish: "published",
    publishFailure: null,
    revisionId: "r1",
    headSeq: options.seq ?? 4,
    publishedSeq: options.seq ?? 4,
  };
  const updates: string[] = [];
  const lockNotices: string[] = [];
  const events: string[] = [];
  const props: Record<string, unknown> = {
    session: {
      current: {
        state,
        hold: () => {},
        release: () => {},
        flush: async () => {},
        retryNow: async () => {},
        adoptSeq: (seq: number) => {
          state.seq = Math.max(state.seq, seq);
        },
      },
    },
    scene: state.scene,
    sceneWrites: options.sceneWrites ?? true,
    editableVersion: options.editableVersion ?? true,
    readOnly: options.readOnly ?? false,
    selectedNode: null,
    update: (next: Scene) => {
      updates.push((next.frames[0]?.name ?? "none") + ":" + String(next.frames[0]?.x ?? ""));
      state.scene = next;
    },
    commitEdit: () => {},
    prepareFrameLock: options.prepareFrameLock,
    onLockedAttempt: () => {
      lockNotices.push("This artboard is locked");
    },
    ...(options.htmlOf === undefined ? {} : { htmlOf: options.htmlOf }),
  };
  const Harness = (given: unknown) => useSceneHistory(given);
  canvasHookRuntime.mount(Harness as never, props);
  const history = () =>
    new Proxy({} as History, {
      get: (_target, property) => {
        const current = canvasHookRuntime.value as History;
        const value = current[property as keyof History];
        if (typeof value !== "function") return value;
        return (...args: unknown[]) =>
          (canvasHookRuntime.value as unknown as Record<string, (...given: unknown[]) => unknown>)[String(property)]?.(
            ...args,
          );
      },
    });
  const rerender = (patch: Record<string, unknown> = {}) => {
    canvasHookRuntime.props = { ...(canvasHookRuntime.props as Record<string, unknown>), ...patch };
    canvasHookRuntime.render();
  };
  const step = (
    name: string,
    options: {
      frameId?: string;
      settled?: Promise<boolean>;
      undo?: () => Promise<Outcome>;
      redo?: () => Promise<Outcome>;
    } = {},
  ): InteriorStep => ({
    frameId: options.frameId ?? "board",
    undo: async () => {
      events.push(`undo:${name}`);
      return true;
    },
    redo: async () => {
      events.push(`redo:${name}`);
      return true;
    },
    ...(options.settled === undefined ? {} : { settled: options.settled }),
    ...options,
  });
  return { history, state, updates, lockNotices, events, props, rerender, step };
};

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  assert.fail(label);
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type FetchCall = {
  readonly url: string;
  readonly method: string;
  readonly body: Record<string, unknown> | null;
};

const fetchProbe = () => {
  const puts: { call: FetchCall; reply: Deferred<Response> }[] = [];
  const states: { call: FetchCall; reply: Deferred<Response> }[] = [];
  const controller = {
    puts,
    states,
    fetch: (input: unknown, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? "GET";
      const url = String(input);
      const body = init?.body === undefined ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
      if (method === "PUT") {
        const reply = deferred<Response>();
        puts.push({ call: { url, method, body }, reply });
        return reply.promise;
      }
      if (url.includes("/pick")) return Promise.resolve(json({ error: "not_found" }, 404));
      const reply = deferred<Response>();
      states.push({ call: { url, method, body }, reply });
      return reply.promise;
    },
  };
  return controller;
};

const artifacts: string[] = [];
let artifactCounter = 0;
const nextArtifact = () => `artifact-history-${(artifactCounter += 1)}`;

const mountWrites = (
  options: {
    frameId?: string;
    html?: string;
    locked?: boolean;
    onBatchSettled?: (event: BatchEvent) => void;
    retryRemote?: () => void;
  } = {},
) => {
  const artifactId = nextArtifact();
  artifacts.push(artifactId);
  const frameId = options.frameId ?? "board";
  const html = options.html ?? HTML;
  const frame = {
    id: frameId,
    name: "Board",
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    page: "page-1",
    html,
    mode: "fixed",
    ...(options.locked ? { locked: true } : {}),
  } as unknown as SceneFrame;
  const scene = { formatVersion: SCENE_FORMAT_VERSION, pages: [{ id: "page-1", name: "Page 1" }], frames: [frame] };
  const state = {
    scene,
    seq: 2,
    status: "saved",
    dirty: false,
    publish: "published",
    publishFailure: null,
    revisionId: "r1",
    headSeq: 2,
    publishedSeq: 2,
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
  const props: Record<string, unknown> = {
    artifactId,
    frame,
    session,
    frameOf: (id: string) => (id === frameId ? frame : null),
    onBatchSettled: options.onBatchSettled,
    retryRemote: options.retryRemote,
  };
  const Harness = (given: unknown) => useInteriorWrites(given);
  canvasHookRuntime.mount(Harness as never, props);
  const writes = () => canvasHookRuntime.value as Writes;
  writes().bindPick(frameId, sceneArtboardDigest(html), html);
  return {
    artifactId,
    frameId,
    html,
    writes,
    props: () => canvasHookRuntime.props as Record<string, unknown>,
    update: (patch: Record<string, unknown>) => {
      canvasHookRuntime.props = { ...(canvasHookRuntime.props as Record<string, unknown>), ...patch };
      canvasHookRuntime.render();
    },
  };
};

const realFetch = globalThis.fetch;
const realConsoleError = console.error;
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
  canvasHookRuntime.unmount();
  for (const artifactId of artifacts.splice(0)) releaseInteriorChannel(artifactId);
});

const OWNER_ID = "0f0e6d5c-4b3a-4928-8176-655443322110";

const serverOf = (initial: Scene) => {
  const artifactId = randomUUID();
  artifacts.push(artifactId);
  const bytes = new TextEncoder().encode(canonicalScene(initial));
  const { store: artifactStore, driver } = memoryStore();
  const storageKey = newRevisionStorageKey();
  driver.seed(storageKey, bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const revisionId = randomUUID();
  const revisions: (SnapshotRecord & { id: string; revision: number })[] = [
    {
      id: revisionId,
      revision: 1,
      artifactId,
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
  drafts.set(artifactId, {
    artifactId,
    seq: 0,
    formatVersion: 2,
    state: { formatVersion: 2, scene: initial },
    updatedByUserId: null,
    updatedAt: new Date(),
  });
  const operations: OperationRecord[] = [];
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
    readArtifact: async (id: string): Promise<ArtifactDocumentState | null> => {
      if (id !== artifactId) return null;
      return {
        artifactId: id,
        kind: "canvas",
        publishedSeq: 0,
        currentRevisionId: revisionId,
        revisionCount: revisions.length,
        latestSnapshot: {
          storageKey,
          sha256,
          formatVersion: 2,
          createdAt: new Date(),
        },
      };
    },
    readDraft: async (id: string) => drafts.get(id) ?? null,
    insertDraftIfAbsent: async (record: DraftRecord) => {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    readOperation: async (id: string, idempotencyKey: string) =>
      operations.find((row) => row.artifactId === id && row.idempotencyKey === idempotencyKey) ?? null,
    readSnapshotAtOrBefore: async (_id: string, seq: number) => {
      const row = revisions.filter((revision) => revision.seqTo <= seq).sort((a, b) => b.seqTo - a.seqTo)[0];
      return row ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: 2 } : null;
    },
    readAppliedOperations: async (id: string, afterSeq: number, toSeq: number) =>
      operations
        .filter((row) => row.artifactId === id && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq),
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
        operations.push(input.operation);
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true };
      }),
    commitSnapshot: async () => ({ committed: false, revisionId: null, revisionNumber: null }),
  };
  const draftScene = (): Scene => {
    const draft = drafts.get(artifactId);
    if (draft === undefined) assert.fail("draft missing");
    return (draft.state as { scene: Scene }).scene;
  };
  const draftSeq = (): number => drafts.get(artifactId)?.seq ?? 0;
  const store: ArtifactStore = artifactStore;
  const htmlEdit = async (ops: readonly ArtboardOp[], expectedSeq: number, htmlDigest: string) =>
    editFrameHtml(
      { store: documents, artifactStore: store },
      {
        artifactId,
        authorId: OWNER_ID,
        publishedSeq: 0,
        frameId: "board",
        ops,
        htmlDigest,
        expectedSeq,
        opId: randomUUID(),
      },
    );
  const autosave = () => {
    let session: SceneAutosave;
    const saver = createSceneSaver({
      htmlBehind: () => interiorChannel(artifactId).written.size > 0,
      savedBase: () => session.savedBase,
      read: async () => {
        const opened = await openDraft({ store: documents, artifactStore: store, artifactId });
        if (!opened.ok)
          return { ok: false as const, code: "operation_rejected", error: opened.kind, signInRequired: false };
        const value = opened.value as unknown as { seq: number; scene: Scene };
        if (value.scene === undefined)
          return { ok: false as const, code: "operation_rejected", error: "unavailable", signInRequired: false };
        return {
          ok: true as const,
          value: { artifactId, seq: value.seq, publishedSeq: 0, revisionId, scene: value.scene },
        };
      },
      save: async (scene, expectedSeq, requestId) => {
        const saved = await editScene(
          { store: documents, artifactStore: store },
          {
            artifactId,
            authorId: OWNER_ID,
            published: { revisionId, publishedSeq: 0 },
            scene: scene as unknown as Record<string, unknown>,
            expectedSeq,
            requestId,
          },
        );
        if (!saved.ok) {
          return {
            ok: false as const,
            code: "operation_rejected",
            error: String(saved.refusal.error),
            signInRequired: false,
          };
        }
        return {
          ok: true as const,
          value: {
            ...saved.value,
            headSeq: saved.value.headSeq ?? saved.value.seq,
            publish: saved.value.publish ?? "pending",
            publishFailure: saved.value.publishFailure ?? null,
          },
        };
      },
    });
    session = new SceneAutosave(
      { revisionId, seq: 0, publishedSeq: 0, scene: initial },
      saver,
      () => {},
      () => {},
    );
    return session;
  };
  return { artifactId, documents, store, draftScene, draftSeq, htmlEdit, autosave };
};

const twoFrameScene = (options: { html?: string; x?: number } = {}): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "board",
        name: "Board",
        x: 0,
        y: 0,
        w: 390,
        h: 320,
        page: "page-1",
        html: options.html ?? HTML,
        mode: "fixed",
      },
      {
        id: "native",
        name: "Native",
        x: 0,
        y: 0,
        w: 300,
        h: 200,
        page: "page-1",
        nodes: [{ id: "n1", type: "rect", x: options.x ?? 10, y: 10, w: 20, h: 20, fill: "#ffffff" }],
      },
    ],
  }) as unknown as Scene;

const patchOp = (nodeId = LOGIN, value = "#222222"): ArtboardOp => ({
  kind: "patch",
  nodeId,
  ops: [{ kind: "inline-style", name: "color", value }],
});

const insertOp = (): ArtboardOp => ({ kind: "insert", anchorId: LOGIN, position: "after", piece: "text" });

test("scene, HTML, scene and HTML edits undo and redo in exact reverse and forward order", async () => {
  const run = mountHistory({ scene: sceneOf({ name: "s0" }) });
  const history = run.history();
  history.editScene(sceneOf({ name: "s1", x: 1 }));
  history.recordInteriorStep(run.step("h1"));
  history.editScene(sceneOf({ name: "s2", x: 2 }));
  history.recordInteriorStep(run.step("h2"));
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  assert.equal(await history.undo(), true);
  assert.equal(await history.undo(), true);
  assert.equal(await history.undo(), true);
  assert.equal(await history.undo(), true);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
  assert.deepEqual(run.events, ["undo:h2", "undo:h1"]);
  assert.deepEqual(run.updates, ["s1:1", "s2:2", "s1:1", "s0:0"]);
  assert.equal(await history.redo(), true);
  assert.equal(await history.redo(), true);
  assert.equal(await history.redo(), true);
  assert.equal(await history.redo(), true);
  assert.deepEqual(run.events, ["undo:h2", "undo:h1", "redo:h1", "redo:h2"]);
  assert.deepEqual(run.updates, ["s1:1", "s2:2", "s1:1", "s0:0", "s1:1", "s2:2"]);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
});

test("two HTML edits keep the order they were recorded even when server answers arrive in reverse", async () => {
  const run = mountHistory();
  const history = run.history();
  const first = deferred<boolean>();
  const second = deferred<boolean>();
  history.recordInteriorStep(run.step("first", { settled: first.promise }));
  history.recordInteriorStep(run.step("second", { settled: second.promise }));
  second.resolve(true);
  await flush();
  first.resolve(true);
  await flush();
  assert.equal(await history.undo(), true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:second", "undo:first"]);
  assert.equal(await history.redo(), true);
  assert.equal(await history.redo(), true);
  assert.deepEqual(run.events, ["undo:second", "undo:first", "redo:first", "redo:second"]);
});

test("undo waits for its step while a write is pending and after a failed write it stays retryable", async () => {
  const run = mountHistory();
  const history = run.history();
  const settled = deferred<boolean>();
  const finishUndo = deferred<Outcome>();
  history.recordInteriorStep(
    run.step("pending", {
      settled: settled.promise,
      undo: () => finishUndo.promise,
    }),
  );
  const undoRun = history.undo();
  await flush();
  assert.equal(history.historyBusy, true);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  settled.resolve(true);
  finishUndo.resolve(true);
  assert.equal(await undoRun, true);
  assert.equal(history.historyBusy, false);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);

  const failed = deferred<boolean>();
  history.forgetHistory();
  history.recordInteriorStep(run.step("failed-then-retried", { settled: failed.promise }));
  const retryUndo = deferred<Outcome>();
  history.recordInteriorStep(
    run.step("not-used", {
      undo: () => retryUndo.promise,
    }),
  );
  failed.resolve(false);
  await flush();
  assert.equal(history.canUndo, true);
  retryUndo.resolve(true);
  assert.equal(await history.undo(), true);
  assert.equal(history.canUndo, false);
});

test("settled false removes only its step from the middle of the stack and from redo", async () => {
  const run = mountHistory();
  const history = run.history();
  const middleSettled = deferred<boolean>();
  const topSettled = deferred<boolean>();
  history.recordInteriorStep(run.step("bottom"));
  history.recordInteriorStep(run.step("middle", { settled: middleSettled.promise }));
  history.recordInteriorStep(run.step("top", { settled: topSettled.promise }));
  middleSettled.resolve(false);
  await flush();
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:top"]);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:top", "undo:bottom"]);
  assert.equal(history.canUndo, false);

  history.forgetHistory();
  history.recordInteriorStep(run.step("redo-me", { settled: topSettled.promise }));
  topSettled.resolve(true);
  await flush();
  const undoOut = deferred<Outcome>();
  history.forgetHistory();
  history.recordInteriorStep(
    run.step("redo-me", {
      settled: topSettled.promise,
      undo: () => undoOut.promise,
    }),
  );
  undoOut.resolve(true);
  assert.equal(await history.undo(), true);
  assert.equal(history.canRedo, true);
  const redoSettled = deferred<boolean>();
  history.forgetHistory();
  history.recordInteriorStep(run.step("stay"));
  history.recordInteriorStep(run.step("redo-fail", { settled: redoSettled.promise }));
  assert.equal(await history.undo(), true);
  assert.equal(history.canRedo, true);
  redoSettled.resolve(false);
  await flush();
  assert.equal(history.canRedo, false);
});

test("false, rejection and synchronous throw keep the step and the next undo still works", async () => {
  const run = mountHistory();
  const history = run.history();
  let calls = 0;
  history.recordInteriorStep(run.step("older"));
  history.recordInteriorStep({
    frameId: "board",
    undo: async () => {
      calls += 1;
      if (calls === 1) return false;
      if (calls === 2) throw new Error("rejected");
      return true;
    },
    redo: async () => true,
  });
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.match(history.historyNotice?.message ?? "", /could not be undone/);
  assert.equal(history.historyNotice?.discard, false);
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(history.historyBusy, false);
  const throwing = history.historyNotice;
  assert.equal(throwing?.discard, false);
  assert.equal(await history.undo(), true);
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:older"]);
});

test("synchronous throw from a step keeps it and releases busy", async () => {
  const run = mountHistory();
  const history = run.history();
  let calls = 0;
  history.recordInteriorStep({
    frameId: "board",
    undo: (() => {
      calls += 1;
      if (calls === 1) throw new Error("sync");
      return Promise.resolve(true);
    }) as () => Promise<Outcome>,
    redo: async () => true,
  });
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(history.historyBusy, false);
  assert.equal(history.historyNotice?.discard, false);
  assert.equal(await history.undo(), true);
  assert.equal(history.canUndo, false);
});

test("a new edit after undo clears redo and an edit during a running undo stays in the right place", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("a"));
  history.recordInteriorStep(run.step("b"));
  assert.equal(await history.undo(), true);
  assert.equal(history.canRedo, true);
  history.recordInteriorStep(run.step("c"));
  assert.equal(history.canRedo, false);

  history.forgetHistory();
  const wait = deferred<Outcome>();
  history.recordInteriorStep(run.step("one"));
  history.recordInteriorStep(
    run.step("two", {
      undo: async () => {
        run.events.push("undo:two");
        return wait.promise;
      },
    }),
  );
  const running = history.undo();
  await flush();
  history.recordInteriorStep(run.step("during"));
  wait.resolve(true);
  assert.equal(await running, true);
  assert.deepEqual(run.events, ["undo:b", "undo:two"]);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:b", "undo:two", "undo:during"]);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:b", "undo:two", "undo:during", "undo:one"]);
  assert.equal(history.canUndo, false);
});

test("edits made by undo itself are not recorded, while a person edit during the wait is", async () => {
  const run = mountHistory();
  const history = run.history();
  run.state.scene = sceneOf({ name: "base" });
  history.recordInteriorStep({
    frameId: "board",
    undo: async () => {
      history.commitEdit(sceneOf({ name: "internal" }));
      history.recordInteriorStep(run.step("internal-step"));
      return true;
    },
    redo: async () => true,
  });
  assert.equal(await history.undo(), true);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);

  history.forgetHistory();
  const wait = deferred<Outcome>();
  history.recordInteriorStep(run.step("slow", { undo: () => wait.promise }));
  const running = history.undo();
  await flush();
  history.commitEdit(sceneOf({ name: "person" }));
  wait.resolve(true);
  await running;
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.updates, ["person:0"]);
});

test("conflict keeps the step, offers Discard this step, and discarding reaches the older step", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("older"));
  history.recordInteriorStep(run.step("conflict", { undo: async () => "conflict" }));
  assert.equal(await history.undo(), "conflict");
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice?.discard, true);
  assert.equal(history.historyNotice?.message, "The artboard changed, so this could not be undone.");
  history.discardHistoryStep();
  assert.equal(history.historyNotice, null);
  assert.equal(history.canUndo, true);
  const afterDiscard = history.canUndo;
  history.discardHistoryStep();
  assert.equal(history.canUndo, afterDiscard);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:older"]);
  assert.equal(history.canUndo, false);
});

test("discard is not offered for lock, network failure or exception and leaves steps in place", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("network", { undo: async () => false }));
  assert.equal(await history.undo(), false);
  assert.equal(history.historyNotice?.discard, false);
  history.discardHistoryStep();
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice !== null, true);
  history.forgetHistory();

  run.state.scene = sceneOf({ locked: true });
  history.recordInteriorStep(run.step("locked"));
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice, null);
  assert.equal(run.lockNotices.length, 1);
  assert.equal(run.events.length, 0);
  history.discardHistoryStep();
  assert.equal(history.canUndo, true);
});

test("locked, deleted, reader and old version artboards cannot be edited or run", async () => {
  const run = mountHistory();
  const history = run.history();
  const canEdit = history.canEditFrame;
  assert.equal(canEdit("board"), true);
  assert.equal(canEdit("missing"), false);
  run.state.scene = sceneOf({ locked: true });
  assert.equal(canEdit("board"), false);
  run.state.scene = sceneOf();
  assert.equal(canEdit("board"), true);

  history.recordInteriorStep(run.step("blocked"));
  run.state.scene = sceneOf({ locked: true });
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(run.lockNotices.length, 1);
  assert.equal(run.events.length, 0);

  run.state.scene = sceneOf({ deleted: true });
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(run.events.length, 0);

  run.state.scene = sceneOf();
  run.rerender({ sceneWrites: false });
  assert.equal(history.canEditFrame("board"), false);
  assert.equal(await history.undo(), false);
  assert.equal(history.canUndo, true);
  assert.equal(run.events.length, 0);
  assert.equal(await history.redo(), false);

  const owner = mountHistory({ sceneWrites: true, editableVersion: true });
  assert.equal(owner.history().canEditFrame("board"), true);
  canvasHookRuntime.unmount();
  const reader = mountHistory({ sceneWrites: false });
  assert.equal(reader.history().canEditFrame("board"), false);
  canvasHookRuntime.unmount();
  const old = mountHistory({ sceneWrites: true, editableVersion: false });
  assert.equal(old.history().canEditFrame("board"), false);
});

test("artboard locked while an undo is waiting does not run or change stacks", async () => {
  const run = mountHistory();
  const history = run.history();
  const wait = deferred<Outcome>();
  history.recordInteriorStep(run.step("waiting", { undo: () => wait.promise }));
  const running = history.undo();
  await flush();
  run.state.scene = sceneOf({ locked: true });
  run.history().forgetHistory();
  wait.resolve(true);
  assert.equal(await running, false);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  assert.equal(history.historyBusy, false);
  assert.equal(history.historyNotice, null);
  assert.equal(run.events.length, 0);
});

test("forgetHistory clears both kinds and makes a running undo harmless when it ends", async () => {
  const run = mountHistory();
  const history = run.history();
  const wait = deferred<Outcome>();
  history.recordInteriorStep(run.step("old"));
  history.recordInteriorStep(run.step("running", { undo: () => wait.promise }));
  const running = history.undo();
  await flush();
  history.forgetHistory();
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  wait.resolve(true);
  assert.equal(await running, false);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  assert.equal(history.historyBusy, false);
  assert.equal(history.historyNotice, null);
});

test("scene undo waiting for lock preparation does not write back stacks computed before waiting", async () => {
  const locked = deferred<boolean>();
  const run = mountHistory({
    scene: sceneOf({ name: "s0", x: 0 }),
    prepareFrameLock: () => locked.promise,
  });
  const history = run.history();
  history.editScene(sceneOf({ name: "s1", x: 10 }));
  history.editScene(sceneOf({ name: "s2", x: 20 }));
  const running = history.undo();
  await flush();
  assert.equal(history.canUndo, true);
  history.recordInteriorStep(run.step("during"));
  locked.resolve(true);
  assert.equal(await running, true);
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:during"]);
});

test("the mixed history limit stays at HISTORY_LIMIT", async () => {
  const run = mountHistory();
  const history = run.history();
  for (let index = 0; index < 30; index += 1) {
    history.recordInteriorStep(run.step(`i${index}`));
    history.commitEdit(sceneOf({ name: `s${index}`, x: index }));
  }
  let undone = 0;
  while (history.canUndo) {
    assert.equal(await history.undo(), true);
    undone += 1;
    if (undone > 60) assert.fail("history did not stop at its limit");
  }
  assert.equal(undone, 50);
  assert.equal(history.canRedo, true);
});

test("rebaseHistory transforms scene steps and leaves interior steps alone", async () => {
  const run = mountHistory({ scene: sceneOf({ name: "s0", x: 0 }) });
  const history = run.history();
  history.commitEdit(sceneOf({ name: "snap", x: 1 }));
  history.recordInteriorStep(run.step("html"));
  history.rebaseHistory((scene) =>
    sceneOf({ name: scene.frames[0]?.name ?? "", x: 99, html: scene.frames[0] ? HTML : "" }),
  );
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:html"]);
  assert.equal(await history.undo(), true);
  assert.equal(run.updates.at(-1), "snap:99");
});

test("reserved HTML step A, scene B and a late answer for A undo B first and then A", async () => {
  const run = mountHistory({ scene: sceneOf({ name: "s0" }) });
  const history = run.history();
  const reserved = deferred<boolean>();
  history.recordInteriorStep(run.step("A", { settled: reserved.promise }));
  history.editScene(sceneOf({ name: "B", x: 7 }));
  assert.equal(await history.undo(), true);
  assert.equal(run.updates.at(-1), "s0:0");
  assert.equal(history.canUndo, true);
  reserved.resolve(true);
  await flush();
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:A"]);
  assert.equal(history.canUndo, false);

  history.forgetHistory();
  const gone = deferred<boolean>();
  history.recordInteriorStep(run.step("reserved-gone", { settled: gone.promise }));
  gone.resolve(false);
  await flush();
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  assert.equal(history.historyNotice, null);

  history.forgetHistory();
  const waits = deferred<Outcome>();
  history.recordInteriorStep(run.step("waiting-step", { undo: () => waits.promise }));
  const undoRun = history.undo();
  await flush();
  waits.resolve(true);
  assert.equal(await undoRun, true);
});

test("settled false while undo waits ends it without consuming the previous step or showing a failure", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("older"));
  const settled = deferred<boolean>();
  const wait = deferred<Outcome>();
  history.recordInteriorStep(
    run.step("reserved", {
      settled: settled.promise,
      undo: () => wait.promise,
    }),
  );
  const running = history.undo();
  await flush();
  assert.equal(history.historyBusy, true);
  settled.resolve(false);
  await flush();
  wait.resolve(true);
  assert.equal(await running, false);
  assert.equal(history.historyBusy, false);
  assert.equal(history.historyNotice, null);
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:older"]);

  history.forgetHistory();
  const ordered = deferred<boolean>();
  const after = deferred<Outcome>();
  history.recordInteriorStep(run.step("older-two"));
  history.recordInteriorStep(
    run.step("reserved-two", {
      settled: ordered.promise,
      undo: () => after.promise,
    }),
  );
  const second = history.undo();
  await flush();
  after.resolve(true);
  assert.equal(await second, true);
  ordered.resolve(false);
  await flush();
  assert.equal(history.canRedo, false);
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice, null);
  assert.equal(await history.undo(), true);
  assert.deepEqual(run.events, ["undo:older", "undo:older-two"]);
});

test("interior helper checks the current value before writing and leaves other properties alone", async () => {
  const queue = {
    html: HTML,
    wait: true,
    ops: [] as ArtboardOp[],
    replies: [] as Deferred<boolean>[],
    waitForFrame: async () => queue.wait,
    enqueue: (ops: readonly ArtboardOp[]) => {
      const reply = deferred<boolean>();
      queue.ops.push(...ops);
      queue.replies.push(reply);
      return { settled: reply.promise };
    },
    htmlOf: () => queue.html,
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
  });
  const editedHtml = HTML.replace("color: #111111", "color: #222222");
  queue.html = editedHtml;
  const undoRun = step.undo();
  await flush();
  assert.deepEqual(queue.ops, [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
  ]);
  queue.replies[0]?.resolve(true);
  assert.equal(await undoRun, true);

  queue.html = editedHtml.replace("color: #222222", "color: #111111").replace("width: 10px", "width: 20px");
  const redoRun = step.redo();
  await flush();
  assert.equal(queue.ops.length, 2);
  assert.deepEqual(queue.ops[1], {
    kind: "patch",
    nodeId: LOGIN,
    ops: [{ kind: "inline-style", name: "color", value: "#222222" }],
  });
  queue.replies[1]?.resolve(true);
  assert.equal(await redoRun, true);

  queue.html = editedHtml.replace("color: #222222", "color: #333333");
  const conflict = await step.undo();
  assert.equal(conflict, "conflict");
  assert.equal(queue.ops.length, 2);

  queue.wait = false;
  queue.html = editedHtml;
  assert.equal(await step.undo(), false);
});

test("interior helper waits for the artboard and blocks a remote change of the same text while keeping other changes", async () => {
  const queue = {
    html: HTML.replace("Hi", "Before"),
    wait: true,
    ops: [] as ArtboardOp[],
    replies: [] as Deferred<boolean>[],
    waitForFrame: async () => queue.wait,
    enqueue: (ops: readonly ArtboardOp[]) => {
      const reply = deferred<boolean>();
      queue.ops.push(...ops);
      queue.replies.push(reply);
      return { settled: reply.promise };
    },
    htmlOf: () => queue.html,
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "text",
    before: "Before",
    after: "After",
    queue,
  });
  queue.html = HTML.replace("Hi", "After").replace("width: 10px", "width: 40px");
  const undoRun = step.undo();
  await flush();
  assert.deepEqual(queue.ops, [{ kind: "patch", nodeId: LOGIN, ops: [{ kind: "text", value: "Before" }] }]);
  queue.replies[0]?.resolve(true);
  assert.equal(await undoRun, true);

  queue.html = HTML.replace("Hi", "After");
  assert.equal(await step.redo(), "conflict");
  assert.equal(queue.ops.length, 1);
});

test("canEditFrame follows live scene, lock and permission inputs", () => {
  const run = mountHistory({ scene: sceneOf({ name: "s0" }), sceneWrites: true });
  const canEdit = run.history().canEditFrame;
  assert.equal(canEdit("board"), true);
  run.state.scene = sceneOf({ name: "s0", locked: true });
  assert.equal(canEdit("board"), false);
  run.state.scene = sceneOf({ name: "s0" });
  assert.equal(canEdit("board"), true);
  run.rerender({ sceneWrites: false });
  assert.equal(canEdit("board"), false);
});

test("enqueue reports refused, split, fallback and reset results with batch events before settled", async () => {
  const events: string[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(`${event.result}:${event.opId}`) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;

  const refused = run.writes().enqueue([patchOp()], null, run.frameId, "Board", { retain: false });
  let refusedSettled: boolean | undefined;
  void refused.settled.then((value) => {
    refusedSettled = value;
    events.push(`settled:${String(value)}`);
  });
  await waitFor(() => probe.puts.length === 1, "refused write sent");
  probe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "forbidden-markup" }, 409));
  await waitFor(() => refusedSettled !== undefined, "refused write settled");
  assert.equal(refusedSettled, false);
  assert.equal(
    events.some((entry) => entry.startsWith("dropped:")),
    true,
  );
  assert.equal(events.at(-1), "settled:false");
  assert.equal(events.indexOf(events.find((entry) => entry.startsWith("dropped:")) ?? ""), 0);

  releaseInteriorChannel(run.artifactId);
  artifacts.splice(artifacts.indexOf(run.artifactId), 1);
  canvasHookRuntime.unmount();
  events.length = 0;

  const splitRun = mountWrites({ onBatchSettled: (event) => events.push(`${event.result}:${event.opId}`) });
  const splitProbe = fetchProbe();
  globalThis.fetch = splitProbe.fetch as typeof fetch;
  const split = splitRun.writes().enqueue([patchOp(), insertOp(), patchOp()], null, splitRun.frameId, "Board");
  let splitSettled: boolean | undefined;
  void split.settled.then((value) => {
    splitSettled = value;
    events.push(`settled:${String(value)}`);
  });
  let expectedPuts = 1;
  await waitFor(() => splitProbe.puts.length === expectedPuts, "first split batch sent");
  for (let index = 0; index < 3; index += 1) {
    await waitFor(() => splitProbe.puts.length === index + 1, `split batch ${index} sent`);
    splitProbe.puts[index]?.reply.resolve(
      json({ seq: 3 + index, htmlDigest: `a${index}`.padEnd(64, "0"), applied: 1 }),
    );
    expectedPuts = index + 2;
    await flush();
  }
  await waitFor(() => splitSettled !== undefined, "split write settled");
  assert.equal(splitSettled, true);
  assert.equal(events.filter((entry) => entry.startsWith("saved:")).length, 3);
  assert.equal(events.at(-1), "settled:true");

  releaseInteriorChannel(splitRun.artifactId);
  artifacts.splice(artifacts.indexOf(splitRun.artifactId), 1);
  canvasHookRuntime.unmount();
  events.length = 0;

  const fallbackRun = mountWrites({ onBatchSettled: (event) => events.push(`${event.result}:${event.opId}`) });
  const fallbackProbe = fetchProbe();
  globalThis.fetch = fallbackProbe.fetch as typeof fetch;
  const fallbackOps: readonly ArtboardOp[] = [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "text", value: "plain" }] },
  ];
  const fallback = fallbackRun
    .writes()
    .enqueue([{ kind: "content", nodeId: LOGIN, html: "<script>x</script>" }], fallbackOps, fallbackRun.frameId);
  let fallbackSettled: boolean | undefined;
  void fallback.settled.then((value) => {
    fallbackSettled = value;
  });
  await waitFor(() => fallbackProbe.puts.length === 1, "fallback first write sent");
  fallbackProbe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "forbidden-markup" }, 409));
  await waitFor(() => fallbackProbe.puts.length === 2, "fallback write sent");
  const fallbackBody = fallbackProbe.puts[1]?.call.body;
  assert.deepEqual(fallbackBody?.ops, fallbackOps);
  assert.notEqual(fallbackBody?.opId, fallbackProbe.puts[0]?.call.body?.opId);
  fallbackProbe.puts[1]?.reply.resolve(
    json({ seq: 5, htmlDigest: "b".repeat(64), applied: 1, removed: { raw: [1, 2] } }),
  );
  await waitFor(() => fallbackSettled !== undefined, "fallback settled");
  assert.equal(fallbackSettled, true);
  const fallbackEvents = events.filter((entry) => entry.startsWith("saved:"));
  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0], `saved:${String(fallbackBody?.opId)}`);

  releaseInteriorChannel(fallbackRun.artifactId);
  artifacts.splice(artifacts.indexOf(fallbackRun.artifactId), 1);
  canvasHookRuntime.unmount();

  const resetRun = mountWrites();
  const reset = resetRun.writes().enqueue([patchOp()], null, resetRun.frameId);
  resetRun.writes().reset();
  assert.equal(await reset.settled, false);
});

test("a split write with one chunk applied and another dropped resolves true and reports each final batch once", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp(), insertOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "first split chunk sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  await waitFor(() => probe.puts.length === 2, "second split chunk sent");
  run.writes().reset();
  probe.puts[1]?.reply.resolve(json({ error: "edit_rejected", reason: "forbidden-markup" }, 409));
  await waitFor(() => settled !== undefined, "partial split write settled");
  assert.equal(settled, true);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.removed, null);
  assert.equal(events[1]?.result, "dropped");
});

test("recovery by opId after a lost answer emits once with removed and resolved state, and unclear answers emit nothing", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const writes = run.writes();
  const result = writes.enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "lost write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await flush();
  assert.equal(settled, undefined);
  assert.equal(events.length, 0);
  const retryRun = writes.retry();
  await waitFor(() => probe.states.length === 1, "recovery asks state by opId");
  const opId = String(probe.puts[0]?.call.body?.opId);
  assert.equal(probe.states[0]?.call.url.includes(`opId=${opId}`), true);
  probe.states[0]?.reply.resolve(json({ seq: 6, htmlDigest: MOVED, opApplied: true, removed: { untouched: true } }));
  await retryRun;
  await waitFor(() => settled !== undefined, "recovered write settled");
  assert.equal(settled, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.opId, opId);
  assert.equal(events[0]?.htmlDigest, MOVED);
  assert.deepEqual(events[0]?.removed, { untouched: true });
  assert.deepEqual(events[0]?.ops, [patchOp()]);
  assert.equal(events[0]?.baseDigest, DIGEST);

  releaseInteriorChannel(run.artifactId);
  artifacts.splice(artifacts.indexOf(run.artifactId), 1);
  canvasHookRuntime.unmount();
  events.length = 0;

  const unclearEvents: BatchEvent[] = [];
  const unclear = mountWrites({ onBatchSettled: (event) => unclearEvents.push(event) });
  const unclearProbe = fetchProbe();
  globalThis.fetch = unclearProbe.fetch as typeof fetch;
  const unclearResult = unclear.writes().enqueue([patchOp()], null, unclear.frameId, "Board");
  let unclearSettled: boolean | undefined;
  void unclearResult.settled.then((value) => {
    unclearSettled = value;
  });
  await waitFor(() => unclearProbe.puts.length === 1, "unclear write sent");
  unclearProbe.puts[0]?.reply.reject(new Error("network"));
  await flush();
  assert.equal(unclearSettled, undefined);
  assert.equal(unclearEvents.length, 0);
});

test("a batch dropped locally while in flight waits for the real saved or dropped outcome", async () => {
  for (const outcome of ["saved", "dropped"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    let settled: boolean | undefined;
    void result.settled.then((value) => {
      settled = value;
    });
    await waitFor(() => probe.puts.length === 1, "in flight write sent");
    run.writes().reset();
    await flush();
    assert.equal(events.length, 0);
    assert.equal(settled, undefined);
    if (outcome === "saved") probe.puts[0]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, applied: 1 }));
    else probe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "forbidden-markup" }, 409));
    await waitFor(() => settled !== undefined, "dropped in flight write resolved");
    assert.equal(settled, outcome === "saved");
    assert.equal(events.length, 1);
    assert.equal(events[0]?.result, outcome);
    releaseInteriorChannel(run.artifactId);
    artifacts.splice(artifacts.indexOf(run.artifactId), 1);
    canvasHookRuntime.unmount();
  }
});

test("dropRemoved after a lost answer resolves by state and throwing callbacks change nothing", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "lost before drop sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await flush();
  assert.equal(
    run.writes().dropRemoved(() => null),
    true,
  );
  await waitFor(() => probe.states.length === 1, "drop asks state");
  probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
  await waitFor(() => settled !== undefined, "dropped lost answer settled");
  assert.equal(settled, false);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "dropped");

  releaseInteriorChannel(run.artifactId);
  artifacts.splice(artifacts.indexOf(run.artifactId), 1);
  canvasHookRuntime.unmount();
  events.length = 0;

  const throwingLogs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    throwingLogs.push(args);
  };
  const throwing = mountWrites({
    onBatchSettled: () => {
      throw new Error("callback");
    },
  });
  const throwingProbe = fetchProbe();
  globalThis.fetch = throwingProbe.fetch as typeof fetch;
  const throwingResult = throwing.writes().enqueue([patchOp()], null, throwing.frameId, "Board");
  let throwingSettled: boolean | undefined;
  void throwingResult.settled.then((value) => {
    throwingSettled = value;
  });
  await waitFor(() => throwingProbe.puts.length === 1, "throwing callback write sent");
  throwingProbe.puts[0]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, applied: 1 }));
  await waitFor(() => throwingSettled !== undefined, "throwing callback still settles");
  assert.equal(throwingSettled, true);
  assert.equal(throwing.writes().status, "saved");
  assert.equal(throwingLogs.length, 1);
});

test("write parsers carry the removed field only when present", () => {
  assert.deepEqual(parseInteriorWriteValue({ seq: 1, htmlDigest: DIGEST, applied: 1 }), {
    seq: 1,
    htmlDigest: DIGEST,
    applied: 1,
  });
  assert.deepEqual(parseInteriorWriteValue({ seq: 1, htmlDigest: DIGEST, applied: 1, removed: { a: 1 } }), {
    seq: 1,
    htmlDigest: DIGEST,
    applied: 1,
    removed: { a: 1 },
  });
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 1, htmlDigest: DIGEST, opApplied: true }), {
    seq: 1,
    htmlDigest: DIGEST,
    opApplied: true,
  });
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 1, htmlDigest: DIGEST, opApplied: false, removed: null }), {
    seq: 1,
    htmlDigest: DIGEST,
    opApplied: false,
    removed: null,
  });
});

test("a helper edit waits for the server confirmation and reports a failed write as false", async () => {
  const queue = {
    html: HTML.replace("color: #111111", "color: #222222"),
    ops: [] as ArtboardOp[],
    replies: [] as Deferred<boolean>[],
    waitForFrame: async () => true,
    enqueue: (ops: readonly ArtboardOp[]) => {
      const reply = deferred<boolean>();
      queue.ops.push(...ops);
      queue.replies.push(reply);
      return { settled: reply.promise };
    },
    htmlOf: () => queue.html,
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
  });
  const undoRun = step.undo();
  await flush();
  queue.replies[0]?.resolve(false);
  assert.equal(await undoRun, false);
});

test("HTML edit, native move, then undo keeps the new HTML through the real autosave and server save path", async () => {
  const initial = twoFrameScene();
  const server = serverOf(initial);
  const newHtml = HTML.replace("#111111", "#999999");
  const newDigest = sceneArtboardDigest(newHtml);
  const edited = await server.htmlEdit(
    [{ kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#999999" }] }],
    0,
    DIGEST,
  );
  assert.equal(edited.ok, true);
  assert.equal(server.draftSeq(), 1);
  assert.equal((server.draftScene().frames[0] as { html?: string }).html, newHtml);
  interiorChannel(server.artifactId).written = new Map([["board", { from: "r1", to: newDigest }]]);
  const session = server.autosave();
  session.adoptSeq(1);
  const props: Record<string, unknown> = {
    session: { current: session },
    scene: session.state.scene,
    sceneWrites: true,
    selectedNode: null,
    update: (next: Scene) => session.change(next),
  };
  canvasHookRuntime.mount(((given: unknown) => useSceneHistory(given)) as never, props);
  const history = () => canvasHookRuntime.value as History;
  history().editScene(twoFrameScene({ x: 50 }));
  await session.flush();
  assert.equal(server.draftSeq(), 2);
  const movedNative = server.draftScene().frames.find((frame) => frame.id === "native");
  assert.equal((movedNative?.nodes[0] as { x?: number } | undefined)?.x, 50);
  assert.equal(await history().undo(), true);
  await session.flush();
  const board = server.draftScene().frames.find((frame) => frame.id === "board") as
    (SceneFrame & { htmlDigest?: unknown }) | undefined;
  const native = server.draftScene().frames.find((frame) => frame.id === "native");
  assert.equal((board as { html?: string } | undefined)?.html, newHtml);
  assert.equal((native?.nodes[0] as { x?: number } | undefined)?.x, 10);
  assert.equal(board?.htmlDigest, undefined);
  const localBoard = session.state.scene.frames.find((frame) => frame.id === "board") as
    (SceneFrame & { htmlDigest?: unknown }) | undefined;
  assert.equal(localBoard?.htmlDigest, undefined);
  assert.notEqual(session.state.status, "error");
  session.dispose();
  canvasHookRuntime.unmount();
});

test("an edit during a prepareFrameLock wait prevents the older snapshot from applying", async () => {
  const lock = deferred<boolean>();
  const run = mountHistory({
    scene: sceneOf({ name: "s0", locked: true }),
    prepareFrameLock: () => lock.promise,
  });
  const history = run.history();
  history.editScene(sceneOf({ name: "s1", x: 1 }));
  const running = history.undo();
  await flush();
  history.editScene(sceneOf({ name: "new", x: 2 }));
  const afterNew = run.updates.length;
  lock.resolve(true);
  assert.equal(await running, false);
  assert.equal(run.updates.length, afterNew);
  assert.equal(history.historyBusy, false);
  assert.equal(history.canUndo, true);
  assert.equal(history.canRedo, false);
  assert.equal(await history.undo(), true);
  assert.equal(run.updates.at(-1), "s1:1");
});

test("an edit during an HTML undo removes the undone step from undo and keeps it out of redo", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("a"));
  const wait = deferred<Outcome>();
  history.recordInteriorStep(
    run.step("b", {
      undo: async () => {
        run.events.push("undo:b");
        return wait.promise;
      },
    }),
  );
  const running = history.undo();
  await flush();
  history.recordInteriorStep(run.step("c"));
  wait.resolve(true);
  assert.equal(await running, true);
  assert.equal(history.canRedo, false);
  assert.equal(history.canUndo, true);
  assert.equal(await history.undo(), true);
  assert.equal(run.events.at(-1), "undo:c");
  assert.equal(await history.undo(), true);
  assert.equal(run.events.at(-1), "undo:a");
  assert.equal(history.canUndo, false);
});

test("an edit during an HTML redo places the redone step below the newer edit in undo", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("a"));
  const wait = deferred<Outcome>();
  history.recordInteriorStep(
    run.step("b", {
      redo: async () => {
        run.events.push("redo:b");
        return wait.promise;
      },
    }),
  );
  assert.equal(await history.undo(), true);
  assert.equal(history.canRedo, true);
  const running = history.redo();
  await flush();
  history.recordInteriorStep(run.step("c"));
  wait.resolve(true);
  assert.equal(await running, true);
  assert.equal(history.canRedo, false);
  assert.equal(await history.undo(), true);
  assert.equal(run.events.at(-1), "undo:c");
  assert.equal(await history.undo(), true);
  assert.equal(run.events.at(-1), "undo:b");
  assert.equal(await history.undo(), true);
  assert.equal(run.events.at(-1), "undo:a");
});

test("enqueue retain false removes a definitely refused batch and lets the queue continue", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const refused = run.writes().enqueue([patchOp()], null, run.frameId, "Board", { retain: false });
  await waitFor(() => probe.puts.length === 1, "retain false write sent");
  probe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "frame_locked" }, 409));
  assert.equal(await refused.settled, false);
  assert.equal(run.writes().status !== "error", true);
  assert.equal(interiorChannel(run.artifactId).failed, null);
  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "queue continues after refused undo write");
  probe.puts[1]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  assert.equal(await next.settled, true);
});

test("interior helper reports conflict when a refused undo finds the value changed and false for another refusal", async () => {
  const queue: {
    html: string;
    ops: ArtboardOp[];
    options: unknown[];
    replies: Deferred<boolean>[];
    waitForFrame: () => Promise<boolean>;
    enqueue: (
      ops: readonly ArtboardOp[],
      fallback?: readonly ArtboardOp[] | null,
      frameId?: string,
      name?: string,
      options?: unknown,
    ) => { settled: Promise<boolean> };
    htmlOf: () => string;
  } = {
    html: HTML.replace("color: #111111", "color: #222222"),
    ops: [],
    options: [],
    replies: [],
    waitForFrame: async () => true,
    enqueue: (ops, _fallback, _frameId, _name, options) => {
      queue.ops.push(...ops);
      queue.options.push(options);
      const reply = deferred<boolean>();
      queue.replies.push(reply);
      return { settled: reply.promise };
    },
    htmlOf: () => queue.html,
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
  });
  const undoRun = step.undo();
  await flush();
  queue.html = HTML.replace("color: #111111", "color: #333333");
  queue.replies[0]?.resolve(false);
  assert.equal(await undoRun, "conflict");

  queue.html = HTML.replace("color: #111111", "color: #222222");
  const secondRun = step.undo();
  await flush();
  queue.replies[1]?.resolve(false);
  assert.equal(await secondRun, false);
  assert.equal(
    queue.options.every((entry) => (entry as { retain?: boolean } | undefined)?.retain === false),
    true,
  );
});

test("a retained rejected batch stays unresolved until its retry succeeds and emits only once", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const writes = run.writes();
  const result = writes.enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "rejected retained write sent");
  probe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "frame_locked" }, 409));
  await flush();
  assert.equal(settled, undefined);
  assert.equal(events.length, 0);
  const retryRun = writes.retry();
  await waitFor(() => probe.states.length === 1, "retry reads state");
  probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
  await waitFor(() => probe.puts.length === 2, "retry sends the batch again");
  probe.puts[1]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  await retryRun;
  await waitFor(() => settled !== undefined, "retried write settled");
  assert.equal(settled, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
});

test("refreshPick does not change the on-screen base and the fetched digest is used only for one undo batch", async () => {
  const newerHtml = HTML.replace("width: 10px", "width: 30px");
  const newerDigest = sceneArtboardDigest(newerHtml);
  const reloads: number[] = [];
  const run = mountWrites({ retryRemote: () => reloads.push(1) });
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).includes("/pick"))
      return json({ frameId: "board", revisionId: null, htmlSha256: newerDigest, nonce: "n1", html: newerHtml });
    return json({ error: "not_found" }, 404);
  }) as typeof fetch;
  const refreshed = await run.writes().refreshPick?.(run.frameId);
  assert.equal(refreshed?.html, newerHtml);
  assert.equal(refreshed?.digest, newerDigest);
  assert.equal(refreshed?.mismatch, true);
  assert.equal(run.writes().htmlOf(run.frameId), HTML);
  run.writes().reloadRemote?.(run.frameId);
  assert.equal(reloads.length, 1);
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const normal = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "normal edit after refresh sent");
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
  probe.puts[0]?.reply.resolve(json({ error: "stale_artboard", currentSeq: 5, currentHtmlDigest: newerDigest }, 409));
  await waitFor(() => probe.states.length === 1, "conflict state read");
  probe.states[0]?.reply.resolve(json({ seq: 5, htmlDigest: newerDigest, opApplied: false }));
  await normal.settled;
  assert.equal(reloads.length, 1);
});

test("helper uses the refreshed digest for its one undo batch and requests the remote reload afterwards", async () => {
  const newerHtml = HTML.replace("color: #111111", "color: #222222").replace("width: 10px", "width: 30px");
  const newerDigest = sceneArtboardDigest(newerHtml);
  const reloads: number[] = [];
  let receivedOptions: unknown;
  let capturedOps: ArtboardOp[] = [];
  const queue = {
    html: newerHtml,
    waitForFrame: async () => true,
    refreshPick: async () => ({ html: newerHtml, digest: newerDigest, mismatch: true }),
    reloadRemote: () => reloads.push(1),
    htmlOf: () => newerHtml,
    enqueue: (
      ops: readonly ArtboardOp[],
      _fallback?: readonly ArtboardOp[] | null,
      _frameId?: string,
      _name?: string,
      options?: unknown,
    ) => {
      capturedOps = [...ops];
      receivedOptions = options;
      return { settled: Promise.resolve(true) };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
  });
  const undoRun = step.undo();
  await flush();
  assert.equal(step.frameId, "board");
  assert.equal((receivedOptions as { retain?: boolean } | undefined)?.retain, false);
  assert.equal((receivedOptions as { baseDigest?: string } | undefined)?.baseDigest, newerDigest);
  assert.equal(capturedOps.length, 1);
  assert.equal(await undoRun, true);
  assert.equal(reloads.length, 1);
});

test("rebaseHistory keeps the identity of a running scene step", async () => {
  const lock = deferred<boolean>();
  const run = mountHistory({
    scene: sceneOf({ name: "s0", locked: true }),
    prepareFrameLock: () => lock.promise,
  });
  const history = run.history();
  history.editScene(sceneOf({ name: "s1", x: 1 }));
  const running = history.undo();
  await flush();
  history.rebaseHistory((scene) => sceneOf({ name: scene.frames[0]?.name ?? "s", x: 5 }));
  lock.resolve(true);
  assert.equal(await running, true);
  assert.equal(run.updates.at(-1), "s0:5");
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
});

test("a locked artboard shows only the lock notice and old versions or read-only editors show none", async () => {
  const lockedRun = mountHistory();
  const locked = lockedRun.history();
  locked.recordInteriorStep(lockedRun.step("locked"));
  lockedRun.state.scene = sceneOf({ locked: true });
  assert.equal(await locked.undo(), false);
  assert.equal(locked.historyNotice, null);
  assert.equal(lockedRun.lockNotices.length, 1);
  assert.equal(locked.canUndo, true);

  const old = mountHistory({ sceneWrites: true, editableVersion: false });
  old.history().recordInteriorStep(old.step("old"));
  assert.equal(await old.history().undo(), false);
  assert.equal(old.history().historyNotice, null);
  assert.equal(old.history().canUndo, true);
  assert.equal(old.events.length, 0);
  canvasHookRuntime.unmount();

  const readOnly = mountHistory({ sceneWrites: true, readOnly: true });
  readOnly.history().recordInteriorStep(readOnly.step("read-only"));
  assert.equal(await readOnly.history().undo(), false);
  assert.equal(readOnly.history().historyNotice, null);
  assert.equal(readOnly.history().canUndo, true);
  assert.equal(readOnly.events.length, 0);
});

test("useInteriorSession does not expose the removed onBatchSettled input", () => {
  const text = readFileSync(
    new URL("../apps/dashboard/src/canvas/hooks/useInteriorSession.ts", import.meta.url),
    "utf8",
  );
  assert.equal(text.includes("onBatchSettled"), false);
});

test("channel.sent forgets a batch when it settles and a throwing callback is reported once", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "final write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  assert.equal(await result.settled, true);
  assert.equal(interiorChannel(run.artifactId).sent.size, 0);

  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  const throwing = mountWrites({
    onBatchSettled: () => {
      throw new Error("callback");
    },
  });
  const throwingProbe = fetchProbe();
  globalThis.fetch = throwingProbe.fetch as typeof fetch;
  const throwingResult = throwing.writes().enqueue([patchOp()], null, throwing.frameId, "Board");
  await waitFor(() => throwingProbe.puts.length === 1, "throwing callback write sent");
  throwingProbe.puts[0]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, applied: 1 }));
  assert.equal(await throwingResult.settled, true);
  assert.equal(logged.length, 1);
});

test("editing queue content uses editArtboardHtml to keep other remote properties", () => {
  const html = HTML.replace("width: 10px", "width: 30px").replace("color: #111111", "color: #111111");
  const applied = editArtboardHtml({
    html,
    expectedHtmlDigest: sceneArtboardDigest(html),
    ops: [
      {
        kind: "patch",
        nodeId: LOGIN,
        ops: [{ kind: "inline-style", name: "color", value: "#222222" }],
      },
    ],
    maxBytes: 1_048_576,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.ok && applied.html.includes("width: 30px"), true);
  assert.equal(interiorChannel("unused-artifact").batches.length, 0);
});
