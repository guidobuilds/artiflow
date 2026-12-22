import { createHash, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import {
  DOC_FORMAT_VERSION,
  canonicalDocBytes,
  docDigest,
  validateDocState,
  type DocState,
} from "@artiflow/domain/doc";
import { createInitialDocState } from "@artiflow/domain/doc-editor";
import { applyDocOperations, type DocTabOperation } from "@artiflow/domain/doc-operations";

import {
  artifacts,
  artifactRevisions,
  documentDrafts,
  documentTabs,
  MAX_ARTIFACT_BYTES,
} from "../../adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../storage/artifact-store.ts";

export const DOC_MAIN_TAB_ID = "main";

export type CreateDocInput = {
  database: Database;
  artifactStore: ArtifactStore;
  ownerId: string;
  title: string;
  state?: DocState;
  tabId?: string;
  now?: Date;
  newId?: () => string;
};

export type CreateDocValue = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  tabId: string;
  seq: number;
  state: DocState;
  digest: string;
  sizeBytes: number;
  sha256: string;
};

export type CreateDocFailure = {
  ok: false;
  kind: "validation" | "conflict" | "too_large" | "storage" | "error";
  reason: string;
};

export type CreateDocResult = { ok: true; value: CreateDocValue } | CreateDocFailure;

const fail = (kind: CreateDocFailure["kind"], reason: string): CreateDocFailure => ({
  ok: false,
  kind,
  reason,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errorCode = (error: unknown): string | undefined =>
  (error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;

export function initialDocStateForTitle(title: string): DocState {
  return createInitialDocState({ title, includeEmptyParagraph: true });
}

export async function createDocArtifact(input: CreateDocInput): Promise<CreateDocResult> {
  if (!isRecord(input)) return fail("validation", "invalid_arguments");
  if (typeof input.ownerId !== "string" || input.ownerId.length === 0) return fail("validation", "owner_id_required");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length === 0 || title.length > 200) return fail("validation", "title_invalid");
  const tabId = input.tabId ?? DOC_MAIN_TAB_ID;
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId)) return fail("validation", "tab_id_invalid");
  const candidate = input.state ?? initialDocStateForTitle(title);
  const validated = validateDocState(candidate, { tabId });
  if (!validated.ok) return fail("validation", validated.error.reason);
  const state = validated.value;
  const bytes = canonicalDocBytes(state);
  if (bytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const digest = docDigest(state);
  const newId = input.newId ?? (() => randomUUID());
  const now = input.now ?? new Date();
  const artifactId = newId();
  const revisionId = newId();
  const storageKey = newRevisionStorageKey();
  const stored = await input.artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
  if (!stored.ok) {
    const kind = stored.kind === "too_large" ? "too_large" : stored.kind === "validation" ? "validation" : "storage";
    return fail(kind, stored.reason);
  }
  try {
    const outcome = await input.database.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(artifacts)
        .values({
          id: artifactId,
          ownerId: input.ownerId,
          title,
          kind: "doc",
          updatedAt: now,
        })
        .onConflictDoNothing({ target: artifacts.id })
        .returning({ id: artifacts.id });
      if (inserted.length === 0) return fail("conflict", "artifact_already_exists");
      await tx.insert(documentTabs).values({
        artifactId,
        tabId,
        name: "Main",
        position: 0,
        publishedSeq: 0,
        currentRevisionId: revisionId,
        createdAt: now,
      });
      await tx.insert(artifactRevisions).values({
        id: revisionId,
        artifactId,
        tabId,
        revision: 1,
        formatVersion: DOC_FORMAT_VERSION,
        seqFrom: 0,
        seqTo: 0,
        sizeBytes: bytes.length,
        sha256,
        storageKey,
        createdAt: now,
      });
      await tx.insert(documentDrafts).values({
        artifactId,
        tabId,
        seq: 0,
        formatVersion: DOC_FORMAT_VERSION,
        state,
        anchors: [],
        anchorMap: {},
        protectedNodes: [],
        updatedByUserId: input.ownerId,
        updatedAt: now,
      });
      await tx
        .update(artifacts)
        .set({ currentRevisionId: revisionId, observedSizeBytes: bytes.length, updatedAt: now })
        .where(eq(artifacts.id, artifactId));
      return null;
    });
    if (outcome !== null) {
      await input.artifactStore.deleteRevision(storageKey).catch(() => undefined);
      return outcome;
    }
  } catch (error) {
    await input.artifactStore.deleteRevision(storageKey).catch(() => undefined);
    const code = errorCode(error);
    if (code === "23505") return fail("conflict", "unique_constraint_violation");
    if (code === "23514") return fail("validation", "check_constraint_violation");
    if (code === "23503") return fail("validation", "foreign_key_violation");
    return fail("error", "commit_transaction_failed");
  }
  return {
    ok: true,
    value: {
      artifactId,
      revisionId,
      revisionNumber: 1,
      tabId,
      seq: 0,
      state,
      digest,
      sizeBytes: bytes.length,
      sha256,
    },
  };
}

export function replayDocOperations(
  state: DocState,
  operations: readonly DocTabOperation[],
  options: { tabId?: string } = {},
): { ok: true; state: DocState } | { ok: false; reason: string; pointer?: string } {
  if (operations.length === 0) return { ok: true, state };
  const result = applyDocOperations(state, operations, options);
  if (!result.ok) {
    return {
      ok: false,
      reason: result.error.reason,
      ...(result.error.pointer === undefined ? {} : { pointer: result.error.pointer }),
    };
  }
  return { ok: true, state: result.value.state };
}
