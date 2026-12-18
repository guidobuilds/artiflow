import { eq } from "drizzle-orm";

import { writeArtifact } from "../../domain/commit-flow.ts";
import { drizzleDocumentStore } from "./documents-store.ts";
import {
  getGeneration,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationArtifactCreateResult,
  type GenerationArtifactPort,
  type GenerationPorts,
  type GenerationUpdateValue,
  type ReadGenerationInput,
  type StartGenerationInput,
  type UpdateGenerationInput,
} from "../../domain/generation/service.ts";
import type { GenerationResult, GenerationSnapshot } from "../../domain/generation/model.ts";
import type { ArtifactStore } from "../../domain/storage/artifact-store.ts";
import { artifacts } from "./db/artifact-schema.ts";
import type { Database } from "./db/client.ts";
import { drizzleGenerationStore } from "./generation-store.ts";
import { drizzleEditAnnouncementStore } from "./announcement-store.ts";

export function drizzleGenerationArtifacts(database: Database, artifactStore: ArtifactStore): GenerationArtifactPort {
  return {
    async create(input): Promise<GenerationArtifactCreateResult> {
      const created = await writeArtifact({
        database,
        artifactStore,
        ownerId: input.ownerId,
        artifactId: input.artifactId,
        title: input.title,
        kind: input.kind,
        bytes: input.bytes,
      });
      if (!created.ok) return { ok: false, kind: created.kind, reason: created.reason };
      return {
        ok: true,
        value: {
          revisionId: created.value.revisionId,
          revisionNumber: created.value.revisionNumber,
          storageKey: created.value.storageKey,
          sizeBytes: created.value.sizeBytes,
        },
      };
    },
    async discard(input): Promise<void> {
      const removedBytes = await artifactStore.deleteRevision(input.storageKey);
      if (!removedBytes.ok) console.error(`[generation] revision cleanup failed: ${removedBytes.reason}`);
      await database.db.delete(artifacts).where(eq(artifacts.id, input.artifactId));
    },
  };
}

export function postgresGenerationPorts(input: {
  database: Database;
  artifactStore: ArtifactStore;
  documents?: ReturnType<typeof drizzleDocumentStore>;
  now?: () => Date;
  newId?: () => string;
}): GenerationPorts {
  return {
    store: drizzleGenerationStore(input.database),
    documents: input.documents ?? drizzleDocumentStore(input.database),
    artifactStore: input.artifactStore,
    artifacts: drizzleGenerationArtifacts(input.database, input.artifactStore),
    announcements: drizzleEditAnnouncementStore(input.database),
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.newId === undefined ? {} : { newId: input.newId }),
  };
}

export function createPostgresGenerationService(input: {
  database: Database;
  artifactStore: ArtifactStore;
  documents?: ReturnType<typeof drizzleDocumentStore>;
  now?: () => Date;
  newId?: () => string;
}) {
  const ports = postgresGenerationPorts(input);
  return {
    startGeneration: (request: StartGenerationInput): Promise<GenerationResult<GenerationSnapshot>> =>
      startGeneration(ports, request),
    readGeneration: (request: ReadGenerationInput): Promise<GenerationResult<GenerationSnapshot>> =>
      readGeneration(ports, request),
    getGeneration: (request: ReadGenerationInput): Promise<GenerationResult<GenerationSnapshot>> =>
      getGeneration(ports, request),
    updateGeneration: (request: UpdateGenerationInput): Promise<GenerationResult<GenerationUpdateValue>> =>
      updateGeneration(ports, request),
  };
}
