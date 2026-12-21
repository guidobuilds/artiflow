export type NotificationKind =
  "invitation" | "mention" | "assignment" | "reply" | "suggestion" | "decision" | "interruption";

export type NotificationSurface = "web" | "mcp" | "plugin" | "api";

export type NotificationTarget = {
  tabId?: string;
  commentId?: string;
  suggestionId?: string;
  generationSessionId?: string;
  shareId?: string;
  nodeId?: string;
  sectionNodeId?: string;
};

export type NotificationEvent = {
  id: string;
  kind: NotificationKind;
  actorId: string | null;
  actorKind: "person" | "agent";
  actorName: string | null;
  surface: NotificationSurface;
  target: NotificationTarget;
  createdAt: string;
  readAt: string | null;
};

export type NotificationGroup = {
  groupKey: string;
  artifactId: string;
  artifactTitle: string;
  interventionKey: string;
  kinds: NotificationKind[];
  count: number;
  unreadCount: number;
  latestAt: string;
  readAt: string | null;
  events: NotificationEvent[];
};

export type NotificationList = {
  unreadCount: number;
  groups: NotificationGroup[];
};

const surfaceLabels: Record<NotificationSurface, string> = {
  web: "Web",
  mcp: "MCP",
  plugin: "Plugin",
  api: "API",
};

const kindLabels: Record<NotificationKind, string> = {
  invitation: "shared a document with you",
  mention: "mentioned you",
  assignment: "assigned you",
  reply: "replied",
  suggestion: "proposed a suggestion",
  decision: "decided a suggestion",
  interruption: "interrupted a generation",
};

export const notificationKindLabel = (kind: NotificationKind): string => kindLabels[kind];

export const notificationActorLabel = (
  event: Pick<NotificationEvent, "actorName" | "actorKind" | "surface">,
): string => {
  const surface = surfaceLabels[event.surface];
  if (event.actorName === null || event.actorName === "")
    return event.actorKind === "agent" ? `An agent (${surface})` : surface;
  return `${event.actorName} (${surface})`;
};

export const notificationGroupSummary = (group: Pick<NotificationGroup, "events" | "kinds">): string => {
  const actors = [...new Set(group.events.map(notificationActorLabel))];
  const lead = actors.slice(0, 2).join(", ");
  const rest = actors.length > 2 ? ` +${actors.length - 2}` : "";
  const actions = [...new Set(group.kinds.map(notificationKindLabel))];
  return `${lead}${rest} ${actions.join(", ")}`;
};

export const fetchNotifications = async (signal?: AbortSignal): Promise<NotificationList> => {
  const response = await fetch("/api/notifications", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    cache: "no-store",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`notifications_unavailable_${response.status}`);
  return (await response.json()) as NotificationList;
};

export const markNotificationsRead = async (input: { ids?: string[]; all?: boolean }): Promise<{ read: number }> => {
  const response = await fetch("/api/notifications/read", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`notifications_read_failed_${response.status}`);
  return (await response.json()) as { read: number };
};
