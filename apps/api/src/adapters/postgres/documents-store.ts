import { randomUUID } from "node:crypto";

import { and, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import type { IndexedBlockKind } from "@artiflow/domain/document-blocks";
import type { DocumentOperation } from "@artiflow/domain/document-operations";

import {
  MAIN_TAB_ID,
  type BlockMeta,
  type DocumentAuthorKind,
  type DocumentStore,
  type ListedSuggestion,
  type OperationRecord,
  type SuggestionOpRecord,
  type SuggestionRecord,
  type SuggestionStatus,
} from "../../domain/documents/service.ts";
import {
  artifacts,
  artifactRevisions,
  documentBlocks as documentBlockRows,
  documentDrafts,
  documentOperations,
  documentSuggestionOps as documentSuggestionRows,
  documentSuggestions,
  documentTabTrash,
  documentTabs,
} from "./db/artifact-schema.ts";
import type { AppDb, Database } from "./db/client.ts";

export function drizzleDocumentStore(database: Database): DocumentStore {
  const db: AppDb = database.db;
  const withSuggestionOps = async (rows: readonly SuggestionRecord[]): Promise<ListedSuggestion[]> => {
    if (rows.length === 0) return [];
    const ops = await db
      .select({
        suggestionId: documentSuggestionRows.suggestionId,
        opIndex: documentSuggestionRows.opIndex,
        blockId: documentSuggestionRows.blockId,
        ifHash: documentSuggestionRows.ifHash,
        op: documentSuggestionRows.op,
      })
      .from(documentSuggestionRows)
      .where(
        inArray(
          documentSuggestionRows.suggestionId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(documentSuggestionRows.suggestionId, documentSuggestionRows.opIndex);
    const grouped = new Map<string, SuggestionOpRecord[]>();
    for (const row of ops) {
      const list = grouped.get(row.suggestionId) ?? [];
      list.push({ ...row, op: row.op as DocumentOperation });
      grouped.set(row.suggestionId, list);
    }
    return rows.map((row) => ({ ...row, ops: grouped.get(row.id) ?? [] }));
  };
  const suggestionRowOf = (row: {
    id: string;
    artifactId: string;
    tabId?: string;
    baseSeq: number;
    baseRev: number;
    authorKind: string;
    authorId: string;
    status: string;
    asOf: string;
    createdAt: Date;
    decidedAt: Date | null;
    decidedBy: string | null;
  }): SuggestionRecord => ({
    ...row,
    authorKind: row.authorKind as DocumentAuthorKind,
    status: row.status as SuggestionStatus,
  });
  return {
    async readArtifact(artifactId) {
      const rows = await db
        .select({
          kind: artifacts.kind,
          publishedSeq: artifacts.publishedSeq,
          currentRevisionId: artifacts.currentRevisionId,
        })
        .from(artifacts)
        .where(eq(artifacts.id, artifactId))
        .limit(1);
      const artifact = rows[0];
      if (!artifact) return null;
      const counts = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.artifactId, artifactId));
      const snapshot = artifact.currentRevisionId
        ? ((
            await db
              .select({
                storageKey: artifactRevisions.storageKey,
                sha256: artifactRevisions.sha256,
                formatVersion: artifactRevisions.formatVersion,
                createdAt: artifactRevisions.createdAt,
              })
              .from(artifactRevisions)
              .where(eq(artifactRevisions.id, artifact.currentRevisionId))
              .limit(1)
          )[0] ?? null)
        : null;
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: counts[0]?.count ?? 0,
        latestSnapshot: snapshot,
      };
    },
    async readTabs(artifactId) {
      const rows = await db
        .select({
          artifactId: documentTabs.artifactId,
          tabId: documentTabs.tabId,
          name: documentTabs.name,
          position: documentTabs.position,
          publishedSeq: documentTabs.publishedSeq,
          currentRevisionId: documentTabs.currentRevisionId,
        })
        .from(documentTabs)
        .where(eq(documentTabs.artifactId, artifactId))
        .orderBy(documentTabs.position, documentTabs.tabId);
      return rows;
    },
    insertTab: async ({ tab }) => {
      const inserted = await db
        .insert(documentTabs)
        .values({
          artifactId: tab.artifactId,
          tabId: tab.tabId,
          name: tab.name,
          position: tab.position,
          publishedSeq: tab.publishedSeq,
          currentRevisionId: tab.currentRevisionId,
        })
        .onConflictDoNothing({ target: [documentTabs.artifactId, documentTabs.tabId] })
        .returning({ tabId: documentTabs.tabId });
      return { inserted: inserted.length > 0 };
    },
    renameTab: async ({ artifactId, tabId, name }) => {
      const renamed = await db
        .update(documentTabs)
        .set({ name })
        .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
        .returning({ tabId: documentTabs.tabId });
      return renamed.length > 0;
    },
    reorderTabs: ({ artifactId, tabs }) =>
      db.transaction(async (tx) => {
        const rows = await tx
          .select({ tabId: documentTabs.tabId })
          .from(documentTabs)
          .where(eq(documentTabs.artifactId, artifactId))
          .for("update");
        const live = new Set(rows.map((row) => row.tabId));
        if (live.size !== tabs.length || tabs.some((tab) => !live.has(tab.tabId))) return false;
        for (const tab of tabs)
          await tx
            .update(documentTabs)
            .set({ position: tab.position })
            .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tab.tabId)));
        return true;
      }),
    deleteTab: ({ artifactId, tabId }) =>
      db.transaction(async (tx) => {
        const tabRows = await tx
          .select({
            tabId: documentTabs.tabId,
            name: documentTabs.name,
            position: documentTabs.position,
          })
          .from(documentTabs)
          .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
          .for("update");
        if (tabRows.length === 0) return { deleted: false, storageKeys: [] };
        const draftRows = await tx
          .select({
            seq: documentDrafts.seq,
            formatVersion: documentDrafts.formatVersion,
            state: documentDrafts.state,
            anchors: documentDrafts.anchors,
            anchorMap: documentDrafts.anchorMap,
            protectedNodes: documentDrafts.protectedNodes,
          })
          .from(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
          .limit(1);
        const tabRow = tabRows[0]!;
        const draftRow = draftRows[0];
        await tx.insert(documentTabTrash).values({
          artifactId,
          tabId: tabRow.tabId,
          name: tabRow.name,
          position: tabRow.position,
          formatVersion: draftRow?.formatVersion ?? 2,
          seq: draftRow?.seq ?? 0,
          state: draftRow?.state ?? {
            formatVersion: 2,
            kind: "doc",
            doc: {
              type: "doc",
              attrs: { schemaVersion: 1 },
              content: [
                {
                  type: "paragraph",
                  attrs: { nodeId: `n_${randomUUID().replaceAll("-", "")}` },
                  content: [],
                },
              ],
            },
          },
          anchors: draftRow?.anchors ?? [],
          anchorMap: draftRow?.anchorMap ?? {},
          protectedNodes: draftRow?.protectedNodes ?? [],
        });
        const revisions = await tx
          .select({ storageKey: artifactRevisions.storageKey })
          .from(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, tabId)));
        await tx
          .delete(documentSuggestions)
          .where(and(eq(documentSuggestions.artifactId, artifactId), eq(documentSuggestions.tabId, tabId)));
        await tx
          .delete(documentBlockRows)
          .where(and(eq(documentBlockRows.artifactId, artifactId), eq(documentBlockRows.tabId, tabId)));
        await tx
          .delete(documentOperations)
          .where(and(eq(documentOperations.artifactId, artifactId), eq(documentOperations.tabId, tabId)));
        await tx
          .delete(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)));
        await tx
          .delete(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, tabId)));
        await tx
          .delete(documentTabs)
          .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)));
        return { deleted: true, storageKeys: revisions.map((row) => row.storageKey) };
      }),
    insertTabWithDraft: async ({ tab, draft }) => {
      try {
        return await db.transaction(async (tx) => {
          const insertedTab = await tx
            .insert(documentTabs)
            .values({
              artifactId: tab.artifactId,
              tabId: tab.tabId,
              name: tab.name,
              position: tab.position,
              publishedSeq: tab.publishedSeq,
              currentRevisionId: tab.currentRevisionId,
            })
            .onConflictDoNothing({ target: [documentTabs.artifactId, documentTabs.tabId] })
            .returning({ tabId: documentTabs.tabId });
          if (insertedTab.length === 0) return { inserted: false };
          const insertedDraft = await tx
            .insert(documentDrafts)
            .values({
              artifactId: tab.artifactId,
              tabId: draft.tabId,
              seq: draft.seq,
              formatVersion: draft.formatVersion,
              state: draft.state,
              anchors: draft.anchors ?? [],
              anchorMap: draft.anchorMap ?? {},
              protectedNodes: draft.protectedNodes ?? [],
              updatedByUserId: null,
              updatedAt: new Date(),
            })
            .onConflictDoNothing({ target: [documentDrafts.artifactId, documentDrafts.tabId] })
            .returning({ tabId: documentDrafts.tabId });
          if (insertedDraft.length === 0) throw new Error("draft_conflict");
          return { inserted: true };
        });
      } catch (error) {
        if (error instanceof Error && error.message === "draft_conflict") return { inserted: false };
        throw error;
      }
    },
    listTabTrash: async (artifactId) => {
      const rows = await db
        .select({
          id: documentTabTrash.id,
          artifactId: documentTabTrash.artifactId,
          tabId: documentTabTrash.tabId,
          name: documentTabTrash.name,
          position: documentTabTrash.position,
          formatVersion: documentTabTrash.formatVersion,
          seq: documentTabTrash.seq,
          deletedAt: documentTabTrash.deletedAt,
        })
        .from(documentTabTrash)
        .where(eq(documentTabTrash.artifactId, artifactId))
        .orderBy(desc(documentTabTrash.deletedAt), desc(documentTabTrash.id))
        .limit(20);
      return rows;
    },
    restoreTabFromTrash: async ({ artifactId, trashId, tab }) => {
      try {
        return await db.transaction(async (tx) => {
          const rows = await tx
            .select()
            .from(documentTabTrash)
            .where(and(eq(documentTabTrash.id, trashId), eq(documentTabTrash.artifactId, artifactId)))
            .limit(1);
          const trash = rows[0];
          if (trash === undefined) return { restored: false, reason: "trash_missing" as const };
          const existing = await tx
            .select({ tabId: documentTabs.tabId })
            .from(documentTabs)
            .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tab.tabId)))
            .for("update");
          if (existing.length > 0) return { restored: false, reason: "tab_exists" as const };
          await tx.insert(documentTabs).values({
            artifactId: tab.artifactId,
            tabId: tab.tabId,
            name: tab.name,
            position: tab.position,
            publishedSeq: 0,
            currentRevisionId: null,
          });
          const insertedDraft = await tx
            .insert(documentDrafts)
            .values({
              artifactId,
              tabId: tab.tabId,
              seq: 0,
              formatVersion: trash.formatVersion,
              state: trash.state,
              anchors: trash.anchors,
              anchorMap: trash.anchorMap,
              protectedNodes: trash.protectedNodes,
              updatedByUserId: null,
              updatedAt: new Date(),
            })
            .onConflictDoNothing({ target: [documentDrafts.artifactId, documentDrafts.tabId] })
            .returning({ tabId: documentDrafts.tabId });
          if (insertedDraft.length === 0) throw new Error("draft_conflict");
          await tx.delete(documentTabTrash).where(eq(documentTabTrash.id, trashId));
          return { restored: true as const };
        });
      } catch (error) {
        if (error instanceof Error && error.message === "draft_conflict")
          return { restored: false, reason: "tab_exists" as const };
        throw error;
      }
    },
    async readDraft(artifactId, tabId) {
      const rows = await db
        .select({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          protectedNodes: documentDrafts.protectedNodes,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        })
        .from(documentDrafts)
        .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId ?? MAIN_TAB_ID)))
        .limit(1);
      const row = rows[0];
      return row === undefined
        ? null
        : {
            ...row,
            protectedNodes: Array.isArray(row.protectedNodes)
              ? row.protectedNodes.filter((value): value is string => typeof value === "string")
              : [],
          };
    },
    async insertDraftIfAbsent(record) {
      const tabId = record.tabId ?? MAIN_TAB_ID;
      const inserted = await db
        .insert(documentDrafts)
        .values({
          artifactId: record.artifactId,
          tabId,
          seq: record.seq,
          formatVersion: record.formatVersion,
          state: record.state,
          updatedByUserId: record.updatedByUserId,
          updatedAt: record.updatedAt,
        })
        .onConflictDoNothing({ target: [documentDrafts.artifactId, documentDrafts.tabId] })
        .returning({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        });
      if (inserted[0]) return inserted[0];
      const existing = await db
        .select({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        })
        .from(documentDrafts)
        .where(and(eq(documentDrafts.artifactId, record.artifactId), eq(documentDrafts.tabId, tabId)))
        .limit(1);
      return existing[0] ?? record;
    },
    async readBlocks(artifactId, tabId) {
      const rows = await db
        .select({
          tabId: documentBlockRows.tabId,
          blockId: documentBlockRows.blockId,
          kind: documentBlockRows.kind,
          ordinal: documentBlockRows.ordinal,
          line: documentBlockRows.line,
          endLine: documentBlockRows.endLine,
          hash: documentBlockRows.hash,
          seq: documentBlockRows.seq,
          rev: documentBlockRows.rev,
          meta: documentBlockRows.meta,
          deletedAt: documentBlockRows.deletedAt,
        })
        .from(documentBlockRows)
        .where(and(eq(documentBlockRows.artifactId, artifactId), eq(documentBlockRows.tabId, tabId ?? MAIN_TAB_ID)))
        .orderBy(documentBlockRows.ordinal, documentBlockRows.blockId);
      return rows.map((row) => ({
        artifactId,
        ...row,
        kind: row.kind as IndexedBlockKind,
        meta: (row.meta ?? null) as BlockMeta | null,
      }));
    },
    insertBlocks: ({ artifactId, tabId = MAIN_TAB_ID, blocks, expectedSeq }) =>
      db.transaction(async (tx) => {
        const locked = await tx
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(eq(artifacts.id, artifactId))
          .for("update");
        if (locked.length === 0) return { inserted: false };
        const draftRows = await tx
          .select({ seq: documentDrafts.seq })
          .from(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
          .limit(1);
        if (draftRows[0]?.seq !== expectedSeq) return { inserted: false };
        const live = await tx
          .select({ blockId: documentBlockRows.blockId })
          .from(documentBlockRows)
          .where(
            and(
              eq(documentBlockRows.artifactId, artifactId),
              eq(documentBlockRows.tabId, tabId),
              isNull(documentBlockRows.deletedAt),
            ),
          )
          .limit(1);
        if (live.length > 0) return { inserted: false };
        await tx
          .insert(documentBlockRows)
          .values(
            blocks.map((block) => ({
              artifactId: block.artifactId,
              tabId: block.tabId ?? tabId,
              blockId: block.blockId,
              kind: block.kind,
              ordinal: block.ordinal,
              line: block.line,
              endLine: block.endLine,
              hash: block.hash,
              seq: block.seq,
              rev: block.rev,
              meta: block.meta ?? null,
              deletedAt: block.deletedAt,
            })),
          )
          .onConflictDoNothing();
        return { inserted: true };
      }),
    async readOperation(artifactId, idempotencyKey) {
      const rows = await db
        .select({
          artifactId: documentOperations.artifactId,
          tabId: documentOperations.tabId,
          seq: documentOperations.seq,
          baseSeq: documentOperations.baseSeq,
          authorKind: documentOperations.authorKind,
          authorId: documentOperations.authorId,
          ops: documentOperations.ops,
          result: documentOperations.result,
          idempotencyKey: documentOperations.idempotencyKey,
          payloadDigest: documentOperations.payloadDigest,
          createdAt: documentOperations.createdAt,
        })
        .from(documentOperations)
        .where(
          sql`${documentOperations.artifactId} = ${artifactId} and ${documentOperations.idempotencyKey} = ${idempotencyKey}`,
        )
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        ...row,
        authorKind: row.authorKind as DocumentAuthorKind,
        result: row.result as "applied" | "rejected",
        ops: row.ops as OperationRecord["ops"],
      };
    },
    async readSnapshotAtOrBefore(artifactId, seq, tabId) {
      const rows = await db
        .select({
          seqTo: artifactRevisions.seqTo,
          storageKey: artifactRevisions.storageKey,
          sha256: artifactRevisions.sha256,
          formatVersion: artifactRevisions.formatVersion,
          createdAt: artifactRevisions.createdAt,
        })
        .from(artifactRevisions)
        .where(
          and(
            eq(artifactRevisions.artifactId, artifactId),
            eq(artifactRevisions.tabId, tabId ?? MAIN_TAB_ID),
            lte(artifactRevisions.seqTo, seq),
          ),
        )
        .orderBy(desc(artifactRevisions.seqTo), desc(artifactRevisions.revision))
        .limit(1);
      return rows[0] ?? null;
    },
    async readAppliedOperations(artifactId, afterSeq, toSeq, tabId) {
      const rows = await db
        .select({
          artifactId: documentOperations.artifactId,
          tabId: documentOperations.tabId,
          seq: documentOperations.seq,
          baseSeq: documentOperations.baseSeq,
          authorKind: documentOperations.authorKind,
          authorId: documentOperations.authorId,
          ops: documentOperations.ops,
          result: documentOperations.result,
          idempotencyKey: documentOperations.idempotencyKey,
          payloadDigest: documentOperations.payloadDigest,
          createdAt: documentOperations.createdAt,
        })
        .from(documentOperations)
        .where(
          and(
            eq(documentOperations.artifactId, artifactId),
            eq(documentOperations.tabId, tabId ?? MAIN_TAB_ID),
            eq(documentOperations.result, "applied"),
            gt(documentOperations.seq, afterSeq),
            lte(documentOperations.seq, toSeq),
          ),
        )
        .orderBy(documentOperations.seq);
      return rows.map((row) => ({
        ...row,
        authorKind: row.authorKind as DocumentAuthorKind,
        result: row.result as "applied" | "rejected",
        ops: row.ops as OperationRecord["ops"],
      }));
    },
    async reanchorComments({ artifactId, text, blocks }) {
      void artifactId;
      void text;
      void blocks;
    },
    async readSuggestion(suggestionId) {
      const rows = await db
        .select({
          id: documentSuggestions.id,
          artifactId: documentSuggestions.artifactId,
          tabId: documentSuggestions.tabId,
          baseSeq: documentSuggestions.baseSeq,
          baseRev: documentSuggestions.baseRev,
          authorKind: documentSuggestions.authorKind,
          authorId: documentSuggestions.authorId,
          status: documentSuggestions.status,
          asOf: documentSuggestions.asOf,
          createdAt: documentSuggestions.createdAt,
          decidedAt: documentSuggestions.decidedAt,
          decidedBy: documentSuggestions.decidedBy,
        })
        .from(documentSuggestions)
        .where(eq(documentSuggestions.id, suggestionId))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      const listed = await withSuggestionOps([suggestionRowOf(row)]);
      return listed[0] ?? null;
    },
    async readSuggestions(artifactId, status, tabId) {
      const rows = await db
        .select({
          id: documentSuggestions.id,
          artifactId: documentSuggestions.artifactId,
          tabId: documentSuggestions.tabId,
          baseSeq: documentSuggestions.baseSeq,
          baseRev: documentSuggestions.baseRev,
          authorKind: documentSuggestions.authorKind,
          authorId: documentSuggestions.authorId,
          status: documentSuggestions.status,
          asOf: documentSuggestions.asOf,
          createdAt: documentSuggestions.createdAt,
          decidedAt: documentSuggestions.decidedAt,
          decidedBy: documentSuggestions.decidedBy,
        })
        .from(documentSuggestions)
        .where(
          and(
            eq(documentSuggestions.artifactId, artifactId),
            eq(documentSuggestions.tabId, tabId ?? MAIN_TAB_ID),
            status === undefined ? undefined : eq(documentSuggestions.status, status),
          ),
        )
        .orderBy(documentSuggestions.createdAt, documentSuggestions.id);
      return withSuggestionOps(rows.map(suggestionRowOf));
    },
    insertSuggestion: ({ suggestion, ops }) =>
      db.transaction(async (tx) => {
        const inserted = await tx
          .insert(documentSuggestions)
          .values({
            id: suggestion.id,
            artifactId: suggestion.artifactId,
            tabId: suggestion.tabId ?? MAIN_TAB_ID,
            baseSeq: suggestion.baseSeq,
            baseRev: suggestion.baseRev,
            authorKind: suggestion.authorKind,
            authorId: suggestion.authorId,
            status: suggestion.status,
            asOf: suggestion.asOf,
            createdAt: suggestion.createdAt,
            decidedAt: suggestion.decidedAt,
            decidedBy: suggestion.decidedBy,
          })
          .onConflictDoNothing()
          .returning({ id: documentSuggestions.id });
        if (inserted.length === 0) return { inserted: false };
        await tx.insert(documentSuggestionRows).values(
          ops.map((entry) => ({
            suggestionId: entry.suggestionId,
            opIndex: entry.opIndex,
            blockId: entry.blockId,
            ifHash: entry.ifHash,
            op: entry.op,
          })),
        );
        return { inserted: true };
      }),
    decideSuggestion: async ({ suggestionId, status, decidedBy, decidedAt }) => {
      const updated = await db
        .update(documentSuggestions)
        .set({ status, decidedBy, decidedAt })
        .where(and(eq(documentSuggestions.id, suggestionId), eq(documentSuggestions.status, "open")))
        .returning({ id: documentSuggestions.id });
      return updated.length > 0;
    },
    commitOperation: ({ operation, draft, blocks }) =>
      db.transaction(async (tx) => {
        const tabId = operation.tabId ?? MAIN_TAB_ID;
        const inserted = await tx
          .insert(documentOperations)
          .values({
            artifactId: operation.artifactId,
            tabId,
            seq: operation.seq,
            baseSeq: operation.baseSeq,
            authorKind: operation.authorKind,
            authorId: operation.authorId,
            ops: operation.ops,
            result: operation.result,
            idempotencyKey: operation.idempotencyKey,
            payloadDigest: operation.payloadDigest ?? null,
            createdAt: operation.createdAt,
          })
          .onConflictDoNothing()
          .returning({ id: documentOperations.id });
        if (inserted.length === 0) return { committed: false };
        if (draft) {
          await tx
            .update(documentDrafts)
            .set({
              seq: draft.seq,
              formatVersion: draft.formatVersion,
              state: draft.state,
              updatedByUserId: draft.updatedByUserId,
              updatedAt: draft.updatedAt,
            })
            .where(and(eq(documentDrafts.artifactId, draft.artifactId), eq(documentDrafts.tabId, tabId)));
        }
        if (blocks !== undefined && blocks.length > 0) {
          const touched = blocks.map((block) => block.blockId);
          await tx
            .delete(documentBlockRows)
            .where(
              and(
                eq(documentBlockRows.artifactId, operation.artifactId),
                eq(documentBlockRows.tabId, tabId),
                inArray(documentBlockRows.blockId, touched),
              ),
            );
          await tx.insert(documentBlockRows).values(
            blocks.map((block) => ({
              artifactId: block.artifactId,
              tabId: block.tabId ?? tabId,
              blockId: block.blockId,
              kind: block.kind,
              ordinal: block.ordinal,
              line: block.line,
              endLine: block.endLine,
              hash: block.hash,
              seq: block.seq,
              rev: block.rev,
              meta: block.meta ?? null,
              deletedAt: block.deletedAt,
            })),
          );
        }
        return { committed: true };
      }),
    commitSnapshot: ({ revision, expectedPublishedSeq, expectedDraftSeq, operation, draft }) =>
      db.transaction(async (tx) => {
        const tabId = revision.tabId ?? MAIN_TAB_ID;
        const locked = await tx
          .select({ publishedSeq: artifacts.publishedSeq })
          .from(artifacts)
          .where(eq(artifacts.id, revision.artifactId))
          .for("update");
        const artifact = locked[0];
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        const tabRows = await tx
          .select({ publishedSeq: documentTabs.publishedSeq })
          .from(documentTabs)
          .where(and(eq(documentTabs.artifactId, revision.artifactId), eq(documentTabs.tabId, tabId)))
          .for("update");
        const tab = tabRows[0];
        const publishedSeq = tabId === MAIN_TAB_ID ? artifact.publishedSeq : (tab?.publishedSeq ?? 0);
        const draftRows = await tx
          .select({ seq: documentDrafts.seq })
          .from(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, revision.artifactId), eq(documentDrafts.tabId, tabId)))
          .for("update");
        if (publishedSeq !== expectedPublishedSeq || (draftRows[0]?.seq ?? publishedSeq) !== expectedDraftSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if (operation) {
          const logged = await tx
            .insert(documentOperations)
            .values({
              artifactId: operation.artifactId,
              tabId,
              seq: operation.seq,
              baseSeq: operation.baseSeq,
              authorKind: operation.authorKind,
              authorId: operation.authorId,
              ops: operation.ops,
              result: operation.result,
              idempotencyKey: operation.idempotencyKey,
              createdAt: operation.createdAt,
            })
            .onConflictDoNothing()
            .returning({ id: documentOperations.id });
          if (logged.length === 0) return { committed: false, revisionId: null, revisionNumber: null };
        }
        const counts = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, revision.artifactId), eq(artifactRevisions.tabId, tabId)));
        const revisionNumber = (counts[0]?.count ?? 0) + 1;
        const revisionId = randomUUID();
        await tx.insert(artifactRevisions).values({
          id: revisionId,
          artifactId: revision.artifactId,
          tabId,
          revision: revisionNumber,
          formatVersion: revision.formatVersion,
          seqFrom: revision.seqFrom,
          seqTo: revision.seqTo,
          sizeBytes: revision.sizeBytes,
          sha256: revision.sha256,
          storageKey: revision.storageKey,
          blockIndex: revision.blockIndex,
          createdAt: revision.createdAt,
        });
        if (tab !== undefined)
          await tx
            .update(documentTabs)
            .set({ publishedSeq: revision.seqTo, currentRevisionId: revisionId })
            .where(and(eq(documentTabs.artifactId, revision.artifactId), eq(documentTabs.tabId, tabId)));
        if (tabId === MAIN_TAB_ID)
          await tx
            .update(artifacts)
            .set({ currentRevisionId: revisionId, publishedSeq: revision.seqTo, updatedAt: sql`now()` })
            .where(eq(artifacts.id, revision.artifactId));
        if (draft) {
          const moved = {
            seq: draft.seq,
            formatVersion: draft.formatVersion,
            state: draft.state,
            updatedByUserId: draft.updatedByUserId,
            updatedAt: draft.updatedAt,
          };
          await tx
            .insert(documentDrafts)
            .values({ artifactId: draft.artifactId, tabId, ...moved })
            .onConflictDoUpdate({ target: [documentDrafts.artifactId, documentDrafts.tabId], set: moved });
        }
        return { committed: true, revisionId, revisionNumber };
      }),
  };
}
