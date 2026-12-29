import { acceptsComments, editsDocumentInApp, rendersDoc, rendersScene } from "@artiflow/domain/kinds";

import type { CreateLinkInput, LinkPatch, PublicLinkRow } from "../lib/auth-client.ts";
import { DOC_CURRENT_VERSION } from "../doc/doc-pin-options.ts";

export const MAIN_TAB = "main";
export const KEEP_PIN = "keep";
export const LINK_NAME_MAX = 80;
export const PUBLIC_NOTICE = "Anyone with this link can view, without an account.";

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

export const dayOf = (iso: string, now: Date = new Date()): string => {
  const match = DAY.exec(iso);
  if (match === null) return "date unknown";
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(date.getUTCFullYear() === now.getUTCFullYear() ? {} : { year: "numeric" }),
  }).format(date);
};

export type LinkCapabilities = { tabs: boolean; downloads: boolean; comments: boolean };

export const linkCapabilitiesOf = (kind: string): LinkCapabilities => ({
  tabs: rendersDoc(kind),
  downloads: editsDocumentInApp(kind),
  comments: acceptsComments(kind) && !rendersScene(kind),
});

export type LinkContent = { mode: "live" } | { mode: "keep" } | { mode: "version"; versionId: string };

export type LinkDraft = {
  name: string;
  tabs: string[];
  content: LinkContent;
  downloads: boolean;
  comments: boolean;
};

export type VersionOption = { value: string; label: string; short: string };

const LIVE: LinkContent = { mode: "live" };

export const defaultLinkDraft = (tabId: string): LinkDraft => ({
  name: "",
  tabs: [tabId],
  content: LIVE,
  downloads: false,
  comments: false,
});

export const isLegacyLink = (link: PublicLinkRow): boolean => !Array.isArray(link.tabs);

export const tabsOfLink = (link: PublicLinkRow): string[] =>
  Array.isArray(link.tabs) && link.tabs.length > 0 ? link.tabs : [MAIN_TAB];

export const isPinnedLink = (link: PublicLinkRow): boolean =>
  link.pinnedRevisionId !== null ||
  link.pinnedRevisionNumber !== null ||
  (link.pinnedRevisions !== null && link.pinnedRevisions !== undefined && Object.keys(link.pinnedRevisions).length > 0);

export const activeLinksOf = (links: readonly PublicLinkRow[]): PublicLinkRow[] =>
  links.filter((link) => link.revokedLabel === null);

export const draftOfLink = (link: PublicLinkRow, can: LinkCapabilities): LinkDraft => {
  const pinned = isPinnedLink(link);
  return {
    name: link.name ?? "",
    tabs: [...tabsOfLink(link)],
    content: pinned ? { mode: "keep" } : LIVE,
    downloads: can.downloads && link.downloads,
    comments: can.comments && !pinned && link.showComments,
  };
};

const sameTabs = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((tabId) => right.includes(tabId));

const sameContent = (left: LinkContent, right: LinkContent): boolean =>
  left.mode === right.mode &&
  (left.mode !== "version" || right.mode !== "version" || left.versionId === right.versionId);

export const sameDraft = (left: LinkDraft, right: LinkDraft): boolean =>
  left.name.trim() === right.name.trim() &&
  sameTabs(left.tabs, right.tabs) &&
  sameContent(left.content, right.content) &&
  left.downloads === right.downloads &&
  left.comments === right.comments;

export const withContent = (draft: LinkDraft, content: LinkContent): LinkDraft => ({
  ...draft,
  content,
  comments: content.mode === "live" ? draft.comments : false,
});

export const addedTabsOf = (draft: LinkDraft, baseline: LinkDraft): string[] =>
  draft.tabs.filter((tabId) => !baseline.tabs.includes(tabId));

export type SnapshotRequest = { tabs: string[]; versionId: string | null };

export const snapshotFor = (draft: LinkDraft, baseline: LinkDraft | null, doc: boolean): SnapshotRequest | null => {
  if (!doc) return null;
  if (draft.content.mode === "version")
    return {
      tabs: draft.tabs,
      versionId: draft.content.versionId === DOC_CURRENT_VERSION ? null : draft.content.versionId,
    };
  if (draft.content.mode !== "keep" || baseline === null) return null;
  const added = addedTabsOf(draft, baseline);
  return added.length === 0 ? null : { tabs: added, versionId: null };
};

const pinsOfLink = (link: PublicLinkRow): Record<string, string> =>
  link.pinnedRevisions ?? (link.pinnedRevisionId === null ? {} : { [MAIN_TAB]: link.pinnedRevisionId });

const cleanName = (name: string): string | null => (name.trim() === "" ? null : name.trim());

export const createInputOf = (
  draft: LinkDraft,
  can: LinkCapabilities,
  snapshot: Record<string, string> | null,
): CreateLinkInput => ({
  name: cleanName(draft.name),
  tabs: can.tabs ? draft.tabs : [MAIN_TAB],
  downloads: can.downloads && draft.downloads,
  showComments: can.comments && draft.content.mode === "live" && draft.comments,
  ...(draft.content.mode === "version"
    ? { pinnedRevisions: snapshot ?? { [MAIN_TAB]: draft.content.versionId } }
    : { pinnedRevisionId: null }),
});

export const patchOf = (
  draft: LinkDraft,
  baseline: LinkDraft,
  link: PublicLinkRow,
  can: LinkCapabilities,
  snapshot: Record<string, string> | null,
): LinkPatch => {
  const patch: LinkPatch = {};
  if (cleanName(draft.name) !== cleanName(baseline.name)) patch.name = cleanName(draft.name);
  if (!isLegacyLink(link) && !sameTabs(draft.tabs, baseline.tabs)) patch.tabs = draft.tabs;
  if (can.downloads && draft.downloads !== link.downloads) patch.downloads = draft.downloads;
  if (can.comments) {
    const showComments = draft.content.mode === "live" && draft.comments;
    if (showComments !== link.showComments) patch.showComments = showComments;
  }
  if (draft.content.mode === "live" && isPinnedLink(link)) patch.pinnedRevisions = null;
  if (draft.content.mode === "version") patch.pinnedRevisions = snapshot ?? { [MAIN_TAB]: draft.content.versionId };
  if (draft.content.mode === "keep" && snapshot !== null)
    patch.pinnedRevisions = Object.fromEntries(
      Object.entries({ ...pinsOfLink(link), ...snapshot }).filter(([tabId]) => draft.tabs.includes(tabId)),
    );
  return patch;
};

export const linkMatchesPatch = (link: PublicLinkRow, patch: LinkPatch): boolean => {
  if (patch.name !== undefined && link.name !== patch.name) return false;
  if (patch.tabs !== undefined && !sameTabs(tabsOfLink(link), patch.tabs)) return false;
  if (patch.downloads !== undefined && link.downloads !== patch.downloads) return false;
  if (patch.showComments !== undefined && link.showComments !== patch.showComments) return false;
  if (patch.pinnedRevisions === undefined) return true;
  if (patch.pinnedRevisions === null) return !isPinnedLink(link);
  const stored = pinsOfLink(link);
  return Object.entries(patch.pinnedRevisions).every(([tabId, revisionId]) => stored[tabId] === revisionId);
};

export type AccessSummary = { icon: "lock" | "users" | "globe"; title: string; detail: string };

const people = (count: number): string => (count === 1 ? "1 person" : `${count} people`);

export const accessSummaryOf = (peopleCount: number, linkCount: number): AccessSummary => {
  if (linkCount === 0)
    return peopleCount === 0
      ? {
          icon: "lock",
          title: "Only you can open this",
          detail: "Invite someone, or create a link anyone can view.",
        }
      : { icon: "users", title: `You and ${people(peopleCount)} can open this`, detail: "No public link is on." };
  const links = linkCount === 1 ? "1 public link is on." : `${linkCount} public links are on.`;
  const also = peopleCount === 0 ? "" : ` ${people(peopleCount)} also ${peopleCount === 1 ? "has" : "have"} access.`;
  return {
    icon: "globe",
    title: linkCount === 1 ? "Anyone with the link can view" : "Anyone with a link can view",
    detail: `${links}${also}`,
  };
};

const pinnedNameOf = (link: PublicLinkRow | null): string =>
  link === null || link.pinnedRevisionNumber === null ? "one version" : `version ${link.pinnedRevisionNumber}`;

const pinnedTarget = (draft: LinkDraft, link: PublicLinkRow | null, versions: readonly VersionOption[]): string => {
  const { content } = draft;
  if (content.mode !== "version") return pinnedNameOf(link);
  return versions.find((option) => option.value === content.versionId)?.short ?? "one version";
};

export const contentTextOf = (
  draft: LinkDraft,
  link: PublicLinkRow | null,
  versions: readonly VersionOption[],
  can: LinkCapabilities,
): string =>
  draft.content.mode === "live"
    ? can.tabs
      ? "Live, including unpublished edits"
      : "Live, latest version"
    : `Pinned, ${pinnedTarget(draft, link, versions)}`;

export type SummaryRow = { label: string; value: string };

export const linkSummaryRows = ({
  draft,
  link,
  versions,
  can,
  tabNameOf,
}: {
  draft: LinkDraft;
  link: PublicLinkRow | null;
  versions: readonly VersionOption[];
  can: LinkCapabilities;
  tabNameOf: (tabId: string) => string;
}): SummaryRow[] => [
  ...(can.tabs ? [{ label: "Tabs shown", value: draft.tabs.map(tabNameOf).join(", ") }] : []),
  { label: "Content", value: contentTextOf(draft, link, versions, can) },
  ...(can.downloads ? [{ label: "Downloads", value: draft.downloads ? "On" : "Off" }] : []),
  ...(can.comments
    ? [
        {
          label: "Comments",
          value: draft.content.mode !== "live" ? "Hidden on a pinned link" : draft.comments ? "Shown" : "Hidden",
        },
      ]
    : []),
];

const tabCount = (count: number): string => (count === 1 ? "1 tab" : `${count} tabs`);

export const linkNameOf = (
  link: PublicLinkRow,
  can: LinkCapabilities,
  tabNameOf: (tabId: string) => string,
): string => {
  const name = link.name?.trim() ?? "";
  if (name !== "") return name;
  return can.tabs ? tabsOfLink(link).map(tabNameOf).join(", ") : "Public link";
};

export const linkDetailOf = (link: PublicLinkRow, can: LinkCapabilities): string => {
  const mode = isPinnedLink(link)
    ? link.pinnedRevisionNumber === null
      ? "Pinned"
      : `Pinned, version ${link.pinnedRevisionNumber}`
    : "Live";
  return `${mode} · ${can.tabs ? tabCount(tabsOfLink(link).length) : `Created ${dayOf(link.createdLabel)}`}`;
};

export const previewSentenceOf = (
  draft: LinkDraft,
  link: PublicLinkRow | null,
  versions: readonly VersionOption[],
  can: LinkCapabilities,
): string => {
  const comments = can.comments && draft.content.mode === "live" && draft.comments;
  const parts = [
    ...(can.tabs ? [tabCount(draft.tabs.length)] : []),
    draft.content.mode === "live"
      ? can.tabs
        ? "live with unpublished edits"
        : "the latest version"
      : `pinned to ${pinnedTarget(draft, link, versions)}`,
    ...(can.downloads ? [draft.downloads ? "downloads on" : "downloads off"] : []),
    ...(comments ? ["comments shown"] : []),
  ];
  const sentence = `This is what anyone with the link sees: ${parts.join(", ")}.`;
  return comments ? `${sentence} Comments load on the public page, not in this preview.` : sentence;
};

export const previewSrcOf = ({
  artifactId,
  draft,
  link,
  can,
  doc,
}: {
  artifactId: string;
  draft: LinkDraft;
  link: PublicLinkRow | null;
  can: LinkCapabilities;
  doc: boolean;
}): string => {
  const params = new URLSearchParams();
  if (link !== null && draft.content.mode === "keep") {
    params.set("linkId", link.id);
    if (!isLegacyLink(link) && !sameTabs(draft.tabs, tabsOfLink(link))) params.set("tabs", draft.tabs.join(","));
  } else {
    params.set("tabs", can.tabs ? draft.tabs.join(",") : MAIN_TAB);
    if (draft.content.mode === "version") {
      params.set("mode", "pinned");
      params.set(doc ? "docVersion" : "revision", draft.content.versionId);
    }
    if (can.downloads && draft.downloads) params.set("downloads", "1");
    if (can.comments && draft.content.mode === "live" && draft.comments) params.set("showComments", "1");
    if (link !== null && !link.showGeneration) params.set("showGeneration", "0");
  }
  return `/api/artifacts/${encodeURIComponent(artifactId)}/delivery-preview?${params.toString()}`;
};

export const SHARE_TEXT = {
  invalidEmail: "Enter a complete email address.",
  noTabs: "Choose at least one tab.",
  tabsGone: "A tab you chose no longer exists. Check the tabs and try again.",
  versionGone: "This version is no longer available. Choose another one.",
  versionTabs: "This version does not include every tab you chose. Choose another version or fewer tabs.",
  createFailed: "The link was not created. Check your connection and try again.",
  createUnknown: "We could not check whether the link was created. Look at your links before you create another one.",
  createHidden: "The link was created, but its address did not arrive. Renew the address to get a new one.",
  saveFailed: "Your changes were not saved. The link still works as before.",
  saveUnknown: "We could not check whether your changes were saved. Check your connection and try again.",
  turnOffFailed: "The link is still on. We could not reach the server. Check your connection and try again.",
  turnOffUnknown: "We could not check whether the link is off. Check your connection and try again.",
  renewFailed: "The address was not renewed. The current address still works.",
  renewUnknown: "We could not check whether the address was renewed. Check your connection and try again.",
  renewHidden: "The old address no longer works, but the new one did not arrive. Renew the address again to get one.",
  inviteUnknown: "We could not check whether this person was invited. Check your connection and try again.",
  inviteFailed: "This person was not invited. Check your connection and try again.",
  roleFailed: "The role was not changed. Check your connection and try again.",
  roleUnknown: "We could not check whether the role changed. Check your connection and try again.",
  removeFailed: "This person still has access. Check your connection and try again.",
  removeUnknown: "We could not check whether access was removed. Check your connection and try again.",
  linkGone: "This link was already turned off.",
  personGone: "This person no longer has access.",
  accessLost: "You can no longer manage sharing for this artifact.",
} as const;
