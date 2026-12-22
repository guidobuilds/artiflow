import {
  parseDocumentFormatVersion,
  readRevisionBytes,
  readVersionedDocument,
  type VersionedDocumentContent,
} from "@artiflow/domain/doc-readers";
import { validateDocState, type DocBlockNode, type DocState } from "@artiflow/domain/doc";
import { rendersDoc } from "@artiflow/domain/kinds";

import { MAX_ARTIFACT_BYTES } from "../../adapters/postgres/db/artifact-schema.ts";
import type { AppDb } from "../../adapters/postgres/db/client.ts";
import {
  publishedRevisionBytesRow,
  publishedRevisionIdForTab,
  readDocProvenance,
  readGenerationPlanForTab,
  readPublicGenerationSession,
  revisionRowForTab,
  type PublicLinkRow,
  type TabRevision,
} from "../../adapters/postgres/public-links.ts";
import { MAIN_TAB_ID, type DocumentStore, type TabRecord } from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import { isRecord, tabAllowedByLink, type NormalizedLink } from "./link.ts";
import {
  publicContentDigestOf,
  publicDocumentOf,
  publicGenerationDocumentOf,
  textOfNode,
  topLevelNodeIdOf,
  type PublicGenerationProjectionContext,
  type PublicGenerationPublishedContent,
} from "./projection.ts";

const normalizeRevision = (source: {
  storageKey?: string | null;
  sha256?: string | null;
  revisionNumber?: number | null;
  sizeBytes?: number | null;
  formatVersion?: number | null;
  revisionId?: string | null;
  createdAt?: Date | null;
}): TabRevision | null => {
  const storageKey = source.storageKey;
  const sha256 = source.sha256;
  if (typeof storageKey !== "string" || storageKey.length === 0) return null;
  if (typeof sha256 !== "string" || sha256.length === 0) return null;
  const revisionNumber =
    typeof source.revisionNumber === "number" && Number.isFinite(source.revisionNumber) ? source.revisionNumber : 1;
  return {
    id: source.revisionId ?? null,
    revisionNumber,
    sizeBytes: typeof source.sizeBytes === "number" && Number.isFinite(source.sizeBytes) ? source.sizeBytes : 0,
    storageKey,
    sha256,
    formatVersion: typeof source.formatVersion === "number" ? source.formatVersion : 2,
    createdAt: source.createdAt ?? null,
  };
};

const mainPublishedFromRow = (row: PublicLinkRow): TabRevision | null => {
  const direct = normalizeRevision({
    storageKey: row.storageKey ?? row.currentStorageKey,
    sha256: row.sha256 ?? row.currentSha256,
    revisionNumber: row.revisionNumber ?? row.currentRevisionNumber,
    sizeBytes: row.sizeBytes ?? row.currentSizeBytes,
    formatVersion: row.formatVersion ?? row.currentFormatVersion,
    revisionId: row.revisionId ?? row.currentRevisionId,
    createdAt: row.revisionCreatedAt ?? row.currentRevisionCreatedAt,
  });
  return direct;
};

const pinnedFromRow = (row: PublicLinkRow, pinnedRevisionId: string): TabRevision | null => {
  if (row.pinnedStorageKey === null || row.pinnedStorageKey === undefined) return null;
  if (row.pinnedSha256 === null || row.pinnedSha256 === undefined) return null;
  if (row.pinnedFormatVersion === null || row.pinnedFormatVersion === undefined) return null;
  if (row.pinnedRevisionNumber === null || row.pinnedRevisionNumber === undefined) return null;
  return {
    id: pinnedRevisionId,
    revisionNumber: row.pinnedRevisionNumber,
    sizeBytes: row.pinnedSizeBytes ?? 0,
    storageKey: row.pinnedStorageKey,
    sha256: row.pinnedSha256,
    formatVersion: row.pinnedFormatVersion,
    createdAt: row.pinnedRevisionCreatedAt ?? null,
  };
};

export type PublicTabResult =
  | {
      ok: true;
      tabId: string;
      kind: string;
      pinned: boolean;
      title: string | null;
      revisionId: string | null;
      revisionNumber: number;
      sha256: string;
      sizeBytes: number;
      formatVersion: number;
      storageKey: string | null;
      createdAt: Date | null;
      fromDraft: boolean;
      text?: string;
      doc?: DocState;
      document?: VersionedDocumentContent;
      bytes?: Uint8Array;
    }
  | { ok: false; reason: "not_found" | "unavailable" | "unsupported_document_version"; formatVersion?: unknown };

const findTab = async (
  documents: Pick<DocumentStore, "readTabs">,
  artifactId: string,
  tabId: string,
): Promise<TabRecord | null> => {
  try {
    const tabs = await documents.readTabs?.(artifactId);
    return (Array.isArray(tabs) ? tabs : []).find((tab) => tab.tabId === tabId) ?? null;
  } catch {
    return null;
  }
};

const readDraftSafe = async (documents: Pick<DocumentStore, "readDraft">, artifactId: string, tabId: string) => {
  try {
    return (await documents.readDraft(artifactId, tabId)) ?? null;
  } catch {
    return null;
  }
};

export type ResolveTabDeps = {
  db: AppDb;
  store: ArtifactStore;
  documents: Pick<DocumentStore, "readDraft" | "readTabs">;
  maxBytes?: number;
};

export type ResolveTabOptions = {
  readBytes?: boolean;
  metaOnly?: boolean;
  publicGeneration?: PublicGenerationProjectionContext;
};

export async function resolvePublicTab(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  tabId: string,
  options: ResolveTabOptions = {},
): Promise<PublicTabResult> {
  if (!tabAllowedByLink(link, tabId)) return { ok: false, reason: "not_found" };
  const kind = link.kind;
  const markdown = rendersDoc(kind);
  const previewState = link.pinned ? link.previewDoc?.tabs[tabId] : undefined;
  if (previewState !== undefined) {
    const validated = validateDocState(previewState, { tabId });
    if (!validated.ok) return { ok: false, reason: "not_found" };
    const reservations = await readGenerationPlanForTab(deps.db, link.artifactId, tabId);
    const projected = publicDocumentOf(validated.value, reservations);
    if (projected === null || projected.formatVersion !== 2) return { ok: false, reason: "unavailable" };
    const digest = publicContentDigestOf(projected);
    return {
      ok: true,
      tabId,
      kind,
      pinned: true,
      title: link.title,
      revisionId: null,
      revisionNumber: 0,
      sha256: digest.sha256,
      sizeBytes: digest.sizeBytes,
      formatVersion: 2,
      storageKey: null,
      createdAt: link.previewDoc?.createdAt ?? null,
      fromDraft: false,
      doc: projected,
      document: projected,
    };
  }
  const pinnedId = link.pinnedRevisions?.[tabId];
  if (link.pinned && pinnedId === undefined) return { ok: false, reason: "not_found" };

  let revision: TabRevision | null = null;
  if (link.pinned && pinnedId !== undefined) {
    const joinedMain = tabId === MAIN_TAB_ID && pinnedId === link.row.pinnedRevisionId;
    revision =
      (joinedMain ? pinnedFromRow(link.row, pinnedId) : null) ??
      (await revisionRowForTab(deps.db, link.artifactId, tabId, pinnedId)) ??
      null;
    if (revision === null) return { ok: false, reason: "not_found" };
  } else if (tabId === MAIN_TAB_ID) {
    revision = mainPublishedFromRow(link.row);
  } else {
    const tab = await findTab(deps.documents, link.artifactId, tabId);
    if (tab === null) return { ok: false, reason: "not_found" };
    if (tab.currentRevisionId !== null) {
      revision = (await revisionRowForTab(deps.db, link.artifactId, tabId, tab.currentRevisionId)) ?? null;
    }
  }

  if (markdown && !link.pinned) {
    const joinedDraft =
      tabId === MAIN_TAB_ID && link.row.draftState !== undefined && link.row.draftState !== null
        ? {
            state: link.row.draftState,
            formatVersion: link.row.draftFormatVersion ?? 2,
            seq: link.row.draftSeq ?? 0,
          }
        : null;
    const draft = tabId === MAIN_TAB_ID ? joinedDraft : await readDraftSafe(deps.documents, link.artifactId, tabId);
    if (draft !== null) {
      const rawState = isRecord(draft.state) ? draft.state : null;
      const stateWithVersion =
        rawState === null
          ? null
          : rawState.formatVersion === undefined
            ? { ...rawState, formatVersion: draft.formatVersion }
            : rawState;
      const decoded = stateWithVersion === null ? null : readVersionedDocument(stateWithVersion, { tabId });
      if (decoded !== null && decoded.ok) {
        const reservations = await readGenerationPlanForTab(deps.db, link.artifactId, tabId);
        const projected =
          options.publicGeneration !== undefined
            ? publicGenerationDocumentOf(decoded.value, options.publicGeneration)
            : publicDocumentOf(decoded.value, reservations);
        if (projected === null && options.publicGeneration !== undefined) return { ok: false, reason: "unavailable" };
        if (projected !== null) {
          const digest = publicContentDigestOf(projected);
          const published = revision ?? (tabId === MAIN_TAB_ID ? mainPublishedFromRow(link.row) : null);
          return {
            ok: true,
            tabId,
            kind,
            pinned: false,
            title: link.title,
            revisionId: published?.id ?? null,
            revisionNumber: published?.revisionNumber ?? 0,
            sha256: digest.sha256,
            sizeBytes: digest.sizeBytes,
            formatVersion: projected.formatVersion,
            storageKey: published?.storageKey ?? null,
            createdAt: published?.createdAt ?? null,
            fromDraft: true,
            doc: projected,
            document: projected,
          };
        }
      }
    }
  }

  if (revision === null) return { ok: false, reason: "not_found" };
  const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 2, tabId);
  if (!parsed.ok)
    return { ok: false, reason: "unsupported_document_version", formatVersion: parsed.error.formatVersion };

  const needsBytes = options.readBytes === true || markdown;
  if (!needsBytes) {
    return {
      ok: true,
      tabId,
      kind,
      pinned: link.pinned,
      title: link.title,
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
      sha256: revision.sha256,
      sizeBytes: revision.sizeBytes,
      formatVersion: parsed.value,
      storageKey: revision.storageKey,
      createdAt: revision.createdAt,
      fromDraft: false,
    };
  }

  const read = await deps.store.getRevision(revision.storageKey, revision.sha256, deps.maxBytes ?? MAX_ARTIFACT_BYTES);
  if (!read.ok) return { ok: false, reason: "not_found" };
  if (!markdown) {
    return {
      ok: true,
      tabId,
      kind,
      pinned: link.pinned,
      title: link.title,
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
      sha256: revision.sha256,
      sizeBytes: revision.sizeBytes,
      formatVersion: parsed.value,
      storageKey: revision.storageKey,
      createdAt: revision.createdAt,
      fromDraft: false,
      bytes: read.value.bytes,
    };
  }
  const decoded = readRevisionBytes(read.value.bytes, parsed.value, { tabId });
  if (!decoded.ok) {
    if (decoded.error.code === "unsupported_document_version")
      return { ok: false, reason: "unsupported_document_version", formatVersion: decoded.error.formatVersion };
    return { ok: false, reason: "unavailable" };
  }
  const reservations = await readGenerationPlanForTab(deps.db, link.artifactId, tabId);
  const projected = publicDocumentOf(decoded.value, reservations);
  if (projected === null) return { ok: false, reason: "unavailable" };
  const digest = publicContentDigestOf(projected);
  return {
    ok: true,
    tabId,
    kind,
    pinned: link.pinned,
    title: link.title,
    revisionId: revision.id,
    revisionNumber: revision.revisionNumber,
    sha256: digest.sha256,
    sizeBytes: digest.sizeBytes,
    formatVersion: projected.formatVersion,
    storageKey: revision.storageKey,
    createdAt: revision.createdAt,
    fromDraft: false,
    doc: projected,
    document: projected,
  };
}

const readPublishedGenerationContent = async (
  deps: ResolveTabDeps,
  link: NormalizedLink,
  tabId: string,
): Promise<PublicGenerationPublishedContent | null> => {
  try {
    const revisionId = await publishedRevisionIdForTab(deps.db, link.row, link.artifactId, tabId);
    if (revisionId === null) return null;
    const revision = await publishedRevisionBytesRow(deps.db, link.artifactId, tabId, revisionId);
    if (revision === undefined) return null;
    if (typeof revision.storageKey !== "string" || typeof revision.sha256 !== "string") return null;
    const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 1, tabId);
    if (!parsed.ok || parsed.value !== 2) return null;
    const read = await deps.store.getRevision(
      revision.storageKey,
      revision.sha256,
      deps.maxBytes ?? MAX_ARTIFACT_BYTES,
    );
    if (!read.ok) return null;
    const decoded = readRevisionBytes(read.value.bytes, parsed.value, { tabId });
    if (!decoded.ok || decoded.value.formatVersion !== 2) return null;
    const identities = new Map<string, DocBlockNode>();
    for (const node of decoded.value.doc.content) {
      const nodeId = topLevelNodeIdOf(node);
      if (nodeId === null) continue;
      if (textOfNode(node).trimStart().startsWith("[!pending]")) continue;
      identities.set(nodeId, node);
    }
    return { identities };
  } catch {
    return null;
  }
};

export async function resolvePublicLinkTab(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  tabId: string,
  options: ResolveTabOptions = {},
): Promise<PublicTabResult> {
  if (
    !link.pinned &&
    rendersDoc(link.kind) &&
    link.row.generationKind !== null &&
    link.row.generationKind !== undefined
  ) {
    const session = await readPublicGenerationSession(deps.db, link.artifactId, tabId);
    if (session !== null) {
      const provenance = await readDocProvenance(deps.db, link.artifactId, tabId);
      const published = await readPublishedGenerationContent(deps, link, tabId);
      return resolvePublicTab(deps, link, tabId, {
        ...options,
        publicGeneration: {
          reservations: session.reservations,
          shareable: session.shareable,
          provenance,
          ...(published === null ? {} : { published }),
        },
      });
    }
  }
  return resolvePublicTab(deps, link, tabId, options);
}
