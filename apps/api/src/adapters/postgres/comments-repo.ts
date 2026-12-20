import { and, asc, eq, getTableColumns, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { AnyCommentAnchor } from "@artiflow/domain/comment-anchors";
import type { DocV2Anchor, DocV2AnchorMap } from "@artiflow/domain/doc-v2-operations";
import type { AppDb, AppTx } from "./db/client.ts";
import {
  artifactComments,
  artifactRevisions,
  artifacts,
  artifactShares,
  documentDrafts,
  documentTabs,
} from "./db/artifact-schema.ts";
import { user } from "./db/schema.ts";

type Query = AppDb | AppTx;
export type CommentRow = typeof artifactComments.$inferSelect;
export type CommentDocument = { id: string; ownerId: string; kind: string; access: string; deletedAt: Date | null };

export async function commentDocument(
  db: Query,
  userId: string,
  artifactId: string,
  access: "owner" | "shared",
  lock = false,
): Promise<CommentDocument | undefined> {
  const query = db
    .select({
      id: artifacts.id,
      ownerId: artifacts.ownerId,
      kind: artifacts.kind,
      deletedAt: artifacts.deletedAt,
      access:
        access === "owner"
          ? sql<string>`'owner'`
          : sql<string>`case when ${artifacts.ownerId} = ${userId} then 'owner' else ${artifactShares.role} end`,
    })
    .from(artifacts)
    .$dynamic();
  if (access === "shared") {
    query.leftJoin(
      artifactShares,
      and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
    );
  }
  query.where(
    and(
      eq(artifacts.id, artifactId),
      access === "owner"
        ? eq(artifacts.ownerId, userId)
        : and(
            isNull(artifacts.deletedAt),
            or(eq(artifacts.ownerId, userId), isNotNull(artifactShares.sharedWithUserId)),
          ),
    ),
  );
  return (await (lock ? query.for("update", { of: artifacts }) : query))[0];
}

export async function findComment(db: Query, artifactId: string, commentId: string) {
  return (
    await db
      .select()
      .from(artifactComments)
      .where(and(eq(artifactComments.id, commentId), eq(artifactComments.artifactId, artifactId)))
  )[0];
}

export async function insertComment(
  db: Query,
  input: {
    artifactId: string;
    authorId: string;
    parentId: string | null;
    anchor: AnyCommentAnchor | null;
    tabId: string | null;
    revisionId: string | null;
    body: string;
    assigneeId?: string | null;
    mentions?: string[];
    reactions?: unknown[];
    readBy?: unknown[];
  },
) {
  return (
    await db
      .insert(artifactComments)
      .values({
        ...input,
        ...(input.assigneeId === undefined ? {} : { assigneeId: input.assigneeId }),
        ...(input.mentions === undefined ? {} : { mentions: input.mentions }),
        ...(input.reactions === undefined ? {} : { reactions: input.reactions }),
        ...(input.readBy === undefined ? {} : { readBy: input.readBy }),
      })
      .returning({ id: artifactComments.id })
  )[0]!;
}

export async function listComments(db: Query, artifactId: string, includeAuthors = false) {
  const query = db
    .select({
      ...getTableColumns(artifactComments),
      authorName: user.name,
      authorImage: user.image,
    })
    .from(artifactComments)
    .leftJoin(user, eq(user.id, artifactComments.authorId))
    .where(and(eq(artifactComments.artifactId, artifactId), includeAuthors ? isNotNull(user.id) : undefined))
    .orderBy(asc(artifactComments.createdAt), asc(artifactComments.id));
  return query;
}

export async function anchoredComments(db: Query, artifactId: string) {
  return db
    .select({ id: artifactComments.id, anchor: artifactComments.anchor })
    .from(artifactComments)
    .where(and(eq(artifactComments.artifactId, artifactId), isNotNull(artifactComments.anchor)));
}

export async function setCommentAnchor(db: Query, commentId: string, anchor: AnyCommentAnchor) {
  await db
    .update(artifactComments)
    .set({ anchor, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function setCommentResolved(db: Query, commentId: string, resolved: boolean, resolvedBy?: string) {
  await db
    .update(artifactComments)
    .set({
      resolvedAt: resolved ? sql`now()` : null,
      resolvedBy: resolved ? (resolvedBy ?? null) : null,
      updatedAt: sql`now()`,
    })
    .where(eq(artifactComments.id, commentId));
}

export async function deleteComment(db: Query, commentId: string) {
  await db.delete(artifactComments).where(eq(artifactComments.id, commentId));
}

export async function setCommentAnchorAndTab(
  db: Query,
  commentId: string,
  anchor: AnyCommentAnchor,
  tabId: string | null,
) {
  await db
    .update(artifactComments)
    .set({ anchor, tabId, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function updateCommentBody(db: Query, commentId: string, body: string, mentions: string[]) {
  await db
    .update(artifactComments)
    .set({ body, mentions, editedAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function setCommentAssignee(db: Query, commentId: string, assigneeId: string | null) {
  await db
    .update(artifactComments)
    .set({ assigneeId, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function setCommentReactions(db: Query, commentId: string, reactions: unknown[]) {
  await db
    .update(artifactComments)
    .set({ reactions, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function setCommentReadBy(db: Query, commentId: string, readBy: unknown[]) {
  await db
    .update(artifactComments)
    .set({ readBy, updatedAt: sql`now()` })
    .where(eq(artifactComments.id, commentId));
}

export async function readArtifactCommentParticipants(db: Query, artifactId: string, ownerId: string) {
  const rows = await db
    .select({
      authorId: artifactComments.authorId,
      assigneeId: artifactComments.assigneeId,
      mentions: artifactComments.mentions,
      readBy: artifactComments.readBy,
    })
    .from(artifactComments)
    .where(eq(artifactComments.artifactId, artifactId));
  const ids = new Set<string>([ownerId]);
  for (const row of rows) {
    if (typeof row.authorId === "string" && row.authorId.length > 0) ids.add(row.authorId);
    if (typeof row.assigneeId === "string" && row.assigneeId.length > 0) ids.add(row.assigneeId);
    if (Array.isArray(row.mentions))
      for (const entry of row.mentions) if (typeof entry === "string" && entry.length > 0) ids.add(entry);
    if (Array.isArray(row.readBy))
      for (const entry of row.readBy)
        if (entry !== null && typeof entry === "object") {
          const userId = (entry as { userId?: unknown }).userId;
          if (typeof userId === "string" && userId.length > 0) ids.add(userId);
        }
  }
  const users = await readCommentUsers(db, [...ids]);
  return users
    .filter((row) => row.status === "active" && row.banned !== true)
    .map((row) => ({ id: row.id, name: row.name, image: row.image }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

export async function databaseNow(db: Query): Promise<Date> {
  const result = (await db.execute(sql`select now() as now`)) as unknown;
  const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []);
  const value = (rows[0] as { now?: unknown } | undefined)?.now;
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}

export async function readCommentUsers(db: Query, ids: readonly string[]) {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  if (unique.length === 0) return [];
  return db
    .select({
      id: user.id,
      name: user.name,
      image: user.image,
      status: user.status,
      banned: user.banned,
    })
    .from(user)
    .where(inArray(user.id, unique));
}

export type DocV2CommentDraftRow = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors: DocV2Anchor[];
  anchorMap: DocV2AnchorMap;
};

export async function readDocV2CommentDraftRow(
  db: Query,
  artifactId: string,
  tabId: string,
  lock = false,
): Promise<DocV2CommentDraftRow | null> {
  const query = db
    .select({
      tabId: documentDrafts.tabId,
      seq: documentDrafts.seq,
      formatVersion: documentDrafts.formatVersion,
      state: documentDrafts.state,
      anchors: documentDrafts.anchors,
      anchorMap: documentDrafts.anchorMap,
    })
    .from(documentDrafts)
    .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
    .limit(1)
    .$dynamic();
  const rows = await (lock ? query.for("update") : query);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    tabId: row.tabId,
    seq: row.seq,
    formatVersion: row.formatVersion,
    state: row.state,
    anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2Anchor[]) : [],
    anchorMap:
      row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
        ? (row.anchorMap as DocV2AnchorMap)
        : {},
  };
}

export async function readDocV2CommentDraftRows(
  db: Query,
  artifactId: string,
  lock = false,
): Promise<DocV2CommentDraftRow[]> {
  const query = db
    .select({
      tabId: documentDrafts.tabId,
      seq: documentDrafts.seq,
      formatVersion: documentDrafts.formatVersion,
      state: documentDrafts.state,
      anchors: documentDrafts.anchors,
      anchorMap: documentDrafts.anchorMap,
    })
    .from(documentDrafts)
    .where(eq(documentDrafts.artifactId, artifactId))
    .$dynamic();
  const rows = await (lock ? query.for("update") : query);
  return rows.map((row) => ({
    tabId: row.tabId,
    seq: row.seq,
    formatVersion: row.formatVersion,
    state: row.state,
    anchors: Array.isArray(row.anchors) ? (row.anchors as DocV2Anchor[]) : [],
    anchorMap:
      row.anchorMap !== null && typeof row.anchorMap === "object" && !Array.isArray(row.anchorMap)
        ? (row.anchorMap as DocV2AnchorMap)
        : {},
  }));
}

export async function writeDocV2CommentDraftAnchors(
  db: Query,
  artifactId: string,
  tabId: string,
  anchors: DocV2Anchor[],
  anchorMap: DocV2AnchorMap,
) {
  await db
    .update(documentDrafts)
    .set({ anchors, anchorMap })
    .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)));
}

export async function tabHeadRevision(db: Query, artifactId: string, tabId: string) {
  return (
    await db
      .select({ revisionId: artifactRevisions.id })
      .from(documentTabs)
      .innerJoin(
        artifactRevisions,
        and(eq(artifactRevisions.id, documentTabs.currentRevisionId), eq(artifactRevisions.artifactId, artifactId)),
      )
      .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
  )[0];
}

export async function currentRevision(db: Query, artifactId: string, requireMatchingArtifact = false) {
  return (
    await db
      .select({
        id: artifactRevisions.id,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        formatVersion: artifactRevisions.formatVersion,
      })
      .from(artifacts)
      .innerJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
      .where(
        and(
          eq(artifacts.id, artifactId),
          requireMatchingArtifact ? eq(artifactRevisions.artifactId, artifacts.id) : undefined,
        ),
      )
  )[0];
}

export async function selectReadRevision(db: Query, ownerId: string, artifactId: string, revisionId?: string) {
  return (
    await db
      .select({
        id: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        sha256: artifactRevisions.sha256,
        sizeBytes: artifactRevisions.sizeBytes,
        storageKey: artifactRevisions.storageKey,
        formatVersion: artifactRevisions.formatVersion,
        deletedAt: artifacts.deletedAt,
        kind: artifacts.kind,
        title: artifacts.title,
      })
      .from(artifacts)
      .leftJoin(
        artifactRevisions,
        and(
          eq(artifactRevisions.artifactId, artifacts.id),
          eq(artifactRevisions.id, sql`coalesce(${revisionId ?? null}::text, ${artifacts.currentRevisionId})`),
        ),
      )
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.ownerId, ownerId)))
  )[0];
}
