import { useQuery } from "@tanstack/react-query";
import type { DocState } from "@artiflow/domain/doc";

import { listRevisions } from "../revisions/revisions-api.ts";
import { getDocument, isDocDocument } from "../lib/editor-api.ts";
import { listDocHistory } from "../doc/doc-api.ts";
import { docPinOptionsOf } from "../doc/doc-pin-options.ts";
import { listTabs } from "../lib/tabs-api.ts";
import { tabFromSearch } from "../lib/viewer-tabs.ts";
import { queryKeys } from "../query/keys.ts";

export const dayOf = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "date unknown");

const textOfDocNode = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const value = node as { text?: unknown; content?: unknown };
  if (typeof value.text === "string") return value.text;
  if (!Array.isArray(value.content)) return "";
  return value.content.map(textOfDocNode).join(" ");
};

const documentLooksEmpty = (state: DocState): boolean => {
  const text = textOfDocNode(state.doc).replace(/\s+/g, " ").trim();
  return text.length === 0 || text === "Untitled document";
};

export function useShareableContent({
  artifactId,
  currentTabId,
  tabsOffered,
}: {
  artifactId: string;
  currentTabId?: string;
  tabsOffered: boolean;
}) {
  const revisionQuery = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
  });
  const tabsQuery = useQuery({
    queryKey: ["artifact-tabs", artifactId],
    queryFn: () => listTabs(artifactId),
    enabled: tabsOffered,
  });
  const revisions = revisionQuery.data?.ok === true ? revisionQuery.data.value : [];
  const documentQuery = useQuery({
    queryKey: queryKeys.artifact.document(artifactId),
    queryFn: () => getDocument(artifactId),
    staleTime: 0,
  });
  const historyQuery = useQuery({
    queryKey: queryKeys.artifact.docHistory(artifactId),
    queryFn: () => listDocHistory(artifactId),
    staleTime: 0,
  });
  const docDocument =
    documentQuery.data?.ok === true && isDocDocument(documentQuery.data.value) ? documentQuery.data.value : null;
  const doc = docDocument !== null;
  const docHistoryEntries = historyQuery.data?.ok === true ? historyQuery.data.entries : [];
  const docPinOptions = doc ? docPinOptionsOf(docHistoryEntries, dayOf) : [];
  const docEmpty = docDocument !== null && documentLooksEmpty(docDocument.doc);
  const listedTabs = tabsQuery.data?.ok === true ? tabsQuery.data.value.tabs : [];
  const knownTabs =
    listedTabs.length === 0
      ? [{ tabId: "main", name: "Main", position: 0, publishedSeq: 0, currentRevisionId: null }]
      : listedTabs.some((tab) => tab.tabId === "main")
        ? [...listedTabs].sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId))
        : [
            { tabId: "main", name: "Main", position: 0, publishedSeq: 0, currentRevisionId: null },
            ...listedTabs.map((tab) => ({ ...tab, position: tab.position + 1 })),
          ];
  const knownTabIds = knownTabs.map((tab) => tab.tabId);
  const tabNameOf = (tabId: string): string => {
    const found = knownTabs.find((tab) => tab.tabId === tabId);
    if (found !== undefined) return found.name.trim() === "" ? (tabId === "main" ? "Main" : tabId) : found.name;
    return tabId === "main" ? "Main" : tabId;
  };
  const initialTabId = currentTabId ?? (typeof window === "undefined" ? "main" : tabFromSearch(window.location.search));

  return { revisions, doc, docPinOptions, docEmpty, knownTabs, knownTabIds, tabNameOf, initialTabId };
}
