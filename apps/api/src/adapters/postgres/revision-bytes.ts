import { eq } from "drizzle-orm";

import type { StorageResult } from "../storage/driver.ts";
import type { ArtifactStore, RevisionBytes } from "../../application/storage/artifact-store.ts";
import { artifactRevisions } from "./db/artifact-schema.ts";
import type { Database } from "./db/client.ts";

export type RevisionBytesQuery = { storageKey: string; maxBytes?: number };
export type RevisionBytesReader = (query: RevisionBytesQuery) => Promise<StorageResult<RevisionBytes>>;

export function revisionBytesOf(database: Database, artifactStore: ArtifactStore): RevisionBytesReader {
  const db = database.db;
  return async (query) => {
    const sha256 = (
      await db
        .select({ sha256: artifactRevisions.sha256 })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.storageKey, query.storageKey))
        .limit(1)
    )[0]?.sha256;
    if (!sha256) return { ok: false, kind: "not_found", reason: "revision_not_stored" };
    return artifactStore.getRevision(query.storageKey, sha256, query.maxBytes);
  };
}
