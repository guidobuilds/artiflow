import { and, desc, eq } from "drizzle-orm";

import { artifactRevisions } from "../adapters/postgres/db/artifact-schema.ts";
import type { AppDb } from "../adapters/postgres/db/client.ts";
import type { DocumentStore, TabRecord } from "./documents/service.ts";

export const REVISION_HISTORY_LIMIT = 200;

export type RevisionRow = {
  id: string;
  revisionNumber: number;
  sizeBytes: number;
  storageKey: string;
  sha256: string;
  formatVersion: number;
  createdAt: Date;
};

export type RevisionSummary = {
  id: string;
  revisionNumber: number;
  sizeBytes: number;
  createdAt: Date;
};

export async function revisionRow(db: AppDb, artifactId: string, revisionId: string): Promise<RevisionRow | undefined> {
  return (
    await db
      .select({
        id: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        sizeBytes: artifactRevisions.sizeBytes,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        formatVersion: artifactRevisions.formatVersion,
        createdAt: artifactRevisions.createdAt,
      })
      .from(artifactRevisions)
      .where(and(eq(artifactRevisions.id, revisionId), eq(artifactRevisions.artifactId, artifactId)))
  )[0];
}

export type TabHead = { revisionId: string; revisionNumber: number };

export async function tabHeadRevisionOf(input: {
  db: AppDb;
  documents: DocumentStore;
  artifactId: string;
  tabId: string;
  tab?: TabRecord | null;
}): Promise<TabHead | null> {
  const tab =
    input.tab === undefined
      ? (((await input.documents.readTabs?.(input.artifactId)) ?? []).find((row) => row.tabId === input.tabId) ?? null)
      : input.tab;
  if (tab === null || tab.currentRevisionId === null) return null;
  const head = await revisionRow(input.db, input.artifactId, tab.currentRevisionId);
  return head === undefined ? null : { revisionId: head.id, revisionNumber: head.revisionNumber };
}

export async function revisionHistory(
  db: AppDb,
  artifactId: string,
  limit = REVISION_HISTORY_LIMIT,
  tabId = "main",
): Promise<RevisionSummary[]> {
  return db
    .select({
      id: artifactRevisions.id,
      revisionNumber: artifactRevisions.revision,
      sizeBytes: artifactRevisions.sizeBytes,
      createdAt: artifactRevisions.createdAt,
    })
    .from(artifactRevisions)
    .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, tabId)))
    .orderBy(desc(artifactRevisions.revision))
    .limit(limit);
}
