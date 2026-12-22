import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpBackend } from "@artiflow/mcp-server/ports";
import { ARTIFACT_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import { canonicalScene, type Scene } from "@artiflow/domain/scene";

import { resolveViewerLink } from "../apps/api/src/application/links/resolve-viewer-link.ts";
import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const OWNER = "user-owner";
const DESIGN = "8f0e2b7a-4c1d-4f6e-9a3b-1c5d7e9f0a12";
const PAGE = "d41c9a3e-6f2b-4d8c-a1b0-3e5f7a9c2d64";
const REVISION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const sceneText = JSON.stringify({
  formatVersion: 2,
  pages: [{ id: "review", name: "Review" }],
  frames: [
    {
      id: "variant-a",
      name: "A · stacked",
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      html: "<!doctype html><html><body><h1>Stacked</h1></body></html>",
      mode: "fluid",
      page: "review",
    },
  ],
});

type Row = {
  id: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  deletedAt: Date | null;
  kind: string;
  title: string | null;
};

const rowOf = (kind: string, overrides: Partial<Row> = {}): Row => ({
  id: REVISION,
  revisionNumber: 3,
  storageKey: "revisions/three",
  sha256: "a".repeat(64),
  sizeBytes: sceneText.length,
  deletedAt: null,
  kind,
  title: kind === "canvas" ? "Sharing a Design · variants" : "Sharing a Design",
  ...overrides,
});

const backendOf = (
  rows: { canvas?: Row | null; page?: Row | null },
  seen: { revisionId?: string } = {},
  text = sceneText,
) =>
  ({
    caps: { maxArtifactBytes: 1024, maxChunkBytes: 512, maxCommentBody: 100, maxCommentQuote: 100 },
    resolveLink: (request) =>
      resolveViewerLink(
        {
          maxArtifactBytes: 1024,
          selectReadRevision: async (ownerId, artifactId, revisionId) => {
            if (ownerId !== OWNER) return null;
            seen.revisionId = revisionId;
            if (revisionId !== undefined && revisionId !== REVISION) return null;
            if (artifactId === DESIGN) return rows.canvas ?? null;
            if (artifactId === PAGE) return rows.page ?? null;
            return null;
          },
          readRevisionBytes: async () => ({ ok: true, value: { bytes: new TextEncoder().encode(text) } }),
        },
        request,
      ),
  }) satisfies Pick<McpBackend, "caps" | "resolveLink"> as unknown as McpBackend;

type ToolResult = { isError?: boolean; content?: { text?: string }[] };
const payload = (result: ToolResult): Record<string, unknown> => jsonPayloadOf(result);

const toolset = async (
  rows: { canvas?: Row | null; page?: Row | null },
  scopes = ["artifacts:read"],
  text = sceneText,
) => {
  const seen: { revisionId?: string } = {};
  const server = createArtifactTools({
    backend: backendOf(rows, seen, text),
    publicOrigin: "https://artiflow.example",
    readScope: "artifacts:read",
  })({ userId: OWNER, scopes });
  const client = new Client({ name: "resolve-link-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  return {
    names,
    seen,
    resolve: async (link: string): Promise<ToolResult> =>
      (await client.callTool({ name: "artifact_resolve_link", arguments: { link } })) as ToolResult,
  };
};

test("the link tool is advertised next to the other artifact tools and only reads", async () => {
  const { names } = await toolset({});
  assert.deepEqual(names.slice().sort(), [...ARTIFACT_TOOL_NAMES].sort());
  assert.equal(names.includes("artifact_resolve_link"), true);
});

test("a textual client resumes the same Design, artboard, page and pinned version from the link", async () => {
  const { resolve, seen } = await toolset({ canvas: rowOf("canvas") });
  const link = `https://artiflow.example/artifact/${DESIGN}?revision=${REVISION}&view=focus&frame=variant-a&width=390&page=review`;
  const result = await resolve(link);
  assert.equal(result.isError, undefined);
  const body = payload(result);
  assert.equal(body.artifactId, DESIGN);
  assert.equal(body.kind, "canvas");
  assert.equal(body.title, "Sharing a Design · variants");
  assert.equal(body.revisionId, REVISION);
  assert.equal(body.pinnedRevision, true);
  assert.equal(body.url, `https://artiflow.example/artifact/${DESIGN}`);
  assert.equal(
    body.link,
    `/artifact/${DESIGN}?revision=${REVISION}&frame=variant-a&view=focus&width=390&page=review`,
    "the reply names the same point, so the reference can be pasted back",
  );
  assert.deepEqual(body.target, {
    view: "focus",
    width: 390,
    frame: { id: "variant-a", name: "A · stacked" },
    page: { id: "review", name: "Review" },
  });
  assert.equal(body.missing, null);
  assert.equal(seen.revisionId, REVISION, "the pinned version is the one read");
});

test("the whole canvas is usable without a frame, and no pinned version reads the current one", async () => {
  const { resolve, seen } = await toolset({ canvas: rowOf("canvas") });
  const body = payload(await resolve(`/artifact/${DESIGN}`));
  assert.equal(body.pinnedRevision, false);
  assert.deepEqual(body.target, { view: "canvas", width: null, frame: null, page: null });
  assert.equal(body.missing, null);
  assert.equal(seen.revisionId, undefined);
});

test("a link whose artboard or page is gone answers with what is missing, never another content", async () => {
  const { resolve } = await toolset({ canvas: rowOf("canvas") });
  const goneFrame = payload(await resolve(`/artifact/${DESIGN}?frame=variant-gone`));
  assert.equal(goneFrame.missing, "artboard");
  assert.deepEqual(goneFrame.target, { view: "canvas", width: null, frame: null, page: null });
  const gonePage = payload(await resolve(`/artifact/${DESIGN}?page=approved`));
  assert.equal(gonePage.missing, "page");
  const goneRevision = await resolve(`/artifact/${DESIGN}?revision=${randomUUID()}`);
  assert.equal(goneRevision.isError, true);
  assert.equal(payload(goneRevision).error, "not_found");
});

test("a Page link is usable as a reference and never claims an artboard", async () => {
  const { resolve } = await toolset({ page: rowOf("html") });
  const body = payload(await resolve(`/artifact/${PAGE}`));
  assert.equal(body.kind, "html");
  assert.deepEqual(body.target, null);
  assert.equal(body.missing, null);
  const withFrame = payload(await resolve(`/artifact/${PAGE}?frame=variant-a`));
  assert.equal(withFrame.missing, "artboard");
});

test("a Page ignores a design page and still reports a frame it cannot have", async () => {
  const { resolve } = await toolset({ page: rowOf("html") });
  const withPage = payload(await resolve(`/artifact/${PAGE}?page=review`));
  assert.equal(withPage.target, null);
  assert.equal(withPage.missing, null, "a page id belongs to a Design, so a Page ignores it");
  const malformedFrame = payload(await resolve(`/artifact/${PAGE}?frame=${"f".repeat(201)}`));
  assert.equal(malformedFrame.missing, "artboard", "a frame a Page cannot hold is reported as missing");
  const malformedPage = payload(await resolve(`/artifact/${PAGE}?page=${"p".repeat(201)}`));
  assert.equal(malformedPage.missing, null, "an unusable page id is ignored, never called an artboard");
});

test("a Design reports a frame or page it cannot address, and never drops it", async () => {
  const { resolve } = await toolset({ canvas: rowOf("canvas") });
  const overlong = "f".repeat(201);
  const malformedFrame = payload(await resolve(`/artifact/${DESIGN}?frame=${overlong}`));
  assert.equal(malformedFrame.missing, "artboard");
  assert.equal((malformedFrame.target as Record<string, unknown>).frame, null);
  const control = payload(await resolve(`/artifact/${DESIGN}?frame=%01`));
  assert.equal(control.missing, "artboard");
  const malformedPage = payload(await resolve(`/artifact/${DESIGN}?page=${overlong}`));
  assert.equal(malformedPage.missing, "page");
});

test("a soft-deleted artifact answers gone, which is what the tool reference promises", async () => {
  const { resolve } = await toolset({ canvas: rowOf("canvas", { deletedAt: new Date() }) });
  const reply = await resolve(`/artifact/${DESIGN}`);
  assert.equal(reply.isError, true);
  assert.equal(payload(reply).error, "gone");
  assert.equal(payload(reply).message, "artifact_deleted");
});

test("a link this build cannot read is refused with its reason, and the tool needs the read scope", async () => {
  const { resolve } = await toolset({ canvas: rowOf("canvas") });
  for (const [link, reason] of [
    ["https://artiflow.example/s/token", "not_an_artifact_link"],
    ["/artifact/not-a-uuid", "invalid_artifact_id"],
    [`/artifact/${DESIGN}?revision=nope`, "invalid_revision_id"],
  ] as const) {
    const refused = await resolve(link);
    assert.equal(refused.isError, true, link);
    assert.equal(payload(refused).error, "invalid_link");
    assert.equal(payload(refused).message, reason);
  }
  const notMine = payload(await resolve(`/artifact/22222222-2222-4222-8222-222222222222`));
  assert.equal(notMine.error, "not_found");
  const scoped = await toolset({ canvas: rowOf("canvas") }, ["artifacts:write"]);
  const denied = await scoped.resolve(`/artifact/${DESIGN}`);
  assert.equal(denied.isError, true);
  assert.equal(payload(denied).error, "insufficient_scope");
});

const V2_SCENE: Scene = {
  formatVersion: 2,
  pages: [{ id: "review", name: "Review" }],
  frames: [
    {
      id: "variant-v2",
      name: "V2 · checkout",
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      page: "review",
      nodes: [],
    },
  ],
  nodes: [],
};

test("a stored v2 Design resolves its artboard and page instead of refusing the format", async () => {
  const { resolve } = await toolset({ canvas: rowOf("canvas") }, ["artifacts:read"], canonicalScene(V2_SCENE));
  const body = payload(await resolve(`/artifact/${DESIGN}?frame=variant-v2&page=review`));
  assert.equal(body.error, undefined);
  assert.deepEqual(body.target, {
    view: "canvas",
    width: null,
    frame: { id: "variant-v2", name: "V2 · checkout" },
    page: { id: "review", name: "Review" },
  });
  assert.equal(body.missing, null);
});
