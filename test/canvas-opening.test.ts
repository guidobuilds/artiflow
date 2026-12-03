import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canvasOpeningOf,
  nextCanvasOpening,
  type PublishedAnswer,
} from "../apps/dashboard/src/canvas/canvas-opening.ts";
import type { CanvasAccess } from "../apps/dashboard/src/canvas/canvas-access.ts";
import type { PublishedScene } from "../apps/dashboard/src/canvas/scene-api.ts";

const publishedWith = (access: CanvasAccess): PublishedScene => ({
  artifactId: "a1",
  revisionId: "rev-7",
  revisionNumber: 7,
  access,
  scene: { formatVersion: 1, pages: [{ id: "page-1", name: "Page 1" }], frames: [] },
});

const answered = (access: CanvasAccess): PublishedAnswer => ({ ok: true, value: publishedWith(access) });
const refused = (code: string): PublishedAnswer => ({ ok: false, code });

test("an editor opens the draft and nothing else", () => {
  assert.deepEqual(canvasOpeningOf(answered("edit")), { kind: "edit" });
});

test("a commenter opens the published scene in read mode with that access", () => {
  const opening = canvasOpeningOf(answered("comment"));
  assert.equal(opening.kind, "read");
  assert.equal(opening.kind === "read" ? opening.access : null, "comment");
  assert.equal(opening.kind === "read" ? opening.published.revisionNumber : null, 7, "the published revision is shown");
});

test("a viewer opens the published scene in read mode with that access", () => {
  const opening = canvasOpeningOf(answered("view"));
  assert.equal(opening.kind, "read");
  assert.equal(opening.kind === "read" ? opening.access : null, "view");
});

test("a missing canvas says so, and never a wrong kind", () => {
  assert.deepEqual(canvasOpeningOf(refused("not_found")), { kind: "missing" });
  assert.deepEqual(canvasOpeningOf(refused("wrong_kind")), { kind: "wrong_kind" });
});

test("an editor-only draft with no published revision opens the draft as today", () => {
  assert.deepEqual(canvasOpeningOf(refused("no_current_revision")), { kind: "edit" });
});

test("every other refusal fails with its code, retryable", () => {
  for (const code of ["unauthorized", "http_500", "artifact_unavailable", "network", "unreadable_answer"]) {
    assert.deepEqual(canvasOpeningOf(refused(code)), { kind: "failed", code }, `${code} is not a mode`);
  }
});

test("a decided editor stays an editor when a later answer fails", () => {
  const opened = nextCanvasOpening(null, answered("edit"));
  assert.deepEqual(nextCanvasOpening(opened, refused("network")), { kind: "edit" });
  assert.deepEqual(nextCanvasOpening(opened, refused("http_500")), { kind: "edit" });
  assert.deepEqual(nextCanvasOpening(opened, refused("not_found")), { kind: "edit" });
});

test("a reader keeps the last good published scene when a later answer fails", () => {
  const opened = nextCanvasOpening(null, answered("view"));
  for (const code of ["network", "http_500", "unauthorized"]) {
    const kept = nextCanvasOpening(opened, refused(code));
    assert.equal(kept.kind, "read", `${code} does not evict the reader`);
    assert.deepEqual(kept.kind === "read" ? kept.published : null, publishedWith("view"), "the old scene stays");
  }
});

test("a reader takes a newer published revision and its access", () => {
  const opened = nextCanvasOpening(null, answered("view"));
  const newer: PublishedAnswer = {
    ok: true,
    value: { ...publishedWith("comment"), revisionId: "rev-8", revisionNumber: 8 },
  };
  const updated = nextCanvasOpening(opened, newer);
  assert.equal(updated.kind, "read");
  assert.equal(updated.kind === "read" ? updated.published.revisionNumber : null, 8);
  assert.equal(updated.kind === "read" ? updated.access : null, "comment");
});

test("a reader promoted to edit keeps reading for this session", () => {
  const opened = nextCanvasOpening(null, answered("view"));
  const promoted = nextCanvasOpening(opened, answered("edit"));
  assert.equal(promoted.kind, "read", "no switch mid-session");
  assert.equal(promoted.kind === "read" ? promoted.access : null, "view");
});

test("nothing is sticky before the first decision, so errors still show as today", () => {
  assert.deepEqual(nextCanvasOpening(null, refused("not_found")), { kind: "missing" });
  assert.deepEqual(nextCanvasOpening(null, refused("wrong_kind")), { kind: "wrong_kind" });
  assert.deepEqual(nextCanvasOpening(null, refused("http_500")), { kind: "failed", code: "http_500" });
});

test("a retry after a pre-decision error still decides the mode", () => {
  const failed = nextCanvasOpening(null, refused("http_500"));
  assert.deepEqual(nextCanvasOpening(failed, answered("edit")), { kind: "edit" });
  assert.equal(nextCanvasOpening(failed, answered("comment")).kind, "read");
});
