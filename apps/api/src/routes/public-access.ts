import { createHash, randomBytes } from "node:crypto";

import { and, eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  parseDocumentFormatVersion,
  readRevisionBytes,
  readVersionedDocument,
  type VersionedDocumentContent,
} from "@artiflow/domain/doc-readers";
import { canonicalDocV2Bytes, validateDocV2State, type DocV2BlockNode, type DocV2State } from "@artiflow/domain/doc-v2";
import { withoutPendingBlocks } from "@artiflow/domain/document-export";
import { projectDocV2Shareable } from "../domain/generation/doc-v2.ts";
import type { GenerationReservation } from "../domain/generation/model.ts";
import {
  docV2ProvenanceRootsOf,
  normalizeDocV2Provenance,
  type DocV2Provenance,
} from "../domain/documents/doc-v2-provenance.ts";
import { rendersInlineMarkdown } from "@artiflow/domain/kinds";
import { readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";

import {
  artifactPublicLinks,
  artifactRevisions,
  artifacts,
  documentDrafts,
  documentTabs,
  generationSessions,
  MAX_ARTIFACT_BYTES,
} from "../adapters/postgres/db/artifact-schema.ts";
import type { AppDb } from "../adapters/postgres/db/client.ts";
import { user } from "../adapters/postgres/db/schema.ts";
import {
  MAIN_TAB_ID,
  isTabId,
  type BlockRecord,
  type DocumentStore,
  type TabRecord,
} from "../domain/documents/service.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";

const TOKEN_BYTES = 32;
export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const PUBLIC_DOC_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
} as const;

export function hashLinkToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateLinkToken(): { token: string; tokenHash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashLinkToken(token) };
}

export type PublicLinkState = "live" | "link" | "missing";

export function publicLinkState(
  row: { revokedAt?: Date | null; renewed?: boolean | null; deletedAt?: Date | null } | undefined,
): PublicLinkState {
  if (row === undefined) return "missing";
  if ((row.revokedAt !== null && row.revokedAt !== undefined) || row.renewed === true) return "link";
  if (row.deletedAt !== null && row.deletedAt !== undefined) return "missing";
  return "live";
}

export type PublicLinkRow = {
  artifactId?: string;
  linkId?: string | null;
  ownerId?: string | null;
  title?: string | null;
  kind?: string | null;
  showComments?: boolean | null;
  pinnedRevisionId?: string | null;
  pinnedRevisions?: unknown;
  pinnedTitle?: string | null;
  tabs?: unknown;
  downloads?: boolean | null;
  showGeneration?: boolean | null;
  revokedAt?: Date | null;
  renewed?: boolean | null;
  deletedAt?: Date | null;
  storageKey?: string | null;
  sha256?: string | null;
  revisionNumber?: number | null;
  revisionId?: string | null;
  sizeBytes?: number | null;
  formatVersion?: number | null;
  revisionCreatedAt?: Date | null;
  currentRevisionId?: string | null;
  currentStorageKey?: string | null;
  currentSha256?: string | null;
  currentRevisionNumber?: number | null;
  currentSizeBytes?: number | null;
  currentFormatVersion?: number | null;
  currentRevisionCreatedAt?: Date | null;
  pinnedStorageKey?: string | null;
  pinnedSha256?: string | null;
  pinnedRevisionNumber?: number | null;
  pinnedSizeBytes?: number | null;
  pinnedFormatVersion?: number | null;
  pinnedRevisionCreatedAt?: Date | null;
  generationKind?: string | null;
  ownerStatus?: string | null;
  draftState?: unknown;
  draftFormatVersion?: number | null;
  draftSeq?: number | null;
};

export type PreviewDocV2Override = {
  tabs: Record<string, DocV2State>;
  label: string;
  createdAt: Date | null;
};

export type NormalizedLink = {
  row: PublicLinkRow;
  previewDocV2?: PreviewDocV2Override | null;
  artifactId: string;
  ownerId: string | null;
  title: string | null;
  kind: string;
  showComments: boolean;
  downloads: boolean;
  showGeneration: boolean;
  tabs: readonly string[] | null;
  allowedTabs: readonly string[];
  pinnedRevisions: Record<string, string> | null;
  pinnedRevisionId: string | null;
  pinnedTitle: string | null;
  pinned: boolean;
  ownerStatus: string | null;
  state: PublicLinkState;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const normalizeTabs = (value: unknown): string[] | null => {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tabs: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !isTabId(entry) || seen.has(entry)) continue;
    seen.add(entry);
    tabs.push(entry);
  }
  return tabs;
};

export const normalizePinnedRevisions = (
  value: unknown,
  pinnedRevisionId: string | null,
): Record<string, string> | null => {
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(
      (entry): entry is [string, string] => isTabId(entry[0]) && typeof entry[1] === "string" && entry[1].length > 0,
    );
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  if (typeof pinnedRevisionId === "string" && pinnedRevisionId.length > 0) return { main: pinnedRevisionId };
  return null;
};

export function normalizedLinkOf(row: PublicLinkRow): NormalizedLink {
  const tabs = normalizeTabs(row.tabs);
  const allowedTabs = tabs === null ? [MAIN_TAB_ID] : tabs;
  const pinnedRevisionId =
    typeof row.pinnedRevisionId === "string" && row.pinnedRevisionId.length > 0 ? row.pinnedRevisionId : null;
  const pinnedRevisions = normalizePinnedRevisions(row.pinnedRevisions, pinnedRevisionId);
  const pinned = pinnedRevisions !== null && Object.keys(pinnedRevisions).length > 0;
  const pinnedTitle =
    pinned && typeof row.pinnedTitle === "string" && row.pinnedTitle.length > 0 ? row.pinnedTitle : null;
  return {
    row,
    artifactId: row.artifactId ?? "",
    ownerId: row.ownerId ?? null,
    title: pinnedTitle ?? row.title ?? null,
    kind: row.kind ?? "markdown",
    showComments: row.showComments === true,
    downloads: row.downloads === true,
    showGeneration: row.showGeneration !== false,
    tabs,
    allowedTabs,
    pinnedRevisions,
    pinnedRevisionId,
    pinnedTitle,
    pinned,
    ownerStatus: typeof row.ownerStatus === "string" ? row.ownerStatus : null,
    state: publicLinkState(row),
  };
}

const currentRevision = alias(artifactRevisions, "currentRevision");
const pinnedRevision = alias(artifactRevisions, "pinnedRevision");

export async function readPublicLinkRow(db: AppDb, tokenHash: string): Promise<PublicLinkRow | undefined> {
  return readPublicLinkRowWhere(db, eq(artifactPublicLinks.tokenHash, tokenHash));
}

export async function readPublicLinkRowById(db: AppDb, linkId: string): Promise<PublicLinkRow | undefined> {
  return readPublicLinkRowWhere(db, eq(artifactPublicLinks.id, linkId));
}

async function readPublicLinkRowWhere(db: AppDb, condition: SQL): Promise<PublicLinkRow | undefined> {
  try {
    const rows = await db
      .select({
        artifactId: artifactPublicLinks.artifactId,
        linkId: artifactPublicLinks.id,
        revokedAt: artifactPublicLinks.revokedAt,
        renewed: sql<boolean>`exists (select 1 from ${artifactPublicLinks} renewed_link where renewed_link."rotatedFromId" = ${artifactPublicLinks.id})`,
        deletedAt: artifacts.deletedAt,
        ownerId: artifacts.ownerId,
        ownerStatus: user.status,
        title: artifacts.title,
        showComments: artifactPublicLinks.showComments,
        pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
        pinnedRevisions: artifactPublicLinks.pinnedRevisions,
        pinnedTitle: artifactPublicLinks.pinnedTitle,
        tabs: artifactPublicLinks.tabs,
        downloads: artifactPublicLinks.downloads,
        showGeneration: artifactPublicLinks.showGeneration,
        currentRevisionId: artifacts.currentRevisionId,
        kind: artifacts.kind,
        storageKey: currentRevision.storageKey,
        sha256: currentRevision.sha256,
        revisionNumber: currentRevision.revision,
        revisionId: currentRevision.id,
        sizeBytes: currentRevision.sizeBytes,
        formatVersion: currentRevision.formatVersion,
        revisionCreatedAt: currentRevision.createdAt,
        currentStorageKey: currentRevision.storageKey,
        currentSha256: currentRevision.sha256,
        currentRevisionNumber: currentRevision.revision,
        currentSizeBytes: currentRevision.sizeBytes,
        currentFormatVersion: currentRevision.formatVersion,
        currentRevisionCreatedAt: currentRevision.createdAt,
        pinnedStorageKey: pinnedRevision.storageKey,
        pinnedSha256: pinnedRevision.sha256,
        pinnedRevisionNumber: pinnedRevision.revision,
        pinnedSizeBytes: pinnedRevision.sizeBytes,
        pinnedFormatVersion: pinnedRevision.formatVersion,
        pinnedRevisionCreatedAt: pinnedRevision.createdAt,
        draftState: documentDrafts.state,
        draftFormatVersion: documentDrafts.formatVersion,
        draftSeq: documentDrafts.seq,
        generationKind: generationSessions.kind,
      })
      .from(artifactPublicLinks)
      .innerJoin(artifacts, eq(artifacts.id, artifactPublicLinks.artifactId))
      .leftJoin(user, eq(user.id, artifacts.ownerId))
      .leftJoin(currentRevision, eq(currentRevision.id, artifacts.currentRevisionId))
      .leftJoin(
        documentDrafts,
        and(eq(documentDrafts.artifactId, artifactPublicLinks.artifactId), eq(documentDrafts.tabId, MAIN_TAB_ID)),
      )
      .leftJoin(
        generationSessions,
        and(
          eq(generationSessions.artifactId, artifactPublicLinks.artifactId),
          eq(generationSessions.tabId, MAIN_TAB_ID),
        ),
      )
      .leftJoin(pinnedRevision, eq(pinnedRevision.id, artifactPublicLinks.pinnedRevisionId))
      .where(condition);
    if (!Array.isArray(rows)) return undefined;
    return rows[0] as PublicLinkRow | undefined;
  } catch {
    return undefined;
  }
}

export type PublicTabSelection = { ok: true; tabId: string } | { ok: false; reason: "invalid" | "not_found" };

export function selectPublicTab(link: NormalizedLink, raw: unknown): PublicTabSelection {
  const value = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  if (value === undefined) {
    const fallback = link.allowedTabs[0];
    return fallback === undefined ? { ok: false, reason: "not_found" } : { ok: true, tabId: fallback };
  }
  if (!isTabId(value)) return { ok: false, reason: "invalid" };
  if (!link.allowedTabs.includes(value)) return { ok: false, reason: "not_found" };
  return { ok: true, tabId: value };
}

export function tabAllowedByLink(link: NormalizedLink, tabId: string): boolean {
  return link.allowedTabs.includes(tabId);
}

export type TabRevision = {
  id: string | null;
  revisionNumber: number;
  sizeBytes: number;
  storageKey: string;
  sha256: string;
  formatVersion: number;
  createdAt: Date | null;
};

export async function revisionRowForTab(
  db: AppDb,
  artifactId: string,
  tabId: string,
  revisionId: string,
): Promise<TabRevision | undefined> {
  try {
    const rows = await db
      .select({
        id: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        sizeBytes: artifactRevisions.sizeBytes,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        formatVersion: artifactRevisions.formatVersion,
        createdAt: artifactRevisions.createdAt,
      })
      .from(artifactRevisions)
      .where(
        and(
          eq(artifactRevisions.id, revisionId),
          eq(artifactRevisions.artifactId, artifactId),
          eq(artifactRevisions.tabId, tabId),
        ),
      );
    if (!Array.isArray(rows)) return undefined;
    return rows[0] as TabRevision | undefined;
  } catch {
    return undefined;
  }
}

const reservationsOfPlan = (plan: unknown): readonly GenerationReservation[] => {
  if (!Array.isArray(plan)) return [];
  return plan.filter(
    (entry): entry is GenerationReservation =>
      isRecord(entry) &&
      typeof entry.id === "string" &&
      typeof entry.label === "string" &&
      (entry.state === "pending" || entry.state === "completed" || entry.state === "withdrawn"),
  );
};

export async function readGenerationPlanForTab(
  db: AppDb,
  artifactId: string,
  tabId: string,
): Promise<readonly GenerationReservation[]> {
  try {
    const rows = await db
      .select({ plan: generationSessions.plan })
      .from(generationSessions)
      .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, tabId)))
      .limit(1);
    const plan = Array.isArray(rows) ? (rows[0] as { plan?: unknown } | undefined)?.plan : undefined;
    return reservationsOfPlan(plan);
  } catch {
    return [];
  }
}

export type PublicGenerationSession = {
  kind: string;
  status: string;
  closedAt: Date | null;
  updatedAt: Date;
  shareable: unknown;
  reservations: readonly GenerationReservation[];
};

export async function readPublicGenerationSession(
  db: AppDb,
  artifactId: string,
  tabId: string,
): Promise<PublicGenerationSession | null> {
  try {
    const rows = await db
      .select({
        kind: generationSessions.kind,
        status: generationSessions.status,
        closedAt: generationSessions.closedAt,
        updatedAt: generationSessions.updatedAt,
        shareable: generationSessions.shareable,
        plan: generationSessions.plan,
      })
      .from(generationSessions)
      .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, tabId)))
      .limit(1);
    const row = Array.isArray(rows)
      ? (rows[0] as
          | {
              kind?: unknown;
              status?: unknown;
              closedAt?: Date | null;
              updatedAt?: Date;
              shareable?: unknown;
              plan?: unknown;
            }
          | undefined)
      : undefined;
    if (row === undefined || typeof row.kind !== "string" || typeof row.status !== "string") return null;
    return {
      kind: row.kind,
      status: row.status,
      closedAt: row.closedAt ?? null,
      updatedAt: row.updatedAt ?? new Date(0),
      shareable: row.shareable,
      reservations: reservationsOfPlan(row.plan),
    };
  } catch {
    return null;
  }
}

export async function readDocV2Provenance(db: AppDb, artifactId: string, tabId: string): Promise<DocV2Provenance> {
  try {
    const rows = await db
      .select({ provenance: documentDrafts.provenance })
      .from(documentDrafts)
      .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
      .limit(1);
    const value = Array.isArray(rows) ? (rows[0] as { provenance?: unknown } | undefined)?.provenance : undefined;
    return normalizeDocV2Provenance(value);
  } catch {
    return normalizeDocV2Provenance(undefined);
  }
}

const normalizeDocV2ForPublic = (doc: unknown, reservations: readonly GenerationReservation[]): DocV2State | null => {
  const validated = validateDocV2State({ formatVersion: 2, kind: "doc", doc });
  if (!validated.ok) return null;
  const projected = projectDocV2Shareable({ state: validated.value, reservations });
  if (!projected.ok) return null;
  const stripped = stripPendingDocV2(projected.value.doc);
  const checked = validateDocV2State({ formatVersion: 2, kind: "doc", doc: stripped });
  return checked.ok ? checked.value : null;
};

const textOfNode = (node: unknown): string => {
  if (!isRecord(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (!Array.isArray(node.content)) return "";
  return node.content.map(textOfNode).join("");
};

const stripPendingDocV2 = (doc: { content?: readonly DocV2BlockNode[] }): Record<string, unknown> => {
  const walk = (node: Record<string, unknown>): Record<string, unknown> => {
    const copy: Record<string, unknown> = { ...node };
    if (Array.isArray(node.content)) {
      const next: unknown[] = [];
      for (const child of node.content) {
        if (isRecord(child) && typeof child.type === "string" && child.type !== "doc") {
          if (textOfNode(child).trimStart().startsWith("[!pending]")) continue;
          next.push(walk(child));
        } else next.push(child);
      }
      copy.content = next;
    }
    return copy;
  };
  return walk({ ...doc, type: "doc", attrs: { schemaVersion: 1 } });
};

export const publicDocumentOf = (
  content: VersionedDocumentContent,
  reservations: readonly GenerationReservation[],
): VersionedDocumentContent | null => {
  if (content.formatVersion === 1) return { formatVersion: 1, text: withoutPendingBlocks(content.text) };
  const projected = normalizeDocV2ForPublic(content.doc, reservations);
  return projected === null ? null : projected;
};

export type PublicGenerationPublishedContent = {
  identities: ReadonlyMap<string, DocV2BlockNode>;
};

export type PublicGenerationProjectionContext = {
  reservations: readonly GenerationReservation[];
  shareable: unknown;
  provenance?: DocV2Provenance;
  published?: PublicGenerationPublishedContent | null;
};

const collectBlockNodeIds = (node: unknown, into: Set<string>): void => {
  if (!isRecord(node)) return;
  const attrs = isRecord(node.attrs) ? node.attrs : null;
  if (attrs !== null && typeof attrs.nodeId === "string") into.add(attrs.nodeId);
  if (Array.isArray(node.content)) for (const child of node.content) collectBlockNodeIds(child, into);
};

const topLevelNodeIdOf = (node: unknown): string | null => {
  if (!isRecord(node) || !isRecord(node.attrs) || typeof node.attrs.nodeId !== "string") return null;
  return node.attrs.nodeId;
};

const projectPublicGenerationDocV2 = (
  draft: DocV2State,
  context: PublicGenerationProjectionContext,
): DocV2State | null => {
  const shareable = context.shareable;
  if (!isRecord(shareable) || shareable.formatVersion !== 2 || !isRecord(shareable.doc)) return null;
  const manifest = validateDocV2State({ formatVersion: 2, kind: "doc", doc: shareable.doc });
  if (!manifest.ok) return null;
  const authorized = new Set<string>();
  collectBlockNodeIds(manifest.value.doc, authorized);
  const blocked = new Set<string>();
  for (const reservation of context.reservations) {
    if (reservation.state === "completed") authorized.add(reservation.id);
    else blocked.add(reservation.id);
  }
  const published = context.published?.identities ?? null;
  const content: DocV2BlockNode[] = [];
  for (const node of draft.doc.content) {
    const nodeId = topLevelNodeIdOf(node);
    if (nodeId === null) return null;
    const roots = docV2ProvenanceRootsOf(context.provenance, nodeId);
    if (!blocked.has(nodeId) && roots.every((root) => authorized.has(root) && !blocked.has(root))) {
      content.push(node);
      continue;
    }
    const publishedNode = published?.get(nodeId);
    if (publishedNode !== undefined) content.push(publishedNode);
  }
  const stripped = stripPendingDocV2({ content });
  const checked = validateDocV2State({ formatVersion: 2, kind: "doc", doc: stripped });
  return checked.ok ? checked.value : null;
};

const projectPublicGenerationDocV1 = (
  draft: { formatVersion: 1; text: string },
  context: PublicGenerationProjectionContext,
  blocks: readonly BlockRecord[] | null,
): VersionedDocumentContent | null => {
  const shareable = context.shareable;
  if (!isRecord(shareable) || !Array.isArray(shareable.blocks) || blocks === null) return null;
  const authorized = new Set<string>();
  for (const entry of shareable.blocks) {
    if (!isRecord(entry) || typeof entry.blockId !== "string") return null;
    if (entry.kind !== "pending") authorized.add(entry.blockId);
  }
  const blocked = new Set<string>();
  for (const reservation of context.reservations) {
    if (reservation.state === "completed") authorized.add(reservation.id);
    else blocked.add(reservation.id);
  }
  const lines = draft.text.split("\n");
  const rows = blocks
    .filter((row) => (row.deletedAt ?? null) === null && authorized.has(row.blockId) && !blocked.has(row.blockId))
    .sort((left, right) => left.ordinal - right.ordinal || left.line - right.line);
  const parts = rows.map((row) => lines.slice(Math.max(0, row.line - 1), Math.max(row.line, row.endLine)).join("\n"));
  const text = parts.length === 0 ? "" : `${parts.join("\n\n")}\n`;
  return { formatVersion: 1, text };
};

export const publicGenerationDocumentOf = (
  content: VersionedDocumentContent,
  context: PublicGenerationProjectionContext,
  blocks: readonly BlockRecord[] | null = null,
): VersionedDocumentContent | null => {
  if (content.formatVersion === 1)
    return projectPublicGenerationDocV1({ formatVersion: 1, text: content.text }, context, blocks);
  return projectPublicGenerationDocV2(content, context);
};

export const publicContentBytesOf = (content: VersionedDocumentContent): Uint8Array =>
  content.formatVersion === 1 ? new TextEncoder().encode(content.text) : canonicalDocV2Bytes(content);

export const publicContentDigestOf = (content: VersionedDocumentContent): { sha256: string; sizeBytes: number } => {
  const bytes = publicContentBytesOf(content);
  return { sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
};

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
    formatVersion: typeof source.formatVersion === "number" ? source.formatVersion : 1,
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
      doc?: DocV2State;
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

const readBlocksSafe = async (
  documents: Pick<DocumentStore, "readDraft" | "readTabs"> & { readBlocks?: DocumentStore["readBlocks"] },
  artifactId: string,
  tabId: string,
): Promise<readonly BlockRecord[] | null> => {
  if (documents.readBlocks === undefined) return null;
  try {
    return (await documents.readBlocks(artifactId, tabId)) ?? null;
  } catch {
    return null;
  }
};

export async function resolvePublicTab(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  tabId: string,
  options: ResolveTabOptions = {},
): Promise<PublicTabResult> {
  if (!tabAllowedByLink(link, tabId)) return { ok: false, reason: "not_found" };
  const kind = link.kind;
  const markdown = rendersInlineMarkdown(kind);
  const previewState = link.pinned ? link.previewDocV2?.tabs[tabId] : undefined;
  if (previewState !== undefined) {
    const validated = validateDocV2State(previewState, { tabId });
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
      createdAt: link.previewDocV2?.createdAt ?? null,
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
            formatVersion: link.row.draftFormatVersion ?? 1,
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
        const reservations =
          decoded.value.formatVersion === 2 ? await readGenerationPlanForTab(deps.db, link.artifactId, tabId) : [];
        const projected =
          options.publicGeneration !== undefined
            ? publicGenerationDocumentOf(
                decoded.value,
                options.publicGeneration,
                decoded.value.formatVersion === 1 ? await readBlocksSafe(deps.documents, link.artifactId, tabId) : null,
              )
            : publicDocumentOf(decoded.value, reservations);
        if (projected === null && options.publicGeneration !== undefined) return { ok: false, reason: "unavailable" };
        if (projected !== null) {
          const digest = publicContentDigestOf(projected);
          const published = revision ?? (tabId === MAIN_TAB_ID ? mainPublishedFromRow(link.row) : null);
          const parsedDraft = parseDocumentFormatVersion(projected.formatVersion, tabId);
          if (!parsedDraft.ok)
            return {
              ok: false,
              reason: "unsupported_document_version",
              formatVersion: parsedDraft.error.formatVersion,
            };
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
            ...(projected.formatVersion === 1
              ? { text: projected.text, document: projected }
              : { doc: projected, document: projected }),
          };
        }
      }
    }
  }

  if (revision === null) return { ok: false, reason: "not_found" };
  const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 1, tabId);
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
  const reservations =
    decoded.value.formatVersion === 2 ? await readGenerationPlanForTab(deps.db, link.artifactId, tabId) : [];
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
    ...(projected.formatVersion === 1
      ? { text: projected.text, document: projected }
      : { doc: projected, document: projected }),
  };
}

const publishedRevisionIdForTab = async (
  db: AppDb,
  row: PublicLinkRow,
  artifactId: string,
  tabId: string,
): Promise<string | null> => {
  if (tabId === MAIN_TAB_ID)
    return typeof row.currentRevisionId === "string" && row.currentRevisionId.length > 0 ? row.currentRevisionId : null;
  try {
    const rows = await db
      .select({ currentRevisionId: documentTabs.currentRevisionId })
      .from(documentTabs)
      .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
      .limit(1);
    const current = Array.isArray(rows)
      ? (rows[0] as { currentRevisionId?: string | null } | undefined)?.currentRevisionId
      : undefined;
    return typeof current === "string" && current.length > 0 ? current : null;
  } catch {
    return null;
  }
};

const readPublishedGenerationContent = async (
  deps: ResolveTabDeps,
  link: NormalizedLink,
  tabId: string,
): Promise<PublicGenerationPublishedContent | null> => {
  try {
    const revisionId = await publishedRevisionIdForTab(deps.db, link.row, link.artifactId, tabId);
    if (revisionId === null) return null;
    const rows = await deps.db
      .select({
        formatVersion: artifactRevisions.formatVersion,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
      })
      .from(artifactRevisions)
      .where(
        and(
          eq(artifactRevisions.id, revisionId),
          eq(artifactRevisions.artifactId, link.artifactId),
          eq(artifactRevisions.tabId, tabId),
        ),
      )
      .limit(1);
    const revision = Array.isArray(rows)
      ? (rows[0] as { formatVersion?: number | null; storageKey?: string | null; sha256?: string | null } | undefined)
      : undefined;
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
    const identities = new Map<string, DocV2BlockNode>();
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
    rendersInlineMarkdown(link.kind) &&
    link.row.generationKind !== null &&
    link.row.generationKind !== undefined
  ) {
    const session = await readPublicGenerationSession(deps.db, link.artifactId, tabId);
    if (session !== null) {
      const provenance = await readDocV2Provenance(deps.db, link.artifactId, tabId);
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

export const assetIdsInPublicText = (text: string, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  const pattern = new RegExp(`/artifact/${artifactId}/asset/([0-9a-f]{64})`, "g");
  for (const match of text.matchAll(pattern)) if (match[1] !== undefined) used.add(match[1]);
  return used;
};

export const docV2AssetDigests = (doc: DocV2State): ReadonlySet<string> => {
  const used = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isRecord(node)) return;
    if (node.type === "image" && isRecord(node.attrs) && typeof node.attrs.sha256 === "string")
      used.add(node.attrs.sha256);
    if (Array.isArray(node.content)) for (const child of node.content) walk(child);
  };
  walk(doc.doc);
  return used;
};

export const sceneAssetDigestsOf = (scene: Scene | SceneV2, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) {
    const frameAny = frame as { nodes?: unknown[]; html?: unknown };
    if (Array.isArray(frameAny.nodes)) {
      for (const node of frameAny.nodes) {
        if (isRecord(node) && node.type === "image" && typeof node.assetId === "string") used.add(node.assetId);
      }
    }
    if (typeof frameAny.html === "string")
      for (const digest of assetIdsInPublicText(frameAny.html, artifactId)) used.add(digest);
  }
  for (const node of scene.nodes ?? []) {
    if (isRecord(node) && node.type === "image" && typeof node.assetId === "string") used.add(node.assetId);
  }
  return used;
};

export const decodeSceneBytes = (bytes: Uint8Array): Scene | SceneV2 | null => {
  const parsed = readScene(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
  return parsed.ok ? parsed.value : null;
};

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
  resolveImage: (image: { sha256: string }) => { kind: "authorized"; src: string } | { kind: "unavailable" };
  resolveInternalRef: (ref: { targetNodeId: string }) => { kind: "link"; href: string } | { kind: "out-of-scope" };
  resolveLink: (linkRef: { href: string }) => { kind: "link"; href?: string } | { kind: "plain" };
  tabs: readonly { tabId: string; state: DocV2State }[];
  allowedTabIds: readonly string[];
};

export type PublicRenderHrefOptions = {
  baseHref?: string;
  assetHref?: (sha256: string) => string;
};

export async function publicRenderOptionsOf(
  deps: ResolveTabDeps,
  link: NormalizedLink,
  token: string,
  selectedTab: string,
  selectedResult: Extract<PublicTabResult, { ok: true }>,
  hrefs: PublicRenderHrefOptions = {},
): Promise<PublicDocRenderOptions> {
  const nodeOwner = new Map<string, string>();
  const assets = new Set<string>();
  const tabs: { tabId: string; state: DocV2State }[] = [];
  for (const tabId of link.allowedTabs) {
    const result =
      tabId === selectedTab ? selectedResult : await resolvePublicLinkTab(deps, link, tabId, { readBytes: true });
    if (!result.ok || result.formatVersion !== 2 || result.doc === undefined) continue;
    tabs.push({ tabId, state: result.doc });
    const nodeIds = new Set<string>();
    collectDocNodeIds(result.doc, nodeIds);
    for (const nodeId of nodeIds) nodeOwner.set(nodeId, tabId);
    for (const digest of docV2AssetDigests(result.doc)) assets.add(digest);
  }
  const base = hrefs.baseHref ?? `/share/${encodeURIComponent(token)}`;
  const tabHref = (owner: string): string => `${base}${base.includes("?") ? "&" : "?"}tab=${encodeURIComponent(owner)}`;
  return {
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
