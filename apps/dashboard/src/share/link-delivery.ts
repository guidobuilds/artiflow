import type { PublicLinkRow } from "../lib/auth-client.ts";

export const tabsOfLink = (link: PublicLinkRow): string[] | null => (Array.isArray(link.tabs) ? link.tabs : null);
export const isPinned = (link: PublicLinkRow): boolean =>
  link.pinnedRevisionId !== null ||
  link.pinnedRevisionNumber !== null ||
  (link.pinnedRevisions != null && Object.keys(link.pinnedRevisions).length > 0);
export const pinnedLabel = (link: PublicLinkRow): string =>
  link.pinnedRevisionNumber === null ? "Pinned" : `Pinned v${link.pinnedRevisionNumber}`;
