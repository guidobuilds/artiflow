import { sha256HexOfUtf8 } from "./sha256.ts";

export const DOC_NOTIFICATION_KINDS = [
  "invitation",
  "mention",
  "assignment",
  "reply",
  "suggestion",
  "decision",
  "interruption",
] as const;
export type DocNotificationKind = (typeof DOC_NOTIFICATION_KINDS)[number];

export const DOC_NOTIFICATION_SURFACES = ["web", "mcp", "plugin", "api"] as const;
export type DocNotificationSurface = (typeof DOC_NOTIFICATION_SURFACES)[number];

export const DOC_NOTIFICATION_ACTOR_KINDS = ["person", "agent"] as const;
export type DocNotificationActorKind = (typeof DOC_NOTIFICATION_ACTOR_KINDS)[number];

export const DOC_NOTIFICATION_TARGET_KEYS = [
  "tabId",
  "commentId",
  "suggestionId",
  "generationSessionId",
  "shareId",
  "nodeId",
  "sectionNodeId",
] as const;
export type DocNotificationTargetKey = (typeof DOC_NOTIFICATION_TARGET_KEYS)[number];
export type DocNotificationTarget = Readonly<Partial<Record<DocNotificationTargetKey, string>>>;

export const DOC_NOTIFICATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
export const DOC_NOTIFICATION_DEDUPE_KEY_PATTERN = /^[0-9a-f]{64}$/;
export const DOC_NOTIFICATION_INTERVENTION_MAX_CHARS = 200;
export const DOC_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS = 260;

const TARGET_KEY_SET = new Set<string>(DOC_NOTIFICATION_TARGET_KEYS);

export const isDocNotificationKind = (value: unknown): value is DocNotificationKind =>
  typeof value === "string" && (DOC_NOTIFICATION_KINDS as readonly string[]).includes(value);

export const isDocNotificationSurface = (value: unknown): value is DocNotificationSurface =>
  typeof value === "string" && (DOC_NOTIFICATION_SURFACES as readonly string[]).includes(value);

export const isDocNotificationActorKind = (value: unknown): value is DocNotificationActorKind =>
  typeof value === "string" && (DOC_NOTIFICATION_ACTOR_KINDS as readonly string[]).includes(value);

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

export const validateDocNotificationInterventionKey = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > DOC_NOTIFICATION_INTERVENTION_KEY_MAX_CHARS) return null;
  for (const character of trimmed) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint < 0x20 || codePoint === 0x7f) return null;
  }
  return trimmed;
};

export const sanitizeDocNotificationTarget = (value: unknown): DocNotificationTarget | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  const clean: Partial<Record<DocNotificationTargetKey, string>> = {};
  for (const [key, entry] of entries) {
    if (!TARGET_KEY_SET.has(key)) return null;
    if (typeof entry !== "string" || !DOC_NOTIFICATION_ID_PATTERN.test(entry)) return null;
    clean[key as DocNotificationTargetKey] = entry;
  }
  return clean;
};

export const docNotificationDedupeKey = (input: {
  readonly recipientId: string;
  readonly kind: DocNotificationKind;
  readonly interventionKey: string;
  readonly eventKey: string;
}): string =>
  sha256HexOfUtf8(
    JSON.stringify([input.recipientId, input.kind, input.interventionKey, input.eventKey].map((part) => part)),
  );

export const docNotificationIsSelfAuthored = (input: {
  readonly kind: DocNotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocNotificationActorKind;
  readonly surface: DocNotificationSurface;
  readonly recipientId: string;
}): boolean => {
  if (input.actorId !== input.recipientId) return false;
  if (input.kind === "suggestion" || input.kind === "decision" || input.kind === "interruption")
    return input.actorKind === "person" && input.surface === "web";
  return true;
};

export type DocNotificationDraft = {
  readonly recipientId: string;
  readonly artifactId: string;
  readonly kind: DocNotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocNotificationActorKind;
  readonly surface: DocNotificationSurface;
  readonly interventionKey: string;
  readonly eventKey: string;
  readonly target?: DocNotificationTarget;
};

export type DocNotificationDraftValid = DocNotificationDraft & {
  readonly dedupeKey: string;
  readonly target: DocNotificationTarget;
};

const validDraftOf = (draft: DocNotificationDraft): DocNotificationDraftValid | null => {
  if (!DOC_NOTIFICATION_ID_PATTERN.test(draft.recipientId)) return null;
  if (!DOC_NOTIFICATION_ID_PATTERN.test(draft.artifactId)) return null;
  if (!isDocNotificationKind(draft.kind)) return null;
  if (!isDocNotificationSurface(draft.surface)) return null;
  if (!isDocNotificationActorKind(draft.actorKind)) return null;
  if (draft.actorId !== null && !DOC_NOTIFICATION_ID_PATTERN.test(draft.actorId)) return null;
  const interventionKey = validateDocNotificationInterventionKey(draft.interventionKey);
  if (interventionKey === null || interventionKey !== draft.interventionKey) return null;
  const eventKey = validateDocNotificationInterventionKey(draft.eventKey);
  if (eventKey === null) return null;
  const target = draft.target === undefined ? {} : sanitizeDocNotificationTarget(draft.target);
  if (target === null) return null;
  if (docNotificationIsSelfAuthored(draft)) return null;
  return {
    ...draft,
    target,
    dedupeKey: docNotificationDedupeKey({
      recipientId: draft.recipientId,
      kind: draft.kind,
      interventionKey: draft.interventionKey,
      eventKey: draft.eventKey,
    }),
  };
};

export const dedupeDocNotificationDrafts = (
  drafts: readonly DocNotificationDraft[],
): DocNotificationDraftValid[] => {
  const seen = new Set<string>();
  const out: DocNotificationDraftValid[] = [];
  for (const draft of drafts) {
    const valid = validDraftOf(draft);
    if (valid === null) continue;
    if (seen.has(valid.dedupeKey)) continue;
    seen.add(valid.dedupeKey);
    out.push(valid);
  }
  return out;
};

export type DocNotificationRowInput = {
  readonly id: string;
  readonly artifactId: string;
  readonly kind: DocNotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocNotificationActorKind;
  readonly surface: DocNotificationSurface;
  readonly interventionKey: string;
  readonly target: DocNotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocNotificationEvent = {
  readonly id: string;
  readonly kind: DocNotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocNotificationActorKind;
  readonly surface: DocNotificationSurface;
  readonly target: DocNotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocNotificationGroup = {
  readonly groupKey: string;
  readonly artifactId: string;
  readonly interventionKey: string;
  readonly kinds: readonly DocNotificationKind[];
  readonly count: number;
  readonly unreadCount: number;
  readonly latestAt: string;
  readonly readAt: string | null;
  readonly events: readonly DocNotificationEvent[];
};

export const docNotificationGroupKeyOf = (row: { readonly artifactId: string; readonly interventionKey: string }) =>
  `${row.artifactId}\u0000${row.interventionKey}`;

const compareNotificationsDesc = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
): number => {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
};

export const groupDocNotifications = (rows: readonly DocNotificationRowInput[]): DocNotificationGroup[] => {
  const buckets = new Map<
    string,
    { artifactId: string; interventionKey: string; events: DocNotificationEvent[]; kinds: Set<DocNotificationKind> }
  >();
  for (const row of rows) {
    const groupKey = docNotificationGroupKeyOf(row);
    const bucket = buckets.get(groupKey) ?? {
      artifactId: row.artifactId,
      interventionKey: row.interventionKey,
      events: [],
      kinds: new Set<DocNotificationKind>(),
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
  const groups: DocNotificationGroup[] = [];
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

export const visibleDocNotifications = <T extends { readonly artifactId: string }>(
  rows: readonly T[],
  readable: (artifactId: string) => boolean,
): T[] => rows.filter((row) => readable(row.artifactId));

export type DocNotificationWireEvent = {
  readonly id: string;
  readonly kind: DocNotificationKind;
  readonly actorId: string | null;
  readonly actorKind: DocNotificationActorKind;
  readonly actorName: string | null;
  readonly surface: DocNotificationSurface;
  readonly target: DocNotificationTarget;
  readonly createdAt: string;
  readonly readAt: string | null;
};

export type DocNotificationWireGroup = {
  readonly groupKey: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly interventionKey: string;
  readonly kinds: readonly DocNotificationKind[];
  readonly count: number;
  readonly unreadCount: number;
  readonly latestAt: string;
  readonly readAt: string | null;
  readonly events: readonly DocNotificationWireEvent[];
};

export type DocNotificationListWire = {
  readonly unreadCount: number;
  readonly groups: readonly DocNotificationWireGroup[];
};
