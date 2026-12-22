import { createHash, randomBytes } from "node:crypto";

import type { DocState } from "@artiflow/domain/doc";

import type { PublicLinkRow } from "../../adapters/postgres/public-links.ts";
import { MAIN_TAB_ID, isTabId } from "../documents/service.ts";

const TOKEN_BYTES = 32;
export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function hashLinkToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateLinkToken(): { token: string; tokenHash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashLinkToken(token) };
}

export type PublicLinkState = "live" | "link" | "missing";

export function publicLinkState(
  row: { revokedAt?: Date | null; renewed?: boolean | null; deletedAt?: Date | null } | undefined,
): PublicLinkState {
  if (row === undefined) return "missing";
  if ((row.revokedAt !== null && row.revokedAt !== undefined) || row.renewed === true) return "link";
  if (row.deletedAt !== null && row.deletedAt !== undefined) return "missing";
  return "live";
}

export type PreviewDocOverride = {
  tabs: Record<string, DocState>;
  label: string;
  createdAt: Date | null;
};

export type NormalizedLink = {
  row: PublicLinkRow;
  previewDoc?: PreviewDocOverride | null;
  artifactId: string;
  ownerId: string | null;
  title: string | null;
  kind: string;
  showComments: boolean;
  downloads: boolean;
  showGeneration: boolean;
  tabs: readonly string[] | null;
  allowedTabs: readonly string[];
  pinnedRevisions: Record<string, string> | null;
  pinnedRevisionId: string | null;
  pinnedTitle: string | null;
  pinned: boolean;
  ownerStatus: string | null;
  state: PublicLinkState;
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const normalizeTabs = (value: unknown): string[] | null => {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tabs: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !isTabId(entry) || seen.has(entry)) continue;
    seen.add(entry);
    tabs.push(entry);
  }
  return tabs;
};

export const normalizePinnedRevisions = (
  value: unknown,
  pinnedRevisionId: string | null,
): Record<string, string> | null => {
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(
      (entry): entry is [string, string] => isTabId(entry[0]) && typeof entry[1] === "string" && entry[1].length > 0,
    );
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  if (typeof pinnedRevisionId === "string" && pinnedRevisionId.length > 0) return { main: pinnedRevisionId };
  return null;
};

export function normalizedLinkOf(row: PublicLinkRow): NormalizedLink {
  const tabs = normalizeTabs(row.tabs);
  const allowedTabs = tabs === null ? [MAIN_TAB_ID] : tabs;
  const pinnedRevisionId =
    typeof row.pinnedRevisionId === "string" && row.pinnedRevisionId.length > 0 ? row.pinnedRevisionId : null;
  const pinnedRevisions = normalizePinnedRevisions(row.pinnedRevisions, pinnedRevisionId);
  const pinned = pinnedRevisions !== null && Object.keys(pinnedRevisions).length > 0;
  const pinnedTitle =
    pinned && typeof row.pinnedTitle === "string" && row.pinnedTitle.length > 0 ? row.pinnedTitle : null;
  return {
    row,
    artifactId: row.artifactId ?? "",
    ownerId: row.ownerId ?? null,
    title: pinnedTitle ?? row.title ?? null,
    kind: row.kind ?? "doc",
    showComments: row.showComments === true,
    downloads: row.downloads === true,
    showGeneration: row.showGeneration !== false,
    tabs,
    allowedTabs,
    pinnedRevisions,
    pinnedRevisionId,
    pinnedTitle,
    pinned,
    ownerStatus: typeof row.ownerStatus === "string" ? row.ownerStatus : null,
    state: publicLinkState(row),
  };
}

export type PublicTabSelection = { ok: true; tabId: string } | { ok: false; reason: "invalid" | "not_found" };

export function selectPublicTab(link: NormalizedLink, raw: unknown): PublicTabSelection {
  const value = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  if (value === undefined) {
    const fallback = link.allowedTabs[0];
    return fallback === undefined ? { ok: false, reason: "not_found" } : { ok: true, tabId: fallback };
  }
  if (!isTabId(value)) return { ok: false, reason: "invalid" };
  if (!link.allowedTabs.includes(value)) return { ok: false, reason: "not_found" };
  return { ok: true, tabId: value };
}

export function tabAllowedByLink(link: NormalizedLink, tabId: string): boolean {
  return link.allowedTabs.includes(tabId);
}

export const publicLinkSignature = (link: NormalizedLink): string =>
  JSON.stringify({
    state: link.state,
    artifactId: link.artifactId,
    tabs: link.allowedTabs,
    pinned: link.pinned,
    pinnedRevisions: link.pinnedRevisions,
    downloads: link.downloads,
    showGeneration: link.showGeneration,
  });
