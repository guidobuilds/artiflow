import { and, eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { normalizeDocProvenance, type DocProvenance } from "../../application/documents/doc-provenance.ts";
import { MAIN_TAB_ID } from "../../application/documents/service.ts";
import type { GenerationReservation } from "../../application/generation/model.ts";
import {
  artifactPublicLinks,
  artifactRevisions,
  artifacts,
  documentDrafts,
  documentTabs,
  generationSessions,
} from "./db/artifact-schema.ts";
import type { AppDb } from "./db/client.ts";
import { user } from "./db/schema.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

export async function readDocProvenance(db: AppDb, artifactId: string, tabId: string): Promise<DocProvenance> {
  try {
    const rows = await db
      .select({ provenance: documentDrafts.provenance })
      .from(documentDrafts)
      .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
      .limit(1);
    const value = Array.isArray(rows) ? (rows[0] as { provenance?: unknown } | undefined)?.provenance : undefined;
    return normalizeDocProvenance(value);
  } catch {
    return normalizeDocProvenance(undefined);
  }
}

export const publishedRevisionIdForTab = async (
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

export async function publishedRevisionBytesRow(
  db: AppDb,
  artifactId: string,
  tabId: string,
  revisionId: string,
): Promise<{ formatVersion?: number | null; storageKey?: string | null; sha256?: string | null } | undefined> {
  const rows = await db
    .select({
      formatVersion: artifactRevisions.formatVersion,
      storageKey: artifactRevisions.storageKey,
      sha256: artifactRevisions.sha256,
    })
    .from(artifactRevisions)
    .where(
      and(
        eq(artifactRevisions.id, revisionId),
        eq(artifactRevisions.artifactId, artifactId),
        eq(artifactRevisions.tabId, tabId),
      ),
    )
    .limit(1);
  return Array.isArray(rows)
    ? (rows[0] as { formatVersion?: number | null; storageKey?: string | null; sha256?: string | null } | undefined)
    : undefined;
}

export type GenerationShareableRow = {
  kind?: unknown;
  shareable?: unknown;
  plan?: unknown;
};

export async function readGenerationShareable(
  db: AppDb,
  artifactId: string,
  tabId: string,
): Promise<GenerationShareableRow | undefined> {
  const rows = await db
    .select({
      kind: generationSessions.kind,
      shareable: generationSessions.shareable,
      plan: generationSessions.plan,
    })
    .from(generationSessions)
    .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, tabId)))
    .limit(1)
    .catch(() => [] as GenerationShareableRow[]);
  return Array.isArray(rows) ? (rows[0] as GenerationShareableRow | undefined) : undefined;
}
