import { applyOperationsAndFreeze, MAIN_TAB_ID, type DocumentNotice } from "../documents/service.ts";
import { EDIT_UNANNOUNCED_NOTICE, readActiveEditAnnouncement } from "../generation/announcements.ts";
import { deliverGenerationScene, type GenerationDeliveryFailure } from "../generation/scene-delivery.ts";
import { ownedCanvasOf } from "./ownership.ts";
import type { SceneApplied, SceneApplyInput, SceneFailure, ScenePorts, SceneResult } from "./port.ts";

const sceneFailureOfDelivery = (failure: GenerationDeliveryFailure): SceneFailure => ({
  ok: false,
  kind: failure.kind,
  reason: failure.reason,
  ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  ...(failure.opIndex === undefined ? {} : { opIndex: failure.opIndex }),
  ...(failure.reservationId === undefined ? {} : { reservationId: failure.reservationId }),
  ...(failure.unavailable === undefined ? {} : { unavailable: failure.unavailable }),
  ...(failure.remaining === undefined ? {} : { remaining: failure.remaining }),
  ...(failure.generation === undefined ? {} : { generation: failure.generation }),
  ...(failure.replayed === undefined ? {} : { replayed: failure.replayed }),
  ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
  ...(failure.currentProgressSeq === undefined ? {} : { currentProgressSeq: failure.currentProgressSeq }),
  ...(failure.status === undefined ? {} : { status: failure.status }),
  ...(failure.projection === undefined ? {} : { projection: failure.projection }),
});

export async function deliverScene(ports: ScenePorts, input: SceneApplyInput): Promise<SceneResult<SceneApplied>> {
  const artifact = await ownedCanvasOf(ports, input.ownerId, input.artifactId);
  if (!artifact.ok) return artifact;
  if (ports.generation !== undefined) {
    const delivered = await deliverGenerationScene(
      {
        store: ports.generation,
        documents: ports.documents,
        artifactStore: ports.artifactStore,
      },
      {
        artifactId: input.artifactId,
        ownerId: input.ownerId,
        authorKind: input.authorKind,
        authorId: input.authorId,
        baseSeq: input.baseSeq,
        idempotencyKey: input.idempotencyKey,
        ops: input.ops,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
      },
    );
    if (!("mode" in delivered)) {
      if (!delivered.ok) return sceneFailureOfDelivery(delivered);
      const value = delivered.value;
      if (!value.replayed && ports.announcements !== undefined)
        await ports.announcements.clear({
          ownerId: input.ownerId,
          artifactId: input.artifactId,
          tabId: MAIN_TAB_ID,
        });
      return {
        ok: true,
        value: {
          artifactId: input.artifactId,
          seq: value.seq,
          applied: value.applied,
          replayed: value.replayed,
          published: value.published,
          revisionId: value.revisionId,
          publishedSeq: value.publishedSeq,
          publish: value.publish,
          publishFailure: value.publishFailure,
          boxes: value.boxes === undefined ? [] : [...value.boxes],
          violations: value.violations === undefined ? [] : [...value.violations],
          frames: value.frames === undefined ? [] : [...value.frames],
          stored: true,
          ...(value.generation === undefined ? {} : { generation: value.generation }),
        },
      };
    }
  }
  const activeAnnouncement =
    ports.announcements === undefined
      ? null
      : await readActiveEditAnnouncement(ports.announcements, {
          ownerId: input.ownerId,
          artifactId: input.artifactId,
          tabId: MAIN_TAB_ID,
          now: new Date(),
        });
  const applied = await applyOperationsAndFreeze({
    store: ports.documents,
    artifactStore: ports.artifactStore,
    artifactId: input.artifactId,
    authorKind: input.authorKind,
    authorId: input.authorId,
    baseSeq: input.baseSeq,
    idempotencyKey: input.idempotencyKey,
    ops: input.ops,
    publishNow: true,
  });
  if (!applied.ok) return applied;
  if (!applied.value.replayed && ports.announcements !== undefined) {
    if (activeAnnouncement !== null)
      await ports.announcements.clear({
        ownerId: input.ownerId,
        artifactId: input.artifactId,
        tabId: MAIN_TAB_ID,
      });
  }
  const notices: DocumentNotice[] = [];
  if (!applied.value.replayed && ports.announcements !== undefined && activeAnnouncement === null)
    notices.push(EDIT_UNANNOUNCED_NOTICE);
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      seq: applied.value.seq,
      applied: applied.value.applied,
      replayed: applied.value.replayed,
      published: applied.value.published,
      revisionId: applied.value.revisionId,
      publishedSeq: applied.value.publishedSeq,
      publish: applied.value.publish,
      publishFailure: applied.value.publishFailure,
      boxes: applied.value.boxes,
      violations: applied.value.violations,
      frames: applied.value.frames,
      ...(notices.length === 0 ? {} : { notices }),
    },
  };
}
