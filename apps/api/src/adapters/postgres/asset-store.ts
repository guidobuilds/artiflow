import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { frameNodesOf, type Scene, type SceneV2 } from "@artiflow/domain/scene";

import type { ArtifactStore } from "../../application/storage/artifact-store.ts";
import { ASSET_CONTENT_TYPES, MAX_ASSET_BYTES, artifactAssets, assets } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";

export const isRasterType = (value: string | undefined): value is string =>
  value !== undefined && (ASSET_CONTENT_TYPES as readonly string[]).includes(value);

const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

async function storedAsset(db: AppDb, sha256: string) {
  return (
    await db
      .select({ sha256: assets.sha256, sizeBytes: assets.sizeBytes, contentType: assets.contentType })
      .from(assets)
      .where(eq(assets.sha256, sha256))
  )[0];
}

async function referenceAsset(db: AppDb, artifactId: string, sha256: string): Promise<boolean> {
  const inserted = await db
    .insert(artifactAssets)
    .values({ artifactId, assetSha256: sha256 })
    .onConflictDoNothing({ target: [artifactAssets.artifactId, artifactAssets.assetSha256] })
    .returning({ assetSha256: artifactAssets.assetSha256 });
  return inserted.length > 0;
}

async function recordAsset(
  db: AppDb,
  row: { sha256: string; sizeBytes: number; contentType: string; storageKey: string },
): Promise<void> {
  await db
    .insert(assets)
    .values(row)
    .onConflictDoNothing({ target: assets.sha256 })
    .returning({ sha256: assets.sha256 });
}

export type StoredAssetRef = { sha256: string; sizeBytes: number; contentType: string };
export type AssetStoreRefusal = {
  ok: false;
  code: "unsupported_content_type" | "too_large" | "empty_asset" | "artifact_unavailable";
  reason: string;
  status: 400 | 413 | 415 | 500;
  maxBytes?: number;
};
export type AssetStoreOutcome = { ok: true; value: StoredAssetRef } | AssetStoreRefusal;
export type AssetStoreInput = {
  db: AppDb;
  artifactStore: ArtifactStore;
  artifactId: string;
  contentType: string;
  bytes: Uint8Array;
};

const looksLikeMarkup = (bytes: Uint8Array): boolean => {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (head === "") return false;
  if (head.startsWith("<?xml") || head.startsWith("<svg") || head.startsWith("<!doctype")) return true;
  if (head.startsWith("<")) return /^<\s*(?:html|head|body|script|meta|link|style|div|p|img|iframe)\b/.test(head);
  return false;
};

export async function storeArtifactAsset(input: AssetStoreInput): Promise<AssetStoreOutcome> {
  const contentType = input.contentType.trim().toLowerCase();
  if (!isRasterType(contentType))
    return { ok: false, code: "unsupported_content_type", reason: "content_type_not_raster", status: 415 };
  if (input.bytes.length === 0) return { ok: false, code: "empty_asset", reason: "empty_asset", status: 400 };
  if (input.bytes.length > MAX_ASSET_BYTES)
    return {
      ok: false,
      code: "too_large",
      reason: "payload_exceeds_asset_cap",
      status: 413,
      maxBytes: MAX_ASSET_BYTES,
    };
  if (looksLikeMarkup(input.bytes))
    return { ok: false, code: "unsupported_content_type", reason: "content_is_markup_not_raster", status: 415 };
  const sha256 = sha256Of(input.bytes);
  const existing = await storedAsset(input.db, sha256);
  if (existing) {
    await referenceAsset(input.db, input.artifactId, sha256);
    return { ok: true, value: existing };
  }
  const stored = await input.artifactStore.putAsset(input.bytes, sha256, contentType);
  if (!stored.ok) return { ok: false, code: "artifact_unavailable", reason: "asset_storage_failed", status: 500 };
  await recordAsset(input.db, {
    sha256,
    sizeBytes: input.bytes.length,
    contentType,
    storageKey: stored.value.storageKey,
  });
  await referenceAsset(input.db, input.artifactId, sha256);
  return { ok: true, value: { sha256, sizeBytes: input.bytes.length, contentType } };
}

export async function sceneAssetDigests(
  db: AppDb,
  artifactId: string,
  scene: Scene | SceneV2,
): Promise<ReadonlySet<string>> {
  const used = new Set<string>();
  for (const frame of scene.frames)
    for (const node of frameNodesOf(frame)) if (node.type === "image") used.add(node.assetId);
  if (used.size === 0) return used;
  const rows = await db
    .select({ sha256: artifactAssets.assetSha256 })
    .from(artifactAssets)
    .where(eq(artifactAssets.artifactId, artifactId));
  return new Set(rows.map((row) => row.sha256).filter((sha256) => used.has(sha256)));
}
