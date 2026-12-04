import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { ARTIFACT_TOOL_NAMES, DOCUMENT_TOOL_NAMES, SCENE_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import { rendersScene } from "@artiflow/domain/kinds";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { v2Scene } from "./scene-fixtures.ts";
import { MAX_SCENE_READ_BYTES, MAX_SCENE_READ_NODES } from "@artiflow/mcp-server/constants";
import type {
  McpBackend,
  McpDocumentDraft,
  McpDraftVersion,
  McpResult,
  McpSceneApplied,
  McpSceneApplyInput,
} from "@artiflow/mcp-server/ports";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import {
  FREEZE_OPERATION_THRESHOLD,
  applyOperationsAndFreeze,
  openDraft,
  type ArtifactDocumentState,
  type DocumentStore,
  type DraftRecord,
  type OperationRecord,
  type SnapshotRecord,
} from "../apps/api/src/domain/documents/service.ts";
import { RULE_BLOCK_TEXT, jsonPayloadOf, textBlocksOf } from "./mcp-reply.ts";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const OWNER = "user-1";
const OTHER = "user-2";
const SCOPES = ["artifacts:write", "artifacts:read"];
const ARTIFACT = "artifact-1";
const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};
const noopDatabase = {} as unknown as Database;

type ToolPayload = Record<string, unknown>;
type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown };
type Advertised = { name: string; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: unknown } };

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const rectNode = (id: string): Record<string, unknown> => ({
  id,
  type: "rect",
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  fill: "#eeeeee",
});
const textNode = (id: string, body: string, y = 0): Record<string, unknown> => ({
  id,
  type: "text",
  x: 0,
  y,
  w: 100,
  h: 20,
  text: body,
});
const frameOf = (id: string, name: string, nodes: Record<string, unknown>[], x = 0): Record<string, unknown> => ({
  id,
  name,
  x,
  y: 0,
  w: 100,
  h: 100,
  nodes,
});
const sceneOf = (frames: Record<string, unknown>[]): Scene => v2Scene(frames);
const canvasText = (frames: Record<string, unknown>[]): string => canonicalScene(sceneOf(frames));
const looseNodeOf = (id: string, x = 0, y = 0): Record<string, unknown> => ({
  id,
  type: "rect",
  x,
  y,
  w: 10,
  h: 10,
  fill: "#dddddd",
});
const looseCanvasText = (frames: Record<string, unknown>[], nodes: Record<string, unknown>[]): string =>
  canonicalScene({ ...sceneOf(frames), nodes } as unknown as Scene);

const HOME = (): Record<string, unknown> => frameOf("f1", "Home", [rectNode("n1")], 100);

const SOURCE_PAGE_HTML = '<!doctype html><html><body><h1 id="card">Shared</h1></body></html>';
const ARTBOARD = (): Record<string, unknown> => {
  const frame = frameOf("f2", "Artboard", [], 900);
  delete frame.nodes;
  return { ...frame, html: SOURCE_PAGE_HTML, mode: "fixed" };
};
const DESIGN_SYSTEM = {
  tokens: [
    { id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" },
    { id: "gap", kind: "spacing", name: "Gap", value: 4 },
  ],
  components: [
    {
      id: "card",
      name: "Card",
      entries: [{ selector: "#card", textHint: "", style: { color: { token: "primary" } } }],
    },
  ],
};

type FakeRevision = SnapshotRecord & { id: string; revision: number };
type FakeOperation = OperationRecord & { id: string };
type FakeArtifact = {
  ownerId: string;
  kind: string;
  title: string | null;
  publishedSeq: number;
  currentRevisionId: string | null;
  deletedAt: Date | null;
};

function fakeStorage(): Storage & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const providerError = (status: number): Error =>
    Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });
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

function canvasWorkspace(seed: { ownerId?: string; kind?: string; text: string }) {
  const storage = fakeStorage();
  const artifacts = new Map<string, FakeArtifact>();
  const drafts = new Map<string, DraftRecord>();
  const operations: FakeOperation[] = [];
  const revisions: FakeRevision[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const store: DocumentStore = {
    async readArtifact(artifactId: string): Promise<ArtifactDocumentState | null> {
      const artifact = artifacts.get(artifactId);
      if (!artifact) return null;
      const mine = revisions.filter((row) => row.artifactId === artifactId);
      const current = mine.find((row) => row.id === artifact.currentRevisionId);
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: mine.length,
        latestSnapshot: current
          ? {
              storageKey: current.storageKey,
              sha256: current.sha256,
              formatVersion: current.formatVersion,
              createdAt: current.createdAt,
            }
          : null,
      };
    },
    async readDraft(artifactId: string): Promise<DraftRecord | null> {
      return drafts.get(artifactId) ?? null;
    },
    async insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord> {
      if (!drafts.has(record.artifactId)) drafts.set(record.artifactId, record);
      return drafts.get(record.artifactId) as DraftRecord;
    },
    async readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null> {
      return operations.find((row) => row.artifactId === artifactId && row.idempotencyKey === idempotencyKey) ?? null;
    },
    async readSnapshotAtOrBefore(artifactId: string, seq: number) {
      const candidates = revisions
        .filter((row) => row.artifactId === artifactId && row.seqTo <= seq)
        .sort((left, right) => right.seqTo - left.seqTo || right.revision - left.revision);
      const row = candidates[0];
      return row
        ? { seqTo: row.seqTo, storageKey: row.storageKey, sha256: row.sha256, formatVersion: row.formatVersion }
        : null;
    },
    async readAppliedOperations(artifactId: string, afterSeq: number, toSeq: number): Promise<OperationRecord[]> {
      return operations
        .filter((row) => row.artifactId === artifactId && row.result === "applied")
        .filter((row) => row.seq > afterSeq && row.seq <= toSeq)
        .sort((left, right) => left.seq - right.seq);
    },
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
    commitSnapshot: (input) =>
      serial(async () => {
        const artifact = artifacts.get(input.revision.artifactId);
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        if (
          artifact.publishedSeq !== input.expectedPublishedSeq ||
          (drafts.get(input.revision.artifactId)?.seq ?? artifact.publishedSeq) !== input.expectedDraftSeq
        )
          return { committed: false, revisionId: null, revisionNumber: null };
        if (input.operation) {
          if (operations.some((row) => row.idempotencyKey === input.operation?.idempotencyKey))
            return { committed: false, revisionId: null, revisionNumber: null };
          operations.push({ ...input.operation, id: `op-${operations.length + 1}` });
        }
        const revisionNumber = revisions.filter((row) => row.artifactId === input.revision.artifactId).length + 1;
        const id = `revision-${revisionNumber}`;
        revisions.push({ ...input.revision, id, revision: revisionNumber });
        artifact.publishedSeq = input.revision.seqTo;
        artifact.currentRevisionId = id;
        if (input.draft) drafts.set(input.draft.artifactId, input.draft);
        return { committed: true, revisionId: id, revisionNumber };
      }),
  };

  const bytes = new TextEncoder().encode(seed.text);
  const storageKey = "artifacts/artifact-1-1";
  storage.objects.set(storageKey, bytes);
  revisions.push({
    id: "revision-1",
    revision: 1,
    artifactId: ARTIFACT,
    formatVersion: SCENE_FORMAT_VERSION,
    seqFrom: 0,
    seqTo: 0,
    sizeBytes: bytes.length,
    sha256: digestOf(bytes),
    storageKey,
    blockIndex: null,
    createdAt: NOW,
  });
  artifacts.set(ARTIFACT, {
    ownerId: seed.ownerId ?? OWNER,
    kind: seed.kind ?? "canvas",
    title: "Canvas",
    publishedSeq: 0,
    currentRevisionId: "revision-1",
    deletedAt: null,
  });

  const gate = (ownerId: string, artifactId: string): McpResult<{ kind: string }> => {
    const artifact = artifacts.get(artifactId);
    if (!artifact || artifact.ownerId !== ownerId)
      return { ok: false, kind: "not_found", reason: "artifact_not_visible_to_owner" };
    if (artifact.deletedAt) return { ok: false, kind: "gone", reason: "artifact_deleted" };
    if (!rendersScene(artifact.kind))
      return { ok: false, kind: "wrong_kind", reason: "artifact_is_not_a_canvas", artifactKind: artifact.kind };
    return { ok: true, value: { kind: artifact.kind } };
  };
  const backend: McpBackend = {
    ...createMcpBackend(noopDatabase, {} as never, CAPS),
    selectReadRevision: async (_executor, ownerId: string, artifactId: string) => {
      const artifact = artifacts.get(artifactId);
      if (!artifact || artifact.ownerId !== ownerId) return null;
      const revision = revisions.find((row) => row.id === artifact.currentRevisionId);
      return {
        id: revision?.id ?? null,
        revisionNumber: revision?.revision ?? null,
        storageKey: revision?.storageKey ?? null,
        sha256: revision?.sha256 ?? null,
        sizeBytes: revision?.sizeBytes ?? null,
        deletedAt: artifact.deletedAt,
        kind: artifact.kind,
        title: artifact.title,
      };
    },
    documentDraft: async (ownerId: string, artifactId: string): Promise<McpResult<McpDocumentDraft>> => {
      const described = gate(ownerId, artifactId);
      if (!described.ok) return described;
      const opened = await openDraft({ store, storage, artifactId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      return {
        ok: true,
        value: {
          artifactId,
          kind: described.value.kind,
          seq: opened.value.seq,
          publishedSeq: artifacts.get(artifactId)?.publishedSeq ?? opened.value.seq,
          text: opened.value.text,
        },
      };
    },
    documentVersion: async (ownerId: string, artifactId: string): Promise<McpResult<McpDraftVersion>> => {
      const described = gate(ownerId, artifactId);
      if (!described.ok) return described;
      const artifact = artifacts.get(artifactId);
      const draft = drafts.get(artifactId);
      return {
        ok: true,
        value: {
          draftSeq: draft?.seq ?? artifact?.publishedSeq ?? 0,
          publishedSeq: artifact?.publishedSeq ?? 0,
          revisionId: artifact?.currentRevisionId ?? null,
        },
      };
    },
    sceneApply: async (input: McpSceneApplyInput): Promise<McpResult<McpSceneApplied>> => {
      const described = gate(input.ownerId, input.artifactId);
      if (!described.ok) return described;
      const applied = await applyOperationsAndFreeze({
        store,
        storage,
        artifactId: input.artifactId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        now: NOW,
      });
      if (!applied.ok)
        return {
          ok: false,
          kind: applied.kind,
          reason: applied.reason,
          currentSeq: applied.currentSeq,
          opIndex: applied.opIndex,
        };
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          seq: applied.value.seq,
          applied: applied.value.applied,
          replayed: applied.value.replayed,
          published: applied.value.published,
          revisionId: applied.value.revisionId,
          publishedSeq: applied.value.publishedSeq,
          publish: applied.value.publish,
          publishFailure: applied.value.publishFailure,
          boxes: applied.value.boxes,
          violations: applied.value.violations,
        },
      };
    },
  };
  const sceneOfDraft = (): Scene => {
    const state = drafts.get(ARTIFACT)?.state as { scene: Scene } | undefined;
    assert.ok(state, "a draft for the artifact exists");
    return state.scene;
  };
  return { backend, storage, drafts, operations, revisions, sceneOfDraft };
}

const connect = async (
  backend: McpBackend,
  scopes: string[] = SCOPES,
  serving: { publicOrigin?: string; database?: Database } = {},
): Promise<{
  callTool: (name: string, args: ToolPayload) => Promise<ToolResult>;
  names: string[];
  tools: Advertised[];
}> => {
  const server = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...serving,
  })({ userId: OWNER, scopes });
  const client = new Client({ name: "scene-tools-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const tools = (await client.listTools()).tools as unknown as Advertised[];
  return {
    callTool: (name, args) => client.callTool({ name, arguments: args }) as Promise<ToolResult>,
    names: tools.map((tool) => tool.name),
    tools,
  };
};

const payloadOf = (result: ToolResult): ToolPayload => jsonPayloadOf(result) as ToolPayload;
const ok = (result: ToolResult): ToolPayload => {
  assert.equal(result.isError ?? false, false, JSON.stringify(payloadOf(result)));
  return payloadOf(result);
};
const refused = (result: ToolResult, error: string): ToolPayload => {
  assert.equal(result.isError, true, `expected a typed refusal, got ${JSON.stringify(payloadOf(result))}`);
  const payload = payloadOf(result);
  assert.equal(payload.error, error, JSON.stringify(payload));
  return payload;
};

test("scene_outline answers one entry per frame and never a node body", async () => {
  const frames = Array.from({ length: 12 }, (_, index) =>
    frameOf(`frame-${index + 1}`, `Screen ${index + 1}`, [
      rectNode(`node-alpha-${index + 1}`),
      textNode(`text-${index + 1}`, "secret-node-body"),
    ]),
  );
  const { callTool } = await connect(canvasWorkspace({ text: canvasText(frames) }).backend);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.artifactId, ARTIFACT);
  assert.equal(outline.revisionId, "revision-1");
  assert.equal(outline.seq, 0, "the outline names the draft sequence it read");
  assert.equal(outline.formatVersion, SCENE_FORMAT_VERSION);
  assert.equal(outline.frameCount, 12);
  const listed = outline.frames as ToolPayload[];
  assert.equal(listed.length, 12, "twelve frames are twelve entries");
  for (const entry of listed)
    assert.deepEqual(Object.keys(entry).sort(), ["bbox", "id", "name", "nodeCount"], "an entry is a frame header");
  assert.deepEqual(
    listed.map((entry) => entry.id),
    frames.map((frame) => frame.id),
    "the outline keeps the scene order",
  );
  assert.equal(listed[0]?.nodeCount, 2);
  const serialized = JSON.stringify(outline);
  assert.equal(serialized.includes("secret-node-body"), false, "no node body reaches the wire");
  assert.equal(serialized.includes("node-alpha"), false, "no node id reaches the wire");
});

test("scene_outline costs one line per frame on a 200-node scene", async () => {
  const frames = Array.from({ length: 4 }, (_, frameIndex) =>
    frameOf(
      `frame-${frameIndex + 1}`,
      `Screen ${frameIndex + 1}`,
      Array.from({ length: 50 }, (_, nodeIndex) => rectNode(`node-${frameIndex + 1}-${nodeIndex + 1}`)),
      frameIndex * 100,
    ),
  );
  const text = canvasText(frames);
  const { callTool } = await connect(canvasWorkspace({ text }).backend);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  const observedBytes = Buffer.byteLength(JSON.stringify(outline), "utf8");
  assert.equal(
    (outline.frames as ToolPayload[]).reduce((sum, entry) => sum + Number(entry.nodeCount), 0),
    200,
    "the scene really holds two hundred nodes",
  );
  assert.ok(observedBytes < 2048, `the outline of a 200-node scene is ${observedBytes} bytes`);
  assert.ok(
    observedBytes * 10 < Buffer.byteLength(text, "utf8"),
    "the outline is an order of magnitude smaller than the scene document it summarises",
  );
});

test("the acceptance budget: a 200-node scene is inspected without reading it in full", async () => {
  const frames = Array.from({ length: 10 }, (_, frameIndex) =>
    frameOf(
      `frame-${frameIndex + 1}`,
      `Screen ${frameIndex + 1}`,
      Array.from({ length: 20 }, (_, nodeIndex) => rectNode(`node-${frameIndex + 1}-${nodeIndex + 1}`)),
      frameIndex * 100,
    ),
  );
  const text = canvasText(frames);
  const { callTool } = await connect(canvasWorkspace({ text }).backend);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "frame-1" }));
  const storedBytes = Buffer.byteLength(text, "utf8");
  const outlineBytes = Buffer.byteLength(JSON.stringify(outline), "utf8");
  const readBytes = Buffer.byteLength(JSON.stringify(read), "utf8");
  const inspectedBytes = outlineBytes + readBytes;
  assert.equal(
    (outline.frames as ToolPayload[]).reduce((sum, entry) => sum + Number(entry.nodeCount), 0),
    200,
    "the scene holds two hundred nodes",
  );
  assert.equal((read.frame as ToolPayload).nodeCount, 20, "one frame, not the whole scene");
  assert.ok(
    inspectedBytes <= 3584,
    `outline plus one read costs ${inspectedBytes} bytes, under the 3584 ceiling that leaves room for the reply envelope`,
  );
  assert.ok(
    inspectedBytes * 5 <= storedBytes,
    `${inspectedBytes} inspected bytes stay at least five times below the ${storedBytes} stored bytes`,
  );
});

test("scene_read returns exactly one frame with its own nodes", async () => {
  const frames = [
    frameOf("home", "Home", [rectNode("home-node"), textNode("home-text", "Home body")]),
    frameOf("checkout", "Checkout", [rectNode("checkout-node"), textNode("checkout-text", "Pay now")]),
  ];
  const { callTool } = await connect(canvasWorkspace({ text: canvasText(frames) }).backend);
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "checkout" }));
  assert.equal(read.artifactId, ARTIFACT);
  assert.equal(read.revisionId, "revision-1");
  assert.equal(read.seq, 0);
  const frame = read.frame as ToolPayload;
  assert.equal(frame.id, "checkout");
  assert.equal(frame.name, "Checkout");
  assert.equal(frame.nodeCount, 2);
  assert.deepEqual(
    (frame.nodes as ToolPayload[]).map((node) => node.id),
    ["checkout-node", "checkout-text"],
    "the frame carries its own nodes and nothing from the sibling frame",
  );
  assert.deepEqual(frame.bbox, { x: 0, y: 0, w: 100, h: 20 });
  assert.equal(JSON.stringify(read).includes("home-node"), false, "the other frame is absent");
});

test("scene_read narrows to the requested nodeIds and refuses an id the frame does not hold", async () => {
  const frames = [
    frameOf("home", "Home", [rectNode("a"), rectNode("b"), rectNode("c")]),
    frameOf("checkout", "Checkout", [rectNode("other")]),
  ];
  const { callTool } = await connect(canvasWorkspace({ text: canvasText(frames) }).backend);
  const narrowed = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "home", nodeIds: ["c", "a"] }));
  const frame = narrowed.frame as ToolPayload;
  assert.deepEqual(
    (frame.nodes as ToolPayload[]).map((node) => node.id),
    ["a", "c"],
    "only the requested nodes come back, in frame order",
  );
  assert.equal(frame.nodeCount, 2);
  const refusedNode = refused(
    await callTool("scene_read", { artifactId: ARTIFACT, frameId: "home", nodeIds: ["a", "missing"] }),
    "unknown_node",
  );
  assert.equal(refusedNode.message, "node_not_in_frame");
  assert.equal(refusedNode.nodeId, "missing");
});

test("scene_read refuses an unknown frame id by name", async () => {
  const { callTool } = await connect(canvasWorkspace({ text: canvasText([frameOf("home", "Home", [])]) }).backend);
  const payload = refused(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "missing" }), "unknown_frame");
  assert.equal(payload.message, "frame_not_in_scene");
  assert.equal(payload.frameId, "missing");
});

test("the scene tools refuse every kind that is not a scene with wrong_kind", async () => {
  const markdown = canvasText([frameOf("home", "Home", [rectNode("a")])]);
  for (const kind of ["markdown", "html"] as const) {
    const { callTool } = await connect(canvasWorkspace({ kind, text: markdown }).backend);
    for (const [name, args] of [
      ["scene_outline", { artifactId: ARTIFACT }],
      ["scene_system", { artifactId: ARTIFACT }],
      ["artifact_get_scene", { artifactId: ARTIFACT }],
      ["scene_read", { artifactId: ARTIFACT, frameId: "home" }],
      ["scene_apply", { artifactId: ARTIFACT, baseSeq: 0, idempotencyKey: "k", ops: [{ op: "remove_node", id: "a" }] }],
    ] as [string, ToolPayload][]) {
      const payload = refused(await callTool(name, args), "wrong_kind");
      assert.equal(payload.message, "artifact_is_not_a_canvas", `${name} names its existing reason`);
      assert.equal(payload.kind, kind, `${name} names the refused kind`);
      assert.equal(payload.artifactId, ARTIFACT);
    }
  }
});

test("a deck opens its scene draft, applies one batch and reads it back through scene_outline", async () => {
  const workspace = canvasWorkspace({ kind: "deck", text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const before = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(before.seq, 0, "the deck opens the same draft a canvas opens");
  assert.equal(before.formatVersion, SCENE_FORMAT_VERSION);
  assert.deepEqual(
    (before.frames as ToolPayload[]).map((entry) => entry.id),
    ["f1"],
    "the deck's slides are its frames, in order",
  );
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: before.seq,
      idempotencyKey: "deck-1",
      ops: [
        { op: "move_node", id: "n1", x: 40, y: 30 },
        { op: "add_node", frameId: "f1", node: { id: "n2", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" } },
      ],
    }),
  );
  assert.equal(applied.seq, 1, "the batch advances the deck draft once");
  assert.equal(applied.applied, 2);
  assert.equal(applied.replayed, false);
  assert.equal(applied.published, false, "one small batch publishes nothing");
  assert.deepEqual(applied.boxes, [
    { id: "n1", frameId: "f1", x: 140, y: 30, w: 10, h: 10 },
    { id: "n2", frameId: "f1", x: 105, y: 6, w: 7, h: 8 },
  ]);
  assert.deepEqual(applied.violations, []);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.seq, 1, "the outline reads the deck draft, not the published snapshot");
  assert.equal((outline.frames as ToolPayload[])[0]?.nodeCount, 2, "the added node is in the deck's slide");
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.deepEqual(
    ((read.frame as ToolPayload).nodes as ToolPayload[]).map((node) => node.id),
    ["n1", "n2"],
    "the read shows what the deck accepted",
  );
  assert.equal(workspace.operations.length, 1, "one operation row per accepted deck batch");
  assert.equal(workspace.revisions.length, 1, "below the freeze threshold a deck publishes nothing");
});

test("scene_apply reorders a slide's nodes and the read shows the new order", async () => {
  const workspace = canvasWorkspace({ kind: "deck", text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const before = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: before.seq,
      idempotencyKey: "reorder-1",
      ops: [
        { op: "add_node", frameId: "f1", node: { id: "n2", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" } },
        { op: "reorder_node", id: "n2", index: 0 },
      ],
    }),
  );
  assert.equal(applied.applied, 2);
  assert.deepEqual(
    applied.boxes,
    [{ id: "n2", frameId: "f1", x: 105, y: 6, w: 7, h: 8 }],
    "a reordering reports no box of its own",
  );
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.deepEqual(
    ((read.frame as ToolPayload).nodes as ToolPayload[]).map((node) => node.id),
    ["n2", "n1"],
    "the read shows the new painting order",
  );
});

test("a deck accepts the replace_scene escape hatch the canvas accepts", async () => {
  const workspace = canvasWorkspace({ kind: "deck", text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const replacement = [frameOf("slide-2", "Second", [rectNode("n9")]), frameOf("slide-1", "First", [])];
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "deck-restore",
      ops: [{ op: "replace_scene", scene: sceneOf(replacement) }],
    }),
  );
  assert.equal(applied.applied, 1);
  assert.deepEqual(
    applied.boxes,
    [{ id: "n9", frameId: "slide-2", x: 0, y: 0, w: 10, h: 10 }],
    "the escape hatch reports the boxes of the whole new deck",
  );
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.deepEqual(
    (outline.frames as ToolPayload[]).map((entry) => entry.id),
    ["slide-2", "slide-1"],
    "the deck keeps the order the replacement named",
  );
});

test("the scene tools refuse an artifact the caller does not own", async () => {
  const { callTool } = await connect(
    canvasWorkspace({ ownerId: OTHER, text: canvasText([frameOf("home", "Home", [])]) }).backend,
  );
  for (const [name, args] of [
    ["scene_outline", { artifactId: ARTIFACT }],
    ["scene_read", { artifactId: ARTIFACT, frameId: "home" }],
    [
      "scene_apply",
      { artifactId: ARTIFACT, baseSeq: 0, idempotencyKey: "k", ops: [{ op: "remove_frame", id: "home" }] },
    ],
  ] as [string, ToolPayload][]) {
    const payload = refused(await callTool(name, args), "not_found");
    assert.equal(payload.message, "artifact_not_visible_to_owner", `${name} reports the ownership gate`);
  }
});

test("the scene tools refuse a canvas whose stored bytes are not a scene", async () => {
  const { callTool } = await connect(canvasWorkspace({ text: "not a scene" }).backend);
  for (const [name, args] of [
    ["scene_outline", { artifactId: ARTIFACT }],
    ["scene_read", { artifactId: ARTIFACT, frameId: "home" }],
  ] as [string, ToolPayload][]) {
    const payload = refused(await callTool(name, args), "invalid_scene");
    assert.equal(payload.message, "malformed_scene", `${name} names the scene refusal`);
  }
});

test("scene_read refuses a frame past the node cap and still serves a narrow read of it", async () => {
  const nodes = Array.from({ length: MAX_SCENE_READ_NODES + 1 }, (_, index) => rectNode(`node-${index + 1}`));
  const { callTool } = await connect(canvasWorkspace({ text: canvasText([frameOf("big", "Big", nodes)]) }).backend);
  const payload = refused(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "big" }), "too_large");
  assert.equal(payload.message, "read_window_exceeds_the_node_cap");
  assert.equal(payload.maxNodes, MAX_SCENE_READ_NODES);
  assert.equal(payload.requestedNodes, MAX_SCENE_READ_NODES + 1);
  const narrowed = ok(
    await callTool("scene_read", { artifactId: ARTIFACT, frameId: "big", nodeIds: ["node-1", "node-2"] }),
  );
  assert.equal((narrowed.frame as ToolPayload).nodeCount, 2, "the cap bounds one read, not the scene");
});

test("scene_read refuses a frame past the byte cap instead of truncating it", async () => {
  const nodes = Array.from({ length: 5 }, (_, index) => textNode(`text-${index + 1}`, "x".repeat(20_000), index * 20));
  const { callTool } = await connect(canvasWorkspace({ text: canvasText([frameOf("heavy", "Heavy", nodes)]) }).backend);
  const payload = refused(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "heavy" }), "too_large");
  assert.equal(payload.message, "read_window_exceeds_the_byte_cap");
  assert.equal(payload.maxBytes, MAX_SCENE_READ_BYTES);
  assert.ok(Number(payload.observedBytes) > MAX_SCENE_READ_BYTES, "the observed size is reported, not hidden");
  const narrowed = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "heavy", nodeIds: ["text-1"] }));
  assert.equal((narrowed.frame as ToolPayload).nodeCount, 1);
});

test("the scene tools are registered as three reads and one writer next to the artifact tools", async () => {
  const { names, tools } = await connect(canvasWorkspace({ text: canvasText([HOME()]) }).backend);
  assert.deepEqual(names.slice().sort(), [...ARTIFACT_TOOL_NAMES].sort());
  assert.deepEqual([...SCENE_TOOL_NAMES], ["scene_outline", "scene_system", "scene_read", "scene_apply"]);
  for (const name of ["scene_outline", "scene_system", "scene_read"] as const) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `${name} is advertised`);
    assert.equal(tool?.annotations?.readOnlyHint, true, `${name} reads and says so`);
    assert.equal(tool?._meta?.ui, undefined, `${name} binds no UI resource`);
  }
  const apply = tools.find((candidate) => candidate.name === "scene_apply");
  assert.ok(apply, "scene_apply is advertised");
  assert.equal(apply?.annotations, undefined, "scene_apply writes, so it carries no annotations");
  assert.equal(apply?._meta?.ui, undefined, "scene_apply binds no UI resource");
  for (const name of SCENE_TOOL_NAMES) {
    assert.equal(DOCUMENT_TOOL_NAMES.includes(name as never), false, `${name} is not a document tool`);
    assert.equal(ARTIFACT_TOOL_NAMES.includes(name as never), true, `${name} is on the artifact surface`);
  }
});

test("scene_apply requires the write scope and the scene reads require the read scope", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const writer = await connect(workspace.backend, ["artifacts:write"]);
  for (const [name, args] of [
    ["scene_outline", { artifactId: ARTIFACT }],
    ["scene_system", { artifactId: ARTIFACT }],
    ["scene_read", { artifactId: ARTIFACT, frameId: "f1" }],
  ] as [string, ToolPayload][]) {
    const payload = refused(await writer.callTool(name, args), "insufficient_scope");
    assert.equal(payload.scope, "artifacts:read", `${name} requires the read scope`);
  }
  const reader = await connect(workspace.backend, ["artifacts:read"]);
  const payload = refused(
    await reader.callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "k",
      ops: [{ op: "remove_node", id: "n1" }],
    }),
    "insufficient_scope",
  );
  assert.equal(payload.scope, "artifacts:write", "scene_apply requires the write scope");
});

test("scene_apply applies a batch, answers the boxes and both reads show the change", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const before = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(before.seq, 0);
  assert.equal((before.frames as ToolPayload[])[0]?.nodeCount, 1);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: before.seq,
      idempotencyKey: "canvas-1",
      ops: [
        { op: "move_node", id: "n1", x: 40, y: 30 },
        { op: "add_node", frameId: "f1", node: { id: "n2", type: "rect", x: 5, y: 6, w: 7, h: 8, fill: "#0af" } },
      ],
    }),
  );
  assert.deepEqual(Object.keys(applied).sort(), [
    "applied",
    "artifactId",
    "baseSeq",
    "boxes",
    "publish",
    "publishFailure",
    "published",
    "publishedSeq",
    "replayed",
    "revisionId",
    "seq",
    "violations",
  ]);
  assert.equal(applied.artifactId, ARTIFACT);
  assert.equal(applied.baseSeq, 0);
  assert.equal(applied.seq, 1, "the batch advances the draft sequence once");
  assert.equal(applied.applied, 2, "two operations applied");
  assert.equal(applied.replayed, false);
  assert.equal(applied.published, false);
  assert.equal(applied.revisionId, null);
  assert.deepEqual(applied.boxes, [
    { id: "n1", frameId: "f1", x: 140, y: 30, w: 10, h: 10 },
    { id: "n2", frameId: "f1", x: 105, y: 6, w: 7, h: 8 },
  ]);
  assert.deepEqual(applied.violations, [], "an accepted batch verifies clean");
  assert.equal(workspace.operations.length, 1, "one operation row per accepted batch");
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.seq, 1, "the outline reads the draft, not the published snapshot");
  assert.equal((outline.frames as ToolPayload[])[0]?.nodeCount, 2, "the added node is in the outline");
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.equal(read.seq, 1, "the read follows the draft too");
  const nodes = (read.frame as ToolPayload).nodes as ToolPayload[];
  assert.deepEqual(
    nodes.map((node) => node.id),
    ["n1", "n2"],
    "the read shows what the batch changed",
  );
  assert.deepEqual([nodes[0]?.x, nodes[0]?.y], [40, 30], "the moved node reads at its new position");
  assert.equal(workspace.revisions.length, 1, "below the freeze threshold nothing is published");
  assert.equal(workspace.storage.objects.size, 1, "no snapshot object without a freeze");
});

test("scene_system answers the empty design system of a design that has none", async () => {
  const { callTool } = await connect(canvasWorkspace({ text: canvasText([HOME()]) }).backend);
  const system = ok(await callTool("scene_system", { artifactId: ARTIFACT }));
  assert.deepEqual(system.tokens, []);
  assert.deepEqual(system.components, []);
  assert.deepEqual(system.dangling, []);
  assert.equal(system.css, "", "no tokens means no declared variables");
  assert.equal(system.seq, 0);
});

test("an agent stores the system, binds a preset and reads where it is used", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME(), ARTBOARD()]) });
  const { callTool } = await connect(workspace.backend);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "system-1",
      ops: [
        { op: "set_system", system: DESIGN_SYSTEM },
        { op: "apply_component", frameId: "f2", componentId: "card" },
      ],
    }),
  );
  assert.equal(applied.applied, 2);
  const system = ok(await callTool("scene_system", { artifactId: ARTIFACT }));
  assert.deepEqual(system.tokens, DESIGN_SYSTEM.tokens);
  assert.equal(system.css, ":root{--af-color-primary:#ff6a2b;--af-spacing-gap:4px}");
  const components = system.components as ToolPayload[];
  assert.deepEqual(components[0]?.usedBy, [{ frameId: "f2", frameName: "Artboard" }]);
  assert.deepEqual(components[0]?.entries, DESIGN_SYSTEM.components[0]?.entries);
  assert.deepEqual(system.dangling, []);

  const removed = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: system.seq,
      idempotencyKey: "system-2",
      ops: [{ op: "remove_component", frameId: "f2", componentId: "card" }],
    }),
  );
  assert.equal(removed.applied, 1);
  const after = ok(await callTool("scene_system", { artifactId: ARTIFACT }));
  assert.deepEqual((after.components as ToolPayload[])[0]?.usedBy, []);
});

test("an invalid token or an unknown component refuses by name through scene_apply", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME(), ARTBOARD()]) });
  const { callTool } = await connect(workspace.backend);
  const invalidToken = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "bad-token",
      ops: [
        {
          op: "set_system",
          system: { tokens: [{ id: "primary", kind: "color", name: "Primary", value: "url(x)" }], components: [] },
        },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(invalidToken.message, "invalid_system");
  const unknown = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "unknown-component",
      ops: [{ op: "apply_component", frameId: "f2", componentId: "card" }],
    }),
    "invalid_operation",
  );
  assert.equal(unknown.message, "unknown_component");
  const system = ok(await callTool("scene_system", { artifactId: ARTIFACT }));
  assert.deepEqual(system.tokens, [], "a refused batch stores no token");
  assert.deepEqual(system.components, [], "a refused batch stores no component");
});

test("a stale baseSeq refuses with the current sequence and changes nothing", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "canvas-1",
      ops: [{ op: "move_node", id: "n1", x: 40, y: 30 }],
    }),
  );
  const sceneBefore = canonicalScene(workspace.sceneOfDraft());
  const stale = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "canvas-2",
      ops: [{ op: "move_node", id: "n1", x: 0, y: 0 }],
    }),
    "concurrent_edit",
  );
  assert.equal(stale.message, "base_sequence_is_stale");
  assert.equal(stale.currentSeq, 1, "the refusal carries the sequence to rebase on");
  assert.deepEqual(stale.recovery, {
    tool: "scene_outline",
    arguments: { artifactId: ARTIFACT },
    nextStep:
      "Re-read, rebuild the batch against what you read, and apply it with baseSeq set to the currentSeq of this refusal.",
    resend: false,
  });
  assert.equal(workspace.operations.length, 1, "a refused batch appends no row");
  assert.equal(canonicalScene(workspace.sceneOfDraft()), sceneBefore, "the scene is untouched");
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.seq, 1, "the draft sequence did not move");
});

test("an idempotency replay answers once and applies once", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const input = {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "canvas-same",
    ops: [{ op: "move_node", id: "n1", x: 40, y: 30 }],
  };
  const first = ok(await callTool("scene_apply", input));
  const replay = ok(await callTool("scene_apply", input));
  assert.equal(first.replayed, false);
  assert.equal("recovery" in replay, false, "a clean replay is a confirmation, not a refusal to recover from");
  assert.equal(replay.replayed, true, "the replay says it replayed");
  assert.deepEqual(
    [replay.seq, replay.applied, replay.boxes],
    [first.seq, first.applied, []],
    "a replay answers the recorded sequence and applies nothing new",
  );
  assert.equal(workspace.operations.length, 1, "the replay adds no row");
  assert.deepEqual(
    workspace.sceneOfDraft().frames[0]?.nodes[0],
    { id: "n1", type: "rect", x: 40, y: 30, w: 10, h: 10, fill: "#eeeeee" },
    "the scene is applied exactly once",
  );
});

test("a batch whose second operation fails names the index and leaves the scene byte-identical", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  const sceneBefore = canonicalScene(workspace.sceneOfDraft());
  const rejected = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "canvas-rejected",
      ops: [
        { op: "move_node", id: "n1", x: 40, y: 30 },
        { op: "update_node", id: "n1", props: { w: 0 } },
      ],
    }),
    "invalid_operation",
  );
  assert.equal(rejected.message, "non_positive_size", "the engine reason reaches the caller");
  assert.equal(rejected.opIndex, 1, "the failing index is named");
  assert.equal(rejected.currentSeq, 0, "the sequence the caller should retry from is named");
  assert.equal(canonicalScene(workspace.sceneOfDraft()), sceneBefore, "the first operation was rolled back");
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.seq, 0, "a refused batch does not advance the draft");
  assert.equal(workspace.revisions.length, 1, "a refused batch publishes nothing");
});

test("crossing the freeze threshold publishes and the outline still reads the draft", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  let seq = 0;
  const published: boolean[] = [];
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD; index += 1) {
    const applied = ok(
      await callTool("scene_apply", {
        artifactId: ARTIFACT,
        baseSeq: seq,
        idempotencyKey: `canvas-${index}`,
        ops: [{ op: "move_node", id: "n1", x: index % 80, y: 0 }],
      }),
    );
    seq = Number(applied.seq);
    published.push(applied.published === true);
    if (applied.published !== true) assert.equal(applied.revisionId, null);
  }
  assert.deepEqual([...new Set(published.slice(0, FREEZE_OPERATION_THRESHOLD - 1))], [false], "nothing freezes below");
  assert.equal(published[FREEZE_OPERATION_THRESHOLD - 1], true, "the operation that crosses the threshold freezes");
  assert.equal(workspace.revisions.length, 2, "one extra snapshot covers the batch history");
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.revisionId, "revision-2", "the outline names the revision the freeze published");
  assert.equal(outline.seq, FREEZE_OPERATION_THRESHOLD, "and still reads the draft sequence");
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  const nodes = (read.frame as ToolPayload).nodes as ToolPayload[];
  assert.equal(nodes[0]?.x, FREEZE_OPERATION_THRESHOLD % 80, "the read sees the last edit made after the freeze");
});

test("a canvas that moved past its published revision says so in every read", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  let seq = 0;
  for (let index = 1; index <= FREEZE_OPERATION_THRESHOLD; index += 1) {
    const applied = ok(
      await callTool("scene_apply", {
        artifactId: ARTIFACT,
        baseSeq: seq,
        idempotencyKey: `frozen-${index}`,
        ops: [{ op: "move_node", id: "n1", x: index % 80, y: 0 }],
      }),
    );
    seq = Number(applied.seq);
  }
  const atPublish = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.deepEqual(
    atPublish.versionState,
    {
      content: "draft",
      draftSeq: FREEZE_OPERATION_THRESHOLD,
      publishedSeq: FREEZE_OPERATION_THRESHOLD,
      revisionId: "revision-2",
      unpublished: false,
    },
    "the outline reads the draft, and the freeze published exactly that sequence",
  );
  ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: seq,
      idempotencyKey: "after-freeze",
      ops: [{ op: "move_node", id: "n1", x: 77, y: 12 }],
    }),
  );
  const moved = {
    content: "draft",
    draftSeq: FREEZE_OPERATION_THRESHOLD + 1,
    publishedSeq: FREEZE_OPERATION_THRESHOLD,
    revisionId: "revision-2",
    unpublished: true,
  };
  assert.deepEqual(ok(await callTool("scene_outline", { artifactId: ARTIFACT })).versionState, moved);
  assert.deepEqual(
    ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" })).versionState,
    moved,
    "a frame read reports the same draft against the same published revision",
  );
  assert.deepEqual(ok(await callTool("scene_read", { artifactId: ARTIFACT })).versionState, moved);
});

test("the scene reads lead with the external-content rule and a confirmation carries none", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const outline = await callTool("scene_outline", { artifactId: ARTIFACT });
  assert.equal(textBlocksOf(outline.content)[1], RULE_BLOCK_TEXT, "the rule follows the JSON block a client parses");
  assert.deepEqual(ok(outline).provenance, { external: ["frames[].name", "pages[].name"] });
  const frame = await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" });
  assert.equal(textBlocksOf(frame.content)[1], RULE_BLOCK_TEXT);
  assert.deepEqual(ok(frame).provenance, { external: ["frame.name"] });
  const applied = await callTool("scene_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "plain-confirmation",
    ops: [{ op: "move_node", id: "n1", x: 10, y: 10 }],
  });
  const confirmation = ok(applied);
  assert.equal(textBlocksOf(applied.content).length, 1, "a confirmation is one JSON block and nothing else");
  assert.equal("provenance" in confirmation, false, "a sequence and a box hold no text written by people");
  assert.equal("versionState" in confirmation, false, "a write reports the sequence it stored, not a version state");
});

test("an artboard digest that moved refuses and names the read that recovers it", async () => {
  const workspace = canvasWorkspace({ text: artboardText() });
  const backend: McpBackend = {
    ...workspace.backend,
    sceneApply: async () => ({
      ok: false,
      kind: "stale_artboard",
      reason: "artboard_html_moved",
      currentHtmlDigest: sceneArtboardDigest(SOURCE_PAGE_HTML),
    }),
  };
  const { callTool } = await connect(backend);
  const failure = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "stale-board",
      ops: [
        {
          op: "edit_artboard",
          frameId: "board-a",
          htmlDigest: "0".repeat(64),
          ops: [{ kind: "patch", nodeId: "card", ops: [{ kind: "inline-style", name: "color", value: "#101010" }] }],
        },
      ],
    }),
    "stale_artboard",
  );
  assert.equal(failure.currentHtmlDigest, sceneArtboardDigest(SOURCE_PAGE_HTML), "the live digest travels");
  assert.deepEqual(failure.recovery, {
    tool: "scene_read",
    arguments: { artifactId: ARTIFACT, frameId: "board-a" },
    nextStep: "Use the htmlSha256 it reports as htmlDigest and rebuild the element operations.",
    resend: false,
  });
  const unread = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "board-a" }));
  assert.equal((unread.frame as ToolPayload).htmlSha256, failure.currentHtmlDigest, "and that read answers it");
});

test("an agent creates a loose canvas node and reads it back without a frameId", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "loose-add",
      ops: [{ op: "add_canvas_node", node: looseNodeOf("loose-1", 40, 50) }],
    }),
  );
  assert.equal(applied.applied, 1, "the canvas operation applies");
  assert.equal(applied.seq, 1);
  assert.deepEqual(applied.boxes, [], "a loose node has no frame, so the batch reports no box for it");
  assert.deepEqual(applied.violations, []);
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT }));
  assert.deepEqual(Object.keys(read).sort(), ["artifactId", "canvas", "revisionId", "seq", "versionState"]);
  assert.equal(read.artifactId, ARTIFACT);
  assert.equal(read.revisionId, "revision-1");
  assert.equal(read.seq, 1, "the loose read follows the draft");
  const canvasLevel = read.canvas as ToolPayload;
  assert.deepEqual(Object.keys(canvasLevel).sort(), ["nodeCount", "nodes"]);
  assert.equal(canvasLevel.nodeCount, 1);
  assert.deepEqual(canvasLevel.nodes, [{ id: "loose-1", type: "rect", x: 40, y: 50, w: 10, h: 10, fill: "#dddddd" }]);
  const frame = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.deepEqual(
    ((frame.frame as ToolPayload).nodes as ToolPayload[]).map((node) => node.id),
    ["n1"],
    "a frame read still answers that frame, never the loose level",
  );
  assert.deepEqual(
    workspace.sceneOfDraft().nodes?.map((node) => node.id),
    ["loose-1"],
    "the loose node is stored on the scene itself",
  );
  const unknown = refused(await callTool("scene_read", { artifactId: ARTIFACT, nodeIds: ["missing"] }), "unknown_node");
  assert.equal(unknown.message, "node_not_in_scene");
  assert.equal(unknown.nodeId, "missing");
});

test("move, update and reorder canvas nodes change the loose level the read answers", async () => {
  const workspace = canvasWorkspace({
    text: looseCanvasText([HOME()], [looseNodeOf("loose-1"), looseNodeOf("loose-2")]),
  });
  const { callTool } = await connect(workspace.backend);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "loose-edit",
      ops: [
        { op: "move_canvas_node", id: "loose-1", x: 70, y: 80, w: 12, h: 14 },
        { op: "update_canvas_node", id: "loose-2", props: { fill: "#123456" } },
        { op: "reorder_canvas_node", id: "loose-2", index: 0 },
      ],
    }),
  );
  assert.equal(applied.applied, 3, "the three canvas operations apply in one batch");
  assert.deepEqual(applied.boxes, [], "no loose node reports a box");
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT }));
  const nodes = (read.canvas as ToolPayload).nodes as ToolPayload[];
  assert.deepEqual(
    nodes.map((node) => node.id),
    ["loose-2", "loose-1"],
    "the reordering decides the loose painting order",
  );
  assert.deepEqual(
    [nodes[1]?.x, nodes[1]?.y, nodes[1]?.w, nodes[1]?.h],
    [70, 80, 12, 14],
    "the moved node reads at its new geometry",
  );
  assert.equal(nodes[0]?.fill, "#123456", "the updated property reads back");
  const narrowed = ok(await callTool("scene_read", { artifactId: ARTIFACT, nodeIds: ["loose-1"] }));
  assert.deepEqual(
    ((narrowed.canvas as ToolPayload).nodes as ToolPayload[]).map((node) => node.id),
    ["loose-1"],
    "nodeIds narrows the loose level too",
  );
  assert.equal((narrowed.canvas as ToolPayload).nodeCount, 1);
  const rejected = refused(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 1,
      idempotencyKey: "loose-missing",
      ops: [{ op: "move_canvas_node", id: "loose-9", x: 1, y: 2 }],
    }),
    "invalid_operation",
  );
  assert.equal(rejected.message, "unknown_node", "an id the loose level does not hold refuses by name");
  assert.equal(rejected.opIndex, 0);
});

test("remove_canvas_node deletes a loose node and leaves the frames alone", async () => {
  const workspace = canvasWorkspace({ text: looseCanvasText([HOME()], [looseNodeOf("loose-1")]) });
  const { callTool } = await connect(workspace.backend);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "loose-remove",
      ops: [{ op: "remove_canvas_node", id: "loose-1" }],
    }),
  );
  assert.equal(applied.applied, 1);
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT }));
  assert.equal((read.canvas as ToolPayload).nodeCount, 0, "the loose level is empty again");
  assert.deepEqual((read.canvas as ToolPayload).nodes, []);
  const frame = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.deepEqual(
    ((frame.frame as ToolPayload).nodes as ToolPayload[]).map((node) => node.id),
    ["n1"],
    "the frame keeps its own node",
  );
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.looseNodeCount, 0, "the outline agrees the loose level is empty");
});

test("scene_outline reports the loose-node count next to the unchanged frame entries", async () => {
  const workspace = canvasWorkspace({
    text: looseCanvasText(
      [frameOf("f1", "Home", [rectNode("n1")], 100), frameOf("f2", "Checkout", [textNode("t1", "Pay now")])],
      [looseNodeOf("loose-1"), looseNodeOf("loose-2")],
    ),
  });
  const { callTool } = await connect(workspace.backend);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.looseNodeCount, 2, "two loose nodes are two canvas-level nodes");
  assert.equal(outline.frameCount, 2);
  const listed = outline.frames as ToolPayload[];
  for (const entry of listed)
    assert.deepEqual(
      Object.keys(entry).sort(),
      ["bbox", "id", "name", "nodeCount"],
      "a frame entry keeps its four keys",
    );
  assert.deepEqual(
    listed.map((entry) => entry.id),
    ["f1", "f2"],
  );
  assert.equal(JSON.stringify(outline).includes("loose-1"), false, "the loose node ids do not reach the wire");
});

test("a scene with no loose nodes keeps every reply scene tools answered before", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.deepEqual(Object.keys(outline).sort(), [
    "artifactId",
    "formatVersion",
    "frameCount",
    "frames",
    "guides",
    "looseNodeCount",
    "pageCount",
    "pages",
    "provenance",
    "revisionId",
    "seq",
    "versionState",
  ]);
  assert.equal(outline.looseNodeCount, 0, "a frame-only scene reports no loose node");
  assert.deepEqual(Object.keys((outline.frames as ToolPayload[])[0] as ToolPayload).sort(), [
    "bbox",
    "id",
    "name",
    "nodeCount",
  ]);
  const empty = ok(await callTool("scene_read", { artifactId: ARTIFACT }));
  assert.deepEqual(empty.canvas, { nodeCount: 0, nodes: [] }, "a frame-only scene answers an empty loose level");
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.deepEqual(Object.keys(read).sort(), [
    "artifactId",
    "frame",
    "provenance",
    "revisionId",
    "seq",
    "versionState",
  ]);
  assert.deepEqual(Object.keys(read.frame as ToolPayload).sort(), [
    "bbox",
    "h",
    "id",
    "name",
    "nodeCount",
    "nodes",
    "page",
    "w",
    "x",
    "y",
  ]);
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "frame-only-1",
      ops: [{ op: "move_node", id: "n1", x: 7, y: 9 }],
    }),
  );
  assert.deepEqual(Object.keys(applied).sort(), [
    "applied",
    "artifactId",
    "baseSeq",
    "boxes",
    "publish",
    "publishFailure",
    "published",
    "publishedSeq",
    "replayed",
    "revisionId",
    "seq",
    "violations",
  ]);
  assert.deepEqual(applied.boxes, [{ id: "n1", frameId: "f1", x: 107, y: 9, w: 10, h: 10 }]);
});

const IMAGE_DIGEST = "a".repeat(64);
const imageNode = (id: string): Record<string, unknown> => ({
  id,
  type: "image",
  x: 0,
  y: 0,
  w: 40,
  h: 30,
  assetId: IMAGE_DIGEST,
});
const databaseServing = (digests: string[]): Database =>
  ({
    db: {
      select: () => ({
        from: () => ({
          where: async () => digests.map((sha256) => ({ sha256 })),
        }),
      }),
    },
  }) as unknown as Database;

test("artifact_get_scene draws a canvas with its frame index and a deck as a presentation", async () => {
  const canvas = await connect(
    canvasWorkspace({ text: canvasText([HOME(), frameOf("f2", "Checkout", [rectNode("n2")], 400)]) }).backend,
  );
  const drawn = ok(await canvas.callTool("artifact_get_scene", { artifactId: ARTIFACT }));
  assert.equal(drawn.kind, "canvas");
  assert.equal(typeof drawn.revisionId, "string", "the reply names the revision it rendered");
  const canvasDocument = drawn.documentHtml as string;
  assert.match(canvasDocument, /^<!doctype html>/);
  assert.ok(canvasDocument.includes('class="scene-surface"'), "a canvas is one surface");
  assert.ok(canvasDocument.includes('id="fit"'), "a canvas keeps its fit control");
  assert.ok(canvasDocument.includes('data-frame-id="f1"') && canvasDocument.includes('data-frame-id="f2"'));
  assert.ok(canvasDocument.includes('id="frame-index"'), "a canvas keeps its frame index");
  assert.equal(canvasDocument.includes('class="scene-slides"'), false, "a canvas is never drawn as slides");

  const deck = await connect(canvasWorkspace({ kind: "deck", text: canvasText([HOME()]) }).backend);
  const presented = ok(await deck.callTool("artifact_get_scene", { artifactId: ARTIFACT }));
  assert.equal(presented.kind, "deck");
  const deckDocument = presented.documentHtml as string;
  assert.ok(deckDocument.includes('class="scene-stage scene-slides"'), "a deck is drawn as a presentation");
  assert.ok(deckDocument.includes('id="prev"') && deckDocument.includes('id="next"'), "a deck keeps its navigation");
  assert.ok(deckDocument.includes('id="frame-counter"'), "a deck keeps its slide counter");
  assert.equal(deckDocument.includes('class="scene-surface"'), false, "a deck is never drawn as a canvas surface");
});

test("a scene document names the instance origin for images and never a third party", async () => {
  const text = canvasText([frameOf("f1", "Home", [imageNode("img-1")])]);
  const served = await connect(canvasWorkspace({ text }).backend, SCOPES, {
    publicOrigin: "https://artifacts.example.com",
    database: databaseServing([IMAGE_DIGEST]),
  });
  const drawn = ok(await served.callTool("artifact_get_scene", { artifactId: ARTIFACT }));
  const document = drawn.documentHtml as string;
  assert.ok(
    document.includes("img-src https://artifacts.example.com;"),
    "the document allows images from exactly one origin",
  );
  assert.ok(
    document.includes(`src="https://artifacts.example.com/artifact/${ARTIFACT}/asset/${IMAGE_DIGEST}"`),
    "an owned asset is drawn from the instance itself",
  );
  assert.equal(document.includes("img-src *"), false, "no wildcard image source");

  const unowned = await connect(canvasWorkspace({ text }).backend, SCOPES, {
    publicOrigin: "https://artifacts.example.com",
    database: databaseServing([]),
  });
  const placeholderDocument = ok(await unowned.callTool("artifact_get_scene", { artifactId: ARTIFACT }))
    .documentHtml as string;
  assert.ok(
    placeholderDocument.includes("node-image-label"),
    "an image the artifact does not own draws as a placeholder",
  );
  assert.equal(placeholderDocument.includes(`src="https://artifacts.example.com/`), false);

  const originless = await connect(canvasWorkspace({ text }).backend);
  const originlessDocument = ok(await originless.callTool("artifact_get_scene", { artifactId: ARTIFACT }))
    .documentHtml as string;
  assert.equal(
    originlessDocument.includes("img-src"),
    false,
    "an instance without a usable origin names no image source at all, so default-src 'none' holds",
  );
  assert.ok(originlessDocument.includes("content-security-policy\" content=\"default-src 'none';"));
  assert.ok(originlessDocument.includes("node-image-label"), "and every image draws as a placeholder");
});

test("the scene document names no absolute url outside the instance origin", async () => {
  const text = canvasText([frameOf("f1", "Home", [imageNode("img-1")])]);
  const served = await connect(canvasWorkspace({ text }).backend, SCOPES, {
    publicOrigin: "https://artifacts.example.com",
    database: databaseServing([IMAGE_DIGEST]),
  });
  const document = ok(await served.callTool("artifact_get_scene", { artifactId: ARTIFACT })).documentHtml as string;
  const instance = new URL("https://artifacts.example.com");
  const urls = [...document.matchAll(/https?:\/\/[^\s"'<>);]+/g)].map((match) => new URL(match[0]));
  assert.ok(urls.length > 0, "the document references the instance origin");
  assert.deepEqual(
    urls.map((url) => url.origin),
    urls.map(() => instance.origin),
    "every absolute url in the document belongs to the instance origin",
  );
  assert.deepEqual(
    urls.filter((url) => url.pathname !== "/").map((url) => url.pathname),
    [`/artifact/${ARTIFACT}/asset/${IMAGE_DIGEST}`],
    "the owner's asset is the one thing it fetches",
  );
});

test("artifact_get_scene requires the read scope, not only the write scope", async () => {
  const { callTool } = await connect(canvasWorkspace({ text: canvasText([HOME()]) }).backend, ["artifacts:write"]);
  refused(await callTool("artifact_get_scene", { artifactId: ARTIFACT }), "insufficient_scope");
});

test("artifact_get_scene refuses bytes that are not a scene instead of drawing them", async () => {
  const { callTool } = await connect(canvasWorkspace({ text: "<p>not a scene</p>" }).backend);
  refused(await callTool("artifact_get_scene", { artifactId: ARTIFACT }), "invalid_scene");
});

const artboardText = (): string =>
  canvasText([
    {
      id: "board-a",
      name: "Proposal A",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      html: SOURCE_PAGE_HTML,
      mode: "fluid",
    },
    {
      id: "board-b",
      name: "Proposal B",
      x: 430,
      y: 0,
      w: 390,
      h: 640,
      nodes: [rectNode("b1")],
    },
  ]);

test("scene_read reports the html digest and the mode of an artboard, never a source", async () => {
  const workspace = canvasWorkspace({ text: artboardText() });
  const { callTool } = await connect(workspace.backend);
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "board-a" }));
  const frame = read.frame as ToolPayload;
  assert.equal(frame.htmlSha256, sceneArtboardDigest(SOURCE_PAGE_HTML));
  assert.equal(frame.mode, "fluid");
  assert.equal(frame.source, undefined, "the retired reference is not reported");
  assert.equal(frame.sourceState, undefined, "no source state is read or reported");
  assert.equal(frame.nodeCount, 0, "an artboard frame advertises no loose nodes");
});

test("scene_read answers an artboard even when no source state can be read", async () => {
  const workspace = canvasWorkspace({ text: artboardText() });
  const backend: McpBackend = {
    ...workspace.backend,
    artboardStates: async () => {
      throw new Error("an inline artboard never asks for a source state");
    },
  };
  const { callTool } = await connect(backend);
  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "board-a" }));
  const frame = read.frame as ToolPayload;
  assert.equal(frame.htmlSha256, sceneArtboardDigest(SOURCE_PAGE_HTML));
  assert.equal(frame.source, undefined);
});

test("scene_apply answers the absolute link that opens the Design", async () => {
  const workspace = canvasWorkspace({ text: artboardText() });
  const { callTool } = await connect(workspace.backend, SCOPES, { publicOrigin: "https://artiflow.test" });
  const before = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "board-b" }));
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: before.seq,
      idempotencyKey: "artboard-link-1",
      ops: [
        {
          op: "add_frame",
          frame: {
            id: "board-c",
            name: "Proposal C",
            x: 860,
            y: 0,
            w: 1280,
            h: 800,
            html: SOURCE_PAGE_HTML,
            mode: "fixed",
          },
        },
      ],
    }),
  );
  assert.equal(applied.url, `https://artiflow.test/artifact/${ARTIFACT}`);
  const created = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "board-c" }));
  assert.equal((created.frame as ToolPayload).mode, "fixed");
  assert.equal((created.frame as ToolPayload).htmlSha256, sceneArtboardDigest(SOURCE_PAGE_HTML));
});

test("an agent organizes a design into pages with notes, guides and a locked artboard", async () => {
  const workspace = canvasWorkspace({
    text: looseCanvasText([HOME(), frameOf("f2", "Approved", [], 400)], []),
  });
  const { callTool } = await connect(workspace.backend);
  const before = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  const applied = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: before.seq,
      idempotencyKey: "organize-1",
      ops: [
        { op: "add_page", page: { id: "page-explore", name: "Exploration" } },
        { op: "add_page", page: { id: "page-approved", name: "Approved" } },
        { op: "update_frame", id: "f1", props: { page: "page-explore" } },
        { op: "update_frame", id: "f2", props: { page: "page-approved", locked: true } },
        { op: "add_canvas_node", node: looseNodeOf("group-title", 0, -60) },
        {
          op: "update_canvas_node",
          id: "group-title",
          props: { page: "page-explore", annotation: { kind: "title", targets: ["f1", "f2"] } },
        },
        { op: "update_canvas_node", id: "group-title", props: { text: "Exploration" } },
        { op: "remove_page", id: "page-1" },
      ],
    }),
  );
  assert.equal(applied.applied, 8);

  const outline = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.equal(outline.pageCount, 2);
  assert.deepEqual(outline.pages, [
    { id: "page-explore", name: "Exploration", frameCount: 1, noteCount: 1 },
    { id: "page-approved", name: "Approved", frameCount: 1, noteCount: 0 },
  ]);
  assert.deepEqual(outline.guides, null, "no guides until one is declared");

  const read = ok(await callTool("scene_read", { artifactId: ARTIFACT }));
  const notes = (read.canvas as ToolPayload).nodes as ToolPayload[];
  assert.deepEqual(notes[0]?.annotation, { kind: "title", targets: ["f1", "f2"] });
  assert.equal(notes[0]?.page, "page-explore");

  const locked = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f2" }));
  assert.equal((locked.frame as ToolPayload).locked, true);

  const guides = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: applied.seq,
      idempotencyKey: "organize-2",
      ops: [
        {
          op: "replace_scene",
          scene: {
            ...JSON.parse(canvasText([HOME(), frameOf("f2", "Approved", [], 400)])),
            guides: { kind: "grid", count: 4 },
          },
        },
      ],
    }),
  );
  assert.equal(guides.applied, 1);
  const withGuides = ok(await callTool("scene_outline", { artifactId: ARTIFACT }));
  assert.deepEqual(withGuides.guides, { kind: "grid", count: 4 });
});

test("MCP refuses a locked artboard move and keeps the scene unchanged", async () => {
  const workspace = canvasWorkspace({ text: canvasText([HOME()]) });
  const { callTool } = await connect(workspace.backend);
  const locked = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "lock-1",
      ops: [{ op: "update_frame", id: "f1", props: { locked: true } }],
    }),
  );
  const refusedMove = await callTool("scene_apply", {
    artifactId: ARTIFACT,
    baseSeq: locked.seq,
    idempotencyKey: "lock-2",
    ops: [{ op: "move_node", id: "n1", x: 9, y: 9 }],
  });
  assert.equal(refusedMove.isError, true);
  assert.equal(
    "recovery" in jsonPayloadOf(refusedMove),
    false,
    "a locked artboard is a decision to unlock, not a read to repeat",
  );
  const after = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  const node = ((after.frame as ToolPayload).nodes as ToolPayload[])[0] as ToolPayload;
  assert.deepEqual({ x: node.x, y: node.y }, { x: 0, y: 0 }, "the refused move changed nothing");
});

test("MCP refuses a replace_scene that touches a locked artboard and accepts an untouched copy", async () => {
  const lockedFrame = { ...HOME(), locked: true } as Record<string, unknown>;
  const workspace = canvasWorkspace({ text: canvasText([lockedFrame]) });
  const { callTool } = await connect(workspace.backend);
  const replaced = {
    ...sceneOf([lockedFrame]),
    frames: [{ ...lockedFrame, x: 177 }],
  } as unknown as Scene;
  const refusedReplace = await callTool("scene_apply", {
    artifactId: ARTIFACT,
    baseSeq: 0,
    idempotencyKey: "locked-replace",
    ops: [{ op: "replace_scene", scene: replaced }],
  });
  assert.equal(refusedReplace.isError, true);
  const after = ok(await callTool("scene_read", { artifactId: ARTIFACT, frameId: "f1" }));
  assert.equal((after.frame as ToolPayload).x, 100, "the refused replace changed nothing");

  const identical = ok(
    await callTool("scene_apply", {
      artifactId: ARTIFACT,
      baseSeq: 0,
      idempotencyKey: "locked-identical",
      ops: [{ op: "replace_scene", scene: sceneOf([lockedFrame]) }],
    }),
  );
  assert.equal(identical.applied, 1, "an identical copy leaves the locked artboard untouched");
});
