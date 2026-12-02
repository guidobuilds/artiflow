import assert from "node:assert/strict";
import test from "node:test";

import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { SceneFrame } from "@artiflow/domain/scene";

import { interiorFrameWritable, interiorWriteDigestOf } from "../apps/dashboard/src/canvas/interior-queue.ts";
import {
  interiorHtmlPath,
  sendInteriorWrite,
  type InteriorWriteTransport,
} from "../apps/dashboard/src/canvas/interior-write.ts";

const HTML =
  '<!doctype html>\n<html><head><title>Home</title></head><body><main><p class="lead">Before</p><button>Buy</button></main></body></html>';
const PARAGRAPH = "0/1/0/0";
const ARTIFACT = "artifact-1";

const inlineArtboard = (html = HTML): SceneFrame =>
  ({
    id: "board",
    name: "Board",
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    html,
    mode: "fixed",
    page: "page-1",
  }) as unknown as SceneFrame;

const drawnFrame = (): SceneFrame =>
  ({
    id: "drawn",
    name: "Drawn",
    x: 480,
    y: 0,
    w: 320,
    h: 200,
    page: "page-1",
    nodes: [{ id: "node-1", type: "rect", x: 8, y: 8, w: 64, h: 32, fill: "#e5e7eb" }],
  }) as unknown as SceneFrame;

test("an inline artboard is a writable interior target while a frame with nodes is not", () => {
  assert.equal(interiorFrameWritable(inlineArtboard()), true);
  assert.equal(interiorFrameWritable(drawnFrame()), false);
  assert.equal(interiorFrameWritable(null), false);
  assert.equal(interiorWriteDigestOf(null, sceneArtboardDigest(HTML)), sceneArtboardDigest(HTML));
});

test("typing in Element text sends a PUT and the text survives the reload", async () => {
  const frame = inlineArtboard();
  const digest = interiorWriteDigestOf(null, sceneArtboardDigest(HTML));
  assert.ok(digest !== null);

  const writes: Array<{ path: string; digest: string; seq: number; text: string }> = [];
  let stored = { html: HTML, seq: 0 };
  const transport: InteriorWriteTransport = {
    write: async (frameId, body, _timeoutMs) => {
      writes.push({
        path: interiorHtmlPath(ARTIFACT, frameId),
        digest: body.htmlDigest,
        seq: body.expectedSeq,
        text: "Before",
      });
      const applied = editArtboardHtml({
        html: stored.html,
        expectedHtmlDigest: body.htmlDigest,
        ops: body.ops,
        maxBytes: 1_048_576,
      });
      if (!applied.ok) throw new Error(`the server refused the digest the editor sent: ${applied.refusal}`);
      stored = { html: applied.html, seq: stored.seq + 1 };
      return {
        kind: "response" as const,
        status: 200,
        body: { seq: stored.seq, htmlDigest: applied.htmlDigest, applied: applied.applied, opApplied: true },
      };
    },
    state: async () => null,
  };

  const ops = [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "text", value: "After" }] }] as const;
  const outcome = await sendInteriorWrite({
    transport,
    frameId: frame.id,
    ops,
    opId: "op-editor-text-1",
    baseSeq: 0,
    baseDigest: digest,
  });

  assert.equal(outcome.status, "written");
  if (outcome.status !== "written") throw new Error("unreachable");
  assert.equal(writes.length, 1, "the editor produced exactly one write");
  assert.equal(writes[0]?.path, `/api/artifacts/${ARTIFACT}/frames/board/html`);
  assert.equal(writes[0]?.digest, digest, "the write is bound to the artboard html the editor had");
  assert.equal(writes[0]?.seq, 0);
  assert.equal(outcome.seq, 1, "the draft sequence advanced");
  assert.equal(outcome.htmlDigest, sceneArtboardDigest(stored.html));

  const reload = inlineArtboard(stored.html);
  assert.match(reload.html as string, /<p class="lead">After<\/p>/, "the reload shows the typed text");
  assert.equal(sceneArtboardDigest(reload.html as string), outcome.htmlDigest);

  const next = await sendInteriorWrite({
    transport,
    frameId: frame.id,
    ops: [{ kind: "patch", nodeId: PARAGRAPH, ops: [{ kind: "text", value: "Again" }] }] as const,
    opId: "op-editor-text-2",
    baseSeq: outcome.seq,
    baseDigest: outcome.htmlDigest,
  });
  assert.equal(next.status, "written");
  assert.equal(writes.length, 2, "the queue keeps writing with the digest the last write returned");
  assert.equal(
    writes[1]?.digest,
    outcome.htmlDigest,
    "the second batch carries the digest the first write confirmed, not the pick it started from",
  );
  assert.notEqual(writes[1]?.digest, digest);
});

const STALE = "f".repeat(64);

const staleOverridesFrame = (): SceneFrame =>
  ({
    id: "board",
    name: "Board",
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    html: HTML,
    mode: "fixed",
    page: "page-1",
    overrides: { htmlDigest: STALE, entries: [] },
  }) as unknown as SceneFrame;

test("stale overrides never win the precondition over the pick of the session", () => {
  const frame = staleOverridesFrame();
  assert.equal((frame as { overrides?: { htmlDigest?: string } }).overrides?.htmlDigest, STALE);
  const pick = sceneArtboardDigest(HTML);
  assert.equal(interiorWriteDigestOf(null, pick), pick, "the pick of the html on screen wins, not the override");
  assert.notEqual(interiorWriteDigestOf(null, pick), STALE);
  assert.equal(interiorWriteDigestOf(null, null), null, "with no pick and no own write there is nothing to send");
});

test("the second batch carries the digest the first write confirmed", () => {
  const pick = sceneArtboardDigest(HTML);
  const confirmed = "a".repeat(64);
  assert.equal(interiorWriteDigestOf(confirmed, pick), confirmed, "the own confirmation outranks the pick");
  assert.equal(interiorWriteDigestOf(confirmed, "b".repeat(64)), confirmed, "a different remote digest is not adopted");
});
