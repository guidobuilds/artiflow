import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { readableArtifactPredicate } from "./artifact-access.ts";
import { artifactRevisions, artifactShares, artifacts } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";
import { user } from "./db/schema.ts";

const LIST_LIMIT = 100;
const SHARED_LIMIT = 200;

const columns = {
  id: artifacts.id,
  ownerId: artifacts.ownerId,
  title: artifacts.title,
  createdAt: artifacts.createdAt,
  updatedAt: artifacts.updatedAt,
  observedSizeBytes: artifacts.observedSizeBytes,
  currentRevisionId: artifacts.currentRevisionId,
  kind: artifacts.kind,
  revisionId: artifactRevisions.id,
  revisionNumber: artifactRevisions.revision,
  sha256: artifactRevisions.sha256,
  sizeBytes: artifactRevisions.sizeBytes,
  storageKey: artifactRevisions.storageKey,
  formatVersion: artifactRevisions.formatVersion,
};
const revisionCount = sql<number>`(select count(*)::int from ${artifactRevisions} where ${artifactRevisions.artifactId} = ${artifacts.id})`;
const ownedPredicate = (ownerId: string) => and(eq(artifacts.ownerId, ownerId), isNull(artifacts.deletedAt));

export async function listOwnedArtifacts(db: AppDb, ownerId: string) {
  return db
    .select({ ...columns, revisionCount })
    .from(artifacts)
    .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
    .where(ownedPredicate(ownerId))
    .orderBy(desc(artifacts.createdAt), desc(artifacts.id))
    .limit(LIST_LIMIT);
}

export async function listSharedArtifacts(db: AppDb, userId: string) {
  return db
    .select({ ...columns, sharedBy: user.email, revisionCount })
    .from(artifacts)
    .innerJoin(artifactShares, eq(artifactShares.artifactId, artifacts.id))
    .innerJoin(user, eq(user.id, artifactShares.grantedByUserId))
    .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
    .where(and(eq(artifactShares.sharedWithUserId, userId), isNull(artifacts.deletedAt)))
    .orderBy(desc(artifacts.createdAt), desc(artifacts.id))
    .limit(SHARED_LIMIT);
}

export async function liveArtifactExists(db: AppDb, artifactId: string): Promise<boolean> {
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)))
    .limit(1);
  return rows.length > 0;
}

export async function readableArtifact(db: AppDb, artifactId: string, userId: string) {
  return (
    await db
      .select({ ...columns, revisionCount })
      .from(artifacts)
      .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
      .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
  )[0];
}
