import assert from "node:assert/strict";
import { test } from "node:test";

import { canvasOpeningOf, type PublishedAnswer } from "../apps/dashboard/src/canvas/canvas-opening.ts";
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
