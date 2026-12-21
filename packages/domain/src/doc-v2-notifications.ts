import { sha256HexOfUtf8 } from "./sha256.ts";

export const DOC_V2_NOTIFICATION_KINDS = [
  "invitation",
  "mention",
  "assignment",
  "reply",
  "suggestion",
  "decision",
  "interruption",
] as const;
export type DocV2NotificationKind = (typeof DOC_V2_NOTIFICATION_KINDS)[number];

export const DOC_V2_NOTIFICATION_SURFACES = ["web", "mcp", "plugin", "api"] as const;
export type DocV2NotificationSurface = (typeof DOC_V2_NOTIFICATION_SURFACES)[number];

export const DOC_V2_NOTIFICATION_ACTOR_KINDS = ["person", "agent"] as const;
export type DocV2NotificationActorKind = (typeof DOC_V2_NOTIFICATION_ACTOR_KINDS)[number];

export const DOC_V2_NOTIFICATION_TARGET_KEYS = [
  "tabId",
  "commentId",
  "suggestionId",
  "generationSessionId",
  "shareId",
  "nodeId",
  "sectionNodeId",
] as const;
export type DocV2NotificationTargetKey = (typeof DOC_V2_NOTIFICATION_TARGET_KEYS)[number];
export type DocV2NotificationTarget = Readonly<Partial<Record<DocV2NotificationTargetKey, string>>>;

export const DOC_V2_NOTIFICATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
export const DOC_V2_NOTIFICATION_DEDUPE_KEY_PATTERN = /^[0-9a-f]{64}$/;
export const DOC_V2_NOTIFICATION_INTERVENTION_MAX_CHARS = 200;
export const DOC_V2_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS = 260;

const TARGET_KEY_SET = new Set<string>(DOC_V2_NOTIFICATION_TARGET_KEYS);

export const isDocV2NotificationKind = (value: unknown): value is DocV2NotificationKind =>
  typeof value === "string" && (DOC_V2_NOTIFICATION_KINDS as readonly string[]).includes(value);

export const isDocV2NotificationSurface = (value: unknown): value is DocV2NotificationSurface =>
  typeof value === "string" && (DOC_V2_NOTIFICATION_SURFACES as readonly string[]).includes(value);

export const isDocV2NotificationActorKind = (value: unknown): value is DocV2NotificationActorKind =>
  typeof value === "string" && (DOC_V2_NOTIFICATION_ACTOR_KINDS as readonly string[]).includes(value);

export const commentNotificationInterventionKey = (rootCommentId: string): string => `comment:${rootCommentId}`;

export const suggestionNotificationInterventionKey = (input: {
  readonly suggestionId: string;
  readonly intervention: string | null;
}): string => `intervention:${input.intervention ?? input.suggestionId}`;

export const generationNotificationInterventionKey = (sessionId: string): string => `generation:${sessionId}`;

export const shareNotificationInterventionKey = (input: {
  readonly artifactId: string;
  readonly shareId: string;
}): string => `share:${input.artifactId}:${input.shareId}`;

export const validateDocV2NotificationInterventionKey = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > DOC_V2_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS) return null;
  for (const character of trimmed) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint < 0x20 || codePoint === 0x7f) return null;
  }
  return trimmed;
};

export const sanitizeDocV2NotificationTarget = (value: unknown): DocV2NotificationTarget | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  const clean: Partial<Record<DocV2NotificationTargetKey, string>> = {};
  for (const [key, entry] of entries) {
    if (!TARGET_KEY_SET.has(key)) return null;
    if (typeof entry !== "string" || !DOC_V2_NOTIFICATION_ID_PATTERN.test(entry)) return null;
    clean[key as DocV2NotificationTargetKey] = entry;
  }
  return clean;
};

export const docV2NotificationDedupeKey = (input: {
  readonly recipientId: string;
  readonly kind: DocV2NotificationKind;
  readonly interventionKey: string;
  readonly eventKey: string;
}): string =>
  sha256HexOfUtf8(
    JSON.stringify([input.recipientId, input.kind, input.interventionKey, input.eventKey].map((part) => part)),
  );

export const docV2NotificationIsSelfAuthored = (input: {
  readonly kind: DocV2NotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocV2NotificationActorKind;
  readonly surface: DocV2NotificationSurface;
  readonly recipientId: string;
}): boolean => {
  if (input.actorId !== input.recipientId) return false;
  if (input.kind === "suggestion" || input.kind === "decision" || input.kind === "interruption")
    return input.actorKind === "person" && input.surface === "web";
  return true;
};

export type DocV2NotificationDraft = {
  readonly recipientId: string;
  readonly artifactId: string;
  readonly kind: DocV2NotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocV2NotificationActorKind;
  readonly surface: DocV2NotificationSurface;
  readonly interventionKey: string;
  readonly eventKey: string;
  readonly target?: DocV2NotificationTarget;
};

export type DocV2NotificationDraftValid = DocV2NotificationDraft & {
  readonly dedupeKey: string;
  readonly target: DocV2NotificationTarget;
};

const validDraftOf = (draft: DocV2NotificationDraft): DocV2NotificationDraftValid | null => {
  if (!DOC_V2_NOTIFICATION_ID_PATTERN.test(draft.recipientId)) return null;
  if (!DOC_V2_NOTIFICATION_ID_PATTERN.test(draft.artifactId)) return null;
  if (!isDocV2NotificationKind(draft.kind)) return null;
  if (!isDocV2NotificationSurface(draft.surface)) return null;
  if (!isDocV2NotificationActorKind(draft.actorKind)) return null;
  if (draft.actorId !== null && !DOC_V2_NOTIFICATION_ID_PATTERN.test(draft.actorId)) return null;
  const interventionKey = validateDocV2NotificationInterventionKey(draft.interventionKey);
  if (interventionKey === null || interventionKey !== draft.interventionKey) return null;
  const eventKey = validateDocV2NotificationInterventionKey(draft.eventKey);
  if (eventKey === null) return null;
  const target = draft.target === undefined ? {} : sanitizeDocV2NotificationTarget(draft.target);
  if (target === null) return null;
  if (docV2NotificationIsSelfAuthored(draft)) return null;
  return {
    ...draft,
    target,
    dedupeKey: docV2NotificationDedupeKey({
      recipientId: draft.recipientId,
      kind: draft.kind,
      interventionKey: draft.interventionKey,
      eventKey: draft.eventKey,
    }),
  };
};

export const dedupeDocV2NotificationDrafts = (
  drafts: readonly DocV2NotificationDraft[],
): DocV2NotificationDraftValid[] => {
  const seen = new Set<string>();
  const out: DocV2NotificationDraftValid[] = [];
  for (const draft of drafts) {
    const valid = validDraftOf(draft);
    if (valid === null) continue;
    if (seen.has(valid.dedupeKey)) continue;
    seen.add(valid.dedupeKey);
    out.push(valid);
  }
  return out;
};

export type DocV2NotificationRowInput = {
  readonly id: string;
  readonly artifactId: string;
  readonly kind: DocV2NotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocV2NotificationActorKind;
  readonly surface: DocV2NotificationSurface;
  readonly interventionKey: string;
  readonly target: DocV2NotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocV2NotificationEvent = {
  readonly id: string;
  readonly kind: DocV2NotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocV2NotificationActorKind;
  readonly surface: DocV2NotificationSurface;
  readonly target: DocV2NotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocV2NotificationGroup = {
  readonly groupKey: string;
  readonly artifactId: string;
  readonly interventionKey: string;
  readonly kinds: readonly DocV2NotificationKind[];
  readonly count: number;
  readonly unreadCount: number;
  readonly latestAt: string;
  readonly readAt: string | null;
  readonly events: readonly DocV2NotificationEvent[];
};

export const docV2NotificationGroupKeyOf = (row: { readonly artifactId: string; readonly interventionKey: string }) =>
  `${row.artifactId}\u0000${row.interventionKey}`;

const compareNotificationsDesc = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
): number => {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
};

export const groupDocV2Notifications = (rows: readonly DocV2NotificationRowInput[]): DocV2NotificationGroup[] => {
  const buckets = new Map<
    string,
    { artifactId: string; interventionKey: string; events: DocV2NotificationEvent[]; kinds: Set<DocV2NotificationKind> }
  >();
  for (const row of rows) {
    const groupKey = docV2NotificationGroupKeyOf(row);
    const bucket = buckets.get(groupKey) ?? {
      artifactId: row.artifactId,
      interventionKey: row.interventionKey,
      events: [],
      kinds: new Set<DocV2NotificationKind>(),
    };
    bucket.kinds.add(row.kind);
    bucket.events.push({
      id: row.id,
      kind: row.kind,
      actorId: row.actorId,
      actorKind: row.actorKind,
      surface: row.surface,
      target: row.target,
      createdAt: row.createdAt,
      readAt: row.readAt,
    });
    buckets.set(groupKey, bucket);
  }
  const groups: DocV2NotificationGroup[] = [];
  for (const [groupKey, bucket] of buckets) {
    const events = [...bucket.events].sort(compareNotificationsDesc);
    const readTimes = events.map((event) => event.readAt);
    const fullyRead = readTimes.every((entry): entry is string => entry !== null);
    const readAt = fullyRead
      ? readTimes.reduce((latest, entry) => (entry > latest ? entry : latest), readTimes[0] ?? "")
      : null;
    groups.push({
      groupKey,
      artifactId: bucket.artifactId,
      interventionKey: bucket.interventionKey,
      kinds: [...bucket.kinds],
      count: events.length,
      unreadCount: events.filter((event) => event.readAt === null).length,
      latestAt: events[0]?.createdAt ?? "",
      readAt: fullyRead && readAt !== "" ? readAt : null,
      events,
    });
  }
  return groups.sort((left, right) => {
    if (left.latestAt !== right.latestAt) return left.latestAt < right.latestAt ? 1 : -1;
    if (left.groupKey === right.groupKey) return 0;
    return left.groupKey < right.groupKey ? -1 : 1;
  });
};

export const visibleDocV2Notifications = <T extends { readonly artifactId: string }>(
  rows: readonly T[],
  readable: (artifactId: string) => boolean,
): T[] => rows.filter((row) => readable(row.artifactId));

export type DocV2NotificationWireEvent = {
  readonly id: string;
  readonly kind: DocV2NotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocV2NotificationActorKind;
  readonly actorName: string | null;
  readonly surface: DocV2NotificationSurface;
  readonly target: DocV2NotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocV2NotificationWireGroup = {
  readonly groupKey: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly interventionKey: string;
  readonly kinds: readonly DocV2NotificationKind[];
  readonly count: number;
  readonly unreadCount: number;
  readonly latestAt: string;
  readonly readAt: string | null;
  readonly events: readonly DocV2NotificationWireEvent[];
};

export type DocV2NotificationListWire = {
  readonly unreadCount: number;
  readonly groups: readonly DocV2NotificationWireGroup[];
};
