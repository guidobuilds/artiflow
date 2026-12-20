import { createHash, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import {
  DOC_V2_FORMAT_VERSION,
  canonicalDocV2Bytes,
  validateDocV2State,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import { buildAnchorMap } from "@artiflow/domain/doc-v2-operations";

import { writeArtifact } from "../../domain/commit-flow.ts";
import { drizzleDocumentStore } from "./documents-store.ts";
import {
  getGeneration,
  readGeneration,
  startGeneration,
  updateGeneration,
  type GenerationArtifactCreateResult,
  type GenerationArtifactPort,
  type GenerationDocV2Support,
  type GenerationPorts,
  type GenerationUpdateValue,
  type ReadGenerationInput,
  type StartGenerationInput,
  type UpdateGenerationInput,
} from "../../domain/generation/service.ts";
import type { GenerationResult, GenerationSnapshot } from "../../domain/generation/model.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../../domain/storage/artifact-store.ts";
import {
  artifacts,
  artifactRevisions,
  documentDrafts,
  documentTabs,
  MAX_ARTIFACT_BYTES,
} from "./db/artifact-schema.ts";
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

const errorCodeOf = (error: unknown): string | undefined =>
  (error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;

export function drizzleDocV2GenerationCreate(
  database: Database,
  artifactStore: ArtifactStore,
): GenerationDocV2Support["createArtifact"] {
  return async (input): Promise<GenerationArtifactCreateResult> => {
    const title = input.title.trim();
    if (title.length === 0 || title.length > 200) return { ok: false, kind: "validation", reason: "title_invalid" };
    const validated = validateDocV2State(input.state, { tabId: input.tabId });
    if (!validated.ok) return { ok: false, kind: "validation", reason: validated.error.reason };
    const state: DocV2State = validated.value;
    const bytes = canonicalDocV2Bytes(state);
    if (bytes.length > MAX_ARTIFACT_BYTES)
      return { ok: false, kind: "too_large", reason: "payload_exceeds_artifact_cap" };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const revisionId = randomUUID();
    const storageKey = newRevisionStorageKey();
    const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
    if (!stored.ok) {
      const kind = stored.kind === "too_large" ? "too_large" : stored.kind === "validation" ? "validation" : "storage";
      return { ok: false, kind, reason: stored.reason };
    }
    try {
      const outcome = await database.db.transaction(async (tx) => {
        const inserted = await tx
          .insert(artifacts)
          .values({
            id: input.artifactId,
            ownerId: input.ownerId,
            title,
            kind: "markdown",
            updatedAt: input.now,
          })
          .onConflictDoNothing({ target: artifacts.id })
          .returning({ id: artifacts.id });
        if (inserted.length === 0) return { ok: false as const, kind: "conflict", reason: "artifact_already_exists" };
        await tx.insert(documentTabs).values({
          artifactId: input.artifactId,
          tabId: input.tabId,
          name: "Main",
          position: 0,
          publishedSeq: 0,
          currentRevisionId: revisionId,
          createdAt: input.now,
        });
        await tx.insert(artifactRevisions).values({
          id: revisionId,
          artifactId: input.artifactId,
          tabId: input.tabId,
          revision: 1,
          formatVersion: DOC_V2_FORMAT_VERSION,
          seqFrom: 0,
          seqTo: 0,
          sizeBytes: bytes.length,
          sha256,
          storageKey,
          createdAt: input.now,
        });
        await tx.insert(documentDrafts).values({
          artifactId: input.artifactId,
          tabId: input.tabId,
          seq: 0,
          formatVersion: DOC_V2_FORMAT_VERSION,
          state,
          anchors: [],
          anchorMap: buildAnchorMap([]),
          protectedNodes: [],
          updatedByUserId: input.ownerId,
          updatedAt: input.now,
        });
        await tx
          .update(artifacts)
          .set({ currentRevisionId: revisionId, observedSizeBytes: bytes.length, updatedAt: input.now })
          .where(eq(artifacts.id, input.artifactId));
        return null;
      });
      if (outcome !== null) {
        await artifactStore.deleteRevision(storageKey).catch(() => undefined);
        return outcome;
      }
    } catch (error) {
      await artifactStore.deleteRevision(storageKey).catch(() => undefined);
      const code = errorCodeOf(error);
      if (code === "23505") return { ok: false, kind: "conflict", reason: "unique_constraint_violation" };
      if (code === "23514") return { ok: false, kind: "validation", reason: "check_constraint_violation" };
      if (code === "23503") return { ok: false, kind: "validation", reason: "foreign_key_violation" };
      return { ok: false, kind: "error", reason: "commit_transaction_failed" };
    }
    return {
      ok: true,
      value: {
        revisionId,
        revisionNumber: 1,
        storageKey,
        sizeBytes: bytes.length,
      },
    };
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
