export type DocumentTab = { tabId: string; name: string; position: number };

export type TabWithRevision = { tabId: string; currentRevisionId: string | null };

export const tabRevisionIdOf = (tabs: readonly TabWithRevision[], tabId: string): string | null =>
  tabs.find((tab) => tab.tabId === tabId)?.currentRevisionId ?? null;

export type ExportFormat = "markdown" | "docx" | "html" | "text" | "pdf";

export const DEFAULT_TAB_ID = "main";

const TAB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const EXPORT_OFFERINGS: readonly { format: ExportFormat; label: string }[] = [
  { format: "markdown", label: "Markdown" },
  { format: "docx", label: "Word document (.docx)" },
  { format: "html", label: "HTML document (.html)" },
  { format: "text", label: "Plain text (.txt)" },
  { format: "pdf", label: "PDF" },
];

export const isTabId = (value: string): boolean => TAB_ID_RE.test(value);

const tabOrDefault = (value: string | null): string => (value !== null && isTabId(value) ? value : DEFAULT_TAB_ID);

export function tabFromSearch(search: string): string {
  return tabOrDefault(new URLSearchParams(search).get("tab"));
}

export function withTab(search: string, tabId: string): string {
  const params = new URLSearchParams(search);
  params.set("tab", tabOrDefault(tabId));
  return `?${params.toString()}`;
}

export function exportUrl(artifactId: string, format: ExportFormat, tabId: string = DEFAULT_TAB_ID): string {
  const params = new URLSearchParams({ format, tabId: tabOrDefault(tabId) });
  return `/api/artifacts/${encodeURIComponent(artifactId)}/export?${params.toString()}`;
}

export function tabLabel(tab: { tabId: string; name: string; position?: number }): string {
  const name = tab.name.trim();
  if (name !== "") return name;
  return tab.tabId === DEFAULT_TAB_ID ? "Main" : `Tab ${(tab.position ?? 0) + 1}`;
}

export type MoveDirection = "left" | "right";

export const FALLBACK_TAB_ID = "tab";

const TAB_ID_MAX = 32;

const collapsed = (raw: string): string =>
  raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, TAB_ID_MAX);

export function newTabId(name: string): string {
  const slug = collapsed(name).replace(/[^a-z0-9]+$/, "");
  return isTabId(slug) ? slug : FALLBACK_TAB_ID;
}

export function orderAfterMove(tabIds: readonly string[], tabId: string, direction: MoveDirection): string[] {
  const next = [...tabIds];
  const from = next.indexOf(tabId);
  if (from === -1) return next;
  const to = direction === "left" ? from - 1 : from + 1;
  if (to < 0 || to >= next.length) return next;
  const moving = next[from] as string;
  next[from] = next[to] as string;
  next[to] = moving;
  return next;
}

export const canDeleteTab = (tab: { tabId: string }, tabCount: number): boolean =>
  tab.tabId !== DEFAULT_TAB_ID && tabCount > 1;

export const canRenameTab = (tab: { tabId: string }): boolean => isTabId(tab.tabId);
