import assert from "node:assert/strict";
import { test } from "node:test";

import { ARTBOARD_DEFAULT_SIZE } from "../apps/dashboard/src/canvas/canvas-tools.ts";
import { BLANK_ARTBOARD_HTML as DASHBOARD_BLANK_ARTBOARD_HTML } from "../apps/dashboard/src/canvas/scene-api.ts";
import {
  MANUAL_ARTBOARD_SIZE,
  MANUAL_ARTIFACT_KINDS,
  manualArtifactStarter,
  manualArtifactTitle,
} from "../packages/domain/src/manual-artifacts.ts";
import { BLANK_ARTBOARD_HTML, readScene } from "../packages/domain/src/scene.ts";
import { validateDocState } from "@artiflow/domain/doc";

const ids = (...values: string[]): (() => string) => {
  let next = 0;
  return () => {
    const value = values[next];
    next += 1;
    if (value === undefined) throw new Error("the starter asked for more identifiers than the test supplied");
    return value;
  };
};

const decoder = new TextDecoder("utf-8", { fatal: true });

test("the manual artifact kinds are exactly the document and the design", () => {
  assert.deepEqual([...MANUAL_ARTIFACT_KINDS], ["doc", "canvas"]);
  assert.equal(manualArtifactTitle("doc"), "Untitled document");
  assert.equal(manualArtifactTitle("canvas"), "Untitled design");
});

test("a manual document starts with the untitled heading as its body", () => {
  const starter = manualArtifactStarter({ kind: "doc", newId: ids() });
  assert.equal(starter.kind, "doc");
  assert.equal(starter.title, "Untitled document");
  assert.ok(starter.bytes.length > 0);
  const state = validateDocState(JSON.parse(decoder.decode(starter.bytes)), { tabId: "main" });
  assert.equal(state.ok, true);
  if (!state.ok) return;
  const heading = state.value.doc.content.find((node) => node.type === "heading");
  assert.ok(heading);
  assert.equal(
    (heading.content ?? []).map((node) => ("text" in node ? node.text : "")).join(""),
    "Untitled document",
  );
});

test("a manual design starts as one page holding one blank fixed artboard", () => {
  const starter = manualArtifactStarter({ kind: "canvas", newId: ids("page-one", "frame-one") });
  assert.equal(starter.kind, "canvas");
  assert.equal(starter.title, "Untitled design");
  const text = decoder.decode(starter.bytes);
  assert.equal(text, JSON.stringify(JSON.parse(text), null, 2));
  const result = readScene(text);
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result));
  if (!result.ok) return;
  const scene = result.value;
  assert.equal(scene.pages?.length, 1);
  assert.equal(scene.frames.length, 1);
  const page = scene.pages?.[0];
  const frame = scene.frames[0];
  assert.ok(page !== undefined);
  assert.ok(frame !== undefined);
  assert.equal(page.id, "page-one");
  assert.equal(page.name, "Page 1");
  assert.equal(frame.id, "frame-one");
  assert.equal(frame.name, "Artboard 1");
  assert.equal(frame.page, "page-one");
  assert.equal(frame.html, BLANK_ARTBOARD_HTML);
  assert.equal(frame.mode, "fixed");
  assert.deepEqual([frame.x, frame.y, frame.w, frame.h], [0, 0, 1280, 800]);
  const raw = JSON.parse(text) as { frames: Record<string, unknown>[] };
  assert.equal("nodes" in (raw.frames[0] ?? {}), false);
});

test("each manual design asks for its own page and frame identifiers", () => {
  const first = manualArtifactStarter({ kind: "canvas", newId: ids("page-a", "frame-a") });
  const second = manualArtifactStarter({ kind: "canvas", newId: ids("page-b", "frame-b") });
  const idsOf = (bytes: Uint8Array): string[] => {
    const parsed = JSON.parse(decoder.decode(bytes)) as {
      pages: { id: string }[];
      frames: { id: string; page: string }[];
    };
    return [parsed.pages[0]?.id ?? "", parsed.frames[0]?.id ?? ""];
  };
  const [firstPage, firstFrame] = idsOf(first.bytes);
  const [secondPage, secondFrame] = idsOf(second.bytes);
  assert.notEqual(firstPage, firstFrame);
  assert.notEqual(secondPage, secondFrame);
  assert.notEqual(firstPage, secondPage);
  assert.notEqual(firstFrame, secondFrame);
});

test("the manual artboard size and the blank html do not drift from the canvas editor", () => {
  assert.deepEqual({ ...MANUAL_ARTBOARD_SIZE }, { ...ARTBOARD_DEFAULT_SIZE });
  assert.equal(DASHBOARD_BLANK_ARTBOARD_HTML, BLANK_ARTBOARD_HTML);
  assert.equal(BLANK_ARTBOARD_HTML, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
});
