import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { InteriorPointAnchor } from "@artiflow/domain/comment-anchors";
import { interiorNodeDigestOf, interiorNodesOf } from "@artiflow/domain/interior-anchors";
import type { InteriorNode, InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import {
  canvasCommentBoxPlacement,
  interiorCommentAutoResolveOf,
  interiorCommentPickingOf,
  interiorCommentResolveOf,
  interiorSnapshotTrustedOf,
} from "../apps/dashboard/src/canvas/interior-comments.ts";

const frameId = "frame-home";

const node = (
  id: string,
  overrides: Partial<Omit<InteriorNode, "children">> = {},
  children: readonly InteriorNode[] = [],
): InteriorNode => ({
  id,
  tag: "div",
  role: "column",
  box: { x: 0, y: 0, width: 400, height: 300 },
  text: "",
  styles: {},
  inline: "",
  children,
  ...overrides,
});

const snapshotOf = (root: InteriorNode, digest: string, truncated = false): InteriorSnapshot => ({
  root,
  digest,
  nodes: interiorNodesOf({ root, digest, nodes: 0, depth: 0, bytes: 0, truncated, truncation: [] }).length,
  depth: 2,
  bytes: 1,
  truncated,
  truncation: [],
});

const heading = (id: string, text: string): InteriorNode =>
  node(id, { tag: "h1", role: "text", text, box: { x: 40, y: 24, width: 200, height: 40 } });

const anchorOn = (target: InteriorNode): InteriorPointAnchor => ({
  kind: "interior-point",
  frameId,
  nodeId: target.id,
  tag: target.tag,
  digest: interiorNodeDigestOf(target),
  point: { x: 0.4, y: 0.6 },
});

const thread = (target: InteriorNode) => ({ id: "thread-1", anchor: anchorOn(target) });
const goneSnapshot = (digest: string, truncated = false): InteriorSnapshot =>
  snapshotOf(node("0", {}, [node("0/5", {}, [heading("0/6", "Other copy")])]), digest, truncated);

test("a screen with no saved interior digest yet resolves nothing", () => {
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: goneSnapshot("aaaaaaaaaaaaaaaa"),
      frameId,
      threads: [thread(heading("0/1", "Start free"))],
      savedDigest: null,
    }),
    [],
    "an artboard that has not produced a trustworthy read never closes a thread",
  );
});

test("a pre-load or partial snapshot whose digest does not match the saved one resolves nothing", () => {
  const target = heading("0/1", "Start free");
  const partial = goneSnapshot("aaaaaaaaaaaaaaaa");
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: partial,
      frameId,
      threads: [thread(target)],
      savedDigest: "bbbbbbbbbbbbbbbb",
    }),
    [],
    "a digest that does not belong to the saved artboard never resolves",
  );
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: partial,
      frameId,
      threads: [thread(target)],
      savedDigest: "cccccccccccccccc",
    }),
    [],
    "a partial read never borrows another saved digest",
  );
});

test("a snapshot that matches the saved interior resolves the thread whose element is gone", () => {
  const target = heading("0/1", "Start free");
  const gone = goneSnapshot("cccccccccccccccc");
  assert.deepEqual(
    interiorCommentResolveOf({ snapshot: gone, frameId, threads: [thread(target)], savedDigest: gone.digest }),
    ["thread-1"],
    "the saved digest confirms the disappearance",
  );
  const present = snapshotOf(node("0", {}, [target]), "dddddddddddddddd");
  assert.deepEqual(
    interiorCommentResolveOf({ snapshot: present, frameId, threads: [thread(target)], savedDigest: present.digest }),
    [],
    "an element that is still there keeps its thread open",
  );
});

test("a truncated snapshot, another frame or a redacted anchor never resolves", () => {
  const target = heading("0/1", "Start free");
  const truncated = goneSnapshot("eeeeeeeeeeeeeeee", true);
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: truncated,
      frameId,
      threads: [thread(target)],
      savedDigest: truncated.digest,
    }),
    [],
    "a partial parse is not a disappearance",
  );
  const saved = goneSnapshot("ffffffffffffffff");
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: saved,
      frameId: "frame-away",
      threads: [thread(target)],
      savedDigest: saved.digest,
    }),
    [],
    "another frame's snapshot resolves nothing here",
  );
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: saved,
      frameId,
      threads: [{ id: "thread-hidden", anchor: { ...anchorOn(target), nodeId: "(hidden)" } }],
      savedDigest: saved.digest,
    }),
    [],
    "a redacted anchor never resolves",
  );
});

test("only the thread of the element that is gone resolves, and a resolved thread is left alone", () => {
  const kept = heading("0/2", "Other copy");
  const gone = heading("0/1", "Start free");
  const snapshot = snapshotOf(node("0", {}, [kept]), "1234567890abcdef");
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot,
      frameId,
      threads: [
        { id: "thread-gone", anchor: anchorOn(gone) },
        { id: "thread-kept", anchor: anchorOn(kept) },
        { id: "thread-resolved", anchor: anchorOn(gone), resolvedAt: "2026-01-01T00:00:00.000Z" },
      ],
      savedDigest: snapshot.digest,
    }),
    ["thread-gone"],
    "the missing element resolves once and history is not touched",
  );
});

test("a ready message that arrives before the view is set still registers the saved digest", () => {
  const snapshot = snapshotOf(node("0", {}, [heading("0/1", "Start free")]), "aaaaaaaaaaaaaaaa");
  assert.equal(
    interiorSnapshotTrustedOf({ bridgeReady: true, writesSettled: true, pendingOperations: 0, snapshot }),
    true,
    "the trust decision takes the ready signal, not the view state at the moment of the message",
  );
  assert.equal(
    interiorSnapshotTrustedOf({ bridgeReady: false, writesSettled: true, pendingOperations: 0, snapshot }),
    false,
    "without the ready signal the snapshot is not trusted",
  );
});

test("an empty tree never registers nor resolves", () => {
  const empty = snapshotOf(node("0"), "bbbbbbbbbbbbbbbb");
  assert.equal(
    interiorSnapshotTrustedOf({ bridgeReady: true, writesSettled: true, pendingOperations: 0, snapshot: empty }),
    false,
    "a tree without child elements cannot confirm the saved interior",
  );
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: empty,
      frameId,
      threads: [thread(heading("0/1", "Start free"))],
      savedDigest: empty.digest,
    }),
    [],
    "even with a matching digest, an empty tree resolves nothing",
  );
});

test("the normal case resolves the missing thread once and leaves it out once resolved", () => {
  const target = heading("0/1", "Start free");
  const gone = goneSnapshot("cccccccccccccccc");
  const open = [thread(target)];
  assert.deepEqual(interiorCommentResolveOf({ snapshot: gone, frameId, threads: open, savedDigest: gone.digest }), [
    "thread-1",
  ]);
  assert.deepEqual(
    interiorCommentResolveOf({
      snapshot: gone,
      frameId,
      threads: [{ ...open[0]!, resolvedAt: "2026-01-01T00:00:00.000Z" }],
      savedDigest: gone.digest,
    }),
    [],
    "a thread that is already resolved is never resolved again",
  );
});

test("a ready message that lands before the view is set still resolves the thread when the element disappears", () => {
  const target = heading("0/1", "Start free");
  const trusted = (snapshot: InteriorSnapshot): string | null =>
    interiorSnapshotTrustedOf({ bridgeReady: true, writesSettled: true, pendingOperations: 0, snapshot })
      ? snapshot.digest
      : null;
  const present = snapshotOf(node("0", {}, [target]), "dddddddddddddddd");
  assert.equal(trusted(present), present.digest, "the ready signal records the saved digest without the view");
  const gone = goneSnapshot("eeeeeeeeeeeeeeee");
  const savedDigest = trusted(gone);
  assert.equal(savedDigest, gone.digest, "the saved digest advances after the disappearance is saved");
  assert.deepEqual(
    interiorCommentResolveOf({ snapshot: gone, frameId, threads: [thread(target)], savedDigest }),
    ["thread-1"],
    "the thread resolves once the element is gone",
  );
});

test("a saved external change registers the first settled snapshot and resolves on that reload", () => {
  const target = heading("0/1", "Start free");
  const gone = goneSnapshot("ffffffffffffffff");
  const savedDigest = interiorSnapshotTrustedOf({
    bridgeReady: true,
    writesSettled: true,
    pendingOperations: 0,
    snapshot: gone,
  })
    ? gone.digest
    : null;
  assert.equal(savedDigest, gone.digest, "the first settled and complete snapshot is the saved digest");
  assert.deepEqual(
    interiorCommentResolveOf({ snapshot: gone, frameId, threads: [thread(target)], savedDigest }),
    ["thread-1"],
    "the reload resolves the disappeared element in the same load",
  );
});

test("automatic resolution only runs on a live, editable design with permission", () => {
  assert.equal(
    interiorCommentAutoResolveOf({ live: true, editable: true, canResolve: true }),
    true,
    "a live and editable design with permission resolves automatically",
  );
  assert.equal(
    interiorCommentAutoResolveOf({ live: false, editable: true, canResolve: true }),
    false,
    "an old version or a comparison never resolves by itself",
  );
  assert.equal(
    interiorCommentAutoResolveOf({ live: true, editable: false, canResolve: true }),
    false,
    "a locked design never resolves by itself",
  );
  assert.equal(
    interiorCommentAutoResolveOf({ live: true, editable: true, canResolve: false }),
    false,
    "someone without permission never resolves by itself",
  );
  assert.equal(interiorCommentAutoResolveOf({ live: false, editable: false, canResolve: false }), false);
  const workspace = readFileSync(new URL("../apps/dashboard/src/canvas/canvas-workspace.tsx", import.meta.url), "utf8");
  assert.match(
    workspace,
    /autoResolve: interiorCommentAutoResolveOf\(\{\s*live: route\.revision === null && route\.compare === null,\s*editable: !controls\.editLocked,\s*canResolve: topControls\.resolve\.kind === "enabled",\s*\}\)/,
  );
  const scene = readFileSync(
    new URL("../apps/dashboard/src/canvas/hooks/useSceneComments.ts", import.meta.url),
    "utf8",
  );
  assert.match(scene, /autoResolve = false/);
  const resolver = readFileSync(
    new URL("../apps/dashboard/src/canvas/hooks/useSceneAutoResolve.ts", import.meta.url),
    "utf8",
  );
  assert.match(resolver, /if \(!autoResolve \|\| !permission\.resolve \|\| interiorFrameId === null\) return;/);
  const layer = readFileSync(new URL("../apps/dashboard/src/canvas/interior-comments.tsx", import.meta.url), "utf8");
  assert.equal(layer.includes("savedDigest"), false, "the interior layer no longer takes its old data props");
  assert.equal(layer.includes("artifactId"), false);
  assert.equal(layer.includes("revisionId"), false);
});

test("only the shared comment mode opens interior picking, and only where the comment is allowed", () => {
  assert.equal(
    interiorCommentPickingOf({ selecting: true, canComment: true }),
    true,
    "the toolbar mode turns a click inside an artboard into an element anchor",
  );
  assert.equal(
    interiorCommentPickingOf({ selecting: false, canComment: true }),
    false,
    "an idle canvas leaves the artboard to its own gestures",
  );
  assert.equal(
    interiorCommentPickingOf({ selecting: true, canComment: false }),
    false,
    "a reader picks nothing, even with the mode on",
  );
});

test("the shared stage placement clamps comment boxes and keeps the bars clear", () => {
  assert.deepEqual(
    canvasCommentBoxPlacement({
      anchorX: 200,
      anchorY: 200,
      stageWidth: 400,
      stageHeight: 300,
      width: 270,
      height: 64,
    }),
    { left: 122, top: 156 },
    "a box past the bottom right corner stays inside the stage and reserves the bottom bars",
  );
  assert.deepEqual(
    canvasCommentBoxPlacement({
      anchorX: -40,
      anchorY: -40,
      stageWidth: 400,
      stageHeight: 300,
      width: 270,
      height: 64,
    }),
    { left: 8, top: 8 },
    "a box past the top left corner stops at the side and top clearance",
  );
  assert.deepEqual(
    canvasCommentBoxPlacement({
      anchorX: 100,
      anchorY: 40,
      stageWidth: 400,
      stageHeight: 300,
      width: 270,
      height: 64,
    }),
    { left: 100, top: 48 },
    "a box with room around it stays eight pixels below the point",
  );
  assert.deepEqual(
    canvasCommentBoxPlacement({
      anchorX: 30,
      anchorY: 20,
      stageWidth: 180,
      stageHeight: 200,
      width: 270,
      height: 64,
    }),
    { left: 8, top: 28 },
    "a box wider than the stage pins to the side clearance instead of going negative",
  );
  assert.deepEqual(
    canvasCommentBoxPlacement({
      anchorX: 100,
      anchorY: 100,
      stageWidth: 400,
      stageHeight: 300,
      width: 270,
      height: 64,
      reserveBottom: 0,
    }),
    { left: 100, top: 108 },
    "a caller without bottom bars can drop the bottom reservation",
  );
});
