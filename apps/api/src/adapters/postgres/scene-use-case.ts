import { getCurrentState } from "../../application/commits.ts";
import { createSceneUseCase } from "../../application/scene/use-case.ts";
import { type SceneUseCase } from "../../application/scene/port.ts";
import type { ArtifactStore } from "../../application/storage/artifact-store.ts";
import { currentSourceRevisionOf, sourceArtifactOf } from "./artboard-sources.ts";
import { storeArtifactAsset } from "./asset-store.ts";
import type { Database } from "./db/client.ts";
import { drizzleDocumentStore } from "./documents-store.ts";
import { selectReadRevision } from "./comments-repo.ts";
import { drizzleGenerationStore } from "./generation-store.ts";
import { drizzleEditAnnouncementStore } from "./announcement-store.ts";

export function sceneUseCaseOf(database: Database, artifactStore: ArtifactStore): SceneUseCase {
  const db = database.db;
  return createSceneUseCase({
    documents: drizzleDocumentStore(database),
    artifactStore,
    generation: drizzleGenerationStore(database),
    announcements: drizzleEditAnnouncementStore(database),
    readRevision: async ({ ownerId, artifactId, revisionId }) =>
      (await selectReadRevision(db, ownerId, artifactId, revisionId)) ?? null,
    ownedArtifact: async ({ ownerId, artifactId }) => {
      const state = await getCurrentState(db, artifactId, ownerId);
      if (!state.ok) return { ok: false, kind: state.kind, reason: state.reason };
      return { ok: true, value: { kind: state.value.kind, deletedAt: state.value.deletedAt } };
    },
    sharedSource: ({ viewerId, artifactId, revisionId }) => sourceArtifactOf(db, viewerId, artifactId, revisionId),
    currentSharedRevision: ({ viewerId, artifactId }) => currentSourceRevisionOf(db, viewerId, artifactId),
    storeAsset: async (input) => {
      const stored = await storeArtifactAsset({ db, artifactStore, ...input });
      if (stored.ok) return stored;
      return {
        ok: false,
        kind: stored.code,
        reason: stored.reason,
        ...(stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes }),
      };
    },
  });
}
