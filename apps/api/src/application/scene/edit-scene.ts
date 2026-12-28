import { randomUUID } from "node:crypto";

import type { SavedScene } from "@artiflow/contracts/scene";
import { validateScene } from "@artiflow/domain/scene";
import { diffSceneOperations } from "@artiflow/domain/scene-operations";

import {
  applyOperationsAndFreeze,
  freezeIfDue,
  openDraft,
  operationDigest,
  type DocumentStore,
} from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import { unreadableDraftRefusal, type SceneEditOutcome } from "./edit-refusals.ts";

export type EditSceneInput = {
  artifactId: string;
  authorId: string;
  published: { revisionId: string; publishedSeq: number };
  scene: Record<string, unknown>;
  expectedSeq: number | undefined;
  requestId: string | null;
};

export async function editScene(
  ports: { store: DocumentStore; artifactStore: ArtifactStore },
  input: EditSceneInput,
): Promise<SceneEditOutcome<SavedScene>> {
  const { store, artifactStore } = ports;
  const { artifactId, published, scene: wanted, expectedSeq, requestId } = input;
  const opened = await openDraft({
    store,
    artifactStore,
    artifactId,
  });
  if (!opened.ok) return { ok: false, refusal: unreadableDraftRefusal(opened) };
  const current = opened.value;
  if (current.scene === null) return { ok: false, refusal: { error: "artifact_unavailable" } };
  const payloadFingerprint = operationDigest(wanted);
  if (requestId !== null) {
    const recorded = await store.readOperation(artifactId, requestId);
    if (recorded !== null) {
      if (recorded.result !== "applied")
        return {
          ok: false,
          refusal: {
            error: "operation_rejected",
            kind: "operation_rejected",
            reason: "replayed_rejection",
            currentSeq: current.seq,
            currentRevisionId: published.revisionId,
          },
        };
      if (recorded.payloadDigest != null && recorded.payloadDigest !== payloadFingerprint)
        return {
          ok: false,
          refusal: {
            error: "operation_rejected",
            kind: "operation_rejected",
            reason: "request_payload_mismatch",
            currentSeq: current.seq,
            currentRevisionId: published.revisionId,
          },
        };
      const retried = await freezeIfDue({ store, artifactStore, artifactId });
      return {
        ok: true,
        value: {
          artifactId,
          seq: recorded.seq,
          headSeq: current.seq,
          publishedSeq: retried.ok ? retried.value.publishedSeq : published.publishedSeq,
          frozen: retried.ok ? retried.value.frozen : false,
          applied: 0,
          revisionId: retried.ok && retried.value.revisionId !== null ? retried.value.revisionId : published.revisionId,
          publish: retried.ok ? (retried.value.frozen ? "published" : "pending") : "failed",
          publishFailure: retried.ok ? null : retried.reason,
        },
      };
    }
  }
  if (!Array.isArray(wanted.frames)) return { ok: false, refusal: { error: "scene_required" } };
  const checked = validateScene(wanted);
  if (!checked.ok)
    return {
      ok: false,
      refusal: { error: "operation_rejected", kind: "validation", reason: checked.reason, path: checked.path },
    };
  const operations = diffSceneOperations(current.scene, checked.value);
  if (expectedSeq === undefined)
    return {
      ok: false,
      refusal: { error: "sequence_required", currentSeq: current.seq, currentRevisionId: published.revisionId },
    };
  if (expectedSeq !== current.seq)
    return {
      ok: false,
      refusal: { error: "concurrent_edit", currentSeq: current.seq, currentRevisionId: published.revisionId },
    };
  if (operations.length === 0)
    return {
      ok: true,
      value: {
        artifactId,
        seq: current.seq,
        publishedSeq: published.publishedSeq,
        frozen: false,
        applied: 0,
        revisionId: published.revisionId,
        publish: current.seq > published.publishedSeq ? "pending" : "published",
        publishFailure: null,
      },
    };
  const applied = await applyOperationsAndFreeze({
    store,
    artifactStore,
    artifactId,
    authorKind: "person",
    authorId: input.authorId,
    baseSeq: current.seq,
    idempotencyKey: requestId ?? randomUUID(),
    payloadFingerprint,
    ops: operations,
  });
  if (!applied.ok) {
    if (applied.kind === "concurrent_edit")
      return {
        ok: false,
        refusal: { error: "concurrent_edit", currentSeq: applied.currentSeq, currentRevisionId: published.revisionId },
      };
    if (applied.kind === "not_found") return { ok: false, refusal: { error: "not_found" } };
    return { ok: false, refusal: { error: "operation_rejected", kind: applied.kind, reason: applied.reason } };
  }
  return {
    ok: true,
    value: {
      artifactId,
      seq: applied.value.seq,
      publishedSeq: applied.value.publishedSeq,
      frozen: applied.value.published,
      applied: applied.value.applied,
      revisionId:
        applied.value.published && applied.value.revisionId !== null ? applied.value.revisionId : published.revisionId,
      publish: applied.value.publish,
      publishFailure: applied.value.publishFailure,
    },
  };
}
