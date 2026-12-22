import { and, eq, isNull, or, sql } from "drizzle-orm";

import { isActiveAccount } from "../../identity/account-status.ts";
import { artifactRevisions, artifactShares, artifacts } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";
import { user } from "./db/schema.ts";

export function readableArtifactPredicate(userId: string) {
  return and(
    isNull(artifacts.deletedAt),
    or(
      eq(artifacts.ownerId, userId),
      sql`exists (select 1 from ${artifactShares} where ${artifactShares.artifactId} = ${artifacts.id} and ${artifactShares.sharedWithUserId} = ${userId})`,
    ),
  );
}

export async function readableRevision(
  db: AppDb,
  input: { artifactId: string; userId: string; revisionId?: string | undefined },
) {
  const { artifactId, userId, revisionId } = input;
  return (
    await db
      .select({
        id: artifacts.id,
        kind: artifacts.kind,
        revisionId: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        sha256: artifactRevisions.sha256,
        sizeBytes: artifactRevisions.sizeBytes,
        storageKey: artifactRevisions.storageKey,
      })
      .from(artifacts)
      .leftJoin(
        artifactRevisions,
        and(
          eq(artifactRevisions.artifactId, artifacts.id),
          eq(artifactRevisions.id, sql`coalesce(${revisionId ?? null}::text, ${artifacts.currentRevisionId})`),
        ),
      )
      .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
  )[0];
}

export async function ownedArtifactOf(
  db: AppDb,
  artifactId: string,
  ownerId: string,
): Promise<{ id: string; title: string | null; kind: string } | undefined> {
  return (
    await db
      .select({ id: artifacts.id, ownerId: artifacts.ownerId, title: artifacts.title, kind: artifacts.kind })
      .from(artifacts)
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.ownerId, ownerId), isNull(artifacts.deletedAt)))
  )[0];
}

export async function ownedArtifactId(db: AppDb, artifactId: string, ownerId: string): Promise<string | undefined> {
  return (await ownedArtifactOf(db, artifactId, ownerId))?.id;
}

export async function canReadArtifact(db: AppDb, userId: string, artifactId: string): Promise<boolean> {
  return (
    (
      await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
    ).length > 0
  );
}

export async function activeArtifactAccess(
  db: AppDb,
  artifactId: string,
  userId: string,
): Promise<{ ownerId: string; canEdit: boolean } | null> {
  const viewer = (await db.select({ status: user.status }).from(user).where(eq(user.id, userId)).limit(1))[0];
  if (!viewer || !isActiveAccount(viewer.status)) return null;
  const row = (
    await db
      .select({ ownerId: artifacts.ownerId, ownerStatus: user.status, role: artifactShares.role })
      .from(artifacts)
      .innerJoin(user, eq(user.id, artifacts.ownerId))
      .leftJoin(
        artifactShares,
        and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
      )
      .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
      .limit(1)
  )[0];
  if (!row || !isActiveAccount(row.ownerStatus)) return null;
  const canEdit = row.ownerId === userId || row.role === "editor" || row.role === "owner";
  return { ownerId: row.ownerId, canEdit };
}

export async function publishedAfter(db: AppDb, artifactId: string, since: string): Promise<boolean> {
  const row = (
    await db
      .select({ createdAt: artifactRevisions.createdAt })
      .from(artifacts)
      .innerJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
      .where(eq(artifacts.id, artifactId))
      .limit(1)
  )[0];
  return row !== undefined && new Date(row.createdAt).getTime() > Date.parse(since);
}
