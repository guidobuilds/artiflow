export type DocumentTab = { tabId: string; name: string; position: number };

export type ExportFormat = "markdown" | "docx" | "pdf";

export const DEFAULT_TAB_ID = "main";

const TAB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const EXPORT_OFFERINGS: readonly { format: ExportFormat; label: string }[] = [
  { format: "markdown", label: "Markdown" },
  { format: "docx", label: "Word document (.docx)" },
  { format: "pdf", label: "PDF" },
];

export const isTabId = (value: string): boolean => TAB_ID_RE.test(value);

const tabOrDefault = (value: string | null): string =>
  value !== null && isTabId(value) ? value : DEFAULT_TAB_ID;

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
