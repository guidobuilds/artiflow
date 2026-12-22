import { and, eq, isNull, or, sql } from "drizzle-orm";

import { artifactRevisions, artifactShares, artifacts } from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";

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
