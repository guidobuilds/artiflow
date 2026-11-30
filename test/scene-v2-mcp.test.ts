import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, canonicalScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import {
  loadScene,
  sceneApplyInput,
  sceneOutlineOf,
  sceneReadOf,
  type SceneToolPorts,
} from "../packages/mcp-server/src/scene-tools.ts";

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

const v1Scene = (): Scene =>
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

const portsOf = (options: PortsOptions = {}): SceneToolPorts => {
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
    documentDraft: async () => ({
      ok: true,
      value: { artifactId: ARTIFACT, kind: "canvas", seq: 4, text: canonicalScene(scene) },
    }),
    sceneApply: async () => ({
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

const stateCallsOf = (ports: SceneToolPorts): (() => number) => {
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

test("a v1 artboard read keeps its source and sourceState and gains no html fields", async () => {
  const outcome = await sceneReadOf(portsOf({ scene: v1Scene() }), {
    artifactId: ARTIFACT,
    ownerId: OWNER,
    frameId: "a",
    includeHtml: true,
  });
  if (!outcome.ok || !("frame" in outcome.value)) throw new Error("unreachable");
  const frame = outcome.value.frame;
  assert.deepEqual(frame.source, {
    artifactId: SOURCE_ARTIFACT,
    revisionId: SOURCE_REVISION,
    mode: "fixed",
  });
  assert.equal(frame.sourceState?.status, "ready");
  assert.equal(frame.html, undefined);
  assert.equal(frame.htmlSha256, undefined);
  assert.equal(frame.mode, undefined);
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
