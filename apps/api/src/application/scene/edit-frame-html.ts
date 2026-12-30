import type { PublishState } from "@artiflow/contracts/document";
import { editArtboardHtml } from "@artiflow/domain/artboard-frame-edit";
import { artboardRemovedElementOf } from "@artiflow/domain/artboard-ops";
import type { ArtboardRestore } from "@artiflow/domain/artboard-edits";
import { htmlIsComplete, SCENE_MAX_ARTBOARD_HTML_BYTES } from "@artiflow/domain/scene";
import { sceneArtboardDigest, sceneArtboardOf } from "@artiflow/domain/scene-artboard";

import { applyOperationsAndFreeze, openDraft, type DocumentStore } from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import { unreadableDraftRefusal, type SceneEditOutcome } from "./edit-refusals.ts";

export type FrameHtmlWrite = {
  readonly artifactId: string;
  readonly frameId: string;
  readonly seq: number;
  readonly htmlDigest: string;
  readonly applied: number;
  readonly opId: string;
  readonly publishedSeq: number;
  readonly publish: PublishState;
  readonly publishFailure: string | null;
  readonly removed?: ArtboardRestore;
};

export type EditFrameHtmlInput = {
  artifactId: string;
  authorId: string;
  publishedSeq: number;
  frameId: string;
  ops: readonly unknown[];
  htmlDigest: string;
  expectedSeq: number;
  opId: string;
};

const digestOfRecordedBatch = (ops: unknown): string | null => {
  if (!Array.isArray(ops)) return null;
  for (const op of ops) {
    if (typeof op !== "object" || op === null) continue;
    const entry = op as { op?: unknown; props?: unknown };
    if (entry.op !== "update_frame" || typeof entry.props !== "object" || entry.props === null) continue;
    const html = (entry.props as { html?: unknown }).html;
    if (typeof html === "string" && html !== "") return sceneArtboardDigest(html);
  }
  return null;
};

export async function editFrameHtml(
  ports: { store: DocumentStore; artifactStore: ArtifactStore },
  input: EditFrameHtmlInput,
): Promise<SceneEditOutcome<FrameHtmlWrite>> {
  const { store, artifactStore } = ports;
  const { artifactId, publishedSeq, frameId, expectedSeq, opId } = input;
  const opened = await openDraft({
    store,
    artifactStore,
    artifactId,
  });
  if (!opened.ok) return { ok: false, refusal: unreadableDraftRefusal(opened) };
  const current = opened.value;
  if (current.scene === null) return { ok: false, refusal: { error: "artifact_unavailable" } };
  const artboard = sceneArtboardOf(current.scene, frameId);
  if (artboard === null) return { ok: false, refusal: { error: "not_an_artboard" } };
  const recorded = await store.readOperation(artifactId, opId);
  if (recorded !== null) {
    if (recorded.result !== "applied")
      return {
        ok: false,
        refusal: {
          error: "edit_rejected",
          reason: "replayed_rejection",
          currentSeq: current.seq,
          currentHtmlDigest: artboard.sha256,
          opId,
        },
      };
    const recordedDigest = digestOfRecordedBatch(recorded.ops);
    return {
      ok: true,
      value: {
        artifactId,
        frameId,
        seq: current.seq,
        htmlDigest: recordedDigest ?? artboard.sha256,
        applied: 0,
        opId,
        publishedSeq: publishedSeq,
        publish: current.seq > publishedSeq ? "pending" : "published",
        publishFailure: null,
      },
    };
  }
  if (expectedSeq !== current.seq)
    return {
      ok: false,
      refusal: { error: "concurrent_edit", currentSeq: current.seq, currentHtmlDigest: artboard.sha256 },
    };
  const edited = editArtboardHtml({
    html: artboard.html,
    expectedHtmlDigest: input.htmlDigest,
    ops: input.ops,
    maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES,
  });
  if (!edited.ok) {
    const refusal = edited.refusal;
    if (refusal.error === "invalid_html_digest") return { ok: false, refusal: { error: "html_digest_invalid" } };
    if (refusal.error === "stale_artboard")
      return {
        ok: false,
        refusal: { error: "stale_artboard", currentSeq: current.seq, currentHtmlDigest: refusal.currentHtmlDigest },
      };
    if (refusal.error === "too_large")
      return { ok: false, refusal: { error: "too_large", maxBytes: refusal.maxBytes } };
    if (refusal.rejection.reason === "too-large")
      return { ok: false, refusal: { error: "too_large", maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES } };
    return {
      ok: false,
      refusal: {
        error: "edit_rejected",
        reason: refusal.rejection.reason,
        kind: refusal.rejection.kind,
        index: refusal.rejection.index,
        nodeId: refusal.rejection.nodeId,
        currentSeq: current.seq,
        currentHtmlDigest: artboard.sha256,
      },
    };
  }
  if (!edited.changed)
    return {
      ok: true,
      value: {
        artifactId,
        frameId,
        seq: current.seq,
        htmlDigest: artboard.sha256,
        applied: 0,
        opId,
        publishedSeq: publishedSeq,
        publish: current.seq > publishedSeq ? "pending" : "published",
        publishFailure: null,
      },
    };
  const onlyOp = input.ops.length === 1 ? input.ops[0] : null;
  const removedElement =
    onlyOp !== null && typeof onlyOp === "object" && onlyOp !== null && (onlyOp as { kind?: unknown }).kind === "remove"
      ? artboardRemovedElementOf(artboard.html, onlyOp as { kind: "remove"; nodeId: string })
      : null;
  const applied = await applyOperationsAndFreeze({
    store,
    artifactStore,
    artifactId,
    authorKind: "person",
    authorId: input.authorId,
    baseSeq: current.seq,
    idempotencyKey: opId,
    htmlCompleteness: htmlIsComplete(artboard.html),
    ops: [{ op: "update_frame", id: frameId, props: { html: edited.html } }],
  });
  if (!applied.ok) {
    if (applied.kind === "concurrent_edit")
      return {
        ok: false,
        refusal: { error: "concurrent_edit", currentSeq: applied.currentSeq, currentHtmlDigest: artboard.sha256 },
      };
    if (applied.kind === "not_found") return { ok: false, refusal: { error: "not_found" } };
    return {
      ok: false,
      refusal: {
        error: "edit_rejected",
        reason: applied.reason,
        currentSeq: current.seq,
        currentHtmlDigest: artboard.sha256,
        opId,
      },
    };
  }
  const replayed = applied.value.replayed === true;
  const settled = replayed
    ? await openDraft({
        store,
        artifactStore,
        artifactId,
      })
    : null;
  const storedDigest =
    settled !== null && settled.ok && settled.value.scene !== null
      ? (sceneArtboardOf(settled.value.scene, frameId)?.sha256 ?? edited.htmlDigest)
      : edited.htmlDigest;
  return {
    ok: true,
    value: {
      artifactId,
      frameId,
      seq: applied.value.seq,
      htmlDigest: storedDigest,
      applied: replayed ? 0 : edited.applied,
      opId,
      publishedSeq: applied.value.publishedSeq,
      publish: applied.value.publish,
      publishFailure: applied.value.publishFailure,
      ...(!replayed && removedElement !== null ? { removed: removedElement } : {}),
    },
  };
}
