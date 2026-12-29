import { useQuery } from "@tanstack/react-query";
import { rendersDoc } from "@artiflow/domain/kinds";
import type { DocState } from "@artiflow/domain/doc";

import { listRevisions } from "../revisions/revisions-api.ts";
import { getDocument, isDocDocument } from "../lib/editor-api.ts";
import { listDocHistory } from "../doc/doc-api.ts";
import { docPinOptionsOf } from "../doc/doc-pin-options.ts";
import { listTabs } from "../lib/tabs-api.ts";
import { tabFromSearch } from "../lib/viewer-tabs.ts";
import { queryKeys } from "../query/keys.ts";
import { dayOf, MAIN_TAB, type VersionOption } from "./share-model.ts";

export type LoadState = "loading" | "ready" | "error";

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

const loadStateOf = (query: { data?: { ok: boolean } | undefined; isError: boolean }): LoadState =>
  query.data?.ok === true ? "ready" : query.data !== undefined || query.isError ? "error" : "loading";

export function useShareableContent({
  artifactId,
  kind,
  currentTabId,
}: {
  artifactId: string;
  kind: string;
  currentTabId?: string;
}) {
  const markdown = rendersDoc(kind);
  const revisionQuery = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
  });
  const tabsQuery = useQuery({
    queryKey: ["artifact-tabs", artifactId],
    queryFn: () => listTabs(artifactId),
    enabled: markdown,
  });
  const documentQuery = useQuery({
    queryKey: queryKeys.artifact.document(artifactId),
    queryFn: () => getDocument(artifactId),
    staleTime: 0,
    enabled: markdown,
  });
  const historyQuery = useQuery({
    queryKey: queryKeys.artifact.docHistory(artifactId),
    queryFn: () => listDocHistory(artifactId),
    staleTime: 0,
    enabled: markdown,
  });
  const docDocument =
    documentQuery.data?.ok === true && isDocDocument(documentQuery.data.value) ? documentQuery.data.value : null;
  const doc = markdown && docDocument !== null;
  const docHistoryEntries = historyQuery.data?.ok === true ? historyQuery.data.entries : [];
  const revisions = revisionQuery.data?.ok === true ? revisionQuery.data.value : [];
  const versions: VersionOption[] = doc
    ? docPinOptionsOf(docHistoryEntries, (iso) => dayOf(iso))
    : revisions.map((revision) => ({
        value: revision.id,
        label: `Version ${revision.number} · ${dayOf(revision.createdAt)}`,
        short: `version ${revision.number}`,
      }));
  const documentState = markdown ? loadStateOf(documentQuery) : "ready";
  const versionsState =
    documentState !== "ready" ? documentState : doc ? loadStateOf(historyQuery) : loadStateOf(revisionQuery);

  const listedTabs = tabsQuery.data?.ok === true ? tabsQuery.data.value.tabs : [];
  const ordered = [...listedTabs].sort(
    (left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId),
  );
  const knownTabs = ordered.some((tab) => tab.tabId === MAIN_TAB)
    ? ordered.map(({ tabId, name }) => ({ tabId, name }))
    : [{ tabId: MAIN_TAB, name: "Main" }, ...ordered.map(({ tabId, name }) => ({ tabId, name }))];
  const tabNameOf = (tabId: string): string => {
    const name = knownTabs.find((tab) => tab.tabId === tabId)?.name.trim() ?? "";
    return name !== "" ? name : tabId === MAIN_TAB ? "Main" : tabId;
  };
  const wantedTabId =
    currentTabId ?? (typeof window === "undefined" ? MAIN_TAB : tabFromSearch(window.location.search));
  const initialTabId = markdown && knownTabs.some((tab) => tab.tabId === wantedTabId) ? wantedTabId : MAIN_TAB;

  return {
    doc,
    docEmpty: docDocument !== null && documentLooksEmpty(docDocument.doc),
    versions,
    versionsState,
    tabsState: markdown ? loadStateOf(tabsQuery) : ("ready" as LoadState),
    retryTabs: () => void tabsQuery.refetch(),
    retryVersions: () => {
      if (markdown) void documentQuery.refetch();
      if (markdown) void historyQuery.refetch();
      void revisionQuery.refetch();
    },
    knownTabs: knownTabs.map((tab) => ({ tabId: tab.tabId, name: tabNameOf(tab.tabId) })),
    tabNameOf,
    initialTabId,
  };
}

export type ShareableContent = ReturnType<typeof useShareableContent>;
