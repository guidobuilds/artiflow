import assert from "node:assert/strict";
import { test } from "node:test";

import { versionStateOf, type VersionState } from "@artiflow/mcp-server/constants";

test("versionState compares the draft sequence with the published one", () => {
  const moved = versionStateOf({ content: "published", draftSeq: 4, publishedSeq: 3, revisionId: "revision-2" });
  assert.deepEqual(moved, {
    content: "published",
    draftSeq: 4,
    publishedSeq: 3,
    revisionId: "revision-2",
    unpublished: true,
  } satisfies VersionState);
  const caughtUp = versionStateOf({ content: "draft", draftSeq: 3, publishedSeq: 3, revisionId: "revision-2" });
  assert.equal(caughtUp.unpublished, false, "a draft at the published sequence reports nothing unpublished");
  const unpublished = versionStateOf({ content: "draft", draftSeq: 1, publishedSeq: 0, revisionId: null });
  assert.equal(unpublished.revisionId, null, "a document that was never published names no revision");
  assert.equal(unpublished.unpublished, true);
});

