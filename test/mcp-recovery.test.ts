import assert from "node:assert/strict";
import { test } from "node:test";

import { refusal } from "@artiflow/mcp-server/constants";
import { recoveryFor, type RecoveryRequest } from "@artiflow/mcp-server/recovery";

import { jsonPayloadOf, textBlocksOf } from "./mcp-reply.ts";

const request: RecoveryRequest = { artifactId: "artifact-1" };

const recoveryOf = (
  tool: string,
  refusalBody: { error: string; message?: string },
  asked: RecoveryRequest = request,
): ReturnType<typeof recoveryFor> => recoveryFor(tool, refusalBody, asked);

test("a refusal that names a sequence rejects the re-read of the same tool", () => {
  for (const error of ["concurrent_edit", "sequence_required", "base_sequence_is_stale", "sequence_taken"]) {
    const scene = recoveryOf("scene_apply", { error });
    assert.equal(scene?.tool, "scene_outline", `${error} re-reads the scene outline`);
    assert.deepEqual(scene?.arguments, { artifactId: "artifact-1" });
    assert.equal(scene?.resend, false, "the refused call is never resent unchanged");
    assert.equal((scene?.nextStep.length ?? 0) > 0, true, "the next step is explained");
    const document = recoveryOf("document_apply", { error });
    assert.equal(document?.tool, "document_outline", `${error} re-reads the document outline`);
    assert.deepEqual(document?.arguments, { artifactId: "artifact-1" }, "the tab is named only when it was asked");
  }
  const tabbed = recoveryOf(
    "document_apply",
    { error: "concurrent_edit" },
    { artifactId: "artifact-1", tabId: "tab-2" },
  );
  assert.deepEqual(
    tabbed?.arguments,
    { artifactId: "artifact-1", tabId: "tab-2" },
    "a read of one tab recovers in that tab",
  );
});

test("a sequence reason carried as the message of an invalid operation still recovers", () => {
  for (const message of ["base_sequence_is_stale", "sequence_required"]) {
    const scene = recoveryOf("scene_apply", { error: "invalid_operation", message });
    assert.equal(scene?.tool, "scene_outline", `${message} names the read to make next`);
    const document = recoveryOf("document_apply", { error: "invalid_operation", message });
    assert.equal(document?.tool, "document_outline");
  }
});

test("a stale artboard recovers by reading the frame it named", () => {
  const read = recoveryOf("scene_apply", { error: "stale_artboard" }, { artifactId: "artifact-1", frameId: "f1" });
  assert.equal(read?.tool, "scene_read");
  assert.deepEqual(read?.arguments, { artifactId: "artifact-1", frameId: "f1" });
  assert.equal(read?.resend, false);
  assert.equal((read?.nextStep ?? "").includes("htmlDigest"), true, "the next step says what to do with what it reads");
  const unnamed = recoveryOf("scene_apply", { error: "stale_artboard" });
  assert.deepEqual(
    unnamed?.arguments,
    { artifactId: "artifact-1" },
    "a batch that named no frame reads the whole scene",
  );
});

test("a stale block recovers by reading that block, and an unknown one by searching for it", () => {
  const stale = recoveryOf("document_apply", { error: "stale_block" }, { artifactId: "artifact-1", blockId: "b7" });
  assert.equal(stale?.tool, "document_read");
  assert.deepEqual(stale?.arguments, { artifactId: "artifact-1", blockIds: ["b7"] });
  const unknown = recoveryOf(
    "document_apply",
    { error: "unknown_block" },
    { artifactId: "artifact-1", searchText: "the missing sentence" },
  );
  assert.equal(unknown?.tool, "document_query");
  assert.deepEqual(unknown?.arguments, { artifactId: "artifact-1", text: "the missing sentence" });
  const unsearched = recoveryOf("document_apply", { error: "unknown_block" });
  assert.deepEqual(unsearched?.arguments, { artifactId: "artifact-1" }, "a batch with no search text sends none");
});

test("a mismatched replay recovers on the same tool with a new key and the current sequence", () => {
  for (const message of ["request_payload_mismatch", "replayed_rejection"]) {
    for (const tool of ["document_apply", "scene_apply"]) {
      const found = recoveryOf(tool, { error: "invalid_operation", message });
      assert.deepEqual(found, {
        tool,
        arguments: {},
        nextStep: "Send the corrected batch with a new idempotencyKey and baseSeq set to currentSeq.",
        resend: false,
      });
    }
  }
  const named = recoveryOf("document_apply", { error: "request_payload_mismatch" });
  assert.equal(named?.tool, "document_apply", "the refusal name alone is enough");
});

test("a concurrent commit recovers by reading the artifact before writing again", () => {
  for (const tool of ["artifact_write", "artifact_commit"]) {
    for (const error of ["concurrent_commit", "conflict"]) {
      const found = recoveryOf(tool, { error });
      assert.equal(found?.tool, "artifact_get", `${tool} and ${error} read the artifact next`);
      assert.deepEqual(found?.arguments, { artifactId: "artifact-1" });
      assert.equal(found?.resend, false);
    }
  }
  const unknownArtifact = recoveryFor("artifact_commit", { error: "concurrent_commit" }, { artifactId: "" });
  assert.equal(unknownArtifact, undefined, "a refusal that named no artifact offers no read to recover with");
});

test("a refusal with no way forward carries no recovery", () => {
  const dead = [
    "validation",
    "invalid_operation",
    "permission_denied",
    "not_found",
    "too_large",
    "wrong_kind",
    "frame_locked",
  ];
  for (const error of dead)
    for (const tool of ["scene_apply", "document_apply", "artifact_write", "artifact_commit", "scene_read"])
      assert.equal(recoveryOf(tool, { error }), undefined, `${tool} on ${error} has no recovery`);
  assert.equal(
    recoveryOf("document_apply", { error: "frame_locked", message: "artboard_is_locked" }),
    undefined,
    "a locked artboard is a decision, not a retry",
  );
  assert.equal(
    recoveryOf("scene_apply", { error: "stale_block" }),
    undefined,
    "a recovery row belongs to the tool that defines it",
  );
});

test("a refusal stays a text payload and only carries recovery when one exists", () => {
  const plain = refusal("invalid_operation", "an_invalid_batch", { opIndex: 2 });
  assert.equal(plain.isError, true);
  assert.equal("structuredContent" in plain, false, "a refusal is never validated against an output schema");
  const payload = jsonPayloadOf(plain);
  assert.deepEqual(payload, {
    error: "invalid_operation",
    message: "an_invalid_batch",
    opIndex: 2,
    guide: "refusal.invalid_operation",
  });
  const recovering = refusal(
    "concurrent_edit",
    "a_stale_sequence",
    { currentSeq: 4 },
    recoveryOf("document_apply", { error: "concurrent_edit" }),
  );
  const recovered = jsonPayloadOf(recovering);
  assert.equal(recovering.isError, true);
  assert.equal("structuredContent" in recovering, false);
  assert.deepEqual((recovered.recovery as Record<string, unknown>).arguments, { artifactId: "artifact-1" });
  assert.deepEqual(textBlocksOf(recovering.content).length, 1, "a refusal leads with no rule block");
});
