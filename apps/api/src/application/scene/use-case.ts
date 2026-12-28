import type { SceneArtboardState } from "@artiflow/domain/scene-handlers";

import { openDraft } from "../documents/service.ts";
import { deliverScene } from "./deliver.ts";
import { ownedArtifactOf } from "./ownership.ts";
import type { ScenePorts, SceneUseCase } from "./port.ts";

export function createSceneUseCase(ports: ScenePorts): SceneUseCase {
  return {
    selectReadRevision: async (ownerId, artifactId, revisionId) =>
      ports.readRevision({ ownerId, artifactId, ...(revisionId === undefined ? {} : { revisionId }) }),
    readDraft: async (ownerId, artifactId, tabId) => {
      const artifact = await ownedArtifactOf(ports, ownerId, artifactId);
      if (!artifact.ok) return artifact;
      const opened = await openDraft({ store: ports.documents, artifactStore: ports.artifactStore, artifactId, tabId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
      if ("doc" in opened.value) return { ok: false, kind: "validation", reason: "version_mismatch" };
      return {
        ok: true,
        value: {
          artifactId,
          kind: artifact.value.kind,
          seq: opened.value.seq,
          publishedSeq: opened.value.publishedSeq,
          text: opened.value.text,
        },
      };
    },
    deliverScene: (input) => deliverScene(ports, input),
    artboardStates: async (viewerId, refs) => {
      const states: SceneArtboardState[] = [];
      for (const ref of refs) {
        const row = await ports.sharedSource({
          viewerId,
          artifactId: ref.artifactId,
          revisionId: ref.revisionId,
        });
        if (row === null) {
          states.push({
            ...ref,
            status: "unavailable",
            revisionNumber: null,
            currentRevisionId: null,
            currentRevisionNumber: null,
          });
          continue;
        }
        const latest = await ports.currentSharedRevision({ viewerId, artifactId: ref.artifactId });
        states.push({
          ...ref,
          status:
            row.deletedAt !== null
              ? "missing"
              : row.kind !== "html"
                ? "not_html"
                : row.revisionId === ref.revisionId
                  ? "ready"
                  : "missing",
          revisionNumber: row.revisionNumber,
          currentRevisionId: latest?.revisionId ?? null,
          currentRevisionNumber: latest?.revisionNumber ?? null,
        });
      }
      return states;
    },
    uploadAsset: async (input) => {
      const artifact = await ownedArtifactOf(ports, input.ownerId, input.artifactId);
      if (!artifact.ok) return artifact;
      return ports.storeAsset({ artifactId: input.artifactId, contentType: input.contentType, bytes: input.bytes });
    },
  };
}
