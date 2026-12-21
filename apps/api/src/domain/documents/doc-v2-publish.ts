import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";

import { canonicalDocV2Bytes, validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";

import {
  artifactRevisions,
  artifacts,
  documentDrafts,
  documentTabs,
  documentV2Versions,
} from "../../adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../../adapters/postgres/db/client.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../storage/artifact-store.ts";
import { MAIN_TAB_ID } from "./service.ts";

export type DocV2PublishedTab = {
  tabId: string;
  revisionId: string;
  revisionNumber: number;
  seqFrom: number;
  seqTo: number;
};

export type DocV2PublishFailure = {
  ok: false;
  kind: "validation" | "not_found" | "nothing_to_publish" | "concurrent_edit" | "storage" | "error";
  reason: string;
  tabId?: string;
  currentSeq?: number;
};

export type DocV2PublishResult =
  { ok: true; value: { artifactId: string; tabs: DocV2PublishedTab[] } } | DocV2PublishFailure;

const fail = (
  kind: DocV2PublishFailure["kind"],
  reason: string,
  extra: Omit<Partial<DocV2PublishFailure>, "ok" | "kind" | "reason"> = {},
): DocV2PublishFailure => ({ ok: false, kind, reason, ...extra });

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PreparedSnapshot = {
  tabId: string;
  state: DocV2State;
  expectedDraftSeq: number | null;
  expectedPublishedSeq: number;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  seqFrom: number;
  seqTo: number;
};

const validateState = (state: unknown, tabId: string): DocV2State | null => {
  const validated = validateDocV2State(state, { tabId });
  return validated.ok ? validated.value : null;
};

const storeSnapshot = async (
  artifactStore: ArtifactStore,
  state: DocV2State,
  tabId: string,
): Promise<{ ok: true; storageKey: string; sha256: string; sizeBytes: number } | DocV2PublishFailure> => {
  const bytes = canonicalDocV2Bytes(state);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
  if (!stored.ok) {
    const kind = stored.kind === "too_large" || stored.kind === "validation" ? "validation" : "storage";
    return fail(kind, stored.reason, { tabId });
  }
  return { ok: true, storageKey, sha256, sizeBytes: stored.value.sizeBytes };
};

const dropStored = async (artifactStore: ArtifactStore, keys: readonly string[]): Promise<void> => {
  for (const key of keys) await artifactStore.deleteRevision(key).catch(() => undefined);
};

const artifactExists = async (database: Database, artifactId: string): Promise<boolean> => {
  const rows = await database.db
    .select({ id: artifacts.id, deletedAt: artifacts.deletedAt })
    .from(artifacts)
    .where(eq(artifacts.id, artifactId))
    .limit(1);
  const row = rows[0];
  return row !== undefined && row.deletedAt === null;
};

const tabRowsOf = async (database: Database, artifactId: string) =>
  database.db
    .select({
      tabId: documentTabs.tabId,
      publishedSeq: documentTabs.publishedSeq,
      currentRevisionId: documentTabs.currentRevisionId,
    })
    .from(documentTabs)
    .where(eq(documentTabs.artifactId, artifactId));

const draftRowsOf = async (database: Database, artifactId: string) =>
  database.db
    .select({
      tabId: documentDrafts.tabId,
      seq: documentDrafts.seq,
      formatVersion: documentDrafts.formatVersion,
      state: documentDrafts.state,
    })
    .from(documentDrafts)
    .where(eq(documentDrafts.artifactId, artifactId));

const ensureRequestedTabs = (tabIds: readonly string[]): string[] | null => {
  const unique = [...new Set(tabIds)];
  if (unique.length === 0) return null;
  if (unique.some((tabId) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId))) return null;
  return unique;
};

const insertRevisions = async (input: {
  database: Database;
  artifactId: string;
  prepared: readonly PreparedSnapshot[];
  movePublishedHead: boolean;
  now: Date;
}): Promise<
  | { ok: true; tabs: DocV2PublishedTab[] }
  | { ok: false; kind: "concurrent_edit" | "error"; reason: string; tabId?: string; currentSeq?: number }
> => {
  try {
    const tabs = await input.database.db.transaction(async (tx) => {
      const locked = await tx
        .select({ id: artifacts.id, deletedAt: artifacts.deletedAt })
        .from(artifacts)
        .where(eq(artifacts.id, input.artifactId))
        .for("update");
      if (locked.length === 0 || locked[0]?.deletedAt !== null) {
        const error = new Error("artifact_not_found");
        error.name = "DocV2PublishNotFound";
        throw error;
      }
      const results: DocV2PublishedTab[] = [];
      for (const item of input.prepared) {
        const tabRows = await tx
          .select({ publishedSeq: documentTabs.publishedSeq, currentRevisionId: documentTabs.currentRevisionId })
          .from(documentTabs)
          .where(and(eq(documentTabs.artifactId, input.artifactId), eq(documentTabs.tabId, item.tabId)))
          .for("update");
        const tab = tabRows[0];
        const publishedSeq = tab?.publishedSeq ?? 0;
        if (publishedSeq !== item.expectedPublishedSeq) {
          const error = new Error("concurrent_edit");
          error.name = "DocV2PublishConcurrent";
          throw error;
        }
        if (item.expectedDraftSeq !== null) {
          const draftRows = await tx
            .select({ seq: documentDrafts.seq })
            .from(documentDrafts)
            .where(and(eq(documentDrafts.artifactId, input.artifactId), eq(documentDrafts.tabId, item.tabId)))
            .for("update");
          const draftSeq = draftRows[0]?.seq ?? 0;
          if (draftSeq !== item.expectedDraftSeq) {
            const error = new Error("concurrent_edit");
            error.name = "DocV2PublishConcurrent";
            throw error;
          }
        }
        const countRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, input.artifactId), eq(artifactRevisions.tabId, item.tabId)));
        const revisionNumber = (countRows[0]?.count ?? 0) + 1;
        const revisionId = randomUUID();
        await tx.insert(artifactRevisions).values({
          id: revisionId,
          artifactId: input.artifactId,
          tabId: item.tabId,
          revision: revisionNumber,
          formatVersion: 2,
          seqFrom: item.seqFrom,
          seqTo: item.seqTo,
          sizeBytes: item.sizeBytes,
          sha256: item.sha256,
          storageKey: item.storageKey,
          blockIndex: null,
          createdAt: input.now,
        });
        if (input.movePublishedHead) {
          if (tab !== undefined)
            await tx
              .update(documentTabs)
              .set({ publishedSeq: item.seqTo, currentRevisionId: revisionId })
              .where(and(eq(documentTabs.artifactId, input.artifactId), eq(documentTabs.tabId, item.tabId)));
          if (item.tabId === MAIN_TAB_ID)
            await tx
              .update(artifacts)
              .set({ currentRevisionId: revisionId, publishedSeq: item.seqTo, updatedAt: input.now })
              .where(eq(artifacts.id, input.artifactId));
        }
        results.push({
          tabId: item.tabId,
          revisionId,
          revisionNumber,
          seqFrom: item.seqFrom,
          seqTo: item.seqTo,
        });
      }
      return results;
    });
    return { ok: true, tabs };
  } catch (error) {
    if (error instanceof Error && error.name === "DocV2PublishNotFound")
      return { ok: false, kind: "error", reason: "artifact_not_found" };
    if (error instanceof Error && error.name === "DocV2PublishConcurrent")
      return { ok: false, kind: "concurrent_edit", reason: "concurrent_edit" };
    return { ok: false, kind: "error", reason: "commit_failed" };
  }
};

export async function publishDocV2Drafts(input: {
  database: Database;
  artifactStore: ArtifactStore;
  artifactId: string;
  tabIds?: readonly string[];
  reuseUnchanged?: boolean;
  now?: Date;
}): Promise<DocV2PublishResult> {
  if (!(await artifactExists(input.database, input.artifactId))) return fail("not_found", "artifact_not_found");
  const requested = ensureRequestedTabs(input.tabIds ?? [MAIN_TAB_ID]);
  if (requested === null) return fail("validation", "invalid_tabs");
  const tabs = await tabRowsOf(input.database, input.artifactId);
  const tabByTabId = new Map(tabs.map((tab) => [tab.tabId, tab] as const));
  const drafts = await draftRowsOf(input.database, input.artifactId);
  const draftByTabId = new Map(drafts.map((draft) => [draft.tabId, draft] as const));
  const now = input.now ?? new Date();
  const prepared: PreparedSnapshot[] = [];
  const createdKeys: string[] = [];
  const results: DocV2PublishedTab[] = [];

  for (const tabId of requested) {
    const tab = tabByTabId.get(tabId);
    if (tab === undefined) {
      await dropStored(input.artifactStore, createdKeys);
      return fail("validation", "unknown_tab", { tabId });
    }
    const draft = draftByTabId.get(tabId);
    if (draft === undefined) {
      await dropStored(input.artifactStore, createdKeys);
      return fail("validation", "draft_not_found", { tabId });
    }
    if (draft.formatVersion !== 2) {
      await dropStored(input.artifactStore, createdKeys);
      return fail("validation", "version_mismatch", { tabId });
    }
    const state = validateState(draft.state, tabId);
    if (state === null) {
      await dropStored(input.artifactStore, createdKeys);
      return fail("validation", "draft_state_invalid", { tabId });
    }
    const publishedSeq = tab.publishedSeq;
    const unchanged = tab.currentRevisionId !== null && draft.seq <= publishedSeq;
    if (unchanged) {
      if (input.reuseUnchanged === true) {
        const rows = await input.database.db
          .select({ revisionNumber: artifactRevisions.revision, seqTo: artifactRevisions.seqTo })
          .from(artifactRevisions)
          .where(
            and(
              eq(artifactRevisions.id, tab.currentRevisionId as string),
              eq(artifactRevisions.artifactId, input.artifactId),
              eq(artifactRevisions.tabId, tabId),
            ),
          )
          .limit(1);
        const row = rows[0];
        if (row === undefined) {
          await dropStored(input.artifactStore, createdKeys);
          return fail("not_found", "revision_not_found", { tabId });
        }
        results.push({
          tabId,
          revisionId: tab.currentRevisionId as string,
          revisionNumber: row.revisionNumber,
          seqFrom: Math.min(publishedSeq + 1, draft.seq),
          seqTo: row.seqTo,
        });
        continue;
      }
      await dropStored(input.artifactStore, createdKeys);
      return fail("nothing_to_publish", "no_pending_operations", { tabId });
    }
    const stored = await storeSnapshot(input.artifactStore, state, tabId);
    if (!stored.ok) {
      await dropStored(input.artifactStore, createdKeys);
      return stored;
    }
    createdKeys.push(stored.storageKey);
    const seqFrom = Math.min(publishedSeq + 1, draft.seq);
    prepared.push({
      tabId,
      state,
      expectedDraftSeq: draft.seq,
      expectedPublishedSeq: publishedSeq,
      storageKey: stored.storageKey,
      sha256: stored.sha256,
      sizeBytes: stored.sizeBytes,
      seqFrom,
      seqTo: draft.seq,
    });
  }

  if (prepared.length > 0) {
    const inserted = await insertRevisions({
      database: input.database,
      artifactId: input.artifactId,
      prepared,
      movePublishedHead: true,
      now,
    });
    if (!inserted.ok) {
      await dropStored(
        input.artifactStore,
        prepared.map((item) => item.storageKey),
      );
      return fail(inserted.kind, inserted.reason);
    }
    results.push(...inserted.tabs);
  }
  const order = new Map(requested.map((tabId, index) => [tabId, index] as const));
  results.sort((left, right) => (order.get(left.tabId) ?? 0) - (order.get(right.tabId) ?? 0));
  return { ok: true, value: { artifactId: input.artifactId, tabs: results } };
}

export async function snapshotDocV2ForLink(input: {
  database: Database;
  artifactStore: ArtifactStore;
  artifactId: string;
  tabIds: readonly string[];
  versionId: string | null;
  now?: Date;
}): Promise<DocV2PublishResult> {
  const requested = ensureRequestedTabs(input.tabIds);
  if (requested === null) return fail("validation", "invalid_tabs");
  if (input.versionId === null)
    return publishDocV2Drafts({
      database: input.database,
      artifactStore: input.artifactStore,
      artifactId: input.artifactId,
      tabIds: requested,
      reuseUnchanged: true,
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  if (!UUID_PATTERN.test(input.versionId)) return fail("validation", "invalid_version_id");
  if (!(await artifactExists(input.database, input.artifactId))) return fail("not_found", "artifact_not_found");
  const versionRows = await input.database.db
    .select({ tabId: documentV2Versions.tabId, seq: documentV2Versions.seq, state: documentV2Versions.state })
    .from(documentV2Versions)
    .where(and(eq(documentV2Versions.artifactId, input.artifactId), eq(documentV2Versions.versionId, input.versionId)))
    .orderBy(asc(documentV2Versions.tabId));
  if (versionRows.length === 0) return fail("not_found", "version_not_found");
  const byTab = new Map(versionRows.map((row) => [row.tabId, row] as const));
  const prepared: PreparedSnapshot[] = [];
  for (const tabId of requested) {
    const row = byTab.get(tabId);
    if (row === undefined) return fail("validation", "version_tab_missing", { tabId });
    const state = validateState(row.state, tabId);
    if (state === null) return fail("validation", "version_state_invalid", { tabId });
    const stored = await storeSnapshot(input.artifactStore, state, tabId);
    if (!stored.ok) {
      await dropStored(
        input.artifactStore,
        prepared.map((item) => item.storageKey),
      );
      return stored;
    }
    prepared.push({
      tabId,
      state,
      expectedDraftSeq: null,
      expectedPublishedSeq: 0,
      storageKey: stored.storageKey,
      sha256: stored.sha256,
      sizeBytes: stored.sizeBytes,
      seqFrom: row.seq,
      seqTo: row.seq,
    });
  }
  const tabs = await tabRowsOf(input.database, input.artifactId);
  const publishedSeqByTab = new Map(tabs.map((tab) => [tab.tabId, tab.publishedSeq] as const));
  const preparedWithReferences = prepared.map((item) => ({
    ...item,
    expectedPublishedSeq: publishedSeqByTab.get(item.tabId) ?? 0,
  }));
  const inserted = await insertRevisions({
    database: input.database,
    artifactId: input.artifactId,
    prepared: preparedWithReferences,
    movePublishedHead: false,
    now: input.now ?? new Date(),
  });
  if (!inserted.ok) {
    await dropStored(
      input.artifactStore,
      prepared.map((item) => item.storageKey),
    );
    return fail(inserted.kind, inserted.reason);
  }
  return { ok: true, value: { artifactId: input.artifactId, tabs: inserted.tabs } };
}
