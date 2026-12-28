import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import { readableArtifactPredicate } from "./artifact-access.ts";
import { artifactAssets, artifactShares, artifacts, assets } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";

export async function editableArtifact(db: AppDb, userId: string, artifactId: string) {
  return (
    await db
      .select({
        id: artifacts.id,
        access: sql<string>`case when ${artifacts.ownerId} = ${userId} then 'owner' else coalesce(${artifactShares.role}, 'none') end`,
      })
      .from(artifacts)
      .leftJoin(
        artifactShares,
        and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
      )
      .where(
        and(
          eq(artifacts.id, artifactId),
          isNull(artifacts.deletedAt),
          or(eq(artifacts.ownerId, userId), isNotNull(artifactShares.sharedWithUserId)),
        ),
      )
  )[0];
}

export type ReadableAsset = { storageKey: string; contentType: string; sizeBytes: number };

export async function deliverableAsset(
  db: AppDb,
  input: { artifactId: string; sha256: string; userId: string },
): Promise<ReadableAsset | undefined> {
  return (
    await db
      .select({
        storageKey: assets.storageKey,
        contentType: assets.contentType,
        sizeBytes: assets.sizeBytes,
      })
      .from(assets)
      .innerJoin(artifactAssets, eq(artifactAssets.assetSha256, assets.sha256))
      .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
      .where(
        and(
          eq(artifactAssets.artifactId, input.artifactId),
          eq(assets.sha256, input.sha256),
          readableArtifactPredicate(input.userId),
        ),
      )
  )[0];
}

export async function artifactAsset(db: AppDb, artifactId: string, sha256: string): Promise<ReadableAsset | undefined> {
  return (
    await db
      .select({
        storageKey: assets.storageKey,
        contentType: assets.contentType,
        sizeBytes: assets.sizeBytes,
      })
      .from(assets)
      .innerJoin(artifactAssets, eq(artifactAssets.assetSha256, assets.sha256))
      .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
      .where(and(eq(artifactAssets.artifactId, artifactId), eq(assets.sha256, sha256), isNull(artifacts.deletedAt)))
  )[0];
}

export async function readableArtifactAssets(db: AppDb, userId: string, artifactId: string) {
  return db
    .select({
      sha256: assets.sha256,
      contentType: assets.contentType,
      sizeBytes: assets.sizeBytes,
    })
    .from(artifactAssets)
    .innerJoin(assets, eq(artifactAssets.assetSha256, assets.sha256))
    .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
    .where(and(eq(artifactAssets.artifactId, artifactId), readableArtifactPredicate(userId)))
    .limit(200);
}
