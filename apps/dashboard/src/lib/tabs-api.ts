import { manageRequest } from "./auth-client.ts";
import { isTabId, type DocumentTab } from "./viewer-tabs.ts";

export type TabSummary = DocumentTab & { publishedSeq: number; currentRevisionId: string | null };

export type TabList = { artifactId: string; tabs: TabSummary[] };

export type TabTrash = {
  id: string;
  tabId: string;
  name: string;
  position: number;
  formatVersion: number;
  seq: number;
  deletedAt: string;
};

export type TabTrashList = { artifactId: string; tabs: TabTrash[] };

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
const oneTabPath = (id: string, tabId: string): string => `${path(id)}/${encodeURIComponent(tabId)}`;

const tabResponse = (body: unknown): TabSummary | null =>
  record(body) && typeof body.artifactId === "string" ? tabOf(body.tab) : null;

const deletedTab = (body: unknown): string | null =>
  record(body) && typeof body.artifactId === "string" && typeof body.tabId === "string" && isTabId(body.tabId)
    ? body.tabId
    : null;

const trashOf = (value: unknown): TabTrash | null => {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    typeof value.tabId !== "string" ||
    !isTabId(value.tabId) ||
    typeof value.name !== "string" ||
    typeof value.position !== "number" ||
    typeof value.formatVersion !== "number" ||
    typeof value.seq !== "number" ||
    typeof value.deletedAt !== "string"
  )
    return null;
  return {
    id: value.id,
    tabId: value.tabId,
    name: value.name,
    position: value.position,
    formatVersion: value.formatVersion,
    seq: value.seq,
    deletedAt: value.deletedAt,
  };
};

export function parseTabTrashList(value: unknown): TabTrashList | null {
  if (!record(value) || typeof value.artifactId !== "string" || !Array.isArray(value.tabs)) return null;
  const tabs = value.tabs.map(trashOf);
  return tabs.every((tab) => tab !== null) ? { artifactId: value.artifactId, tabs: tabs as TabTrash[] } : null;
}

export type CreateTabInput = { tabId: string; name: string; position?: number };

const TAB_MESSAGES: Readonly<Record<string, string>> = {
  tab_exists: "A tab with that name already exists. Pick a different name.",
  tab_id_invalid: "That name cannot become a tab id. Use lower-case letters, numbers, dashes or underscores.",
  tab_name_invalid: "Enter a tab name of up to 64 characters.",
  tab_position_invalid: "That position was refused. Reload the document and try again.",
  tab_list_mismatch: "The tab list changed elsewhere. Reload the document and try again.",
  unknown_tab: "That tab no longer exists.",
  main_tab_is_fixed: "The main tab cannot be deleted.",
  last_tab_is_fixed: "A document keeps at least one tab.",
  wrong_kind: "Tabs are only managed on Markdown documents.",
  forbidden: "Read-only: you cannot change this document's tabs.",
  not_found: "This document is not yours, or it no longer exists.",
  trash_missing: "That deleted tab is no longer recoverable.",
  trash_id_invalid: "That deleted tab could not be found.",
  source_tab_has_no_draft: "This tab has no saved draft to copy.",
  tab_insert_raced: "The tab list changed elsewhere. Reload the document and try again.",
  tab_restore_raced: "The tab list changed elsewhere. Reload the document and try again.",
};

export const tabMessage = (code: string, fallback: string): string => TAB_MESSAGES[code] ?? fallback;

export const listTabs = (id: string) => manageRequest(path(id), "GET", parseTabList);

export const createTab = (id: string, input: CreateTabInput) => manageRequest(path(id), "POST", tabResponse, input);

export const renameTab = (id: string, tabId: string, name: string) =>
  manageRequest(oneTabPath(id, tabId), "PATCH", tabResponse, { name });

export const reorderTabs = (id: string, tabIds: readonly string[]) =>
  manageRequest(`${path(id)}/order`, "PUT", parseTabList, { tabIds: [...tabIds] });

export const deleteTab = (id: string, tabId: string) => manageRequest(oneTabPath(id, tabId), "DELETE", deletedTab);

export type DuplicateTabInput = { tabId?: string; name?: string; position?: number };

export const duplicateTab = (id: string, sourceTabId: string, input: DuplicateTabInput = {}) =>
  manageRequest(`${oneTabPath(id, sourceTabId)}/duplicate`, "POST", tabResponse, input);

export const listTabTrash = (id: string) => manageRequest(`${path(id)}/trash`, "GET", parseTabTrashList);

export const recoverTab = (id: string, trashId: string, input: { tabId?: string; name?: string } = {}) =>
  manageRequest(`${path(id)}/trash/${encodeURIComponent(trashId)}/restore`, "POST", tabResponse, input);
