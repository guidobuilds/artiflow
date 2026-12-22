import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
  McpRollback,
  type McpBackend,
  type McpCommentDocument,
  type McpCommentInsert,
  type McpCommentRow,
} from "@artiflow/mcp-server/ports";
import { SCENE_FORMAT_VERSION, canonicalScene, type Scene } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";
import { sceneHandlersOf } from "./helpers/scene-handlers.ts";

const DESIGN = "11111111-1111-4111-8111-111111111111";
const SOURCE = "22222222-2222-4222-8222-222222222222";
const OWNER = "44444444-4444-4444-8444-444444444444";
const DESIGN_REVISION = "55555555-5555-4555-8555-555555555555";
const HTML_A = '<!doctype html><html><body><button data-testid="cta">Start free</button></body></html>';
const DIGEST_A = sceneArtboardDigest(HTML_A);
const STALE_DIGEST = sceneArtboardDigest("<!doctype html><html><body><p>Stale</p></body></html>");

const scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "frame-a",
      name: "Variant A",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      html: HTML_A,
      mode: "fixed",
      page: FIXTURE_PAGE.id,
    },
    { id: "frame-plain", name: "Plain", x: 0, y: 600, w: 200, h: 200, nodes: [] },
  ],
} as unknown as Scene;

const anchor = {
  kind: "artboard-point",
  boardId: "frame-a",
  htmlDigest: DIGEST_A,
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};

type SourceKind = "html" | "markdown" | null;

const sourceDocument = (kind: SourceKind): McpCommentDocument | null =>
  kind === null ? null : { id: SOURCE, kind, ownerId: "another-owner", access: "reader", deletedAt: null };

const NOW = new Date("2026-01-01T00:00:00.000Z");
const ROWS: McpCommentRow[] = [
  {
    id: "thread-artboard",
    authorId: OWNER,
    authorName: "Ann",
    authorImage: null,
    anchor,
    body: "Change the label",
    parentId: null,
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
  },
  {
    id: "reply-one",
    authorId: OWNER,
    authorName: "Ann",
    authorImage: null,
    anchor: null,
    body: "Also the icon",
    parentId: "thread-artboard",
    tabId: null,
    resolvedAt: null,
    createdAt: NOW,
  },
];

function backendFor(source: SourceKind, activeScene: Scene = scene) {
  const inserted: McpCommentInsert[] = [];
  let byteReads = 0;
  const backend = {
    caps: { maxArtifactBytes: 1_000_000, maxChunkBytes: 262_144, maxCommentBody: 4000, maxCommentQuote: 2000 },
    commentDocument: async (_executor: unknown, _userId: string, artifactId: string, access: string) =>
      artifactId === DESIGN
        ? { id: DESIGN, kind: "canvas", ownerId: OWNER, access: "owner", deletedAt: null }
        : artifactId === SOURCE && access === "shared"
          ? sourceDocument(source)
          : null,
    currentRevision: async () => ({ id: DESIGN_REVISION, storageKey: "design/key", sha256: "a".repeat(64) }),
    getRevisionBytes: async () => {
      byteReads += 1;
      return { ok: false, kind: "conflict", reason: "not_expected" };
    },
    listComments: async () => ROWS,
    insertComment: async (_executor: unknown, input: McpCommentInsert) => {
      inserted.push(input);
      return { id: `comment-${inserted.length}` };
    },
    commentTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      try {
        return await run(undefined);
      } catch (error) {
        if (error instanceof McpRollback) return error.carried;
        throw error;
      }
    },
    scene: sceneHandlersOf({
      selectReadRevision: async () => ({
        id: DESIGN_REVISION,
        revisionNumber: 1,
        storageKey: "design/key",
        sha256: "a".repeat(64),
        sizeBytes: 10,
        deletedAt: null,
        kind: "canvas",
        title: null,
      }),
      readDraft: async () => ({
        ok: true,
        value: { artifactId: DESIGN, kind: "canvas", seq: 1, publishedSeq: 1, text: canonicalScene(activeScene) },
      }),
    }),
  } as unknown as McpBackend;
  return { backend, inserted, byteReads: () => byteReads };
}

type ToolResult = { isError?: boolean; content?: unknown };
const payloadOf = (result: ToolResult): Record<string, unknown> => jsonPayloadOf(result);

const connect = async (
  backend: McpBackend,
): Promise<(name: string, args: Record<string, unknown>) => Promise<ToolResult>> => {
  const server = createArtifactTools({
    backend,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
  })({
    userId: OWNER,
    scopes: ["artifacts:write", "artifacts:read"],
  });
  const client = new Client({ name: "design-request-mcp", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return (name, args) => client.callTool({ name, arguments: args }) as Promise<ToolResult>;
};

const call = async (source: SourceKind, anchorValue: unknown = anchor, activeScene: Scene = scene) => {
  const world = backendFor(source, activeScene);
  const callTool = await connect(world.backend);
  const result = await callTool("artifact_add_comment", {
    artifactId: DESIGN,
    anchor: anchorValue,
    body: "Change the label",
  });
  return { result, world };
};

const list = async (source: SourceKind, activeScene: Scene = scene) => {
  const world = backendFor(source, activeScene);
  const callTool = await connect(world.backend);
  const result = await callTool("artifact_list_comments", { artifactId: DESIGN });
  return { result, world };
};

test("the agent surface accepts an artboard request anchored to the content digest", async () => {
  const { result, world } = await call("html");
  assert.equal(result.isError, undefined);
  assert.deepEqual(world.inserted[0]?.anchor, anchor);
  assert.equal(world.inserted[0]?.revisionId, DESIGN_REVISION);
  assert.equal(world.byteReads(), 0, "validating the request never reads the source bytes");
});

test("a frame the scene does not hold refuses by name", async () => {
  const { result } = await call("html", { ...anchor, boardId: "frame-missing" });
  assert.equal(result.isError, true);
  assert.equal(payloadOf(result).error, "unknown_frame");
});

test("a frame without an artboard refuses by name", async () => {
  const { result } = await call("html", { ...anchor, boardId: "frame-plain" });
  assert.equal(result.isError, true);
  assert.equal(payloadOf(result).error, "unknown_source");
});

test("a request anchored to other content refuses by name", async () => {
  const { result } = await call("html", { ...anchor, htmlDigest: STALE_DIGEST });
  assert.equal(result.isError, true);
  assert.equal(payloadOf(result).error, "revision_mismatch");
});

test("an artboard that lives in the scene records a request without a source document", async () => {
  const { result, world } = await call(null);
  assert.equal(result.isError, undefined, "the artboard html travels in the scene");
  assert.deepEqual(world.inserted[0]?.anchor, anchor);
  assert.equal(world.byteReads(), 0, "no artifact bytes are read to anchor the request");
});

test("a request that names a retired source revision refuses by name", async () => {
  const retired = { ...anchor, htmlDigest: undefined, revisionId: "33333333-3333-4333-8333-333333333333" };
  const { result, world } = await call("html", retired);
  assert.equal(result.isError, true);
  assert.equal(payloadOf(result).error, "unknown_source");
  assert.deepEqual(world.inserted, []);
});

type ListedThread = {
  anchor: { selector?: string; textHint?: string; x?: number; y?: number } | null;
  body: string;
  authorId: string;
  resolvedAt: string | null;
  replies: { anchor: unknown; body: string }[];
};

const threadsOf = (result: ToolResult): ListedThread[] => (payloadOf(result).comments ?? []) as ListedThread[];

test("the agent surface lists an artboard anchor to a reader of the design", async () => {
  const { result, world } = await list("html");
  assert.equal(result.isError, undefined);
  const threads = threadsOf(result);
  assert.deepEqual(threads[0]?.anchor, anchor, "the root keeps its locator");
  assert.deepEqual(threads[0]?.replies[0]?.anchor, anchor, "a reply inherits the root locator");
  assert.equal(threads[0]?.body, "Change the label", "the body is untouched");
  assert.equal(threads[0]?.authorId, OWNER, "the author is untouched");
  assert.equal(world.byteReads(), 0, "listing never reads source bytes");
});

test("the agent surface lists the locator an inline artboard captured without a source document", async () => {
  const { result, world } = await list(null);
  assert.equal(result.isError, undefined, "the thread is still listed");
  const threads = threadsOf(result);
  assert.deepEqual(threads[0]?.anchor, anchor);
  assert.deepEqual(threads[0]?.replies[0]?.anchor, anchor, "a reply inherits the root locator");
  assert.equal(threads[0]?.body, "Change the label", "the person's own words stay");
  assert.equal(threads[0]?.replies[0]?.body, "Also the icon");
  assert.equal(world.byteReads(), 0, "listing never reads source bytes");
});

test("an artifact row of another kind never gates the locator of an inline artboard", async () => {
  const { result } = await list("markdown");
  assert.deepEqual(threadsOf(result)[0]?.anchor, anchor);
});

const repinnedScene: Scene = {
  ...scene,
  frames: [
    {
      ...(scene.frames[0] as unknown as { html: string }),
      html: `${HTML_A}<!-- changed -->`,
    } as unknown as Scene["frames"][number],
    scene.frames[1]!,
  ],
};

const framelessScene: Scene = { ...scene, frames: [scene.frames[1]!] };

test("the agent surface lists a repinned frame raw without any source document", async () => {
  const { result } = await list(null, repinnedScene);
  assert.deepEqual(threadsOf(result)[0]?.anchor, anchor);
});

test("the agent surface lists a repinned frame raw to a reader of the design", async () => {
  const { result } = await list("html", repinnedScene);
  assert.deepEqual(threadsOf(result)[0]?.anchor, anchor);
});

test("the agent surface redacts a frame that no longer exists even with source access", async () => {
  const { result } = await list("html", framelessScene);
  assert.deepEqual(threadsOf(result)[0]?.anchor, { ...anchor, selector: "", textHint: "(hidden)" });
});
