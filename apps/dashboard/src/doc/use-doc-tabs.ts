import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useRef } from "react";

import type { DocState } from "@artiflow/domain/doc";
import { docOutline } from "@artiflow/domain/doc-navigation";

import { getDocument, isDocDocument } from "../lib/editor-api.ts";
import { listTabs } from "../lib/tabs-api.ts";
import { DEFAULT_TAB_ID, tabLabel } from "../lib/viewer-tabs.ts";
import { docOutlineWithReservationLabels, type DocReservationInfo } from "./doc-reservations.ts";
import type { DocOutlineTab, DocReferenceEntry } from "./doc-side-panel.tsx";
import { queryKeys } from "@/query/keys.ts";

export type DocTabsInput = {
  artifactId: string;
  embed: boolean;
  tabId: string;
  pendingReservations: DocReservationInfo[];
  localState: DocState;
};

export function useDocTabs({ artifactId, embed, tabId, pendingReservations, localState }: DocTabsInput) {
  const tabsQuery = useQuery({
    queryKey: queryKeys.artifact.tabs(artifactId),
    queryFn: () => listTabs(artifactId),
    enabled: !embed,
  });
  const listedTabs = tabsQuery.data?.ok ? tabsQuery.data.value.tabs : [];
  const otherTabs = listedTabs.filter((tab) => tab.tabId !== tabId);
  const otherTabDocuments = useQueries({
    queries: otherTabs.map((tab) => ({
      queryKey: queryKeys.artifact.document(artifactId, tab.tabId),
      queryFn: () => getDocument(artifactId, tab.tabId),
      staleTime: 30_000,
      retry: false,
      enabled: !embed,
    })),
  });
  const otherTabSignature = otherTabDocuments
    .map((result) =>
      result.data !== undefined && result.data.ok && isDocDocument(result.data.value) ? result.data.value.seq : "x",
    )
    .join(",");
  const otherTabStates = useMemo(() => {
    const out: { tabId: string; state: DocState }[] = [];
    otherTabs.forEach((tab, index) => {
      const result = otherTabDocuments[index]?.data;
      if (result !== undefined && result.ok && isDocDocument(result.value)) {
        out.push({ tabId: tab.tabId, state: result.value.doc });
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listedTabs, otherTabSignature, tabId]);
  const tabsWithState = useCallback(
    (current: DocState): { tabId: string; state: DocState }[] => {
      const entries: { tabId: string; state: DocState }[] = [{ tabId, state: current }];
      for (const entry of otherTabStates) {
        if (entry.tabId !== tabId) entries.push(entry);
      }
      if (listedTabs.length === 0) return entries;
      const byId = new Map(entries.map((entry) => [entry.tabId, entry]));
      return listedTabs
        .map((tab) => byId.get(tab.tabId))
        .filter((entry): entry is { tabId: string; state: DocState } => entry !== undefined);
    },
    [listedTabs, otherTabStates, tabId],
  );
  const tabsWithStateRef = useRef(tabsWithState);
  tabsWithStateRef.current = tabsWithState;
  const currentOutline = useMemo(
    () => docOutlineWithReservationLabels(docOutline(localState), pendingReservations),
    [localState, pendingReservations],
  );
  const outlineTabs: DocOutlineTab[] = useMemo(() => {
    if (listedTabs.length <= 1) {
      return [{ tabId, label: tabId === DEFAULT_TAB_ID ? "Main" : "Tab", active: true, entries: currentOutline }];
    }
    return listedTabs.map((tab) => {
      if (tab.tabId === tabId) {
        return { tabId: tab.tabId, label: tabLabel(tab), active: true, entries: currentOutline };
      }
      const other = otherTabStates.find((entry) => entry.tabId === tab.tabId);
      return {
        tabId: tab.tabId,
        label: tabLabel(tab),
        active: false,
        entries: other === undefined ? [] : docOutline(other.state),
      };
    });
  }, [currentOutline, listedTabs, otherTabStates, tabId]);
  const referenceEntries: DocReferenceEntry[] = useMemo(() => {
    const entries: DocReferenceEntry[] = [];
    for (const tab of outlineTabs) {
      for (const entry of tab.entries) {
        entries.push({
          nodeId: entry.nodeId,
          title: entry.title,
          level: entry.level,
          tabId: tab.tabId,
          tabLabel: tab.label,
          active: tab.active,
        });
      }
    }
    return entries;
  }, [outlineTabs]);
  const referenceEntriesRef = useRef<DocReferenceEntry[]>([]);
  referenceEntriesRef.current = referenceEntries;

  return { listedTabs, tabsWithStateRef, currentOutline, outlineTabs, referenceEntries, referenceEntriesRef };
}
