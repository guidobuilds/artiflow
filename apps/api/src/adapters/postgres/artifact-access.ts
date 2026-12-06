import { and, eq, isNull, or, sql } from "drizzle-orm";

import { artifactShares, artifacts } from "./db/artifact-schema.ts";

export function readableArtifactPredicate(userId: string) {
  return and(
    isNull(artifacts.deletedAt),
    or(
      eq(artifacts.ownerId, userId),
      sql`exists (select 1 from ${artifactShares} where ${artifactShares.artifactId} = ${artifacts.id} and ${artifactShares.sharedWithUserId} = ${userId})`,
    ),
  );
}
