import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";

import { pageIsEmpty } from "@/html/html-empty-page.ts";
import { getHtmlDocument } from "@/html/html-document-api.ts";
import { HTML_REFRESH_MS, htmlRefreshDecision, identityOf } from "@/html/html-refresh.ts";
import { viewHandoffOf, viewsHtmlInApp } from "@/html/html-surface.ts";
import { getArtifactDetail } from "@/lib/editor-api.ts";
import { queryKeys } from "@/query/keys.ts";
import { useLastGood } from "@/query/use-last-good.ts";

const LOADING_DOCUMENT = {
  revisionId: "",
  revisionNumber: 0,
  sha256: "",
  nonce: "",
  html: "",
  canComment: false,
};

export function usePageDocument({
  artifactId,
  revision,
  pinned,
  embed,
  navigate,
  client,
  draftHeld,
}: {
  artifactId: string;
  revision: string | null;
  pinned: boolean;
  embed: boolean;
  navigate: UseNavigateResult<string>;
  client: QueryClient;
  draftHeld: boolean;
}) {
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  const [liveKey, setLiveKey] = useState("live");
  const wasHidden = useRef(false);

  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => {
    if (!visible) {
      wasHidden.current = true;
      return;
    }
    if (!wasHidden.current || pinned) return;
    wasHidden.current = false;
    void client.invalidateQueries({ queryKey: queryKeys.artifact.detail(artifactId) });
  }, [artifactId, client, pinned, visible]);

  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
    refetchInterval: pinned || !visible ? false : HTML_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const detailValue = useLastGood(detail.data?.ok ? detail.data.value : null);
  const kind = detailValue === null ? null : (detailValue.kind ?? "");
  const handoff = kind === null ? null : viewHandoffOf(kind, revision);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: handoff.to,
      params: { artifactId },
      search: embed ? { ...handoff.search, embed: "1" as const } : handoff.search,
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, embed, handoff, navigate]);

  const documentQuery = useQuery({
    queryKey: queryKeys.artifact.htmlDocument(artifactId, pinned ? revision : liveKey),
    queryFn: () => getHtmlDocument(artifactId, pinned ? revision : null),
    enabled: kind !== null && viewsHtmlInApp(kind),
    placeholderData: keepPreviousData,
  });
  const retainedLoaded = useLastGood(documentQuery.data?.ok ? documentQuery.data.value : null);
  const documentFailure = documentQuery.data !== undefined && !documentQuery.data.ok ? documentQuery.data : null;
  const loaded = documentFailure !== null && documentFailure.code === "revision_not_found" ? null : retainedLoaded;
  const latest = detailValue === null ? null : identityOf(detailValue.revision);
  const seen = loaded === null ? null : identityOf(loaded);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const decision = htmlRefreshDecision({ pinned, seen, next: latest, draftHasText: draftHeld });
  const reloadKey =
    decision === "reload" && latest !== null
      ? `${latest.revisionNumber}:${latest.sha256}:${detail.dataUpdatedAt}`
      : liveKey;
  if (decision === "reload" && reloadKey !== liveKey) setLiveKey(reloadKey);
  const value = loaded ?? LOADING_DOCUMENT;
  const empty = useMemo(
    () => (loaded === null ? false : pageIsEmpty(value.html, value.nonce)),
    [loaded, value.html, value.nonce],
  );

  return {
    revisionRef,
    detail,
    detailValue,
    kind,
    handoff,
    documentQuery,
    loaded,
    loadedRef,
    seenRef,
    latestRef,
    decision,
    liveKey,
    value,
    empty,
  };
}
