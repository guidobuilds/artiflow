export const COLLAB_PATH = "/api/collab";
export const COLLAB_MAIN_TAB = "main";
export const PRESENCE_PALETTE = [
  "#2f6fd0",
  "#d0475f",
  "#2f9e6b",
  "#a45bd8",
  "#c47d15",
  "#1f8fa8",
  "#d15fa3",
  "#5b7a24",
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAB_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export const isArtifactId = (value: string): boolean => UUID_RE.test(value);

export const isCollabTabId = (value: string): boolean => TAB_RE.test(value);

export function collabBaseUrl(origin: string): string {
  const url = new URL(COLLAB_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const base = url.toString();
  return base.endsWith("/") ? base.slice(0, -1) : base;
}

export function collabRoomName(artifactId: string, tabId: string = COLLAB_MAIN_TAB): string {
  return tabId === COLLAB_MAIN_TAB ? artifactId : `${artifactId}/${tabId}`;
}

export function collabSocketUrl(origin: string, artifactId: string, tabId: string = COLLAB_MAIN_TAB): string {
  if (!isArtifactId(artifactId)) throw new Error("A collaboration socket needs a uuid artifact id.");
  if (!isCollabTabId(tabId)) throw new Error("A collaboration socket needs a valid tab id.");
  return `${collabBaseUrl(origin)}/${collabRoomName(artifactId, tabId)}`;
}

export function presenceColor(userId: string): string {
  let hash = FNV_OFFSET;
  for (let index = 0; index < userId.length; index += 1) {
    hash ^= userId.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return PRESENCE_PALETTE[hash % PRESENCE_PALETTE.length] as string;
}
