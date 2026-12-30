import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { sceneApplyInput } from "@artiflow/contracts/scene-operations";
import { createSceneHandlers } from "../apps/api/src/application/scene/handlers.ts";
import { loadScene, sceneOutlineOf, sceneReadOf } from "../apps/api/src/application/scene/read.ts";
import type { ScenePortFakes } from "./helpers/scene-handlers.ts";

const ARTIFACT = "6f1c3f2e-8f4a-4a1d-9d0e-6b0f3a2c9d11";
const OWNER = "11111111-1111-4111-8111-111111111111";
const REVISION = "0b7d9c31-2a4e-4d6f-8a19-3c5e7f2b1d84";
const SOURCE_ARTIFACT = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const SOURCE_REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const HTML = "<!doctype html>\n<html><body><h1>Caf\u00e9</h1></body></html>";
const BIG_HTML = `<!doctype html>\n<html><body>${"x".repeat(70_000)}</body></html>`;

const v2Scene = (html = HTML): SceneV2 =>
  ({
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [
      { id: "a", name: "Artboard A", x: 0, y: 0, w: 390, h: 640, html, mode: "fluid", page: "page-1" },
      {
        id: "b",
        name: "Frame B",
        x: 430,
        y: 0,
        w: 200,
        h: 200,
        page: "page-1",
        nodes: [{ id: "b1", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#ffffff" }],
      },
    ],
  }) as SceneV2;

const retiredScene = (): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "One" }],
    frames: [
      {
        id: "a",
        name: "Artboard A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        page: "page-1",
        source: { artifactId: SOURCE_ARTIFACT, revisionId: SOURCE_REVISION, mode: "fixed" },
      },
    ],
  }) as Scene;

type PortsOptions = { states?: number; scene?: Scene | SceneV2 };

const portsOf = (options: PortsOptions = {}): ScenePortFakes => {
  const scene = options.scene ?? v2Scene();
  let stateCalls = 0;
  return {
    selectReadRevision: async () => ({
      id: REVISION,
      revisionNumber: 3,
      storageKey: "artifacts/revision-1",
      sha256: "a".repeat(64),
      sizeBytes: 100,
      deletedAt: null,
      kind: "canvas",
      title: "Design",
    }),
    readDraft: async () => ({
      ok: true,
      value: { artifactId: ARTIFACT, kind: "canvas", seq: 4, publishedSeq: 4, text: canonicalScene(scene) },
    }),
    deliverScene: async () => ({
      ok: true,
      value: {
        artifactId: ARTIFACT,
        seq: 5,
        applied: 1,
        replayed: false,
        published: false,
        publishedSeq: 0,
        publish: "pending" as const,
        publishFailure: null,
        revisionId: null,
        boxes: [],
        violations: [],
        frames: [],
      },
    }),
    artboardStates: async () => {
      stateCalls += 1;
      return [
        {
          status: options.states === undefined ? "ready" : "missing",
          revisionNumber: options.states,
        } as never,
      ];
    },
  };
};

const stateCallsOf = (ports: ScenePortFakes): (() => number) => {
  const original = ports.artboardStates;
  let calls = 0;
  ports.artboardStates = async (...args) => {
    calls += 1;
    return original(...args);
  };
  return () => calls;
};

test("loadScene reads a v2 draft instead of refusing it", async () => {
  const loaded = await loadScene(portsOf(), OWNER, ARTIFACT);
  assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.refusal.message);
  if (!loaded.ok) throw new Error("unreachable");
  assert.equal(loaded.value.scene.formatVersion, 2);
});

test("scene_outline reports htmlBytes for an inline artboard", async () => {
  const outcome = await sceneOutlineOf(portsOf(), { artifactId: ARTIFACT, ownerId: OWNER });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.refusal.message);
  if (!outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.value.formatVersion, 2);
  const inline = outcome.value.frames.find((frame) => frame.id === "a");
  const nodes = outcome.value.frames.find((frame) => frame.id === "b");
  assert.equal(inline?.htmlBytes, new TextEncoder().encode(HTML).length);
  assert.equal(nodes?.htmlBytes, undefined);
});

test("a frame read answers the inline artboard metadata, digest and html", async () => {
  const outcome = await sceneReadOf(portsOf(), { artifactId: ARTIFACT, ownerId: OWNER, frameId: "a" });
  assert.equal(outcome.ok, true, outcome.ok ? "" : outcome.refusal.message);
  if (!outcome.ok || !("frame" in outcome.value)) throw new Error("unreachable");
  const frame = outcome.value.frame;
  assert.equal(frame.mode, "fluid");
  assert.equal(frame.htmlSha256, sceneArtboardDigest(HTML));
  assert.equal(frame.htmlBytes, new TextEncoder().encode(HTML).length);
  assert.equal(frame.html, HTML);
  assert.equal(frame.nodeCount, 0);
  assert.equal(frame.source, undefined);
  assert.equal(frame.sourceState, undefined);
});

test("includeHtml false omits the html and includeHtml true forces a big one", async () => {
  const omitted = await sceneReadOf(portsOf(), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeHtml: false,
  });
  if (!omitted.ok || !("frame" in omitted.value)) throw new Error("unreachable");
  assert.equal(omitted.value.frame.html, undefined);
  assert.equal(omitted.value.frame.htmlSha256, sceneArtboardDigest(HTML));

  const big = await sceneReadOf(portsOf({ scene: v2Scene(BIG_HTML) }), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
  });
  if (!big.ok || !("frame" in big.value)) throw new Error("unreachable");
  assert.equal(big.value.frame.html, undefined);
  assert.equal(big.value.frame.htmlBytes, new TextEncoder().encode(BIG_HTML).length);

  const forced = await sceneReadOf(portsOf({ scene: v2Scene(BIG_HTML) }), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeHtml: true,
  });
  if (!forced.ok || !("frame" in forced.value)) throw new Error("unreachable");
  assert.equal(forced.value.frame.html, BIG_HTML);
});

test("an inline artboard read never asks for a source artifact state", async () => {
  const ports = portsOf();
  const calls = stateCallsOf(ports);
  const outcome = await sceneReadOf(ports, { artifactId: ARTIFACT, ownerId: OWNER, frameId: "a" });
  assert.equal(outcome.ok, true);
  assert.equal(calls(), 0);
});

test("a stored document that still carries a source artboard is refused by name", async () => {
  const outcome = await sceneReadOf(portsOf({ scene: retiredScene() }), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeHtml: true,
  });
  assert.equal(outcome.ok, false, "the retired artboard is refused instead of being read");
  const refusal = outcome.ok === false ? JSON.stringify(outcome.refusal) : "";
  assert.match(refusal, /unsupported_artboard_source/, "the retired shape is rejected by name");
});

test("scene_apply accepts inline html, mode and a v2 scene payload", () => {
  const inline = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "k1",
    ops: [
      { op: "add_frame", frame: { id: "c", name: "C", x: 0, y: 0, w: 390, h: 640, html: HTML, mode: "fixed" } },
      { op: "update_frame", id: "c", props: { html: BIG_HTML, mode: "fluid" } },
    ],
  });
  assert.equal(inline.success, true);
  const replaced = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "k2",
    ops: [{ op: "replace_scene", scene: v2Scene() }],
  });
  assert.equal(replaced.success, true);
  const legacy = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "k3",
    ops: [
      {
        op: "add_frame",
        frame: {
          id: "d",
          name: "D",
          x: 0,
          y: 0,
          w: 10,
          h: 10,
          nodes: [{ id: "n1", type: "rect", x: 0, y: 0, w: 10, h: 10 }],
        },
      },
    ],
  });
  assert.equal(legacy.success, true);
});

test("scene_apply takes isInteractive on an artboard frame and refuses a non-boolean", () => {
  const flagged = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "i1",
    ops: [
      {
        op: "add_frame",
        frame: { id: "c", name: "C", x: 0, y: 0, w: 390, h: 640, html: HTML, mode: "fixed", isInteractive: true },
      },
      { op: "update_frame", id: "c", props: { isInteractive: false } },
    ],
  });
  assert.equal(flagged.success, true, flagged.success ? "" : flagged.error.message);
  const replaced = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "i2",
    ops: [{ op: "replace_scene", scene: v2Scene() }],
  });
  assert.equal(replaced.success, true);
  const nonBoolean = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "i3",
    ops: [
      {
        op: "add_frame",
        frame: { id: "c", name: "C", x: 0, y: 0, w: 390, h: 640, html: HTML, mode: "fixed", isInteractive: "yes" },
      },
    ],
  });
  assert.equal(nonBoolean.success, false);
});

type ElementReply = {
  id: string;
  tag: string;
  digest: string;
  text: string;
  children: ElementReply[];
};

type ElementsReply = {
  frame: {
    htmlSha256?: string;
    elements?: { roots: ElementReply[]; nodes: number; truncated: boolean };
  };
};

test("scene_read answers the element tree with the identity and digest an edit addresses", async () => {
  const outcome = await sceneReadOf(portsOf(), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeElements: true,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) throw new Error("unreachable");
  const reply = outcome.value as unknown as ElementsReply;
  const roots = reply.frame.elements?.roots ?? [];
  assert.deepEqual(
    roots.map((node) => node.id),
    ["0"],
  );
  const heading = roots[0]?.children[0]?.children[0];
  assert.deepEqual([heading?.id, heading?.text], ["0/0/0", "Caf\u00e9"]);
  assert.equal(reply.frame.elements?.truncated, false);
  assert.equal(
    reply.frame.htmlSha256,
    sceneArtboardDigest(HTML),
    "the digest the read reports is the one an element edit expects",
  );
});

test("scene_read narrows the element tree to one subtree and refuses an element it does not hold", async () => {
  const narrowed = await sceneReadOf(portsOf(), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    elementId: "0/0",
  });
  assert.equal(narrowed.ok, true);
  if (!narrowed.ok) throw new Error("unreachable");
  const roots = (narrowed.value as unknown as ElementsReply).frame.elements?.roots ?? [];
  assert.deepEqual(
    roots.map((node) => node.id),
    ["0/0"],
  );
  const unknown = await sceneReadOf(portsOf(), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    elementId: "0/9",
  });
  assert.equal(unknown.ok, false);
  if (unknown.ok) throw new Error("unreachable");
  assert.equal(unknown.refusal.error, "unknown_element");
});

test("scene_read refuses an element tree on a frame that holds no inline artboard", async () => {
  const outcome = await sceneReadOf(portsOf(), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "b",
    includeElements: true,
  });
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual([outcome.refusal.error, outcome.refusal.message], ["not_an_artboard", "frame_has_no_inline_html"]);
});

test("scene_apply refuses an element edit with its own reason, index and node", async () => {
  const ports = portsOf();
  ports.deliverScene = async () => ({
    ok: false,
    kind: "operation_rejected",
    reason: "invalid_artboard_operation",
    currentSeq: 4,
    opIndex: 0,
    artboard: { reason: "guarded", index: 0, kind: "remove", nodeId: "0" },
  });
  const outcome = await createSceneHandlers(ports).deliver(
    { ownerId: OWNER, authorKind: "agent", authorId: OWNER },
    {
      artifactId: ARTIFACT,
      baseSeq: 4,
      idempotencyKey: "edit-1",
      ops: [
        {
          op: "edit_artboard",
          frameId: "a",
          htmlDigest: sceneArtboardDigest(HTML),
          ops: [{ kind: "remove", nodeId: "0" }],
        },
      ],
    },
  );
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual(outcome.refusal, {
    error: "invalid_operation",
    message: "invalid_artboard_operation",
    artifactId: ARTIFACT,
    currentSeq: 4,
    opIndex: 0,
    artboard: { reason: "guarded", index: 0, kind: "remove", nodeId: "0" },
  });
});

test("scene_apply refuses a stale artboard digest with the digest to reconcile against", async () => {
  const ports = portsOf();
  ports.deliverScene = async () => ({
    ok: false,
    kind: "operation_rejected",
    reason: "stale_artboard",
    currentSeq: 4,
    opIndex: 0,
    currentHtmlDigest: sceneArtboardDigest(HTML),
  });
  const outcome = await createSceneHandlers(ports).deliver(
    { ownerId: OWNER, authorKind: "agent", authorId: OWNER },
    {
      artifactId: ARTIFACT,
      baseSeq: 4,
      idempotencyKey: "edit-2",
      ops: [
        {
          op: "edit_artboard",
          frameId: "a",
          htmlDigest: "0".repeat(64),
          ops: [{ kind: "tag", nodeId: "0/0/0", tag: "p" }],
        },
      ],
    },
  );
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual(
    [outcome.refusal.message, outcome.refusal.currentHtmlDigest],
    ["stale_artboard", sceneArtboardDigest(HTML)],
  );
});

test("the apply schema takes an element edit whole and leaves its payload for the domain to judge", () => {
  const accepted = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "edit-3",
    ops: [
      {
        op: "edit_artboard",
        frameId: "a",
        htmlDigest: sceneArtboardDigest(HTML),
        ops: [
          { kind: "patch", nodeId: "0/0/0", ops: [{ kind: "inline-style", name: "color", value: "#111111" }] },
          { kind: "tag", nodeId: "0/0/0", tag: "h2", extra: true },
        ],
      },
    ],
  });
  assert.equal(accepted.success, true, accepted.success ? "" : accepted.error.message);
  assert.match(JSON.stringify(accepted.data), /"extra":true/, "the edge never strips what the domain has to refuse");
  const badDigest = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "edit-4",
    ops: [{ op: "edit_artboard", frameId: "a", htmlDigest: "abc", ops: [{ kind: "remove", nodeId: "0/0/0" }] }],
  });
  assert.equal(badDigest.success, false);
  const restore = sceneApplyInput.safeParse({
    artifactId: ARTIFACT,
    baseSeq: 4,
    idempotencyKey: "edit-restore",
    ops: [
      {
        op: "edit_artboard",
        frameId: "a",
        htmlDigest: sceneArtboardDigest(HTML),
        ops: [{ kind: "restore", parentId: "0/0", index: 0, offset: 0, html: "<h1>Café</h1>" }],
      },
    ],
  });
  assert.equal(restore.success, false, "agents cannot send restore");
});

test("an element read without a frame is refused instead of silently ignored", async () => {
  const outcome = await sceneReadOf(portsOf(), { artifactId: ARTIFACT, ownerId: OWNER, includeElements: true });
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.deepEqual([outcome.refusal.error, outcome.refusal.message], ["invalid_request", "element_read_needs_a_frame"]);
});

test("an element tree over the read window refuses with both sizes instead of truncating", async () => {
  const many = `<html><body>${"<p>row</p>".repeat(600)}</body></html>`;
  const outcome = await sceneReadOf(portsOf({ scene: v2Scene(many) }), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeElements: true,
  });
  assert.equal(outcome.ok, false);
  if (outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.refusal.error, "too_large");
  assert.equal(outcome.refusal.maxBytes, 65_536);
  assert.equal(typeof outcome.refusal.observedBytes, "number");
});
