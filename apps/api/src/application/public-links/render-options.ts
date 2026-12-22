import type { DocState } from "@artiflow/domain/doc";

import { docAssetDigests } from "./assets.ts";
import { isRecord, type NormalizedLink } from "./link.ts";
import { resolvePublicLinkTab, type PublicTabResult, type ResolveTabDeps } from "./resolve-tab.ts";

const collectDocNodeIds = (doc: unknown, into: Set<string>): void => {
  if (!isRecord(doc)) return;
  if (isRecord(doc.doc)) {
    collectDocNodeIds(doc.doc, into);
    return;
  }
  const attrs = isRecord(doc.attrs) ? doc.attrs : null;
  if (attrs !== null && typeof attrs.nodeId === "string") into.add(attrs.nodeId);
  if (Array.isArray(doc.content)) for (const child of doc.content) collectDocNodeIds(child, into);
};

export type PublicDocRenderOptions = {
  tabId: string;
  resolveImage: (image: { sha256: string }) => { kind: "authorized"; src: string } | { kind: "unavailable" };
  resolveInternalRef: (ref: { targetNodeId: string }) => { kind: "link"; href: string } | { kind: "out-of-scope" };
  resolveLink: (linkRef: { href: string }) => { kind: "link"; href?: string } | { kind: "plain" };
  tabs: readonly { tabId: string; state: DocState }[];
  allowedTabIds: readonly string[];
};

export type PublicRenderHrefOptions = {
  baseHref?: string;
  assetHref?: (sha256: string) => string;
};

export type PublicResolvedTabs = {
  readonly tabs: { tabId: string; state: DocState }[];
  readonly nodeOwner: Map<string, string>;
  readonly assets: Set<string>;
};

export async function publicResolvedTabsOf(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  selectedTab: string,
  selectedResult: Extract<PublicTabResult, { ok: true }>,
): Promise<PublicResolvedTabs> {
  const nodeOwner = new Map<string, string>();
  const assets = new Set<string>();
  const tabs: { tabId: string; state: DocState }[] = [];
  for (const tabId of link.allowedTabs) {
    const result =
      tabId === selectedTab ? selectedResult : await resolvePublicLinkTab(deps, link, tabId, { readBytes: true });
    if (!result.ok || result.formatVersion !== 2 || result.doc === undefined) continue;
    tabs.push({ tabId, state: result.doc });
    const nodeIds = new Set<string>();
    collectDocNodeIds(result.doc, nodeIds);
    for (const nodeId of nodeIds) nodeOwner.set(nodeId, tabId);
    for (const digest of docAssetDigests(result.doc)) assets.add(digest);
  }
  return { tabs, nodeOwner, assets };
}

export async function publicRenderOptionsOf(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  token: string,
  selectedTab: string,
  selectedResult: Extract<PublicTabResult, { ok: true }>,
  hrefs: PublicRenderHrefOptions = {},
): Promise<PublicDocRenderOptions> {
  const { tabs, nodeOwner, assets } = await publicResolvedTabsOf(deps, link, selectedTab, selectedResult);
  const base = hrefs.baseHref ?? `/share/${encodeURIComponent(token)}`;
  const tabHref = (owner: string): string => `${base}${base.includes("?") ? "&" : "?"}tab=${encodeURIComponent(owner)}`;
  return {
    tabId: selectedTab,
    resolveImage: (image) => {
      if (!assets.has(image.sha256)) return { kind: "unavailable" };
      const src =
        hrefs.assetHref === undefined
          ? `/artifact/${link.artifactId}/asset/${image.sha256}?token=${encodeURIComponent(token)}`
          : hrefs.assetHref(image.sha256);
      return { kind: "authorized", src };
    },
    resolveInternalRef: (ref) => {
      const owner = nodeOwner.get(ref.targetNodeId);
      if (owner === undefined) return { kind: "out-of-scope" };
      const href = owner === selectedTab ? `#${ref.targetNodeId}` : `${tabHref(owner)}#${ref.targetNodeId}`;
      return { kind: "link", href };
    },
    resolveLink: (linkRef) => {
      if (!linkRef.href.startsWith("#n_")) return { kind: "link" };
      const nodeId = linkRef.href.slice(1);
      const owner = nodeOwner.get(nodeId);
      if (owner === undefined) return { kind: "plain" };
      if (owner === selectedTab) return { kind: "link", href: `#${nodeId}` };
      return { kind: "link", href: `${tabHref(owner)}#${nodeId}` };
    },
    tabs,
    allowedTabIds: link.allowedTabs,
  };
}
