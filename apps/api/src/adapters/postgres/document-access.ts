import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import { artifacts, artifactRevisions, artifactShares, generationSessions } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";

export type DocRow = {
  id: string;
  ownerId: string;
  kind: string;
  title: string | null;
  revisionId: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  formatVersion?: number | null;
  publishedSeq: number;
  access: string;
};

export async function documentFor(db: AppDb, userId: string, artifactId: string): Promise<DocRow | undefined> {
  return (
    await db
      .select({
        id: artifacts.id,
        ownerId: artifacts.ownerId,
        kind: artifacts.kind,
        title: artifacts.title,
        revisionId: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        formatVersion: artifactRevisions.formatVersion,
        publishedSeq: artifacts.publishedSeq,
        access: sql<string>`case when ${artifacts.ownerId} = ${userId} then 'owner' else coalesce(${artifactShares.role}, 'none') end`,
      })
      .from(artifacts)
      .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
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

export async function hasGenerationSession(db: AppDb, artifactId: string, tabId: string): Promise<boolean> {
  const rows = await db
    .select({ id: generationSessions.id })
    .from(generationSessions)
    .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, tabId)))
    .limit(1);
  return rows[0] !== undefined;
}
