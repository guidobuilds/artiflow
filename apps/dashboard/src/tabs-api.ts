import { manageRequest } from "./auth-client.ts";
import { isTabId, type DocumentTab } from "./viewer-tabs.ts";

export type TabSummary = DocumentTab & { publishedSeq: number; currentRevisionId: string | null };

export type TabList = { artifactId: string; tabs: TabSummary[] };

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const sequence = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const tabOf = (value: unknown): TabSummary | null => {
  if (
    !record(value) ||
    typeof value.tabId !== "string" ||
    !isTabId(value.tabId) ||
    typeof value.name !== "string" ||
    !sequence(value.position) ||
    !sequence(value.publishedSeq)
  )
    return null;
  const revision = value.currentRevisionId;
  if (revision !== null && typeof revision !== "string") return null;
  return {
    tabId: value.tabId,
    name: value.name,
    position: value.position as number,
    publishedSeq: value.publishedSeq as number,
    currentRevisionId: revision,
  };
};

export function parseTabList(value: unknown): TabList | null {
  if (!record(value) || typeof value.artifactId !== "string" || !Array.isArray(value.tabs)) return null;
  const tabs = value.tabs.map(tabOf);
  return tabs.every((tab) => tab !== null) ? { artifactId: value.artifactId, tabs: tabs as TabSummary[] } : null;
}

const path = (id: string): string => `/api/artifacts/${encodeURIComponent(id)}/tabs`;

export const listTabs = (id: string) => manageRequest(path(id), "GET", parseTabList);
