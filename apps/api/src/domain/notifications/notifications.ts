import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  commentNotificationInterventionKey,
  dedupeDocV2NotificationDrafts,
  generationNotificationInterventionKey,
  groupDocV2Notifications,
  sanitizeDocV2NotificationTarget,
  shareNotificationInterventionKey,
  suggestionNotificationInterventionKey,
  type DocV2NotificationActorKind,
  type DocV2NotificationDraft,
  type DocV2NotificationDraftValid,
  type DocV2NotificationGroup,
  type DocV2NotificationKind,
  type DocV2NotificationListWire,
  type DocV2NotificationRowInput,
  type DocV2NotificationSurface,
  type DocV2NotificationWireGroup,
} from "@artiflow/domain/doc-v2-notifications";

import { readableArtifactPredicate } from "../../adapters/postgres/artifact-access.ts";
import { artifactShares, artifacts, documentV2Notifications } from "../../adapters/postgres/db/artifact-schema.ts";
import { user } from "../../adapters/postgres/db/schema.ts";
import type { AppDb, AppTx } from "../../adapters/postgres/db/client.ts";

export type DocV2NotificationRecordResult = { inserted: number; dropped: number; unreadable: number };

const actorKindOfSurface = (surface: DocV2NotificationSurface): DocV2NotificationActorKind =>
  surface === "web" ? "person" : "agent";

const pairKeyOf = (artifactId: string, recipientId: string): string => `${artifactId}\u0000${recipientId}`;

const readablePairsOf = async (
  db: AppDb | AppTx,
  drafts: readonly DocV2NotificationDraftValid[],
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

export const recordDocV2Notifications = async (
  db: AppDb | AppTx,
  drafts: readonly DocV2NotificationDraft[],
): Promise<DocV2NotificationRecordResult> => {
  const valid = dedupeDocV2NotificationDrafts(drafts);
  const dropped = drafts.length - valid.length;
  if (valid.length === 0) return { inserted: 0, dropped, unreadable: 0 };
  const readable = await readablePairsOf(db, valid);
  const deliverable = valid.filter((draft) => readable(draft.recipientId, draft.artifactId));
  const unreadable = valid.length - deliverable.length;
  if (deliverable.length === 0) return { inserted: 0, dropped, unreadable };
  const inserted = await db
    .insert(documentV2Notifications)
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
    .onConflictDoNothing({ target: [documentV2Notifications.recipientId, documentV2Notifications.dedupeKey] })
    .returning({ id: documentV2Notifications.id });
  return { inserted: inserted.length, dropped, unreadable };
};

export type DocV2NotificationListOptions = { limit?: number };

const DOC_V2_NOTIFICATION_LIST_DEFAULT = 200;

export const listDocV2Notifications = async (
  db: AppDb,
  recipientId: string,
  options: DocV2NotificationListOptions = {},
): Promise<DocV2NotificationListWire> => {
  const requested = options.limit ?? DOC_V2_NOTIFICATION_LIST_DEFAULT;
  const limit = Math.min(Math.max(Math.trunc(requested), 1), DOC_V2_NOTIFICATION_LIST_DEFAULT);
  const rows = await db
    .select({
      id: documentV2Notifications.id,
      artifactId: documentV2Notifications.artifactId,
      artifactTitle: artifacts.title,
      kind: documentV2Notifications.kind,
      surface: documentV2Notifications.surface,
      actorId: documentV2Notifications.actorId,
      actorKind: documentV2Notifications.actorKind,
      actorName: user.name,
      interventionKey: documentV2Notifications.interventionKey,
      target: documentV2Notifications.target,
      createdAt: documentV2Notifications.createdAt,
      readAt: documentV2Notifications.readAt,
    })
    .from(documentV2Notifications)
    .innerJoin(
      artifacts,
      and(eq(artifacts.id, documentV2Notifications.artifactId), readableArtifactPredicate(recipientId)),
    )
    .leftJoin(user, eq(user.id, documentV2Notifications.actorId))
    .where(eq(documentV2Notifications.recipientId, recipientId))
    .orderBy(desc(documentV2Notifications.createdAt), desc(documentV2Notifications.id))
    .limit(limit);
  const titles = new Map<string, string>();
  const actorNames = new Map<string, string | null>();
  const inputs: DocV2NotificationRowInput[] = [];
  for (const row of rows) {
    titles.set(row.artifactId, row.artifactTitle ?? "");
    actorNames.set(row.id, row.actorName ?? null);
    inputs.push({
      id: row.id,
      artifactId: row.artifactId,
      kind: row.kind as DocV2NotificationKind,
      actorId: row.actorId,
      actorKind: row.actorKind as DocV2NotificationActorKind,
      surface: row.surface as DocV2NotificationSurface,
      interventionKey: row.interventionKey,
      target: sanitizeDocV2NotificationTarget(row.target) ?? {},
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt === null ? null : row.readAt.toISOString(),
    });
  }
  const groups: DocV2NotificationWireGroup[] = groupDocV2Notifications(inputs).map((group: DocV2NotificationGroup) => ({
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

export const markDocV2NotificationsRead = async (
  db: AppDb,
  recipientId: string,
  input: { ids?: readonly string[]; all?: boolean },
): Promise<{ read: number }> => {
  const readAt = new Date();
  const ownUnread = and(eq(documentV2Notifications.recipientId, recipientId), isNull(documentV2Notifications.readAt));
  if (input.all === true) {
    const updated = await db
      .update(documentV2Notifications)
      .set({ readAt })
      .where(ownUnread)
      .returning({ id: documentV2Notifications.id });
    return { read: updated.length };
  }
  const ids = [...new Set(input.ids ?? [])];
  if (ids.length === 0) return { read: 0 };
  const updated = await db
    .update(documentV2Notifications)
    .set({ readAt })
    .where(and(ownUnread, inArray(documentV2Notifications.id, ids)))
    .returning({ id: documentV2Notifications.id });
  return { read: updated.length };
};

export const commentNotificationDrafts = (input: {
  readonly artifactId: string;
  readonly actorId: string;
  readonly surface: DocV2NotificationSurface;
  readonly rootCommentId: string;
  readonly commentId: string;
  readonly mentionIds?: readonly string[];
  readonly assigneeId?: string | null;
  readonly replyRecipientIds?: readonly string[];
}): DocV2NotificationDraft[] => {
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
  const drafts: DocV2NotificationDraft[] = [];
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
}): DocV2NotificationDraft[] => [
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

export type DocV2NotificationDecisionRow = {
  readonly id: string;
  readonly tabId: string;
  readonly intervention: string | null;
  readonly authorId: string;
};

export type DocV2NotificationVerdict = "accept" | "reject" | "withdraw";

export const suggestionCreatedDrafts = (input: {
  readonly artifactId: string;
  readonly tabId: string;
  readonly suggestionId: string;
  readonly intervention: string | null;
  readonly authorId: string;
  readonly authorKind: DocV2NotificationActorKind;
  readonly surface: DocV2NotificationSurface;
  readonly ownerId: string;
}): DocV2NotificationDraft[] => [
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
  readonly verdict: DocV2NotificationVerdict;
  readonly suggestions: readonly DocV2NotificationDecisionRow[];
  readonly deciderId: string;
  readonly deciderKind: DocV2NotificationActorKind;
  readonly deciderSurface: DocV2NotificationSurface;
}): DocV2NotificationDraft[] =>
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
  readonly surface: DocV2NotificationSurface;
}): DocV2NotificationDraft[] => {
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

export type DocV2SuggestionNotificationEvent =
  | {
      readonly kind: "created";
      readonly artifactId: string;
      readonly tabId: string;
      readonly suggestionId: string;
      readonly intervention: string | null;
      readonly authorId: string;
      readonly authorKind: DocV2NotificationActorKind;
      readonly surface: DocV2NotificationSurface;
    }
  | {
      readonly kind: "decided";
      readonly artifactId: string;
      readonly verdict: DocV2NotificationVerdict;
      readonly suggestions: readonly DocV2NotificationDecisionRow[];
      readonly deciderId: string;
      readonly deciderKind: DocV2NotificationActorKind;
      readonly deciderSurface: DocV2NotificationSurface;
    };

export type DocV2SuggestionNotifier = (event: DocV2SuggestionNotificationEvent) => Promise<void>;

export type DocV2GenerationInterruption = {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly ownerId: string;
  readonly status: "cancelled" | "failed";
  readonly pendingReservations: number;
  readonly surface: DocV2NotificationSurface;
};

export type DocV2GenerationNotifier = (event: DocV2GenerationInterruption) => Promise<void>;

const recordQuietly = async (db: AppDb, drafts: readonly DocV2NotificationDraft[]): Promise<void> => {
  try {
    await recordDocV2Notifications(db, drafts);
  } catch (error) {
    console.error(
      `[notifications] failed to record notifications: ${error instanceof Error ? error.message : "unknown"}`,
    );
  }
};

export const createDocV2SuggestionNotifier =
  (db: AppDb): DocV2SuggestionNotifier =>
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
        await recordDocV2Notifications(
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

export const createDocV2GenerationNotifier =
  (db: AppDb): DocV2GenerationNotifier =>
  async (event) => {
    await recordQuietly(db, generationInterruptionDrafts(event));
  };
