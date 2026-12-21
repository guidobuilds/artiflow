import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  commentNotificationInterventionKey,
  dedupeDocNotificationDrafts,
  generationNotificationInterventionKey,
  groupDocNotifications,
  sanitizeDocNotificationTarget,
  shareNotificationInterventionKey,
  suggestionNotificationInterventionKey,
  type DocNotificationActorKind,
  type DocNotificationDraft,
  type DocNotificationDraftValid,
  type DocNotificationGroup,
  type DocNotificationKind,
  type DocNotificationListWire,
  type DocNotificationRowInput,
  type DocNotificationSurface,
  type DocNotificationWireGroup,
} from "@artiflow/domain/doc-notifications";

import { readableArtifactPredicate } from "../../adapters/postgres/artifact-access.ts";
import { artifactShares, artifacts, documentNotifications } from "../../adapters/postgres/db/artifact-schema.ts";
import { user } from "../../adapters/postgres/db/schema.ts";
import type { AppDb, AppTx } from "../../adapters/postgres/db/client.ts";

export type DocNotificationRecordResult = { inserted: number; dropped: number; unreadable: number };

const actorKindOfSurface = (surface: DocNotificationSurface): DocNotificationActorKind =>
  surface === "web" ? "person" : "agent";

const pairKeyOf = (artifactId: string, recipientId: string): string => `${artifactId}\u0000${recipientId}`;

const readablePairsOf = async (
  db: AppDb | AppTx,
  drafts: readonly DocNotificationDraftValid[],
): Promise<(recipientId: string, artifactId: string) => boolean> => {
  const artifactIds = [...new Set(drafts.map((draft) => draft.artifactId))];
  const recipientIds = [...new Set(drafts.map((draft) => draft.recipientId))];
  const artifactRows = await db
    .select({ id: artifacts.id, ownerId: artifacts.ownerId })
    .from(artifacts)
    .where(and(inArray(artifacts.id, artifactIds), isNull(artifacts.deletedAt)));
  const shareRows = await db
    .select({ artifactId: artifactShares.artifactId, sharedWithUserId: artifactShares.sharedWithUserId })
    .from(artifactShares)
    .where(
      and(inArray(artifactShares.artifactId, artifactIds), inArray(artifactShares.sharedWithUserId, recipientIds)),
    );
  const owners = new Map(artifactRows.map((row) => [row.id, row.ownerId] as const));
  const shares = new Set(shareRows.map((row) => pairKeyOf(row.artifactId, row.sharedWithUserId)));
  return (recipientId, artifactId) =>
    owners.get(artifactId) === recipientId || shares.has(pairKeyOf(artifactId, recipientId));
};

export const recordDocNotifications = async (
  db: AppDb | AppTx,
  drafts: readonly DocNotificationDraft[],
): Promise<DocNotificationRecordResult> => {
  const valid = dedupeDocNotificationDrafts(drafts);
  const dropped = drafts.length - valid.length;
  if (valid.length === 0) return { inserted: 0, dropped, unreadable: 0 };
  const readable = await readablePairsOf(db, valid);
  const deliverable = valid.filter((draft) => readable(draft.recipientId, draft.artifactId));
  const unreadable = valid.length - deliverable.length;
  if (deliverable.length === 0) return { inserted: 0, dropped, unreadable };
  const inserted = await db
    .insert(documentNotifications)
    .values(
      deliverable.map((draft) => ({
        recipientId: draft.recipientId,
        artifactId: draft.artifactId,
        kind: draft.kind,
        surface: draft.surface,
        actorId: draft.actorId,
        actorKind: draft.actorKind,
        interventionKey: draft.interventionKey,
        dedupeKey: draft.dedupeKey,
        target: draft.target,
      })),
    )
    .onConflictDoNothing({ target: [documentNotifications.recipientId, documentNotifications.dedupeKey] })
    .returning({ id: documentNotifications.id });
  return { inserted: inserted.length, dropped, unreadable };
};

export type DocNotificationListOptions = { limit?: number };

const DOC_NOTIFICATION_LIST_DEFAULT = 200;

export const listDocNotifications = async (
  db: AppDb,
  recipientId: string,
  options: DocNotificationListOptions = {},
): Promise<DocNotificationListWire> => {
  const requested = options.limit ?? DOC_NOTIFICATION_LIST_DEFAULT;
  const limit = Math.min(Math.max(Math.trunc(requested), 1), DOC_NOTIFICATION_LIST_DEFAULT);
  const rows = await db
    .select({
      id: documentNotifications.id,
      artifactId: documentNotifications.artifactId,
      artifactTitle: artifacts.title,
      kind: documentNotifications.kind,
      surface: documentNotifications.surface,
      actorId: documentNotifications.actorId,
      actorKind: documentNotifications.actorKind,
      actorName: user.name,
      interventionKey: documentNotifications.interventionKey,
      target: documentNotifications.target,
      createdAt: documentNotifications.createdAt,
      readAt: documentNotifications.readAt,
    })
    .from(documentNotifications)
    .innerJoin(
      artifacts,
      and(eq(artifacts.id, documentNotifications.artifactId), readableArtifactPredicate(recipientId)),
    )
    .leftJoin(user, eq(user.id, documentNotifications.actorId))
    .where(eq(documentNotifications.recipientId, recipientId))
    .orderBy(desc(documentNotifications.createdAt), desc(documentNotifications.id))
    .limit(limit);
  const titles = new Map<string, string>();
  const actorNames = new Map<string, string | null>();
  const inputs: DocNotificationRowInput[] = [];
  for (const row of rows) {
    titles.set(row.artifactId, row.artifactTitle ?? "");
    actorNames.set(row.id, row.actorName ?? null);
    inputs.push({
      id: row.id,
      artifactId: row.artifactId,
      kind: row.kind as DocNotificationKind,
      actorId: row.actorId,
      actorKind: row.actorKind as DocNotificationActorKind,
      surface: row.surface as DocNotificationSurface,
      interventionKey: row.interventionKey,
      target: sanitizeDocNotificationTarget(row.target) ?? {},
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt === null ? null : row.readAt.toISOString(),
    });
  }
  const groups: DocNotificationWireGroup[] = groupDocNotifications(inputs).map((group: DocNotificationGroup) => ({
    groupKey: group.groupKey,
    artifactId: group.artifactId,
    artifactTitle: titles.get(group.artifactId) ?? "",
    interventionKey: group.interventionKey,
    kinds: group.kinds,
    count: group.count,
    unreadCount: group.unreadCount,
    latestAt: group.latestAt,
    readAt: group.readAt,
    events: group.events.map((event) => ({
      ...event,
      actorName: actorNames.get(event.id) ?? null,
    })),
  }));
  return {
    unreadCount: groups.reduce((sum, group) => sum + group.unreadCount, 0),
    groups,
  };
};

export const markDocNotificationsRead = async (
  db: AppDb,
  recipientId: string,
  input: { ids?: readonly string[]; all?: boolean },
): Promise<{ read: number }> => {
  const readAt = new Date();
  const ownUnread = and(eq(documentNotifications.recipientId, recipientId), isNull(documentNotifications.readAt));
  if (input.all === true) {
    const updated = await db
      .update(documentNotifications)
      .set({ readAt })
      .where(ownUnread)
      .returning({ id: documentNotifications.id });
    return { read: updated.length };
  }
  const ids = [...new Set(input.ids ?? [])];
  if (ids.length === 0) return { read: 0 };
  const updated = await db
    .update(documentNotifications)
    .set({ readAt })
    .where(and(ownUnread, inArray(documentNotifications.id, ids)))
    .returning({ id: documentNotifications.id });
  return { read: updated.length };
};

export const commentNotificationDrafts = (input: {
  readonly artifactId: string;
  readonly actorId: string;
  readonly surface: DocNotificationSurface;
  readonly rootCommentId: string;
  readonly commentId: string;
  readonly mentionIds?: readonly string[];
  readonly assigneeId?: string | null;
  readonly replyRecipientIds?: readonly string[];
}): DocNotificationDraft[] => {
  const actorKind = actorKindOfSurface(input.surface);
  const interventionKey = commentNotificationInterventionKey(input.rootCommentId);
  const target = { commentId: input.rootCommentId };
  const base = {
    artifactId: input.artifactId,
    actorId: input.actorId,
    actorKind,
    surface: input.surface,
    interventionKey,
    target,
  };
  const drafts: DocNotificationDraft[] = [];
  for (const recipientId of input.mentionIds ?? [])
    drafts.push({
      ...base,
      recipientId,
      kind: "mention",
      eventKey: `mention:${input.commentId}:${recipientId}`,
    });
  if (input.assigneeId !== undefined && input.assigneeId !== null)
    drafts.push({
      ...base,
      recipientId: input.assigneeId,
      kind: "assignment",
      eventKey: `assignment:${input.rootCommentId}:${input.assigneeId}`,
    });
  for (const recipientId of input.replyRecipientIds ?? [])
    drafts.push({
      ...base,
      recipientId,
      kind: "reply",
      eventKey: `reply:${input.commentId}:${recipientId}`,
    });
  return drafts;
};

export const shareNotificationDrafts = (input: {
  readonly artifactId: string;
  readonly shareId: string;
  readonly actorId: string;
  readonly recipientId: string;
}): DocNotificationDraft[] => [
  {
    recipientId: input.recipientId,
    artifactId: input.artifactId,
    kind: "invitation",
    actorId: input.actorId,
    actorKind: "person",
    surface: "web",
    interventionKey: shareNotificationInterventionKey({ artifactId: input.artifactId, shareId: input.shareId }),
    eventKey: `invitation:${input.shareId}`,
    target: { shareId: input.shareId },
  },
];

export type DocNotificationDecisionRow = {
  readonly id: string;
  readonly tabId: string;
  readonly intervention: string | null;
  readonly authorId: string;
};

export type DocNotificationVerdict = "accept" | "reject" | "withdraw";

export const suggestionCreatedDrafts = (input: {
  readonly artifactId: string;
  readonly tabId: string;
  readonly suggestionId: string;
  readonly intervention: string | null;
  readonly authorId: string;
  readonly authorKind: DocNotificationActorKind;
  readonly surface: DocNotificationSurface;
  readonly ownerId: string;
}): DocNotificationDraft[] => [
  {
    recipientId: input.ownerId,
    artifactId: input.artifactId,
    kind: "suggestion",
    actorId: input.authorId,
    actorKind: input.authorKind,
    surface: input.surface,
    interventionKey: suggestionNotificationInterventionKey({
      suggestionId: input.suggestionId,
      intervention: input.intervention,
    }),
    eventKey: `suggestion:${input.suggestionId}`,
    target: { suggestionId: input.suggestionId, tabId: input.tabId },
  },
];

export const suggestionDecidedDrafts = (input: {
  readonly artifactId: string;
  readonly verdict: DocNotificationVerdict;
  readonly suggestions: readonly DocNotificationDecisionRow[];
  readonly deciderId: string;
  readonly deciderKind: DocNotificationActorKind;
  readonly deciderSurface: DocNotificationSurface;
}): DocNotificationDraft[] =>
  input.suggestions.map((row) => ({
    recipientId: row.authorId,
    artifactId: input.artifactId,
    kind: "decision",
    actorId: input.deciderId,
    actorKind: input.deciderKind,
    surface: input.deciderSurface,
    interventionKey: suggestionNotificationInterventionKey({
      suggestionId: row.id,
      intervention: row.intervention,
    }),
    eventKey: `decision:${row.id}:${input.verdict}`,
    target: { suggestionId: row.id, tabId: row.tabId },
  }));

export const generationInterruptionDrafts = (input: {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly ownerId: string;
  readonly status: "cancelled" | "failed";
  readonly pendingReservations: number;
  readonly surface: DocNotificationSurface;
}): DocNotificationDraft[] => {
  if (input.pendingReservations <= 0) return [];
  return [
    {
      recipientId: input.ownerId,
      artifactId: input.artifactId,
      kind: "interruption",
      actorId: input.ownerId,
      actorKind: actorKindOfSurface(input.surface),
      surface: input.surface,
      interventionKey: generationNotificationInterventionKey(input.sessionId),
      eventKey: `interruption:${input.sessionId}:${input.status}`,
      target: { generationSessionId: input.sessionId, tabId: input.tabId },
    },
  ];
};

export type DocSuggestionNotificationEvent =
  | {
      readonly kind: "created";
      readonly artifactId: string;
      readonly tabId: string;
      readonly suggestionId: string;
      readonly intervention: string | null;
      readonly authorId: string;
      readonly authorKind: DocNotificationActorKind;
      readonly surface: DocNotificationSurface;
    }
  | {
      readonly kind: "decided";
      readonly artifactId: string;
      readonly verdict: DocNotificationVerdict;
      readonly suggestions: readonly DocNotificationDecisionRow[];
      readonly deciderId: string;
      readonly deciderKind: DocNotificationActorKind;
      readonly deciderSurface: DocNotificationSurface;
    };

export type DocSuggestionNotifier = (event: DocSuggestionNotificationEvent) => Promise<void>;

export type DocGenerationInterruption = {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly ownerId: string;
  readonly status: "cancelled" | "failed";
  readonly pendingReservations: number;
  readonly surface: DocNotificationSurface;
};

export type DocGenerationNotifier = (event: DocGenerationInterruption) => Promise<void>;

const recordQuietly = async (db: AppDb, drafts: readonly DocNotificationDraft[]): Promise<void> => {
  try {
    await recordDocNotifications(db, drafts);
  } catch (error) {
    console.error(
      `[notifications] failed to record notifications: ${error instanceof Error ? error.message : "unknown"}`,
    );
  }
};

export const createDocSuggestionNotifier =
  (db: AppDb): DocSuggestionNotifier =>
  async (event) => {
    if (event.kind === "created") {
      try {
        const ownerRows = await db
          .select({ ownerId: artifacts.ownerId })
          .from(artifacts)
          .where(and(eq(artifacts.id, event.artifactId), isNull(artifacts.deletedAt)))
          .limit(1);
        const ownerId = ownerRows[0]?.ownerId;
        if (ownerId === undefined) return;
        await recordDocNotifications(
          db,
          suggestionCreatedDrafts({
            artifactId: event.artifactId,
            tabId: event.tabId,
            suggestionId: event.suggestionId,
            intervention: event.intervention,
            authorId: event.authorId,
            authorKind: event.authorKind,
            surface: event.surface,
            ownerId,
          }),
        );
      } catch (error) {
        console.error(
          `[notifications] failed to record suggestion notification: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }
      return;
    }
    await recordQuietly(
      db,
      suggestionDecidedDrafts({
        artifactId: event.artifactId,
        verdict: event.verdict,
        suggestions: event.suggestions,
        deciderId: event.deciderId,
        deciderKind: event.deciderKind,
        deciderSurface: event.deciderSurface,
      }),
    );
  };

export const createDocGenerationNotifier =
  (db: AppDb): DocGenerationNotifier =>
  async (event) => {
    await recordQuietly(db, generationInterruptionDrafts(event));
  };
