import type { ArtboardOpRejection } from "@artiflow/domain/artboard-edits";
import { rendersScene } from "@artiflow/domain/kinds";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";

import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  applyOperationsAndFreeze,
  openDraft,
  type DocumentAuthorKind,
  type DocumentStore,
  type FrameHtmlChange,
  type PublishState,
} from "../documents/service.ts";

export type SceneFailure = {
  ok: false;
  kind: string;
  reason: string;
  artifactKind?: string;
  currentSeq?: number;
  opIndex?: number;
  currentHtmlDigest?: string;
  artboard?: ArtboardOpRejection;
};
export type SceneResult<T> = { ok: true; value: T } | SceneFailure;

export type SceneRevisionQuery = { ownerId: string; artifactId: string; revisionId?: string };
export type SceneRevision = {
  id: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  deletedAt: Date | null;
  kind: string;
  title: string | null;
};

export type SceneArtifactQuery = { ownerId: string; artifactId: string };
export type SceneOwnedArtifact = { kind: string; deletedAt: Date | null };

export type SceneSharedSourceQuery = { viewerId: string; artifactId: string; revisionId: string };
export type SceneSharedSource = {
  artifactId: string;
  kind: string;
  deletedAt: Date | null;
  revisionId: string | null;
  revisionNumber: number | null;
};

export type SceneSharedRevision = { revisionId: string; revisionNumber: number; kind: string };

export type SceneDraft = {
  artifactId: string;
  kind: string;
  seq: number;
  publishedSeq: number;
  text: string;
};

export type SceneApplyInput = {
  artifactId: string;
  ownerId: string;
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
};
export type SceneApplied = {
  artifactId: string;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: PublishState;
  publishFailure: string | null;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames: FrameHtmlChange[];
};

export type SceneArtboardRef = { artifactId: string; revisionId: string };
export type SceneArtboardState = {
  artifactId: string;
  revisionId: string;
  status: "ready" | "unavailable" | "missing" | "not_html";
  revisionNumber: number | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
};

export type SceneAssetInput = { artifactId: string; contentType: string; bytes: Uint8Array };
export type SceneAssetStored = { sha256: string; sizeBytes: number; contentType: string };
export type SceneAssetFailure = { ok: false; kind: string; reason: string; maxBytes?: number };
export type SceneAssetOutcome = { ok: true; value: SceneAssetStored } | SceneAssetFailure;

export type ScenePorts = {
  readRevision: (query: SceneRevisionQuery) => Promise<SceneRevision | null>;
  ownedArtifact: (query: SceneArtifactQuery) => Promise<SceneResult<SceneOwnedArtifact>>;
  sharedSource: (query: SceneSharedSourceQuery) => Promise<SceneSharedSource | null>;
  currentSharedRevision: (query: { viewerId: string; artifactId: string }) => Promise<SceneSharedRevision | null>;
  storeAsset: (input: SceneAssetInput) => Promise<SceneAssetOutcome>;
  documents: DocumentStore;
  artifactStore: ArtifactStore;
};

export type SceneUseCase = {
  selectReadRevision: (ownerId: string, artifactId: string, revisionId?: string) => Promise<SceneRevision | null>;
  readDraft: (ownerId: string, artifactId: string, tabId?: string) => Promise<SceneResult<SceneDraft>>;
  sceneApply: (input: SceneApplyInput) => Promise<SceneResult<SceneApplied>>;
  artboardStates: (viewerId: string, refs: readonly SceneArtboardRef[]) => Promise<SceneArtboardState[]>;
  uploadAsset: (input: SceneAssetInput & { ownerId: string }) => Promise<SceneAssetOutcome>;
};

export function createSceneUseCase(ports: ScenePorts): SceneUseCase {
  const owned = async (ownerId: string, artifactId: string): Promise<SceneResult<SceneOwnedArtifact>> => {
    const artifact = await ports.ownedArtifact({ ownerId, artifactId });
    if (!artifact.ok) return artifact;
    if (artifact.value.deletedAt !== null) return { ok: false, kind: "gone", reason: "artifact_deleted" };
    return artifact;
  };
  const canvas = async (ownerId: string, artifactId: string): Promise<SceneResult<SceneOwnedArtifact>> => {
    const artifact = await owned(ownerId, artifactId);
    if (!artifact.ok) return artifact;
    if (!rendersScene(artifact.value.kind))
      return { ok: false, kind: "wrong_kind", reason: "artifact_is_not_a_canvas", artifactKind: artifact.value.kind };
    return artifact;
  };
  return {
    selectReadRevision: async (ownerId, artifactId, revisionId) =>
      ports.readRevision({ ownerId, artifactId, ...(revisionId === undefined ? {} : { revisionId }) }),
    readDraft: async (ownerId, artifactId, tabId) => {
      const artifact = await owned(ownerId, artifactId);
      if (!artifact.ok) return artifact;
      const opened = await openDraft({ store: ports.documents, artifactStore: ports.artifactStore, artifactId, tabId });
      if (!opened.ok) return { ok: false, kind: opened.kind, reason: opened.reason };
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
    sceneApply: async (input) => {
      const artifact = await canvas(input.ownerId, input.artifactId);
      if (!artifact.ok) return artifact;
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
        },
      };
    },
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
      const artifact = await owned(input.ownerId, input.artifactId);
      if (!artifact.ok) return artifact;
      return ports.storeAsset({ artifactId: input.artifactId, contentType: input.contentType, bytes: input.bytes });
    },
  };
}
