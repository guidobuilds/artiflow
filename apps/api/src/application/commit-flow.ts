import { createHash } from "node:crypto";

import type { Database } from "../adapters/postgres/db/client.ts";
import { MAX_ARTIFACT_BYTES, ARTIFACT_KINDS } from "../adapters/postgres/db/artifact-schema.ts";
import { rendersScene } from "@artiflow/domain/kinds";
import { decodeMarkdownText } from "@artiflow/domain/markdown";
import { readScene } from "@artiflow/domain/scene";
import type { StorageErrorKind, StorageResult } from "../adapters/storage/driver.ts";
import { createArtifactWithRevision, getCurrentState, setRevisionCas, type RevisionInput } from "./commits.ts";
import { newRevisionStorageKey, type ArtifactStore } from "./storage/artifact-store.ts";
import { completeUpload, getUpload, listChunks } from "./staging.ts";

export type CommitFlowErrorKind =
  "validation" | "not_found" | "conflict" | "expired" | "forbidden" | "gone" | "too_large" | "storage" | "error";
export type CommitFlowFailure = {
  ok: false;
  kind: CommitFlowErrorKind;
  reason: string;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};
export type ConcurrentCommit = {
  ok: false;
  kind: "concurrent_commit";
  reason: string;
  currentRevisionId: string | null;
};
export type CommitOutcome = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sizeBytes: number;
  observedSizeBytes: number;
};
export type CommitFlowResult = { ok: true; value: CommitOutcome } | CommitFlowFailure | ConcurrentCommit;
export type CommitUploadInput = {
  database: Database;
  artifactStore: ArtifactStore;
  ownerId: string;
  uploadId: string;
  bytes: Uint8Array;
  artifactId?: string;
  title?: string | null;
  expectedRevisionId?: string;
  kind?: string;
  now?: Date;
};

export type WriteArtifactInput = Omit<CommitUploadInput, "uploadId" | "now">;

export type CopyRevisionInput = { artifactStore: ArtifactStore; storageKey: string; sha256: string; maxBytes?: number };
export type CopiedRevision = { storageKey: string; sha256: string; sizeBytes: number };

const ok = (value: CommitOutcome): CommitFlowResult => ({ ok: true, value });
const fail = (
  kind: CommitFlowErrorKind,
  reason: string,
  detail: { formatVersion?: unknown; expectedFormatVersion?: number; actualFormatVersion?: number } = {},
): CommitFlowFailure => ({ ok: false, kind, reason, ...detail });
const versionDetailOf = (failure: {
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
}): { formatVersion?: unknown; expectedFormatVersion?: number; actualFormatVersion?: number } => ({
  ...(failure.formatVersion === undefined ? {} : { formatVersion: failure.formatVersion }),
  ...(failure.expectedFormatVersion === undefined ? {} : { expectedFormatVersion: failure.expectedFormatVersion }),
  ...(failure.actualFormatVersion === undefined ? {} : { actualFormatVersion: failure.actualFormatVersion }),
});
const concurrent = (reason: string, currentRevisionId: string | null): ConcurrentCommit => ({
  ok: false,
  kind: "concurrent_commit",
  reason,
  currentRevisionId,
});
const FLOW_KIND: Record<StorageErrorKind, CommitFlowErrorKind> = {
  validation: "validation",
  too_large: "too_large",
  digest_mismatch: "storage",
  conflict: "storage",
  not_found: "storage",
};

async function persistRevision(
  database: Database,
  input: {
    ownerId: string;
    sha256: string;
    storageKey: string;
    sizeBytes: number;
    observedSizeBytes: number;
    artifactId?: string;
    title?: string | null;
    expectedRevisionId?: string;
    kind?: string;
  },
): Promise<CommitFlowResult> {
  const { ownerId, sha256, storageKey, sizeBytes, observedSizeBytes, artifactId, title, expectedRevisionId, kind } =
    input;
  const next: RevisionInput = { revision: 1, sizeBytes, sha256, storageKey, observedSizeBytes };
  if (expectedRevisionId === undefined) {
    const created = await createArtifactWithRevision(database.db, {
      ownerId,
      artifactId,
      title: title ?? null,
      kind,
      revision: next,
    });
    if (created.ok) return ok({ ...created.value, storageKey, sizeBytes });
    if (created.reason === "artifact_already_exists") return concurrent(created.reason, created.currentRevisionId);
    return fail(created.kind === "concurrent_commit" ? "conflict" : created.kind, created.reason);
  }
  if (!artifactId) return fail("validation", "artifact_id_required_for_expected_revision");
  const state = await getCurrentState(database.db, artifactId, ownerId);
  if (!state.ok) return fail(state.kind === "concurrent_commit" ? "conflict" : state.kind, state.reason);
  if (!(ARTIFACT_KINDS as readonly string[]).includes(state.value.kind))
    return fail("validation", "unknown_artifact_kind");
  if (kind !== undefined && state.value.kind !== kind) return fail("conflict", "kind_mismatch");
  const advanced = await setRevisionCas(database.db, {
    artifactId,
    ownerId,
    expectedRevisionId,
    next: { ...next, revision: state.value.revisionCount + 1 },
    title,
  });
  if (!advanced.ok)
    return advanced.kind === "concurrent_commit"
      ? concurrent(advanced.reason, advanced.currentRevisionId)
      : fail(advanced.kind, advanced.reason, versionDetailOf(advanced));
  return ok({ ...advanced.value, artifactId, storageKey, sizeBytes });
}

export async function copyRevisionBytes(input: CopyRevisionInput): Promise<StorageResult<CopiedRevision>> {
  const { artifactStore, storageKey, sha256, maxBytes } = input;
  const read = await artifactStore.getRevision(storageKey, sha256, maxBytes);
  if (!read.ok) return read;
  const stored = await artifactStore.putRevision(read.value.bytes, sha256);
  if (!stored.ok) return stored;
  return { ok: true, value: { storageKey: stored.value.storageKey, sha256, sizeBytes: stored.value.sizeBytes } };
}

const sceneProblem = (bytes: Uint8Array): string | undefined => {
  const decoded = decodeMarkdownText(bytes);
  if (!decoded.ok) return "malformed_scene";
  const parsed = readScene(decoded.text, { htmlCompleteness: true });
  return parsed.ok ? undefined : parsed.reason;
};

async function publishRefusal(input: {
  database: Database;
  ownerId: string;
  artifactId: string | undefined;
  expectedRevisionId: string | undefined;
  kind: string | undefined;
  bytes: Uint8Array;
}): Promise<CommitFlowFailure | undefined> {
  const { database, ownerId, artifactId, expectedRevisionId, kind, bytes } = input;
  let existing: string | undefined;
  if (expectedRevisionId !== undefined && artifactId !== undefined) {
    const state = await getCurrentState(database.db, artifactId, ownerId);
    existing = state.ok ? state.value.kind : undefined;
  }
  if (existing !== undefined && !(ARTIFACT_KINDS as readonly string[]).includes(existing))
    return fail("validation", "unknown_artifact_kind");
  if (kind === "doc" || existing === "doc") return fail("validation", "document_kind_requires_document_tools");
  if (kind !== undefined && existing !== undefined && existing !== kind) return fail("conflict", "kind_mismatch");
  const publishKind = kind ?? existing;
  if (publishKind === undefined || !rendersScene(publishKind)) return undefined;
  const problem = sceneProblem(bytes);
  return problem === undefined ? undefined : fail("validation", problem);
}

export async function commitUpload(input: CommitUploadInput): Promise<CommitFlowResult> {
  const {
    database,
    artifactStore,
    ownerId,
    uploadId,
    bytes: rawBytes,
    artifactId,
    title,
    expectedRevisionId,
    kind,
  } = input;
  const now = input.now ?? new Date();
  if (kind !== undefined && !(ARTIFACT_KINDS as readonly string[]).includes(kind))
    return fail("validation", "unknown_artifact_kind");
  if (kind === "doc") return fail("validation", "document_kind_requires_document_tools");
  const upload = await getUpload(database.db, uploadId, ownerId);
  if (!upload.ok) return fail(upload.kind, upload.reason);
  if (upload.value.status !== "open") return fail("conflict", `upload_status_${upload.value.status}`);
  if (upload.value.expiresAt.getTime() <= now.getTime()) return fail("expired", "upload_staging_ttl_elapsed");
  const listing = await listChunks(database.db, uploadId, ownerId);
  if (!listing.ok) return fail(listing.kind, listing.reason);
  const chunks = listing.value.chunks;
  if (chunks.length === 0) return fail("conflict", "no_staged_chunks");
  if (!chunks.every((chunk, position) => chunk.chunkIndex === position))
    return fail("conflict", "staged_chunk_range_not_contiguous");
  const stagedSizeBytes = chunks.reduce((sum, chunk) => sum + chunk.sizeBytes, 0);
  if (stagedSizeBytes !== upload.value.declaredSizeBytes) return fail("conflict", "staged_size_mismatch");
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length === 0) return fail("validation", "bytes_required");
  if (rawBytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
  if (rawBytes.length !== stagedSizeBytes) return fail("validation", "body_length_disagrees_with_staged_bytes");
  const bytes = rawBytes;
  if (bytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
  const stagedRefusal = await publishRefusal({ database, ownerId, artifactId, expectedRevisionId, kind, bytes });
  if (stagedRefusal !== undefined) return stagedRefusal;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
  if (!stored.ok) return fail(FLOW_KIND[stored.kind], stored.reason);
  const completed = await completeUpload(database.db, { ownerId, uploadId, now });
  if (!completed.ok) return fail(completed.kind, completed.reason);
  return persistRevision(database, {
    ownerId,
    sha256,
    storageKey: stored.value.storageKey,
    sizeBytes: bytes.length,
    observedSizeBytes: completed.value.totalSizeBytes,
    artifactId,
    title,
    expectedRevisionId,
    kind,
  });
}

export async function writeArtifact(input: WriteArtifactInput): Promise<CommitFlowResult> {
  const { database, artifactStore, ownerId, bytes: rawBytes, artifactId, title, expectedRevisionId, kind } = input;
  if (kind !== undefined && !(ARTIFACT_KINDS as readonly string[]).includes(kind))
    return fail("validation", "unknown_artifact_kind");
  if (kind === "doc") return fail("validation", "document_kind_requires_document_tools");
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length === 0) return fail("validation", "bytes_required");
  if (rawBytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
  const bytes = rawBytes;
  if (bytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
  const refusal = await publishRefusal({ database, ownerId, artifactId, expectedRevisionId, kind, bytes });
  if (refusal !== undefined) return refusal;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
  if (!stored.ok) return fail(FLOW_KIND[stored.kind], stored.reason);
  return persistRevision(database, {
    ownerId,
    sha256,
    storageKey: stored.value.storageKey,
    sizeBytes: bytes.length,
    observedSizeBytes: bytes.length,
    artifactId,
    title,
    expectedRevisionId,
    kind,
  });
}
