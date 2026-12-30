import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { applyArtboardOps } from "@artiflow/domain/artboard-ops";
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
import { pickBodyOf } from "./helpers/artboard-pick.ts";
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
const LATER_DIGEST = sceneArtboardDigest(HTML.replace("width: 10px", "width: 40px"));

type Outcome = boolean | "conflict";

type InteriorStep = {
  readonly frameId: string;
  readonly undo: () => Promise<Outcome>;
  readonly redo: () => Promise<Outcome>;
  readonly settled?: Promise<boolean>;
  readonly forget?: () => void;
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

type WriteOutcome = "saved" | "conflict" | "dropped";

type EnqueueOptions = {
  readonly retain?: boolean;
  readonly baseDigest?: string;
  readonly baseHtml?: string | null;
  readonly restores?: string;
  readonly recorded?: boolean;
};

type EnqueueResult = {
  readonly settled: Promise<boolean>;
  readonly outcome?: Promise<WriteOutcome>;
  readonly digest?: Promise<string | null>;
};

type Writes = {
  readonly status: string;
  readonly code: string | null;
  readonly notice: string | null;
  readonly failedEdit?: string | null;
  readonly holdsEdits?: boolean;
  readonly enqueue: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: EnqueueOptions,
  ) => EnqueueResult;
  readonly bindPick: (frameId: string, htmlSha256: string | null, html?: string | null) => void;
  readonly bound?: (frameId: string) => boolean;
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly retry: () => Promise<void>;
  readonly resolvePending: () => Promise<"none" | "settled" | "refused" | "unresolved">;
  readonly reset: () => void;
  readonly dropRemoved: (htmlOf: (frameId: string) => string | null) => boolean;
  readonly confirmFailed: () => Promise<"landed" | "absent" | "unknown">;
  readonly sourceOf: (frameId: string) => string | null;
  readonly pendingStructureHtmlOf: (frameId: string, sceneHtml: string | null) => string | null;
  readonly forgetLineage?: (frameId: string) => void;
};

type BatchEvent = {
  readonly opId: string;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseDigest: string;
  readonly source: string | null;
  readonly result: "saved" | "dropped";
  readonly reason?: "conflict" | "refused" | "removed" | "reset";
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

const fetchProbe = (options: { readonly pick?: "deferred" } = {}) => {
  const puts: { call: FetchCall; reply: Deferred<Response> }[] = [];
  const states: { call: FetchCall; reply: Deferred<Response> }[] = [];
  const picks: { call: FetchCall; reply: Deferred<Response> }[] = [];
  const controller = {
    puts,
    states,
    picks,
    fetch: (input: unknown, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? "GET";
      const url = String(input);
      const body = init?.body === undefined ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
      if (method === "PUT") {
        const reply = deferred<Response>();
        puts.push({ call: { url, method, body }, reply });
        return reply.promise;
      }
      if (url.includes("/pick")) {
        if (options.pick === "deferred") {
          const reply = deferred<Response>();
          picks.push({ call: { url, method, body }, reply });
          return reply.promise;
        }
        return Promise.resolve(json({ error: "not_found" }, 404));
      }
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
    bind?: boolean;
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
  if (options.bind !== false) {
    const pick = pickBodyOf({ frameId, html });
    writes().bindPick(frameId, pick.htmlSha256, pick.html);
  }
  return {
    artifactId,
    frameId,
    html,
    frame,
    writes,
    state,
    props: () => canvasHookRuntime.props as Record<string, unknown>,
    update: (patch: Record<string, unknown>) => {
      canvasHookRuntime.props = { ...(canvasHookRuntime.props as Record<string, unknown>), ...patch };
      canvasHookRuntime.render();
    },
  };
};

const mountWritesHistory = (
  options: {
    frameId?: string;
    html?: string;
    onBatchSettled?: (event: BatchEvent) => void;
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
  };
  const Harness = (given: Record<string, unknown>) => {
    const writes = useInteriorWrites(given);
    const history = useSceneHistory({
      session: given.session,
      scene: (given.session as { current: { state: { scene: Scene } } }).current.state.scene,
      sceneWrites: true,
      selectedNode: null,
      update: (next: Scene) => {
        (given.session as { current: { state: { scene: Scene } } }).current.state.scene = next;
      },
    });
    return { writes, history };
  };
  canvasHookRuntime.mount(Harness as never, props);
  const view = () => canvasHookRuntime.value as { readonly writes: Writes; readonly history: History };
  return {
    artifactId,
    frameId,
    html,
    frame,
    state,
    writes: () => view().writes,
    history: () => view().history,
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

const patchOp = (nodeId = LOGIN, value: string | null = "#222222"): ArtboardOp => ({
  kind: "patch",
  nodeId,
  ops: [{ kind: "inline-style", name: "color", value }],
});

const textOp = (value = "Bye"): ArtboardOp => ({
  kind: "patch",
  nodeId: LOGIN,
  ops: [{ kind: "text", value }],
});

const insertOp = (): ArtboardOp => ({ kind: "insert", anchorId: LOGIN, position: "after", piece: "text" });

const removeOp = (nodeId = LOGIN): ArtboardOp => ({ kind: "remove", nodeId });

const applyTo = (html: string, ops: readonly ArtboardOp[]): { readonly html: string; readonly digest: string } => {
  const applied = applyArtboardOps(html, ops);
  assert.equal(applied.rejection, null, `ops apply cleanly: ${JSON.stringify(applied.rejection)}`);
  return { html: applied.html, digest: sceneArtboardDigest(applied.html) };
};

const plainHtml = (): string => "<!doctype html><html><body><main><p>Hi</p></main></body></html>";

const exactOf = (artifactId: string, frameId: string, digest: string): string | null =>
  interiorChannel(artifactId).exact.get(`${frameId}\u0000${digest}`) ?? null;

const writtenDigestOf = (artifactId: string, frameId: string): string | null =>
  interiorChannel(artifactId).written.get(frameId)?.to ?? null;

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
  assert.equal(await history.undo(), "conflict");
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice?.discard, true);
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

test("interior helper sends fixed-base undo and redo and follows their outcomes", async () => {
  const editedDigest = sceneArtboardDigest(HTML.replace("color: #111111", "color: #222222"));
  const beforeDigest = sceneArtboardDigest(HTML);
  const queue = {
    wait: true,
    ops: [] as ArtboardOp[],
    options: [] as (EnqueueOptions | undefined)[],
    replies: [] as Deferred<boolean>[],
    outcomes: [] as Deferred<WriteOutcome>[],
    digests: [] as Deferred<string | null>[],
    waitForFrame: async () => queue.wait,
    enqueue: (
      ops: readonly ArtboardOp[],
      _fallback?: unknown,
      _frameId?: unknown,
      _name?: unknown,
      options?: EnqueueOptions,
    ) => {
      const reply = deferred<boolean>();
      const outcome = deferred<WriteOutcome>();
      const digest = deferred<string | null>();
      queue.ops.push(...ops);
      queue.options.push(options);
      queue.replies.push(reply);
      queue.outcomes.push(outcome);
      queue.digests.push(digest);
      return { settled: reply.promise, outcome: outcome.promise, digest: digest.promise };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
    digest: Promise.resolve(editedDigest),
    beforeDigest,
  });
  const undoRun = step.undo();
  await flush();
  assert.deepEqual(queue.ops, [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
  ]);
  assert.equal(queue.options[0]?.baseDigest, editedDigest);
  assert.equal(queue.options[0]?.restores, beforeDigest);
  queue.digests[0]?.resolve(beforeDigest);
  queue.outcomes[0]?.resolve("saved");
  queue.replies[0]?.resolve(true);
  assert.equal(await undoRun, true);

  const redoRun = step.redo();
  await flush();
  assert.equal(queue.ops.length, 2);
  assert.deepEqual(queue.ops[1], {
    kind: "patch",
    nodeId: LOGIN,
    ops: [{ kind: "inline-style", name: "color", value: "#222222" }],
  });
  assert.equal(queue.options[1]?.baseDigest, beforeDigest);
  assert.equal(queue.options[1]?.restores, editedDigest);
  queue.outcomes[1]?.resolve("conflict");
  queue.replies[1]?.resolve(false);
  assert.equal(await redoRun, "conflict");

  const thirdRun = step.undo();
  await flush();
  queue.outcomes[2]?.resolve("conflict");
  queue.replies[2]?.resolve(false);
  assert.equal(await thirdRun, "conflict");

  queue.wait = false;
  assert.equal(await step.undo(), false);
});

test("interior helper waits for the artboard and a remote change of another property ends the undo in conflict", async () => {
  const editedDigest = sceneArtboardDigest(HTML.replace("Hi", "After"));
  const queue = {
    wait: true,
    ops: [] as ArtboardOp[],
    replies: [] as Deferred<boolean>[],
    outcomes: [] as Deferred<WriteOutcome>[],
    waitForFrame: async () => queue.wait,
    enqueue: (ops: readonly ArtboardOp[]) => {
      const reply = deferred<boolean>();
      const outcome = deferred<WriteOutcome>();
      queue.ops.push(...ops);
      queue.replies.push(reply);
      queue.outcomes.push(outcome);
      return { settled: reply.promise, outcome: outcome.promise };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "text",
    before: "Before",
    after: "After",
    queue,
    digest: Promise.resolve(editedDigest),
  });
  const undoRun = step.undo();
  await flush();
  assert.deepEqual(queue.ops, [{ kind: "patch", nodeId: LOGIN, ops: [{ kind: "text", value: "Before" }] }]);
  queue.outcomes[0]?.resolve("conflict");
  queue.replies[0]?.resolve(false);
  assert.equal(await undoRun, "conflict");
  assert.equal(queue.ops.length, 1);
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
  probe.states[0]?.reply.resolve(
    json({ seq: 6, htmlDigest: MOVED, opSeq: 6, opHtmlDigest: MOVED, opApplied: true, removed: { untouched: true } }),
  );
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

test("confirmFailed reports absent without a state read for no batch, an unsent batch or a definite answer", async () => {
  const noBatch = mountWrites();
  const noBatchProbe = fetchProbe();
  globalThis.fetch = noBatchProbe.fetch as typeof fetch;
  assert.equal(await noBatch.writes().confirmFailed(), "absent");
  assert.equal(noBatchProbe.puts.length, 0);
  assert.equal(noBatchProbe.states.length, 0);
  releaseInteriorChannel(noBatch.artifactId);
  artifacts.splice(artifacts.indexOf(noBatch.artifactId), 1);
  canvasHookRuntime.unmount();

  const unsent = mountWrites();
  const unsentProbe = fetchProbe();
  globalThis.fetch = unsentProbe.fetch as typeof fetch;
  const unsentSession = unsent.props().session as { current: { savedBase?: Scene } };
  unsentSession.current.savedBase = {
    ...(unsentSession.current.savedBase as Scene),
    frames: (unsentSession.current.savedBase as Scene).frames.map((entry) => ({ ...entry, locked: true })),
  };
  unsent.writes().enqueue([patchOp()], null, unsent.frameId, "Board");
  await waitFor(() => unsent.writes().status === "error", "unsent batch kept");
  assert.notEqual(unsent.writes().failedEdit, null);
  assert.equal(await unsent.writes().confirmFailed(), "absent");
  assert.equal(unsentProbe.puts.length, 0);
  assert.equal(unsentProbe.states.length, 0);
  releaseInteriorChannel(unsent.artifactId);
  artifacts.splice(artifacts.indexOf(unsent.artifactId), 1);
  canvasHookRuntime.unmount();

  for (const answer of [
    { label: "rejected", body: { error: "edit_rejected", reason: "frame_locked" }, status: "error", states: 0 },
    {
      label: "conflict",
      body: { error: "stale_artboard", currentSeq: 2, currentHtmlDigest: MOVED },
      status: "conflict",
      states: 1,
    },
  ] as const) {
    const run = mountWrites();
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${answer.label} write sent`);
    probe.puts[0]?.reply.resolve(json(answer.body, 409));
    if (answer.states > 0) {
      await waitFor(() => probe.states.length === answer.states, `${answer.label} write reads state`);
      probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
    }
    await waitFor(() => run.writes().status === answer.status, `${answer.label} failure kept`);
    const statesBefore = probe.states.length;
    assert.equal(await run.writes().confirmFailed(), "absent");
    assert.equal(probe.puts.length, 1);
    assert.equal(probe.states.length, statesBefore);
    releaseInteriorChannel(run.artifactId);
    artifacts.splice(artifacts.indexOf(run.artifactId), 1);
    canvasHookRuntime.unmount();
  }
});

test("confirmFailed settles an applied lost deletion once before settled resolves without sending a PUT", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const writes = run.writes();
  const removed = applyTo(HTML, [removeOp()]);
  const result = writes.enqueue([removeOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  let eventsAtSettle = -1;
  void result.settled.then((value) => {
    settled = value;
    eventsAtSettle = events.length;
  });
  await waitFor(() => probe.puts.length === 1, "lost deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "lost deletion kept");
  const confirmed = run.writes().confirmFailed();
  await waitFor(() => probe.states.length === 1, "confirm asks state");
  assert.equal(probe.puts.length, 1);
  probe.states[0]?.reply.resolve(
    json({
      seq: 9,
      htmlDigest: LATER_DIGEST,
      opSeq: 5,
      opHtmlDigest: removed.digest,
      opApplied: true,
      removed: { [LOGIN]: true },
    }),
  );
  assert.equal(await confirmed, "landed");
  await waitFor(() => settled === true, "landed deletion settled");
  assert.equal(run.state.seq, 5, "the sequence stops at the operation's own sequence");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.opId, probe.puts[0]?.call.body?.opId);
  assert.equal(events[0]?.htmlDigest, removed.digest);
  assert.deepEqual(events[0]?.removed, { [LOGIN]: true });
  assert.equal(eventsAtSettle, 1);
  assert.equal(probe.puts.length, 1);
  assert.equal(probe.states.length, 1);
  assert.equal(run.writes().failedEdit ?? null, null);
  assert.equal(run.writes().status, "saved");
});

test("confirmFailed reports absent when state says not applied and unknown when the receipt is missing", async () => {
  for (const outcome of ["absent", "unknown"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const writes = run.writes();
    const failedOpId = () => String(probe.puts[0]?.call.body?.opId);
    writes.enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${outcome} write sent`);
    probe.puts[0]?.reply.reject(new Error("network"));
    await waitFor(() => run.writes().failedEdit !== null, `${outcome} failure kept`);
    const confirmed = run.writes().confirmFailed();
    await waitFor(() => probe.states.length === 1, `${outcome} confirm asks state`);
    assert.equal(probe.puts.length, 1);
    if (outcome === "absent") probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
    else probe.states[0]?.reply.resolve(new Response("unavailable", { status: 503 }));
    assert.equal(await confirmed, outcome);
    await flush();
    assert.equal(events.length, 0);
    assert.equal(probe.puts.length, 1);
    assert.equal(probe.states.length, 1);
    assert.equal(run.writes().status, "error");
    assert.equal(run.writes().code, "network");
    assert.equal(run.writes().failedEdit, failedOpId());
    releaseInteriorChannel(run.artifactId);
    artifacts.splice(artifacts.indexOf(run.artifactId), 1);
    canvasHookRuntime.unmount();
  }
});

test("confirmFailed shares an in-flight retry and reads state only once", async () => {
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
  await waitFor(() => probe.puts.length === 1, "retry deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "retry failure kept");
  const retryRun = run.writes().retry();
  await waitFor(() => probe.states.length === 1, "retry reads state");
  const confirmed = run.writes().confirmFailed();
  await flush();
  assert.equal(probe.states.length, 1);
  assert.equal(probe.puts.length, 1);
  probe.states[0]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, opSeq: 4, opHtmlDigest: MOVED, opApplied: true }));
  await retryRun;
  assert.equal(await confirmed, "landed");
  await waitFor(() => settled === true, "shared retry settled");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(probe.puts.length, 1);
  assert.equal(probe.states.length, 1);
});

test("confirmFailed changes nothing when the channel resets while waiting", async () => {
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
  await waitFor(() => probe.puts.length === 1, "reset write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "reset failure kept");
  const confirmed = run.writes().confirmFailed();
  await waitFor(() => probe.states.length === 1, "reset confirm asks state");
  run.writes().reset();
  probe.states[0]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, opSeq: 3, opHtmlDigest: MOVED, opApplied: true }));
  assert.equal(await confirmed, "unknown");
  await flush();
  assert.equal(events.length, 0);
  assert.equal(settled, undefined);
  assert.equal(run.writes().status, "idle");
  assert.equal(run.writes().failedEdit ?? null, null);
  assert.equal(probe.puts.length, 1);
  assert.equal(interiorChannel(run.artifactId).written.has(run.frameId), false);
});

test("confirmFailed sends the next queued edit after a landed deletion", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const writes = run.writes();
  const removed = applyTo(HTML, [removeOp()]);
  const first = writes.enqueue([removeOp()], null, run.frameId, "Board");
  let firstSettled: boolean | undefined;
  void first.settled.then((value) => {
    firstSettled = value;
  });
  await waitFor(() => probe.puts.length === 1, "first deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "first deletion kept");
  const second = writes.enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  let secondSettled: boolean | undefined;
  void second.settled.then((value) => {
    secondSettled = value;
  });
  await flush();
  assert.equal(probe.puts.length, 1);
  const confirmed = run.writes().confirmFailed();
  await waitFor(() => probe.states.length === 1, "queued confirm asks state");
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: removed.digest, opApplied: true }),
  );
  assert.equal(await confirmed, "landed");
  await waitFor(() => probe.puts.length === 2, "next queued edit sent after landed");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, removed.digest);
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, 5);
  probe.puts[1]?.reply.resolve(json({ seq: 6, htmlDigest: MOVED, applied: 1 }));
  await waitFor(() => firstSettled === true && secondSettled === true, "both writes settled");
  assert.equal(events.length, 2);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.opId, probe.puts[0]?.call.body?.opId);
  assert.equal(events[1]?.result, "saved");
  assert.equal(probe.puts.length, 2);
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
  assert.deepEqual(
    parseInteriorWriteStateValue({
      seq: 1,
      htmlDigest: DIGEST,
      opSeq: 1,
      opHtmlDigest: MOVED,
      opApplied: true,
    }),
    {
      seq: 1,
      htmlDigest: DIGEST,
      opSeq: 1,
      opHtmlDigest: MOVED,
      opApplied: true,
    },
  );
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 1, htmlDigest: DIGEST, opApplied: true }), {
    seq: 1,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: true,
  });
  assert.deepEqual(parseInteriorWriteStateValue({ seq: 1, htmlDigest: DIGEST, opApplied: false, removed: null }), {
    seq: 1,
    htmlDigest: DIGEST,
    opSeq: null,
    opHtmlDigest: null,
    opApplied: false,
    removed: null,
  });
});

test("a helper edit waits for the server confirmation and reports a failed write as false", async () => {
  const editedDigest = sceneArtboardDigest(HTML.replace("color: #111111", "color: #222222"));
  const queue = {
    ops: [] as ArtboardOp[],
    replies: [] as Deferred<boolean>[],
    outcomes: [] as Deferred<WriteOutcome>[],
    waitForFrame: async () => true,
    enqueue: (ops: readonly ArtboardOp[]) => {
      const reply = deferred<boolean>();
      const outcome = deferred<WriteOutcome>();
      queue.ops.push(...ops);
      queue.replies.push(reply);
      queue.outcomes.push(outcome);
      return { settled: reply.promise, outcome: outcome.promise };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
    digest: Promise.resolve(editedDigest),
  });
  const undoRun = step.undo();
  await flush();
  queue.outcomes[0]?.resolve("dropped");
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

test("interior helper reports conflict for a conflict outcome and false for a dropped one", async () => {
  const editedDigest = sceneArtboardDigest(HTML.replace("color: #111111", "color: #222222"));
  const queue: {
    ops: ArtboardOp[];
    options: unknown[];
    replies: Deferred<boolean>[];
    outcomes: Deferred<WriteOutcome>[];
    waitForFrame: () => Promise<boolean>;
    enqueue: (
      ops: readonly ArtboardOp[],
      fallback?: readonly ArtboardOp[] | null,
      frameId?: string,
      name?: string,
      options?: unknown,
    ) => { settled: Promise<boolean>; outcome: Promise<WriteOutcome> };
  } = {
    ops: [],
    options: [],
    replies: [],
    outcomes: [],
    waitForFrame: async () => true,
    enqueue: (ops, _fallback, _frameId, _name, options) => {
      queue.ops.push(...ops);
      queue.options.push(options);
      const reply = deferred<boolean>();
      const outcome = deferred<WriteOutcome>();
      queue.replies.push(reply);
      queue.outcomes.push(outcome);
      return { settled: reply.promise, outcome: outcome.promise };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
    digest: Promise.resolve(editedDigest),
  });
  const undoRun = step.undo();
  await flush();
  queue.outcomes[0]?.resolve("conflict");
  queue.replies[0]?.resolve(false);
  assert.equal(await undoRun, "conflict");

  const secondRun = step.undo();
  await flush();
  queue.outcomes[1]?.resolve("dropped");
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

test("bindPick takes the exact HTML from the scene and keeps the pick HTML only as the shown source", () => {
  const newerHtml = HTML.replace("width: 10px", "width: 30px");
  const newerDigest = sceneArtboardDigest(newerHtml);
  const run = mountWrites();
  const newerFrame = { ...run.frame, html: newerHtml } as SceneFrame;
  run.state.scene = { ...run.state.scene, frames: [newerFrame] };
  run.update({ frame: newerFrame, frameOf: (id: string) => (id === run.frameId ? newerFrame : null) });
  const pick = pickBodyOf({ frameId: run.frameId, html: newerHtml });
  assert.notEqual(pick.html, newerHtml);
  assert.equal(pick.htmlSha256, newerDigest);
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  const channel = interiorChannel(run.artifactId);
  assert.equal(channel.written.get(run.frameId), undefined);
  assert.equal(channel.exact.get(`${run.frameId}\u0000${newerDigest}`), newerHtml);
  assert.equal(channel.sources.get(newerDigest), pick.html);
});

test("an edit made before the first artboard read waits for it and then saves with the read digest", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.picks.length === 1, "first read requested");
  assert.equal(probe.puts.length, 0, "nothing is sent before the read answers");
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  await waitFor(() => probe.puts.length === 1, "edit sent after the first read");
  const edited = applyTo(HTML, [patchOp()]);
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await waitFor(() => settled !== undefined, "edit settled");
  assert.equal(settled, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.baseDigest, DIGEST);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
});

test("two edits made during the first read are sent in order and both settle", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const firstOp = patchOp(LOGIN, "#222222");
  const secondOp = patchOp(LOGIN, "#333333");
  const first = run.writes().enqueue([firstOp], null, run.frameId, "Board");
  const second = run.writes().enqueue([secondOp], null, run.frameId, "Board");
  let firstSettled: boolean | undefined;
  let secondSettled: boolean | undefined;
  void first.settled.then((value) => {
    firstSettled = value;
  });
  void second.settled.then((value) => {
    secondSettled = value;
  });
  await waitFor(() => probe.picks.length === 1, "first read requested");
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  await waitFor(() => probe.puts.length === 1, "first edit sent");
  assert.deepEqual(probe.puts[0]?.call.body?.ops, [firstOp]);
  const editedFirst = applyTo(HTML, [firstOp]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: editedFirst.digest, applied: 1 }));
  await waitFor(() => probe.puts.length === 2, "second edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, editedFirst.digest);
  assert.deepEqual(probe.puts[1]?.call.body?.ops, [secondOp]);
  const editedSecond = applyTo(editedFirst.html, [secondOp]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: editedSecond.digest, applied: 1 }));
  await waitFor(() => firstSettled !== undefined && secondSettled !== undefined, "both edits settled");
  assert.equal(firstSettled, true);
  assert.equal(secondSettled, true);
  assert.deepEqual(
    events.map((event) => event.ops),
    [[firstOp], [secondOp]],
  );
  assert.equal(probe.picks.length, 1, "both edits share the first read");
});

test("a late first read answer never replaces a newer digest and the waiting edit conflicts", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.picks.length === 1, "first read requested");
  const newerHtml = HTML.replace("color: #111111", "color: #444444");
  const newerDigest = sceneArtboardDigest(newerHtml);
  interiorChannel(run.artifactId).written = new Map([[run.frameId, { from: DIGEST, to: newerDigest }]]);
  const newerPick = pickBodyOf({ frameId: run.frameId, html: newerHtml });
  run.writes().bindPick(run.frameId, newerPick.htmlSha256, newerPick.html);
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  const done = await resultOf(result, "late answer edit settled");
  assert.equal(done.settled, false);
  assert.equal(done.outcome, "conflict");
  assert.equal(probe.puts.length, 0, "nothing is sent on a newer base");
  assert.equal(run.writes().status, "conflict");
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), newerDigest, "the newer digest stays");
  assert.equal(interiorChannel(run.artifactId).exact.get(`${run.frameId}\u0000${DIGEST}`), HTML);
  assert.equal(interiorChannel(run.artifactId).exact.get(`${run.frameId}\u0000${newerDigest}`), undefined);
  assert.equal(events.at(-1)?.reason, "conflict");
});

test("a foreign pick after an own write keeps the shown base and asks for the remote scene once", async () => {
  let remote = 0;
  const run = mountWrites({
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const first = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "own write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(first, "own write settled")).outcome, "saved");
  const channel = interiorChannel(run.artifactId);
  const foreignHtml = HTML.replace("Hi", "Theirs");
  const foreignDigest = sceneArtboardDigest(foreignHtml);
  const pick = pickBodyOf({ frameId: run.frameId, html: foreignHtml });
  const before = {
    written: [...channel.written.entries()],
    sources: [...channel.sources.entries()],
    exact: [...channel.exact.entries()],
    reloadVersions: [...channel.reloadVersions.entries()],
  };
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  assert.equal(remote, 1, "the remote scene is asked once for the foreign digest");
  assert.deepEqual([...channel.written.entries()], before.written);
  assert.deepEqual([...channel.sources.entries()], before.sources);
  assert.deepEqual([...channel.exact.entries()], before.exact);
  assert.deepEqual([...channel.reloadVersions.entries()], before.reloadVersions);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
  assert.equal(run.writes().bound?.(run.frameId), true);
  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest, "the next edit keeps the shown base");
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, run.state.seq);
  probe.puts[1]?.reply.resolve(json({ error: "stale_artboard", currentSeq: 4, currentHtmlDigest: foreignDigest }, 409));
  await waitFor(() => probe.states.length === 1, "next edit reads state");
  probe.states[0]?.reply.resolve(json({ seq: 4, htmlDigest: foreignDigest, opApplied: false }));
  assert.equal((await resultOf(next, "next edit conflicts")).outcome, "conflict");
});

test("a foreign pick without an own write leaves the base and asks for the remote scene once", async () => {
  let remote = 0;
  const run = mountWrites({
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const channel = interiorChannel(run.artifactId);
  const foreignHtml = HTML.replace("Hi", "Theirs");
  const foreignDigest = sceneArtboardDigest(foreignHtml);
  const pick = pickBodyOf({ frameId: run.frameId, html: foreignHtml });
  const before = {
    written: [...channel.written.entries()],
    sources: [...channel.sources.entries()],
    exact: [...channel.exact.entries()],
  };
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  assert.equal(remote, 1);
  assert.deepEqual([...channel.written.entries()], before.written);
  assert.deepEqual([...channel.sources.entries()], before.sources);
  assert.deepEqual([...channel.exact.entries()], before.exact);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), null);
  assert.equal(run.writes().bound?.(run.frameId), true);
  const next = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "edit sent");
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST, "the edit uses the shown base");
  probe.puts[0]?.reply.resolve(json({ error: "stale_artboard", currentSeq: 3, currentHtmlDigest: foreignDigest }, 409));
  await waitFor(() => probe.states.length === 1, "edit reads state");
  probe.states[0]?.reply.resolve(json({ seq: 3, htmlDigest: foreignDigest, opApplied: false }));
  assert.equal((await resultOf(next, "edit conflicts")).outcome, "conflict");
});

test("a foreign pick while a write is pending leaves the pending base and asks for the remote scene once", async () => {
  let remote = 0;
  const run = mountWrites({
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const channel = interiorChannel(run.artifactId);
  const pending = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "pending write sent");
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
  const foreignHtml = HTML.replace("Hi", "Theirs");
  const pick = pickBodyOf({ frameId: run.frameId, html: foreignHtml });
  const before = {
    written: [...channel.written.entries()],
    sources: [...channel.sources.entries()],
    exact: [...channel.exact.entries()],
  };
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  assert.equal(remote, 1);
  assert.deepEqual([...channel.written.entries()], before.written);
  assert.deepEqual([...channel.sources.entries()], before.sources);
  assert.deepEqual([...channel.exact.entries()], before.exact);
  assert.equal(run.writes().bound?.(run.frameId), true);
  const edited = applyTo(HTML, [patchOp()]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(pending, "pending write settled")).outcome, "saved");
  assert.equal(probe.puts.length, 1);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
});

test("a pick with the own written digest binds that version", async () => {
  let remote = 0;
  const run = mountWrites({
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const first = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "own write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(first, "own write settled")).outcome, "saved");
  const pick = pickBodyOf({ frameId: run.frameId, html: edited.html });
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  assert.equal(remote, 0);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
  assert.equal(run.writes().bound?.(run.frameId), true);
  assert.equal(interiorChannel(run.artifactId).sources.get(edited.digest), pick.html);
  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest);
  const nextEdited = applyTo(edited.html, [patchOp(LOGIN, "#333333")]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: nextEdited.digest, applied: 1 }));
  assert.equal((await resultOf(next, "next edit settled")).outcome, "saved");
});

test("a pick after the session scene changes the html is accepted as the new base", async () => {
  let remote = 0;
  const run = mountWrites({
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const first = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "own write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(first, "own write settled")).outcome, "saved");
  const changedHtml = HTML.replace("width: 10px", "width: 30px");
  const changedDigest = sceneArtboardDigest(changedHtml);
  const changedFrame = { ...run.frame, html: changedHtml } as SceneFrame;
  run.state.scene = { ...run.state.scene, frames: [changedFrame] };
  run.update({ frame: changedFrame, frameOf: (id: string) => (id === run.frameId ? changedFrame : null) });
  const pick = pickBodyOf({ frameId: run.frameId, html: changedHtml });
  run.writes().bindPick(run.frameId, pick.htmlSha256, pick.html);
  assert.equal(remote, 0);
  assert.equal(run.writes().bound?.(run.frameId), true);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), null, "the old written version is cleared");
  assert.equal(exactOf(run.artifactId, run.frameId, changedDigest), changedHtml);
  assert.equal(interiorChannel(run.artifactId).sources.get(changedDigest), pick.html);
  const next = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, changedDigest, "the edit uses the new shown base");
  const nextEdited = applyTo(changedHtml, [patchOp()]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: nextEdited.digest, applied: 1 }));
  assert.equal((await resultOf(next, "next edit settled")).outcome, "saved");
});

test("a first pick read with a foreign digest conflicts without binding and asks for the remote scene once", async () => {
  let remote = 0;
  const run = mountWrites({
    bind: false,
    retryRemote: () => {
      remote += 1;
    },
  });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.picks.length === 1, "first read requested");
  const foreignHtml = HTML.replace("Hi", "Theirs");
  const foreignDigest = sceneArtboardDigest(foreignHtml);
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: foreignHtml })));
  const done = await resultOf(result, "foreign first read edit settled");
  assert.equal(done.settled, false);
  assert.equal(done.outcome, "conflict");
  assert.equal(probe.puts.length, 0);
  assert.equal(remote, 1);
  assert.equal(run.writes().bound?.(run.frameId), false);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), null);
  assert.equal(interiorChannel(run.artifactId).sources.has(foreignDigest), false);
  assert.equal(exactOf(run.artifactId, run.frameId, foreignDigest), null);
});

test("a remote change during the wait keeps the edit in conflict without sending it", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.picks.length === 1, "first read requested");
  const remoteHtml = HTML.replace("<main>", "<main><aside>remote</aside>");
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: remoteHtml })));
  const done = await resultOf(result, "remote change edit settled");
  assert.equal(done.settled, false);
  assert.equal(done.outcome, "conflict");
  assert.equal(probe.puts.length, 0, "nothing is sent over the remote change");
  assert.equal(run.writes().status, "conflict");
  assert.equal(run.writes().bound?.(run.frameId), false, "the remote digest is not bound as the base");
  assert.notEqual(run.writes().failedEdit, null, "the edit is kept as the failed edit");
  assert.equal(events.at(-1)?.result, "dropped");
  assert.equal(events.at(-1)?.reason, "conflict");
});

test("a lock, lost permission, removed artboard or reset during the wait sends nothing", async () => {
  const cases: readonly {
    readonly name: string;
    readonly change: (run: ReturnType<typeof mountWrites>) => void;
  }[] = [
    { name: "locked", change: (run) => (run.frame.locked = true) },
    { name: "permission", change: (run) => (run.state.status = "readonly") },
    {
      name: "removed",
      change: (run) => run.update({ frameOf: () => null, frame: null }),
    },
  ];
  for (const entry of cases) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe({ pick: "deferred" });
    globalThis.fetch = probe.fetch as typeof fetch;
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    let settled: boolean | undefined;
    void result.settled.then((value) => {
      settled = value;
    });
    await waitFor(() => probe.picks.length === 1, `${entry.name}: first read requested`);
    entry.change(run);
    probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: HTML })));
    await waitFor(() => settled !== undefined, `${entry.name}: edit settled`);
    assert.equal(settled, false, `${entry.name}: edit is given up`);
    assert.equal(probe.puts.length, 0, `${entry.name}: nothing is sent`);
    assert.equal(events.length, 0, `${entry.name}: no batch event`);
    assert.equal(run.writes().holdsEdits, false, `${entry.name}: no edit remains held`);
    releaseInteriorChannel(run.artifactId);
    artifacts.splice(artifacts.indexOf(run.artifactId), 1);
    canvasHookRuntime.unmount();
  }

  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.picks.length === 1, "reset: first read requested");
  run.writes().reset();
  await waitFor(() => settled !== undefined, "reset: edit settled");
  assert.equal(settled, false);
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: HTML })));
  await flush();
  assert.equal(probe.puts.length, 0);
  assert.equal(events.length, 0);
  assert.equal(run.writes().bound?.(run.frameId), false);
});

test("a failed first read keeps the edit and retry reads again and sends it once", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ bind: false, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.picks.length === 1, "first read requested");
  probe.picks[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().status === "error", "failed read keeps the edit in error");
  assert.equal(run.writes().code, "network");
  assert.equal(run.writes().holdsEdits, true);
  assert.equal(settled, undefined, "settled stays unresolved");
  assert.equal(probe.puts.length, 0);
  assert.equal(events.length, 0);
  const retryRun = run.writes().retry();
  await waitFor(() => probe.picks.length === 2, "retry reads again");
  probe.picks[1]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  await waitFor(() => probe.puts.length === 1, "retry sends the edit");
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
  const edited = applyTo(HTML, [patchOp()]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await retryRun;
  await waitFor(() => settled !== undefined, "retried edit settled");
  assert.equal(settled, true);
  assert.equal(probe.puts.length, 1, "the edit is sent once");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
});

test("undo of an edit made during the wait uses the confirmed digest", async () => {
  const run = mountWritesHistory();
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp(LOGIN, "#222222")], null, run.frameId, "Board", { recorded: true });
  const step = interiorEditHistoryStep({
    frameId: run.frameId,
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue: run.writes(),
    digest: result.digest,
    beforeDigest: DIGEST,
    settled: result.settled,
  });
  run.history().recordInteriorStep(step);
  await waitFor(() => probe.picks.length === 1, "first read requested");
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  await waitFor(() => probe.puts.length === 1, "edit during wait sent");
  const edited = applyTo(HTML, [patchOp(LOGIN, "#222222")]);
  assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await resultOf(result, "edit during wait settled");
  assert.equal(run.history().canUndo, true);
  const undoRun = run.history().undo();
  await waitFor(() => probe.puts.length === 2, "undo sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest, "undo bases on the confirmed digest");
  const undone = applyTo(edited.html, [patchOp(LOGIN, "#111111")]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: undone.digest, applied: 1 }));
  assert.equal(await undoRun, true);
});

test("history keeps the order of edits during the wait and drops only the step that settled false", async () => {
  const run = mountWritesHistory();
  const probe = fetchProbe({ pick: "deferred" });
  globalThis.fetch = probe.fetch as typeof fetch;
  const firstOp = patchOp(LOGIN, "#222222");
  const secondOp = patchOp(LOGIN, "#333333");
  const first = run.writes().enqueue([firstOp], null, run.frameId, "Board");
  const second = run.writes().enqueue([secondOp], null, run.frameId, "Board", { retain: false });
  run.history().recordInteriorStep(
    interiorEditHistoryStep({
      frameId: run.frameId,
      nodeId: LOGIN,
      kind: "property",
      before: { color: "#111111" },
      after: { color: "#222222" },
      queue: run.writes(),
      digest: first.digest,
      beforeDigest: DIGEST,
      settled: first.settled,
    }),
  );
  run.history().recordInteriorStep(
    interiorEditHistoryStep({
      frameId: run.frameId,
      nodeId: LOGIN,
      kind: "property",
      before: { color: "#222222" },
      after: { color: "#333333" },
      queue: run.writes(),
      digest: second.digest,
      beforeDigest: DIGEST,
      settled: second.settled,
    }),
  );
  await waitFor(() => probe.picks.length === 1, "first read requested");
  probe.picks[0]?.reply.resolve(json(pickBodyOf({ frameId: run.frameId, html: run.html })));
  await waitFor(() => probe.puts.length === 1, "first edit sent");
  assert.deepEqual(probe.puts[0]?.call.body?.ops, [firstOp]);
  const editedFirst = applyTo(HTML, [firstOp]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: editedFirst.digest, applied: 1 }));
  await waitFor(() => probe.puts.length === 2, "second edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, editedFirst.digest);
  assert.deepEqual(probe.puts[1]?.call.body?.ops, [secondOp]);
  probe.puts[1]?.reply.resolve(json({ error: "edit_rejected", reason: "frame_locked" }, 409));
  await resultOf(first, "first edit settled");
  assert.equal(await second.settled, false);
  await flush();
  assert.equal(run.history().canUndo, true);
  const undoRun = run.history().undo();
  await waitFor(() => probe.puts.length === 3, "undo of the surviving step sent");
  assert.deepEqual(probe.puts[2]?.call.body?.ops, [patchOp(LOGIN, "#111111")]);
  assert.equal(probe.puts[2]?.call.body?.htmlDigest, editedFirst.digest);
  const undone = applyTo(editedFirst.html, [patchOp(LOGIN, "#111111")]);
  probe.puts[2]?.reply.resolve(json({ seq: 4, htmlDigest: undone.digest, applied: 1 }));
  assert.equal(await undoRun, true);
});

test("helper uses the digest confirmed by its write for the fixed-base undo", async () => {
  const newerHtml = HTML.replace("color: #111111", "color: #222222").replace("width: 10px", "width: 30px");
  const newerDigest = sceneArtboardDigest(newerHtml);
  const beforeDigest = sceneArtboardDigest(HTML);
  let receivedOptions: unknown;
  let capturedOps: ArtboardOp[] = [];
  const queue = {
    waitForFrame: async () => true,
    enqueue: (
      ops: readonly ArtboardOp[],
      _fallback?: readonly ArtboardOp[] | null,
      _frameId?: string,
      _name?: string,
      options?: unknown,
    ) => {
      capturedOps = [...ops];
      receivedOptions = options;
      return {
        settled: Promise.resolve(true),
        outcome: Promise.resolve("saved" as const),
        digest: Promise.resolve(newerDigest),
      };
    },
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
    digest: Promise.resolve(newerDigest),
    beforeDigest,
  });
  const undoRun = step.undo();
  await flush();
  assert.equal(step.frameId, "board");
  assert.equal((receivedOptions as { retain?: boolean } | undefined)?.retain, false);
  assert.equal((receivedOptions as { baseDigest?: string } | undefined)?.baseDigest, newerDigest);
  assert.equal((receivedOptions as { recorded?: boolean } | undefined)?.recorded, true);
  assert.equal((receivedOptions as { restores?: string } | undefined)?.restores, beforeDigest);
  assert.equal(capturedOps.length, 1);
  assert.equal(await undoRun, true);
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

const { artboardHtmlsEquivalent, resolveInteriorLineage } =
  (await import("../apps/dashboard/src/canvas/interior-queue.ts")) as {
    readonly artboardHtmlsEquivalent: (left: string, right: string, edited: ReadonlySet<string>) => boolean;
    readonly resolveInteriorLineage: (
      records: ReadonlyMap<string, string> | undefined,
      base: string,
      local: string,
    ) => string | null;
  };

test("style equivalence allows only whitespace changes in the same declaration list", () => {
  const left = '<p style="color: red; padding-top: 4px">Hi</p>';
  const right = '<p style=" color : red ;padding-top:4px; ">Hi</p>';
  const edited = new Set(["0"]);
  assert.equal(artboardHtmlsEquivalent(left, right, edited), true);
  const reordered = '<p style="padding-top: 4px; color: red">Hi</p>';
  assert.equal(artboardHtmlsEquivalent(left, reordered, edited), false);
  const repeated = '<p style="color: red; color: red">Hi</p>';
  const repeatedOther = '<p style="color: red">Hi</p>';
  assert.equal(artboardHtmlsEquivalent(repeated, repeatedOther, edited), false);
  assert.equal(
    artboardHtmlsEquivalent('<p style="color: red">Hi</p>', "<p>Hi</p>", edited),
    false,
    "a missing style attribute is not equivalent",
  );
  assert.equal(artboardHtmlsEquivalent(left, right, new Set()), false);
});

test("style equivalence keeps inner whitespace exactly across calc, comments, strings and url", () => {
  const edited = new Set(["0"]);
  const equivalent = (leftStyle: string, rightStyle: string): boolean =>
    artboardHtmlsEquivalent(`<p style='${leftStyle}'>Hi</p>`, `<p style='${rightStyle}'>Hi</p>`, edited);
  assert.equal(equivalent("width: calc(1px + 2px)", " width : calc(1px + 2px) ; "), true);
  assert.equal(equivalent("width: calc(1px + 2px)", "width: calc(1px +2px)"), false);
  assert.equal(equivalent("width: calc(1px + 2px)", "width: calc( 1px + 2px)"), false);
  assert.equal(equivalent("color: red /* note */", " color : red /* note */ ; "), true);
  assert.equal(equivalent("color: red /* note */", "color: red/* note */"), false);
  assert.equal(equivalent("color: red /* note */", "color: red /*  note */"), false);
  assert.equal(equivalent('content: "a  b"', ' content : "a  b" ; '), true);
  assert.equal(equivalent('content: "a  b"', 'content: "a b"'), false);
  assert.equal(equivalent('background-image: url("a  b.png")', ' background-image : url("a  b.png") ; '), true);
  assert.equal(equivalent('background-image: url("a  b.png")', 'background-image: url("a b.png")'), false);
  assert.equal(equivalent('background-image: url( "a b.png" )', 'background-image: url("a b.png")'), false);
});

test("lineage resolves in one direction and rejects a cycle", () => {
  const records = new Map([
    ["a", "b"],
    ["b", "c"],
  ]);
  assert.equal(resolveInteriorLineage(records, "a", "c"), "c");
  assert.equal(resolveInteriorLineage(records, "a", "b"), "b");
  assert.equal(resolveInteriorLineage(records, "a", "missing"), null);
  assert.equal(
    resolveInteriorLineage(
      new Map([
        ["a", "b"],
        ["b", "a"],
      ]),
      "a",
      "c",
    ),
    null,
  );
});

const mixedBase = (): string =>
  '<!doctype html><html><body><main><p id="a">A</p><section id="b">B</section><p id="c">C</p></main></body></html>';

test("delete, color, undo and redo keep exact bytes across a mixed sequence twice in a row", async () => {
  const base = mixedBase();
  const d0 = sceneArtboardDigest(base);
  const removedHtml = applyTo(base, [{ kind: "remove", nodeId: "0/0/0/1" }]);
  const colored = applyTo(removedHtml.html, [patchOp("0/0/0/1", "#222222")]);
  const restoreContent: ArtboardOp[] = [
    { kind: "content", nodeId: "0/0/0", html: '<p id="a">A</p><section id="b">B</section><p id="c">C</p>' },
  ];
  const events: BatchEvent[] = [];
  const run = mountWrites({ html: base, onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const undoColor: ArtboardOp[] = [patchOp("0/0/0/1", null)];
  const undoDelete = restoreContent;
  const redoDelete: ArtboardOp[] = [{ kind: "remove", nodeId: "0/0/0/1" }];
  const redoColor: ArtboardOp[] = [patchOp("0/0/0/1", "#222222")];
  const forward: { readonly ops: readonly ArtboardOp[]; readonly options?: EnqueueOptions; readonly digest: string }[] =
    [
      { ops: [{ kind: "remove", nodeId: "0/0/0/1" }], options: { recorded: true }, digest: removedHtml.digest },
      { ops: redoColor, options: { recorded: true }, digest: colored.digest },
    ];
  const cycle: { readonly ops: readonly ArtboardOp[]; readonly options: EnqueueOptions; readonly digest: string }[] = [
    {
      ops: undoColor,
      options: { retain: false, baseDigest: colored.digest, restores: removedHtml.digest, recorded: true },
      digest: removedHtml.digest,
    },
    {
      ops: undoDelete,
      options: { retain: false, baseDigest: removedHtml.digest, restores: d0, recorded: true },
      digest: d0,
    },
    {
      ops: redoDelete,
      options: { retain: false, baseDigest: d0, restores: removedHtml.digest, recorded: true },
      digest: removedHtml.digest,
    },
    {
      ops: redoColor,
      options: { retain: false, baseDigest: removedHtml.digest, restores: colored.digest, recorded: true },
      digest: colored.digest,
    },
  ];
  for (const entry of forward) {
    const beforePuts = probe.puts.length;
    const result = run.writes().enqueue(entry.ops, null, run.frameId, "Board", entry.options);
    await waitFor(() => probe.puts.length === beforePuts + 1, "mixed forward write sent");
    probe.puts[beforePuts]?.reply.resolve(json({ seq: 3 + beforePuts, htmlDigest: entry.digest, applied: 1 }));
    const done = await resultOf(result, "mixed forward write settled");
    assert.equal(done.outcome, "saved", JSON.stringify(probe.puts[beforePuts]?.call.body));
  }
  for (let round = 0; round < 2; round += 1) {
    for (const entry of cycle) {
      const beforePuts = probe.puts.length;
      const result = run.writes().enqueue(entry.ops, null, run.frameId, "Board", entry.options);
      await waitFor(() => probe.puts.length === beforePuts + 1, `mixed cycle ${round} sent`);
      probe.puts[beforePuts]?.reply.resolve(json({ seq: 3 + beforePuts, htmlDigest: entry.digest, applied: 1 }));
      const done = await resultOf(result, `mixed cycle ${round} settled`);
      assert.equal(done.outcome, "saved", JSON.stringify(probe.puts[beforePuts]?.call.body));
    }
  }
  assert.equal(events.filter((event) => event.result === "saved").length, 10);
  assert.equal(events.at(-1)?.htmlDigest, colored.digest);
});

test("an unrecorded text, insert or move edit breaks the sequence and the undo conflicts without writing", async () => {
  const base = mixedBase();
  const d0 = sceneArtboardDigest(base);
  const removed = applyTo(base, [{ kind: "remove", nodeId: "0/0/0/1" }]);
  const restoreContent: ArtboardOp[] = [
    { kind: "content", nodeId: "0/0/0", html: '<p id="a">A</p><section id="b">B</section><p id="c">C</p>' },
  ];
  const unrecordedChoices: readonly { readonly name: string; readonly ops: readonly ArtboardOp[] }[] = [
    { name: "text", ops: [textOp("Changed")] },
    { name: "insert", ops: [insertOp()] },
    { name: "move", ops: [{ kind: "move", nodeId: "0/0/0/0", parentId: "0/0/0", index: 1 }] },
  ];
  for (const choice of unrecordedChoices) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ html: base, onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const deleteStep = run.writes().enqueue([{ kind: "remove", nodeId: "0/0/0/1" }], null, run.frameId, "Board", {
      recorded: true,
    });
    await waitFor(() => probe.puts.length === 1, `${choice.name}: delete sent`);
    probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: removed.digest, applied: 1 }));
    await resultOf(deleteStep, `${choice.name}: delete settled`);

    const unrecorded = applyTo(removed.html, choice.ops);
    const leak = run.writes().enqueue(choice.ops, null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 2, `${choice.name}: unrecorded sent`);
    probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: unrecorded.digest, applied: 1 }));
    await resultOf(leak, `${choice.name}: unrecorded settled`);

    const undo = run.writes().enqueue(restoreContent, null, run.frameId, "Board", {
      retain: false,
      baseDigest: removed.digest,
      restores: d0,
      recorded: true,
    });
    const undone = await resultOf(undo, `${choice.name}: undo settled`);
    assert.equal(undone.outcome, "conflict");
    assert.equal(probe.puts.length, 2, `${choice.name}: nothing was sent`);
    assert.equal(events.at(-1)?.result, "dropped");
    assert.equal(events.at(-1)?.reason, "conflict");
    assert.equal(exactOf(run.artifactId, run.frameId, unrecorded.digest), unrecorded.html);
  }
});

test("an unrecorded edit queued while an undo is on its way is not lost and no record is created", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const undoOps: ArtboardOp[] = [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
  ];
  const undone = applyTo(edited.html, undoOps);
  const first = run.writes().enqueue([patchOp()], null, run.frameId, "Board", { recorded: true });
  await waitFor(() => probe.puts.length === 1, "initial edit sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await resultOf(first, "initial edit settled");

  const undo = run.writes().enqueue(undoOps, null, run.frameId, "Board", {
    retain: false,
    baseDigest: edited.digest,
    restores: DIGEST,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 2, "undo in flight sent");
  const textApply = applyTo(HTML, [textOp("After")]);
  const text = run.writes().enqueue([textOp("After")], null, run.frameId, "Board");
  await flush();
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: undone.digest, applied: 1 }));
  assert.equal((await resultOf(undo, "in-flight undo settled")).outcome, "saved");
  await waitFor(() => probe.puts.length === 3, "unrecorded edit sent after undo");
  assert.equal(probe.puts[2]?.call.body?.htmlDigest, undone.digest);
  probe.puts[2]?.reply.resolve(json({ seq: 5, htmlDigest: textApply.digest, applied: 1 }));
  assert.equal((await resultOf(text, "unrecorded edit settled")).outcome, "saved");
  assert.equal(probe.puts.length, 3);
  assert.equal(interiorChannel(run.artifactId).lineage.get(run.frameId) ?? null, null);
  assert.equal(events.length, 3);
});

test("an unmarked edit removes records of its own artboard only", async () => {
  const run = mountWrites({ frameId: "board-a" });
  const channel = interiorChannel(run.artifactId);
  channel.lineage.set("board-a", new Map([[MOVED, DIGEST]]));
  channel.lineage.set("board-b", new Map([[MOVED, DIGEST]]));
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, "board-a", "A");
  await waitFor(() => probe.puts.length === 1, "unmarked edit sent");
  assert.equal(channel.lineage.has("board-a"), false);
  assert.equal(channel.lineage.get("board-b")?.get(MOVED), DIGEST);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  await resultOf(result, "unmarked edit settled");
});

test("a missing exact HTML source for a fixed base conflicts without writing", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  run.writes().bindPick(run.frameId, MOVED, null);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: MOVED,
    restores: DIGEST,
    recorded: true,
  });
  const { outcome, settled } = await resultOf(result, "missing source settled");
  assert.equal(outcome, "conflict");
  assert.equal(settled, false);
  assert.equal(probe.puts.length, 0);
  assert.equal(events[0]?.reason, "conflict");
});

test("a fixed-base write with a restored HTML only differing in declaration order is saved with no record", async () => {
  const baseHtml = '<!doctype html><html><body><pre style="padding: 8px; padding-top: 10px">Hi</pre></body></html>';
  const restoresHtml = '<!doctype html><html><body><pre style="padding-top: 4px; padding: 8px">Hi</pre></body></html>';
  const baseDigest = sceneArtboardDigest(baseHtml);
  const restoresDigest = sceneArtboardDigest(restoresHtml);
  const ops: ArtboardOp[] = [
    { kind: "patch", nodeId: "0/0/0", ops: [{ kind: "inline-style", name: "padding-top", value: "4px" }] },
  ];
  const applied = applyTo(baseHtml, ops);
  const run = mountWrites({ html: restoresHtml });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const baseFrame = { ...run.frame, html: baseHtml } as SceneFrame;
  run.state.scene = { ...run.state.scene, frames: [baseFrame] };
  run.update({ frame: baseFrame, frameOf: (id: string) => (id === run.frameId ? baseFrame : null) });
  const pick = pickBodyOf({ frameId: run.frameId, html: baseHtml });
  run.writes().bindPick(run.frameId, baseDigest, pick.html);
  const result = run.writes().enqueue(ops, null, run.frameId, "Board", {
    retain: false,
    baseDigest,
    restores: restoresDigest,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "ordered restore sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: applied.digest, applied: 1 }));
  assert.equal((await resultOf(result, "ordered restore settled")).outcome, "saved");
  const older = run.writes().enqueue(ops, null, run.frameId, "Board", {
    retain: false,
    baseDigest: restoresDigest,
    restores: baseDigest,
    recorded: true,
  });
  const olderResult = await resultOf(older, "older ordered step settled");
  assert.equal(olderResult.outcome, "conflict");
  assert.equal(probe.puts.length, 1);
  assert.equal(interiorChannel(run.artifactId).lineage.get(run.frameId)?.get(restoresDigest), undefined);
});

test("a whitespace-only style difference records lineage that the next fixed base can use", async () => {
  const baseHtml = '<!doctype html><html><body><main><p style="color:#222222">Hi</p></main></body></html>';
  const restoresHtml = '<!doctype html><html><body><main><p style="color: #111111">Hi</p></main></body></html>';
  const baseDigest = sceneArtboardDigest(baseHtml);
  const restoresDigest = sceneArtboardDigest(restoresHtml);
  const ops: ArtboardOp[] = [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
  ];
  const applied = applyTo(baseHtml, ops);
  const run = mountWrites({ html: restoresHtml });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const baseFrame = { ...run.frame, html: baseHtml } as SceneFrame;
  run.state.scene = { ...run.state.scene, frames: [baseFrame] };
  run.update({ frame: baseFrame, frameOf: (id: string) => (id === run.frameId ? baseFrame : null) });
  const pick = pickBodyOf({ frameId: run.frameId, html: baseHtml });
  run.writes().bindPick(run.frameId, baseDigest, pick.html);
  const result = run.writes().enqueue(ops, null, run.frameId, "Board", {
    retain: false,
    baseDigest,
    restores: restoresDigest,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "whitespace restore sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: applied.digest, applied: 1 }));
  assert.equal((await resultOf(result, "whitespace restore settled")).outcome, "saved");
  await waitFor(
    () => interiorChannel(run.artifactId).lineage.get(run.frameId)?.get(restoresDigest) === applied.digest,
    "lineage recorded",
  );
  const next = run
    .writes()
    .enqueue(
      [{ kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#333333" }] }],
      null,
      run.frameId,
      "Board",
      { retain: false, baseDigest: restoresDigest, recorded: true },
    );
  await waitFor(() => probe.puts.length === 2, "next fixed base resolved and sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, applied.digest);
  const nextApplied = applyTo(applied.html, [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#333333" }] },
  ]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: nextApplied.digest, applied: 1 }));
  assert.equal((await resultOf(next, "next fixed base settled")).outcome, "saved");
});

test("a lost answer that was applied updates the next source and one that was not clears the record", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const applied = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "recovered write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "recovered write state asked");
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: applied.digest, opApplied: true }),
  );
  assert.equal((await resultOf(result, "recovered write settled")).outcome, "saved");
  assert.equal(run.state.seq, 5, "the recovered write adopts its own sequence");
  await waitFor(
    () => exactOf(run.artifactId, run.frameId, applied.digest) === applied.html,
    "recovered exact source stored",
  );
  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next after recovery sent");
  const nextApplied = applyTo(applied.html, [patchOp(LOGIN, "#333333")]);
  probe.puts[1]?.reply.resolve(json({ seq: 6, htmlDigest: nextApplied.digest, applied: 1 }));
  await resultOf(next, "next after recovery settled");
  assert.equal(events[1]?.source, applied.html);
});

test("a fixed-base conflict keeps the remote server state untouched for property, text and structural writes", async () => {
  const remoteHtml = HTML.replace("<main>", "<main><aside>remote</aside>");
  const remoteDigest = sceneArtboardDigest(remoteHtml);
  const cases: readonly { readonly name: string; readonly ops: readonly ArtboardOp[] }[] = [
    { name: "property", ops: [patchOp()] },
    { name: "text", ops: [textOp()] },
    { name: "structural", ops: [{ kind: "remove", nodeId: LOGIN }] },
  ];
  for (const entry of cases) {
    const run = mountWrites();
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const result = run.writes().enqueue(entry.ops, null, run.frameId, "Board", {
      retain: false,
      baseDigest: DIGEST,
      restores: MOVED,
      recorded: true,
    });
    await waitFor(() => probe.puts.length === 1, `${entry.name}: write sent`);
    probe.puts[0]?.reply.resolve(
      json({ error: "stale_artboard", currentSeq: 4, currentHtmlDigest: remoteDigest }, 409),
    );
    const done = await resultOf(result, `${entry.name}: conflict settled`);
    assert.equal(done.outcome, "conflict");
    assert.equal(probe.puts.length, 1);
    assert.equal(probe.states.length, 0);
    assert.equal(exactOf(run.artifactId, run.frameId, DIGEST), HTML);
    releaseInteriorChannel(run.artifactId);
    artifacts.splice(artifacts.indexOf(run.artifactId), 1);
    canvasHookRuntime.unmount();
  }
});

const resultOf = async (result: EnqueueResult, label: string) => {
  let settled: boolean | undefined;
  let outcome: WriteOutcome | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  void result.outcome?.then((value) => {
    outcome = value;
  });
  await waitFor(() => settled !== undefined && outcome !== undefined, label);
  return { settled: settled as boolean, outcome: outcome as WriteOutcome };
};

test("adding a color to an element without a style attribute and undoing gives back identical bytes", () => {
  const plain = plainHtml();
  const color = (value: string | null): readonly ArtboardOp[] => [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value }] },
  ];
  const added = editArtboardHtml({
    html: plain,
    expectedHtmlDigest: sceneArtboardDigest(plain),
    ops: color("#222222"),
    maxBytes: 1_048_576,
  });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(added.html.includes('style="color: #222222"'), true);
  const undone = editArtboardHtml({
    html: added.html,
    expectedHtmlDigest: added.htmlDigest,
    ops: color(null),
    maxBytes: 1_048_576,
  });
  assert.equal(undone.ok, true);
  if (!undone.ok) return;
  assert.equal(undone.html, plain);
});

test("a fixed-base write whose base differs from the local digest sends nothing and ends as conflict", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: MOVED,
    restores: DIGEST,
    recorded: true,
  });
  const { settled, outcome } = await resultOf(result, "conflicting fixed base settled");
  assert.equal(settled, false);
  assert.equal(outcome, "conflict");
  assert.equal(probe.puts.length, 0);
  assert.equal(probe.states.length, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "dropped");
  assert.equal(events[0]?.reason, "conflict");

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "normal edit after conflict sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: DIGEST, applied: 1 }));
  const after = await resultOf(next, "normal edit after conflict settled");
  assert.equal(after.settled, true);
  assert.equal(after.outcome, "saved");
});

test("a fixed-base stale_artboard answer ends as conflict without a new digest, retry or state read", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "fixed base write sent");
  probe.puts[0]?.reply.resolve(json({ error: "stale_artboard", currentSeq: 5, currentHtmlDigest: MOVED }, 409));
  const { settled, outcome } = await resultOf(result, "stale fixed base settled");
  assert.equal(settled, false);
  assert.equal(outcome, "conflict");
  assert.equal(probe.puts.length, 1);
  assert.equal(probe.states.length, 0);
  assert.equal(events[0]?.result, "dropped");
  assert.equal(events[0]?.reason, "conflict");
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), null);

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "normal edit after stale conflict sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, DIGEST);
  probe.puts[1]?.reply.resolve(json({ seq: 6, htmlDigest: MOVED, applied: 1 }));
  const after = await resultOf(next, "normal edit after stale conflict settled");
  assert.equal(after.outcome, "saved");
});

test("a fixed-base lost answer asks state once, saves when applied and never sends twice", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "lost fixed write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "lost fixed write asks state");
  const opId = String(probe.puts[0]?.call.body?.opId);
  assert.equal(probe.states[0]?.call.url.includes(`opId=${opId}`), true);
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 7, opHtmlDigest: MOVED, opApplied: true }),
  );
  const { settled, outcome } = await resultOf(result, "lost fixed write settled");
  assert.equal(settled, true);
  assert.equal(outcome, "saved");
  assert.equal(probe.puts.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.htmlDigest, MOVED);
  assert.equal(events[0]?.source, HTML);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), MOVED);
  assert.equal(run.state.seq, 7);
});

test("a fixed-base lost answer that was not applied is dropped as refused and never resends", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "lost unapplied fixed write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "lost unapplied fixed write asks state");
  probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
  const { settled, outcome } = await resultOf(result, "lost unapplied fixed write settled");
  assert.equal(settled, false);
  assert.equal(outcome, "dropped");
  assert.equal(probe.puts.length, 1);
  assert.equal(events[0]?.result, "dropped");
  assert.equal(events[0]?.reason, "refused");

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "normal edit after lost unapplied write sent");
  probe.puts[1]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  assert.equal((await resultOf(next, "normal edit after lost unapplied settled")).outcome, "saved");
});

test("a fixed-base write that would split into several batches is dropped and the queue goes on", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp(), insertOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  const { settled, outcome } = await resultOf(result, "split fixed write settled");
  assert.equal(settled, false);
  assert.equal(outcome, "dropped");
  assert.equal(probe.puts.length, 0);
  assert.equal(events[0]?.result, "dropped");
  assert.equal(events[0]?.reason, "refused");

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "normal edit after split fixed write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: MOVED, applied: 1 }));
  assert.equal((await resultOf(next, "normal edit after split fixed settled")).outcome, "saved");
});

test("the dropped event is emitted once before settled and outcome", async () => {
  const order: string[] = [];
  const run = mountWrites({
    onBatchSettled: (event) => {
      order.push(`event:${event.result}:${event.reason ?? ""}`);
    },
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  void result.settled.then(() => order.push("settled"));
  void result.outcome?.then((value) => order.push(`outcome:${value}`));
  await waitFor(() => probe.puts.length === 1, "event order write sent");
  probe.puts[0]?.reply.resolve(json({ error: "edit_rejected", reason: "frame_locked" }, 409));
  await waitFor(() => order.includes("settled") && order.some((entry) => entry.startsWith("outcome:")), "order done");
  assert.equal(order[0], "event:dropped:refused");
  assert.equal(order.filter((entry) => entry.startsWith("event:")).length, 1);
  assert.equal(order.includes("outcome:dropped"), true);
});

test("a fixed-base write without restores saves normally and creates no record", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "fixed write without restores sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  const { settled, outcome } = await resultOf(result, "fixed write without restores settled");
  assert.equal(settled, true);
  assert.equal(outcome, "saved");
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);

  const older = run.writes().enqueue([patchOp(LOGIN, "#111111")], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: edited.digest,
    recorded: true,
  });
  const olderResult = await resultOf(older, "older step after restoreless undo settled");
  assert.equal(olderResult.outcome, "conflict");
  assert.equal(probe.puts.length, 1);
});

test("a confirmed fixed-base write with an unexpected digest is saved once with no record", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const wrong = sceneArtboardDigest(HTML.replace("width: 10px", "width: 999px"));
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "unexpected digest write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: wrong, applied: 1 }));
  const { settled, outcome } = await resultOf(result, "unexpected digest write settled");
  assert.equal(settled, true);
  assert.equal(outcome, "saved");
  assert.equal(probe.puts.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.htmlDigest, wrong);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), wrong);
  assert.equal(exactOf(run.artifactId, run.frameId, wrong), null);

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit after unexpected digest sent");
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, applied: 1 }));
  await resultOf(next, "next edit settled");
  assert.equal(events[1]?.source, null);
});

test("two property edits in a row give each event the exact HTML of its own base", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const first = run.writes().enqueue([patchOp(LOGIN, "#222222")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "first property edit sent");
  const edited = applyTo(HTML, [patchOp(LOGIN, "#222222")]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(first, "first property edit settled")).outcome, "saved");

  const second = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "second property edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest);
  const editedTwice = applyTo(edited.html, [patchOp(LOGIN, "#333333")]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: editedTwice.digest, applied: 1 }));
  assert.equal((await resultOf(second, "second property edit settled")).outcome, "saved");
  assert.equal(events[0]?.source, HTML);
  assert.equal(events[1]?.source, edited.html);
});

test("text then property, insert then property, and undo then edit keep exact sources per digest", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const textEdited = applyTo(HTML, [textOp("After")]);
  const first = run.writes().enqueue([textOp("After")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "text edit sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: textEdited.digest, applied: 1 }));
  await resultOf(first, "text edit settled");
  const second = run.writes().enqueue([patchOp(LOGIN, "#222222")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "property after text sent");
  const both = applyTo(textEdited.html, [patchOp(LOGIN, "#222222")]);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: both.digest, applied: 1 }));
  await resultOf(second, "property after text settled");
  assert.equal(events[1]?.source, textEdited.html);

  const inserted = applyTo(both.html, [insertOp()]);
  const third = run.writes().enqueue([insertOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 3, "insert sent");
  probe.puts[2]?.reply.resolve(json({ seq: 5, htmlDigest: inserted.digest, applied: 1 }));
  await resultOf(third, "insert settled");
  const fourth = run.writes().enqueue([patchOp(LOGIN, "#444444")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 4, "property after insert sent");
  assert.equal(probe.puts[3]?.call.body?.htmlDigest, inserted.digest);
  const afterInsert = applyTo(inserted.html, [patchOp(LOGIN, "#444444")]);
  probe.puts[3]?.reply.resolve(json({ seq: 6, htmlDigest: afterInsert.digest, applied: 1 }));
  await resultOf(fourth, "property after insert settled");
  assert.equal(events[3]?.source, inserted.html);

  const undoOps: readonly ArtboardOp[] = [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "color", value: "#333333" }] },
  ];
  const undone = applyTo(afterInsert.html, undoOps);
  const undo = run.writes().enqueue(undoOps, null, run.frameId, "Board", {
    retain: false,
    baseDigest: afterInsert.digest,
    restores: inserted.digest,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 5, "undo fixed write sent");
  assert.equal(probe.puts[4]?.call.body?.htmlDigest, afterInsert.digest);
  probe.puts[4]?.reply.resolve(json({ seq: 7, htmlDigest: undone.digest, applied: 1 }));
  assert.equal((await resultOf(undo, "undo fixed write settled")).outcome, "saved");
  assert.equal(events[4]?.source, afterInsert.html);
  const afterUndo = run.writes().enqueue([patchOp(LOGIN, "#555555")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 6, "edit after undo sent");
  assert.equal(probe.puts[5]?.call.body?.htmlDigest, undone.digest);
  assert.equal(exactOf(run.artifactId, run.frameId, undone.digest), undone.html);
  const final = applyTo(undone.html, [patchOp(LOGIN, "#555555")]);
  probe.puts[5]?.reply.resolve(json({ seq: 8, htmlDigest: final.digest, applied: 1 }));
  await resultOf(afterUndo, "edit after undo settled");
  assert.equal(events[5]?.source, undone.html);
});

test("two artboards with the same digest do not share exact HTML", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({
    frameId: "board-a",
    html: HTML,
    onBatchSettled: (event) => events.push(event),
  });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const otherHtml = HTML.replace("Hi", "Other");
  const otherDigest = sceneArtboardDigest(otherHtml);
  const boardB = {
    ...(run.props().frameOf as (id: string) => SceneFrame)("board-a"),
    id: "board-b",
    html: otherHtml,
  } as unknown as SceneFrame;
  run.update({
    frameOf: (id: string) =>
      id === "board-a" || id === "board-b" ? (id === "board-a" ? (run.props().frame as SceneFrame) : boardB) : null,
  });
  const otherPick = pickBodyOf({ frameId: "board-b", html: otherHtml });
  run.writes().bindPick("board-b", otherDigest, otherPick.html);
  const result = run.writes().enqueue([patchOp()], null, "board-a", "A");
  await waitFor(() => probe.puts.length === 1, "board A write sent");
  const edited = applyTo(HTML, [patchOp()]);
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await resultOf(result, "board A write settled");
  assert.equal(events[0]?.source, HTML);
  assert.equal(exactOf(run.artifactId, "board-b", otherDigest), otherHtml);
  assert.equal(exactOf(run.artifactId, "board-a", edited.digest), edited.html);
});

test("history steps drop lineage records on discard, forget and clearing redo", async () => {
  const run = mountHistory();
  const history = run.history();
  let forgotten = 0;
  const step = (name: string, forget?: () => void): InteriorStep & { readonly forget?: () => void } => ({
    ...run.step(name),
    ...(forget === undefined ? {} : { forget }),
  });
  history.recordInteriorStep(
    step("a", () => {
      forgotten += 1;
    }),
  );
  assert.equal(await history.undo(), true);
  history.recordInteriorStep(step("b"));
  assert.equal(forgotten >= 1, true, "clearing redo forgets its step");
  forgotten = 0;
  history.recordInteriorStep({
    ...step("c", () => {
      forgotten += 1;
    }),
    undo: async () => "conflict",
  });
  assert.equal(await history.undo(), "conflict");
  history.discardHistoryStep();
  assert.equal(forgotten, 1);
  forgotten = 0;
  history.recordInteriorStep(
    step("d", () => {
      forgotten += 1;
    }),
  );
  history.forgetHistory();
  assert.equal(forgotten, 1);
});

test("undo of a deleted artboard is a discardable conflict", async () => {
  const run = mountHistory();
  const history = run.history();
  history.recordInteriorStep(run.step("gone"));
  run.state.scene = sceneOf({ deleted: true });
  assert.equal(await history.undo(), "conflict");
  assert.equal(history.canUndo, true);
  assert.equal(history.historyNotice?.discard, true);
  history.discardHistoryStep();
  assert.equal(history.canUndo, false);
});

test("property and text steps undo and redo through the real queue with fixed bases and restores", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp(LOGIN, "#222222")]);
  const initial = run.writes().enqueue([patchOp(LOGIN, "#222222")], null, run.frameId, "Board", { recorded: true });
  await waitFor(() => probe.puts.length === 1, "original property edit sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(initial, "original property edit settled")).outcome, "saved");
  const queue = {
    enqueue: (
      ops: readonly ArtboardOp[],
      fallback?: readonly ArtboardOp[] | null,
      frameId?: string,
      name?: string,
      options?: EnqueueOptions,
    ) => run.writes().enqueue(ops, fallback, frameId, name, options),
    waitForFrame: (frameId: string) => run.writes().waitForFrame(frameId),
    forgetLineage: (frameId: string) => run.writes().forgetLineage?.(frameId),
  };
  const step = interiorEditHistoryStep({
    frameId: run.frameId,
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
    digest: initial.digest,
  });
  const undoRun = step.undo();
  await waitFor(() => probe.puts.length === 2, "helper undo sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest);
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: DIGEST, applied: 1 }));
  assert.equal(await undoRun, true);
  assert.equal(events[1]?.source, edited.html);

  const widthOps: readonly ArtboardOp[] = [
    { kind: "patch", nodeId: LOGIN, ops: [{ kind: "inline-style", name: "width", value: "30px" }] },
  ];
  const remoteHtml = applyTo(HTML, widthOps);
  const remote = run.writes().enqueue(widthOps, null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 3, "local change after undo sent");
  probe.puts[2]?.reply.resolve(json({ seq: 5, htmlDigest: remoteHtml.digest, applied: 1 }));
  await resultOf(remote, "local change after undo settled");

  const redoRun = step.redo();
  await flush();
  assert.equal(await redoRun, "conflict");
  assert.equal(probe.puts.length, 3);
  assert.equal(exactOf(run.artifactId, run.frameId, remoteHtml.digest), remoteHtml.html);
});

test("a confirmed fixed-base write updates the scene sequence and the written digest", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "fixed write sent");
  assert.equal(probe.puts[0]?.call.body?.expectedSeq, 2);
  probe.puts[0]?.reply.resolve(json({ seq: 9, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(result, "fixed write settled")).outcome, "saved");
  assert.equal(run.state.seq, 9);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit after fixed write sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest);
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, 9);
  probe.puts[1]?.reply.resolve(
    json({ seq: 10, htmlDigest: applyTo(edited.html, [patchOp(LOGIN, "#333333")]).digest, applied: 1 }),
  );
  await resultOf(next, "next edit settled");
});

test("a native edit forgets only the redo branch, not the older undo steps", async () => {
  const run = mountHistory();
  const history = run.history();
  let deleteForgotten = 0;
  let colorForgotten = 0;
  const step = (name: string, forget: () => void): InteriorStep => ({
    ...run.step(name),
    forget,
  });
  history.recordInteriorStep(step("delete", () => (deleteForgotten += 1)));
  history.recordInteriorStep(step("color", () => (colorForgotten += 1)));
  assert.equal(await history.undo(), true);
  history.commitEdit(sceneOf({ name: "moved", x: 5 }));
  assert.equal(colorForgotten, 1);
  assert.equal(deleteForgotten, 0);
});

test("an unknown state of a fixed write keeps it unconfirmed and retry asks state again without resending", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "unknown fixed write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "unknown fixed write asks state");
  probe.states[0]?.reply.reject(new Error("network"));
  await flush();
  assert.equal(run.writes().status, "error");
  assert.equal(run.writes().code, "unconfirmed");
  assert.match(run.writes().notice ?? "", /not confirmed/);
  assert.equal(probe.puts.length, 1);
  assert.equal(events.length, 0);
  let settled: boolean | undefined;
  let outcome: WriteOutcome | undefined;
  void result.settled.then((value) => (settled = value));
  void result.outcome?.then((value) => (outcome = value));
  await flush();
  assert.equal(settled, undefined);
  assert.equal(outcome, undefined);
  const retryRun = run.writes().retry();
  await waitFor(() => probe.states.length === 2, "retry asks the same state");
  const opId = String(probe.puts[0]?.call.body?.opId);
  assert.equal(probe.states[1]?.call.url.includes(`opId=${opId}`), true);
  assert.equal(probe.puts.length, 1, "retry never sends the fixed change again");
  probe.states[1]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
  );
  await retryRun;
  await waitFor(() => settled !== undefined && outcome !== undefined, "retried fixed write settled");
  assert.equal(settled, true);
  assert.equal(outcome, "saved");
  assert.equal(run.state.seq, 5, "the retried fixed write adopts its own sequence");
  assert.equal(probe.puts.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.htmlDigest, edited.digest);
});

test("a fixed write denied by state with the same digest is dropped as refused and can be tried again", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "denied fixed write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "denied fixed write asks state");
  probe.states[0]?.reply.resolve(json({ seq: 2, htmlDigest: DIGEST, opApplied: false }));
  const done = await resultOf(result, "denied fixed write settled");
  assert.equal(done.settled, false);
  assert.equal(done.outcome, "dropped");
  assert.equal(events[0]?.result, "dropped");
  assert.equal(events[0]?.reason, "refused");
  assert.equal(probe.puts.length, 1);
  const again = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 2, "second try sent");
  probe.puts[1]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(again, "second try settled")).outcome, "saved");
});

test("a fixed write denied by state with another digest is a conflict", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "other-digest fixed write sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 1, "other-digest fixed write asks state");
  probe.states[0]?.reply.resolve(json({ seq: 4, htmlDigest: MOVED, opApplied: false }));
  const done = await resultOf(result, "other-digest fixed write settled");
  assert.equal(done.outcome, "conflict");
  assert.equal(events[0]?.reason, "conflict");
  assert.equal(probe.puts.length, 1);
});

test("fixed write HTTP failures follow the normal failed path, never a conflict", async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const edited = applyTo(HTML, [patchOp()]);
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
      retain: false,
      baseDigest: DIGEST,
      restores: MOVED,
      recorded: true,
    });
    await waitFor(() => probe.puts.length === 1, `status ${status}: fixed write sent`);
    probe.puts[0]?.reply.resolve(json({ error: `status_${status}` }, status));
    await flush();
    assert.equal(run.writes().status, "error", `status ${status}`);
    assert.equal(run.writes().code, `status_${status}`, `status ${status}`);
    assert.equal(probe.states.length, 0, `status ${status} does not ask state on the answer`);
    assert.equal(events.length, 0, `status ${status}`);
    let settled: boolean | undefined;
    let outcome: WriteOutcome | undefined;
    void result.settled.then((value) => (settled = value));
    void result.outcome?.then((value) => (outcome = value));
    await flush();
    assert.equal(settled, undefined, `status ${status}`);
    assert.equal(outcome, undefined, `status ${status}`);
    const retry = run.writes().retry();
    await waitFor(() => probe.states.length === 1, `status ${status}: retry asks state`);
    assert.equal(probe.puts.length, 1, `status ${status}: retry never resends fixed change`);
    probe.states[0]?.reply.resolve(
      json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
    );
    await retry;
    await waitFor(() => settled !== undefined && outcome !== undefined, `status ${status}: retry settled`);
    assert.equal(outcome, "saved", `status ${status}`);
    assert.equal(run.state.seq, 5, `status ${status}: own sequence`);
    assert.equal(events[0]?.htmlDigest, edited.digest, `status ${status}: own digest`);
    assert.equal(probe.puts.length, 1, `status ${status}`);
  }
});

test("fixed concurrent_edit with the same base digest retries once with the new sequence", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "concurrent fixed write sent");
  probe.puts[0]?.reply.resolve(json({ error: "concurrent_edit", currentSeq: 7, currentHtmlDigest: DIGEST }, 409));
  await waitFor(() => probe.puts.length === 2, "concurrent fixed write retried");
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, 7);
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, DIGEST);
  assert.equal(probe.puts[1]?.call.body?.opId, probe.puts[0]?.call.body?.opId);
  probe.puts[1]?.reply.resolve(json({ seq: 8, htmlDigest: edited.digest, applied: 1 }));
  assert.equal((await resultOf(result, "concurrent fixed retry settled")).outcome, "saved");
});

test("fixed concurrent_edit with another digest conflicts and retries are bounded", async () => {
  const other = mountWrites();
  const otherProbe = fetchProbe();
  globalThis.fetch = otherProbe.fetch as typeof fetch;
  const first = other.writes().enqueue([patchOp()], null, other.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => otherProbe.puts.length === 1, "other digest concurrent sent");
  otherProbe.puts[0]?.reply.resolve(json({ error: "concurrent_edit", currentSeq: 7, currentHtmlDigest: MOVED }, 409));
  assert.equal((await resultOf(first, "other digest concurrent settled")).outcome, "conflict");
  assert.equal(otherProbe.puts.length, 1);
  releaseInteriorChannel(other.artifactId);
  artifacts.splice(artifacts.indexOf(other.artifactId), 1);
  canvasHookRuntime.unmount();

  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board", {
    retain: false,
    baseDigest: DIGEST,
    restores: MOVED,
    recorded: true,
  });
  await waitFor(() => probe.puts.length === 1, "bounded concurrent sent");
  probe.puts[0]?.reply.resolve(json({ error: "concurrent_edit", currentSeq: 7, currentHtmlDigest: DIGEST }, 409));
  await waitFor(() => probe.puts.length === 2, "bounded concurrent retried");
  probe.puts[1]?.reply.resolve(json({ error: "concurrent_edit", currentSeq: 8, currentHtmlDigest: DIGEST }, 409));
  assert.equal((await resultOf(result, "bounded concurrent settled")).outcome, "conflict");
  assert.equal(probe.puts.length, 2);
});

test("enqueue returns the confirmed digest resolved together with its outcome", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let digest: string | null | undefined;
  void result.digest?.then((value) => (digest = value));
  await waitFor(() => probe.puts.length === 1, "digest write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await resultOf(result, "digest write settled");
  await waitFor(() => digest !== undefined, "digest promise settled");
  assert.equal(digest, edited.digest);
  const refused = run.writes().enqueue([patchOp()], null, run.frameId, "Board", { retain: false });
  let refusedDigest: string | null | undefined;
  void refused.digest?.then((value) => (refusedDigest = value));
  await waitFor(() => probe.puts.length === 2, "refused digest write sent");
  probe.puts[1]?.reply.resolve(json({ error: "edit_rejected", reason: "forbidden-markup" }, 409));
  await resultOf(refused, "refused digest write settled");
  await waitFor(() => refusedDigest !== undefined, "refused digest promise settled");
  assert.equal(refusedDigest, null);
});

test("a property step without a digest confirmed by its write ends in conflict without sending", async () => {
  let sent = 0;
  const queue = {
    waitForFrame: async () => true,
    enqueue: () => {
      sent += 1;
      return { settled: Promise.resolve(true), outcome: Promise.resolve("saved" as const) };
    },
    htmlOf: () => HTML.replace("color: #111111", "color: #222222"),
  };
  const step = interiorEditHistoryStep({
    frameId: "board",
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue,
  });
  assert.equal(await step.undo(), "conflict");
  assert.equal(sent, 0);
});

test("a recorded step whose page rebinds to a remote change ends undo in conflict and sends nothing", async () => {
  const run = mountWrites({ html: HTML });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const edited = applyTo(HTML, [patchOp(LOGIN, "#222222")]);
  const original = run.writes().enqueue([patchOp(LOGIN, "#222222")], null, run.frameId, "Board", { recorded: true });
  await waitFor(() => probe.puts.length === 1, "recorded original write sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: edited.digest, applied: 1 }));
  await resultOf(original, "recorded original write settled");
  const step = interiorEditHistoryStep({
    frameId: run.frameId,
    nodeId: LOGIN,
    kind: "property",
    before: { color: "#111111" },
    after: { color: "#222222" },
    queue: run.writes(),
    digest: original.digest ?? Promise.resolve(edited.digest),
  });
  const remoteHtml = HTML.replace("width: 10px", "width: 40px");
  const remoteDigest = sceneArtboardDigest(remoteHtml);
  const remoteFrame = { ...run.frame, html: remoteHtml } as SceneFrame;
  run.state.scene = { ...run.state.scene, frames: [remoteFrame] };
  run.update({ frame: remoteFrame, frameOf: (id: string) => (id === run.frameId ? remoteFrame : null) });
  const remotePick = pickBodyOf({ frameId: run.frameId, html: remoteHtml });
  run.writes().bindPick(run.frameId, remoteDigest, remotePick.html);
  const putsBefore = probe.puts.length;
  const undoRun = step.undo();
  await flush();
  if (probe.puts.length > putsBefore) {
    probe.puts[putsBefore]?.reply.resolve(
      json({ error: "stale_artboard", currentSeq: 4, currentHtmlDigest: remoteDigest }, 409),
    );
  }
  assert.equal(await undoRun, "conflict");
  assert.equal(probe.puts.length, putsBefore);
});

test("the fate check through sourceOf keeps the loaded source behavior after insert then property edit", async () => {
  const run = mountWrites({ html: HTML });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const inserted = applyTo(HTML, [insertOp()]);
  const first = run.writes().enqueue([insertOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "insert sent");
  probe.puts[0]?.reply.resolve(json({ seq: 3, htmlDigest: inserted.digest, applied: 1 }));
  await resultOf(first, "insert settled");
  const afterInsert = applyTo(inserted.html, [patchOp(LOGIN, "#333333")]);
  const second = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "property after insert sent");
  probe.puts[1]?.reply.resolve(json({ seq: 4, htmlDigest: afterInsert.digest, applied: 1 }));
  await resultOf(second, "property after insert settled");
  assert.equal(run.writes().sourceOf(run.frameId), null);
  assert.equal(interiorChannel(run.artifactId).sources.has(afterInsert.digest), false);
});

test("a network failure retried from a receipt with a later head uses the operation's own digest and sequence", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const own = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "lost edit sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "lost edit kept");
  const retryRun = run.writes().retry();
  await waitFor(() => probe.states.length === 1, "retry asks state");
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: own.digest, opApplied: true }),
  );
  await retryRun;
  const done = await resultOf(result, "retried edit settled");
  assert.equal(done.settled, true);
  assert.equal(done.outcome, "saved");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.htmlDigest, own.digest, "the saved event carries the operation's own digest");
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), own.digest);
  assert.equal(run.state.seq, 5, "the scene sequence adopts the operation's own sequence");

  const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 2, "next edit sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, own.digest, "the next edit uses the own digest as its base");
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, 5);
  probe.puts[1]?.reply.resolve(json({ error: "stale_artboard", currentSeq: 9, currentHtmlDigest: LATER_DIGEST }, 409));
  await waitFor(() => probe.states.length === 2, "conflicted edit reads state");
  probe.states[1]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: null, opHtmlDigest: null, opApplied: false }),
  );
  const nextDone = await resultOf(next, "next edit settled");
  assert.equal(nextDone.outcome, "conflict");
  assert.equal(events.filter((event) => event.result === "saved").length, 1, "only one saved event");
});

test("an applied receipt without its own digest and sequence stays unconfirmed in the queue", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const own = applyTo(HTML, [patchOp()]);
  const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "lost edit sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "lost edit kept");
  const retryRun = run.writes().retry();
  await waitFor(() => probe.states.length === 1, "retry asks state");
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: null, opHtmlDigest: own.digest, opApplied: true }),
  );
  await retryRun;
  await flush();
  assert.equal(run.writes().status, "error");
  assert.equal(run.writes().code, "unconfirmed");
  assert.match(run.writes().notice ?? "", /not confirmed/);
  assert.equal(events.length, 0, "no saved event without the own sequence");
  assert.equal(settled, undefined);
  assert.equal(probe.puts.length, 1);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), null);
});

test("a dropped slot whose receipt says applied emits the operation's own digest", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const own = applyTo(HTML, [removeOp()]);
  const result = run.writes().enqueue([removeOp()], null, run.frameId, "Board");
  let settled: boolean | undefined;
  void result.settled.then((value) => {
    settled = value;
  });
  await waitFor(() => probe.puts.length === 1, "deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await flush();
  assert.equal(
    run.writes().dropRemoved(() => null),
    true,
  );
  await waitFor(() => probe.states.length === 1, "dropped slot asks state");
  probe.states[0]?.reply.resolve(
    json({ seq: 9, htmlDigest: LATER_DIGEST, opSeq: 5, opHtmlDigest: own.digest, opApplied: true }),
  );
  await waitFor(() => settled !== undefined, "dropped slot settled");
  assert.equal(settled, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(events[0]?.htmlDigest, own.digest, "the saved event carries the operation's own digest");
});

test("pendingStructureHtmlOf is null when no batch of that frame failed", () => {
  const run = mountWrites();
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), null);
});

test("pendingStructureHtmlOf is null when the failed batch is not structural", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  run.writes().enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "property edit sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "property edit kept");
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), null);
});

test("pendingStructureHtmlOf applies the failed structural batch to its exact base or scene HTML", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const removed = applyTo(HTML, [removeOp()]);
  run.writes().enqueue([removeOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "deletion kept");
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), removed.html);
  interiorChannel(run.artifactId).exact.clear();
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), removed.html, "scene HTML gives the base");
  assert.equal(
    run.writes().pendingStructureHtmlOf(run.frameId, HTML.replace("width: 10px", "width: 20px")),
    null,
    "a scene HTML with another digest is an unknown base",
  );
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, null), null);
});

test("pendingStructureHtmlOf applies a failed structural batch before the queued edits of the same frame", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const inserted = applyTo(HTML, [insertOp()]);
  const queued = applyTo(inserted.html, [patchOp(LOGIN, "#333333")]);
  run.writes().enqueue([insertOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "structural edit sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "structural edit kept");
  run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => interiorChannel(run.artifactId).batches.length >= 2, "queued edit built");
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), queued.html);
});

test("pendingStructureHtmlOf is null when a queued batch of the same frame is rejected", async () => {
  const run = mountWrites();
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  run.writes().enqueue([removeOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "deletion sent");
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => run.writes().failedEdit !== null, "deletion kept");
  run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
  await waitFor(() => interiorChannel(run.artifactId).batches.length >= 2, "queued edit built");
  assert.equal(run.writes().pendingStructureHtmlOf(run.frameId, HTML), null);
});

const writesStateOf = (run: ReturnType<typeof mountWrites>) => {
  const channel = interiorChannel(run.artifactId);
  const view = run.writes();
  return {
    written: [...channel.written.entries()],
    sources: [...channel.sources.entries()],
    exact: [...channel.exact.entries()],
    reloadVersions: [...channel.reloadVersions.entries()],
    reloadSerials: [...channel.reloadSerials.entries()],
    seq: run.state.seq,
    status: view.status,
    code: view.code,
    notice: view.notice,
    failed: view.failedEdit ?? null,
    batches: channel.batches.map((batch) => batch.opId),
  };
};

const cleanupWrites = (run: ReturnType<typeof mountWrites>) => {
  releaseInteriorChannel(run.artifactId);
  const index = artifacts.indexOf(run.artifactId);
  if (index >= 0) artifacts.splice(index, 1);
  canvasHookRuntime.unmount();
};

test("a receipt settles a write once and a late failure or success changes nothing", async () => {
  for (const late of ["failed", "saved"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const edited = applyTo(HTML, [patchOp()]);
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${late}: held write sent`);
    const opId = String(probe.puts[0]?.call.body?.opId);
    assert.equal(probe.puts[0]?.call.body?.htmlDigest, DIGEST);
    const resolved = run.writes().resolvePending();
    await waitFor(() => probe.states.length === 1, `${late}: receipt asked`);
    probe.states[0]?.reply.resolve(
      json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
    );
    assert.equal(await resolved, "settled");
    const done = await resultOf(result, `${late}: receipt settled`);
    assert.equal(done.settled, true);
    assert.equal(done.outcome, "saved");
    await waitFor(() => exactOf(run.artifactId, run.frameId, edited.digest) === edited.html, `${late}: exact stored`);
    const before = writesStateOf(run);
    const eventsBefore = events.length;
    if (late === "failed") probe.puts[0]?.reply.reject(new Error("network"));
    else probe.puts[0]?.reply.resolve(json({ seq: 5, htmlDigest: edited.digest, applied: 1 }));
    await waitFor(() => !interiorChannel(run.artifactId).running, `${late}: late answer drained`);
    await flush();
    assert.deepEqual(writesStateOf(run), before, `${late}: late answer changes nothing`);
    assert.equal(interiorChannel(run.artifactId).batches.length, 0, `${late}: batch leaves the queue`);
    assert.equal(events.length, eventsBefore);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.result, "saved");
    assert.equal(events[0]?.opId, opId);
    assert.equal(run.writes().status, "saved");
    assert.notEqual(run.writes().status, "saving");
    assert.equal(run.writes().failedEdit ?? null, null);
    assert.equal(probe.puts.length, 1);
    const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 2, `${late}: next edit sent`);
    assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest, `${late}: next edit uses the saved base`);
    assert.equal(probe.puts[1]?.call.body?.expectedSeq, 5);
    const nextEdited = applyTo(edited.html, [patchOp(LOGIN, "#333333")]);
    probe.puts[1]?.reply.resolve(json({ seq: 6, htmlDigest: nextEdited.digest, applied: 1 }));
    assert.equal((await resultOf(next, `${late}: next edit settled`)).outcome, "saved");
    assert.equal(events.length, 2);
    cleanupWrites(run);
  }
});

test("a late answer after another version is adopted keeps the new base and ignores success or failure", async () => {
  for (const late of ["failed", "saved"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const edited = applyTo(HTML, [patchOp()]);
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${late}: held write sent`);
    const opId = String(probe.puts[0]?.call.body?.opId);
    const resolved = run.writes().resolvePending();
    await waitFor(() => probe.states.length === 1, `${late}: receipt asked`);
    probe.states[0]?.reply.resolve(
      json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
    );
    assert.equal(await resolved, "settled");
    await resultOf(result, `${late}: receipt settled`);
    await waitFor(() => exactOf(run.artifactId, run.frameId, edited.digest) === edited.html, `${late}: exact stored`);
    const otherHtml = edited.html.replace("width: 10px", "width: 30px");
    const otherDigest = sceneArtboardDigest(otherHtml);
    const otherFrame = { ...run.frame, html: otherHtml } as SceneFrame;
    run.state.scene = { ...run.state.scene, frames: [otherFrame] };
    run.state.seq = 6;
    run.update({ frame: otherFrame, frameOf: (id: string) => (id === run.frameId ? otherFrame : null) });
    const otherPick = pickBodyOf({ frameId: run.frameId, html: otherHtml });
    run.writes().bindPick(run.frameId, otherPick.htmlSha256, otherPick.html);
    const before = writesStateOf(run);
    const eventsBefore = events.length;
    if (late === "failed") probe.puts[0]?.reply.reject(new Error("network"));
    else probe.puts[0]?.reply.resolve(json({ seq: 5, htmlDigest: edited.digest, applied: 1 }));
    await waitFor(() => !interiorChannel(run.artifactId).running, `${late}: late answer drained`);
    await flush();
    assert.deepEqual(writesStateOf(run), before, `${late}: late answer changes nothing`);
    assert.equal(interiorChannel(run.artifactId).written.has(run.frameId), false);
    assert.equal(events.length, eventsBefore);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.result, "saved");
    assert.equal(events[0]?.opId, opId);
    assert.equal(run.writes().status, "saved");
    assert.equal(run.writes().failedEdit ?? null, null);
    assert.equal(probe.puts.length, 1);
    const next = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 2, `${late}: next edit sent`);
    assert.equal(probe.puts[1]?.call.body?.htmlDigest, otherDigest, `${late}: next edit uses the new base`);
    assert.equal(probe.puts[1]?.call.body?.expectedSeq, 6);
    const nextEdited = applyTo(otherHtml, [patchOp(LOGIN, "#333333")]);
    probe.puts[1]?.reply.resolve(json({ seq: 7, htmlDigest: nextEdited.digest, applied: 1 }));
    assert.equal((await resultOf(next, `${late}: next edit settled`)).outcome, "saved");
    cleanupWrites(run);
  }
});

test("a late answer for a settled write lets the queued batch go on and the status leave saving", async () => {
  for (const late of ["failed", "saved"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const edited = applyTo(HTML, [patchOp()]);
    const first = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${late}: first held write sent`);
    const firstOpId = String(probe.puts[0]?.call.body?.opId);
    const resolved = run.writes().resolvePending();
    await waitFor(() => probe.states.length === 1, `${late}: receipt asked`);
    probe.states[0]?.reply.resolve(
      json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
    );
    assert.equal(await resolved, "settled");
    assert.equal((await resultOf(first, `${late}: first receipt settled`)).outcome, "saved");
    const second = run.writes().enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board");
    await waitFor(() => interiorChannel(run.artifactId).batches.length === 1, `${late}: second batch queued`);
    assert.equal(probe.puts.length, 1);
    if (late === "failed") probe.puts[0]?.reply.reject(new Error("network"));
    else probe.puts[0]?.reply.resolve(json({ seq: 5, htmlDigest: edited.digest, applied: 1 }));
    await waitFor(() => probe.puts.length === 2, `${late}: queued batch sent`);
    assert.equal(run.writes().status, "saving");
    assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest, `${late}: queued batch uses the saved base`);
    assert.equal(probe.puts[1]?.call.body?.expectedSeq, 5);
    assert.equal(events.length, 1);
    const secondOpId = String(probe.puts[1]?.call.body?.opId);
    const secondEdited = applyTo(edited.html, [patchOp(LOGIN, "#333333")]);
    probe.puts[1]?.reply.resolve(json({ seq: 6, htmlDigest: secondEdited.digest, applied: 1 }));
    assert.equal((await resultOf(second, `${late}: second settled`)).outcome, "saved");
    assert.equal(events.length, 2);
    assert.equal(events[0]?.result, "saved");
    assert.equal(events[0]?.opId, firstOpId);
    assert.equal(events[1]?.result, "saved");
    assert.equal(events[1]?.opId, secondOpId);
    assert.equal(run.writes().status, "saved");
    assert.equal(run.writes().failedEdit ?? null, null);
    assert.equal(run.writes().notice, null);
    assert.equal(writtenDigestOf(run.artifactId, run.frameId), secondEdited.digest);
    assert.equal(probe.puts.length, 2);
    cleanupWrites(run);
  }
});

test("a late success for a settled write keeps a second failed batch and its notice", async () => {
  const events: BatchEvent[] = [];
  const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
  const probe = fetchProbe();
  globalThis.fetch = probe.fetch as typeof fetch;
  const writes = run.writes();
  const edited = applyTo(HTML, [patchOp()]);
  const first = writes.enqueue([patchOp()], null, run.frameId, "Board");
  await waitFor(() => probe.puts.length === 1, "first held write sent");
  const firstResolve = writes.resolvePending();
  await waitFor(() => probe.states.length === 1, "first receipt asked");
  const secondResolve = writes.resolvePending();
  await waitFor(() => probe.states.length === 2, "second receipt asked");
  probe.states[0]?.reply.resolve(
    json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
  );
  assert.equal(await firstResolve, "settled");
  assert.equal((await resultOf(first, "first receipt settled")).outcome, "saved");
  await waitFor(() => exactOf(run.artifactId, run.frameId, edited.digest) === edited.html, "exact stored");
  writes.enqueue([patchOp(LOGIN, "#333333")], null, run.frameId, "Board", { baseDigest: edited.digest });
  await waitFor(() => interiorChannel(run.artifactId).batches.length === 1, "second batch built");
  const secondOpId = interiorChannel(run.artifactId).batches[0]?.opId ?? "";
  probe.puts[0]?.reply.reject(new Error("network"));
  await waitFor(() => probe.puts.length === 2, "second batch sent");
  assert.equal(probe.puts[1]?.call.body?.htmlDigest, edited.digest);
  assert.equal(probe.puts[1]?.call.body?.expectedSeq, 5);
  probe.puts[1]?.reply.reject(new Error("network"));
  await waitFor(() => probe.states.length === 3, "failed second batch asks state");
  probe.states[2]?.reply.resolve(new Response("unavailable", { status: 503 }));
  await waitFor(
    () =>
      run.writes().failedEdit === secondOpId && run.writes().status === "error" && run.writes().code === "unconfirmed",
    "second batch failure kept",
  );
  assert.match(run.writes().notice ?? "", /not confirmed/);
  const before = writesStateOf(run);
  const eventsBefore = events.length;
  probe.states[1]?.reply.resolve(
    json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
  );
  assert.equal(await secondResolve, "settled");
  await flush();
  assert.deepEqual(writesStateOf(run), before, "late success changes nothing");
  assert.equal(events.length, eventsBefore);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.result, "saved");
  assert.equal(run.writes().failedEdit, secondOpId);
  assert.equal(run.writes().status, "error");
  assert.equal(run.writes().code, "unconfirmed");
  assert.match(run.writes().notice ?? "", /not confirmed/);
  assert.equal(interiorChannel(run.artifactId).failed?.opId, secondOpId);
  assert.equal(writtenDigestOf(run.artifactId, run.frameId), edited.digest);
  cleanupWrites(run);
});

test("an outcome for a settled write after reset changes nothing in the new version", async () => {
  for (const late of ["failed", "saved"] as const) {
    const events: BatchEvent[] = [];
    const run = mountWrites({ onBatchSettled: (event) => events.push(event) });
    const probe = fetchProbe();
    globalThis.fetch = probe.fetch as typeof fetch;
    const edited = applyTo(HTML, [patchOp()]);
    const result = run.writes().enqueue([patchOp()], null, run.frameId, "Board");
    await waitFor(() => probe.puts.length === 1, `${late}: held write sent`);
    const resolved = run.writes().resolvePending();
    await waitFor(() => probe.states.length === 1, `${late}: receipt asked`);
    probe.states[0]?.reply.resolve(
      json({ seq: 5, htmlDigest: edited.digest, opSeq: 5, opHtmlDigest: edited.digest, opApplied: true }),
    );
    assert.equal(await resolved, "settled");
    assert.equal((await resultOf(result, `${late}: receipt settled`)).outcome, "saved");
    await waitFor(() => exactOf(run.artifactId, run.frameId, edited.digest) === edited.html, `${late}: exact stored`);
    run.writes().reset();
    const before = writesStateOf(run);
    const eventsBefore = events.length;
    if (late === "failed") probe.puts[0]?.reply.reject(new Error("network"));
    else probe.puts[0]?.reply.resolve(json({ seq: 5, htmlDigest: edited.digest, applied: 1 }));
    await waitFor(() => !interiorChannel(run.artifactId).running, `${late}: late answer drained`);
    await flush();
    assert.deepEqual(writesStateOf(run), before, `${late}: late answer changes nothing after reset`);
    assert.equal(interiorChannel(run.artifactId).written.has(run.frameId), false);
    assert.equal(events.length, eventsBefore);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.result, "saved");
    assert.equal(run.writes().status, "idle");
    assert.equal(run.writes().code, null);
    assert.equal(run.writes().notice, null);
    assert.equal(run.writes().failedEdit ?? null, null);
    assert.equal(interiorChannel(run.artifactId).batches.length, 0);
    assert.equal(probe.puts.length, 1);
    cleanupWrites(run);
  }
});
