import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { rendersScene } from "@artiflow/domain/kinds";
import {
  SCENE_MAX_ARTBOARD_HTML_BYTES,
  canonicalScene,
  frameSourceOf,
  type ArtboardSource,
  type Scene,
  type SceneRefusalReason,
  type SceneV2,
} from "@artiflow/domain/scene";
import { migrateScene, type SceneHtmlDigest } from "@artiflow/domain/scene-migration";

import type { AppDb } from "../adapters/postgres/db/client.ts";
import { MAX_ARTIFACT_BYTES, artifactRevisions } from "../adapters/postgres/db/artifact-schema.ts";
import { commentDocument } from "../adapters/postgres/comments-repo.ts";
import type { Storage } from "../adapters/storage/client.ts";
import { getRevisionBytes } from "../adapters/storage/s3.ts";
import { openDraft, type DocumentStore, type SceneUpgrade } from "./documents/service.ts";

export const ARTBOARD_SOURCE_REFUSALS = [
  "source_not_readable",
  "source_wrong_kind",
  "source_revision_missing",
  "source_html_too_large",
  "source_not_utf8",
] as const;
export type ArtboardSourceRefusal = (typeof ARTBOARD_SOURCE_REFUSALS)[number];

export type PinnedArtboardHtml = { ok: true; html: string } | { ok: false; reason: ArtboardSourceRefusal };
export type PinnedArtboardHtmlReader = (source: ArtboardSource, frameId: string) => Promise<PinnedArtboardHtml>;

export type DesignSourceDocument = { kind: string; deletedAt: Date | null } | undefined;
export type DesignSourceRevision = { storageKey: string; sha256: string; sizeBytes: number } | undefined;

export const sourceRefusalOf = (
  document: DesignSourceDocument,
  revision: DesignSourceRevision,
): ArtboardSourceRefusal | null => {
  if (document === undefined || document.deletedAt !== null) return "source_not_readable";
  if (document.kind !== "html") return "source_wrong_kind";
  if (revision === undefined) return "source_revision_missing";
  if (revision.sizeBytes > SCENE_MAX_ARTBOARD_HTML_BYTES) return "source_html_too_large";
  return null;
};

export const pinnedHtmlOf = (bytes: Uint8Array): PinnedArtboardHtml => {
  if (bytes.length > SCENE_MAX_ARTBOARD_HTML_BYTES) return { ok: false, reason: "source_html_too_large" };
  try {
    return { ok: true, html: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: "source_not_utf8" };
  }
};

const revisionBytesRefusalOf = (kind: string): ArtboardSourceRefusal =>
  kind === "too_large" ? "source_html_too_large" : "source_not_readable";

export function pinnedArtboardHtmlReader(input: {
  db: AppDb;
  storage: Storage;
  userId: string;
}): PinnedArtboardHtmlReader {
  const { db, storage, userId } = input;
  return async (source) => {
    const document = await commentDocument(db, userId, source.artifactId, "shared");
    const revisions = await db
      .select({
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        sizeBytes: artifactRevisions.sizeBytes,
      })
      .from(artifactRevisions)
      .where(and(eq(artifactRevisions.artifactId, source.artifactId), eq(artifactRevisions.id, source.revisionId)));
    const revision = revisions[0];
    const refusal = sourceRefusalOf(document, revision);
    if (refusal !== null || revision === undefined) return { ok: false, reason: refusal ?? "source_revision_missing" };
    const read = await getRevisionBytes({
      storage,
      storageKey: revision.storageKey,
      sha256: revision.sha256,
      maxBytes: SCENE_MAX_ARTBOARD_HTML_BYTES,
    });
    if (!read.ok) return { ok: false, reason: revisionBytesRefusalOf(read.kind) };
    return pinnedHtmlOf(read.value.bytes);
  };
}

export type DesignMigrationRefusal =
  | "artifact_not_found"
  | "not_a_design"
  | "draft_unavailable"
  | "revision_too_large"
  | ArtboardSourceRefusal
  | SceneRefusalReason;

export type DesignMigrationFailure = {
  ok: false;
  reason: DesignMigrationRefusal;
  frameId?: string;
  path?: string;
  detail?: string;
  sizeBytes?: number;
  maxBytes?: number;
};

export type MigratedDesign = {
  artifactId: string;
  baseSeq: number;
  seq: number;
  formatVersion: 2;
  scene: SceneV2;
  canonical: string;
  sizeBytes: number;
  artboards: number;
};

export type DesignMigrationResult = { ok: true; value: MigratedDesign } | DesignMigrationFailure;

export type MigrateDesignDraftInput = {
  store: DocumentStore;
  storage: Storage;
  artifactId: string;
  reader: PinnedArtboardHtmlReader;
  htmlDigest?: SceneHtmlDigest;
  now?: Date;
};

export const sha256Hex = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

export type SceneMigrationOutcome =
  | { readonly ok: true; readonly scene: SceneV2 }
  | { readonly ok: false; readonly reason: string; readonly frameId?: string };

export type DesignSceneMigrator = (scene: Scene) => Promise<SceneMigrationOutcome>;

export const designSceneMigratorOf = (input: {
  db: AppDb;
  storage: Storage;
  userId: string;
  htmlDigest?: SceneHtmlDigest;
}): DesignSceneMigrator => {
  const reader = pinnedArtboardHtmlReader({ db: input.db, storage: input.storage, userId: input.userId });
  return async (scene) => {
    const html = new Map<string, string>();
    for (const frame of scene.frames) {
      const source = frameSourceOf(frame);
      if (source === null) continue;
      const read = await reader(source, frame.id);
      if (!read.ok) return { ok: false, reason: read.reason, frameId: frame.id };
      html.set(frame.id, read.html);
    }
    const migrated = migrateScene(scene, {
      readArtboardHtml: (_source, frameId) => html.get(frameId) ?? null,
      htmlDigest: input.htmlDigest ?? sha256Hex,
    });
    return migrated.ok
      ? { ok: true, scene: migrated.value }
      : { ok: false, reason: migrated.reason, frameId: migrated.detail.frameId };
  };
};

export const sceneUpgradeOf = (input: {
  db: AppDb;
  storage: Storage;
  userId: string;
  authorKind?: "person" | "agent";
  htmlDigest?: SceneHtmlDigest;
}): SceneUpgrade => ({
  migrate: designSceneMigratorOf(input),
  authorKind: input.authorKind ?? "person",
  authorId: input.userId,
});

export async function migrateDesignDraft(input: MigrateDesignDraftInput): Promise<DesignMigrationResult> {
  const opened = await openDraft({
    store: input.store,
    storage: input.storage,
    artifactId: input.artifactId,
    now: input.now,
  });
  if (!opened.ok)
    return opened.kind === "not_found"
      ? { ok: false, reason: "artifact_not_found" }
      : { ok: false, reason: "draft_unavailable", detail: opened.reason };
  const draft = opened.value;
  if (!rendersScene(draft.kind)) return { ok: false, reason: "not_a_design" };
  if (draft.scene === null) return { ok: false, reason: "draft_unavailable", detail: "draft_state_invalid" };

  const html = new Map<string, string>();
  for (const frame of draft.scene.frames) {
    const source = frameSourceOf(frame);
    if (source === null) continue;
    const read = await input.reader(source, frame.id);
    if (!read.ok) return { ok: false, reason: read.reason, frameId: frame.id };
    html.set(frame.id, read.html);
  }

  const migrated = migrateScene(draft.scene as Scene, {
    readArtboardHtml: (_source, frameId) => html.get(frameId) ?? null,
    htmlDigest: input.htmlDigest ?? sha256Hex,
  });
  if (!migrated.ok)
    return {
      ok: false,
      reason: migrated.reason,
      frameId: migrated.detail.frameId,
      path: migrated.path,
    };

  const canonical = canonicalScene(migrated.value);
  const sizeBytes = new TextEncoder().encode(canonical).length;
  if (sizeBytes > MAX_ARTIFACT_BYTES)
    return { ok: false, reason: "revision_too_large", sizeBytes, maxBytes: MAX_ARTIFACT_BYTES };

  return {
    ok: true,
    value: {
      artifactId: draft.artifactId,
      baseSeq: draft.seq,
      seq: draft.seq + 1,
      formatVersion: 2,
      scene: migrated.value,
      canonical,
      sizeBytes,
      artboards: migrated.value.frames.filter((frame) => "html" in frame).length,
    },
  };
}
