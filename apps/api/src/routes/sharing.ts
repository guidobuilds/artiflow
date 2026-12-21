import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { and, asc, eq, isNull, sql } from "drizzle-orm";

import type { createAuth } from "../auth.ts";
import {
  artifacts,
  artifactShares,
  artifactPublicLinks,
  artifactRevisions,
  documentTabs,
  documentV2Versions,
  generationSessions,
  MAX_ARTIFACT_BYTES,
} from "../adapters/postgres/db/artifact-schema.ts";
import type { AppDb, AppTx, Database } from "../adapters/postgres/db/client.ts";
import { user } from "../adapters/postgres/db/schema.ts";
import { listComments } from "../adapters/postgres/comments-repo.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { recordDocV2Notifications, shareNotificationDrafts } from "../domain/notifications/notifications.ts";
import { revisionRow } from "../domain/revisions.ts";
import { MAIN_TAB_ID } from "../domain/documents/service.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { originOf } from "../viewer/artifact.ts";
import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { renderDocV2Reading, type DocV2ReadingRenderOptions } from "@artiflow/domain/doc-v2-render";
import { docV2SpecializedRenderOptions } from "@artiflow/domain/doc-v2-specialized";
import { projectMarkdown } from "@artiflow/domain/doc-v2-markdown";
import {
  documentExportFormatSchema,
  documentExportMime,
  type DocumentExportFormat,
} from "@artiflow/contracts/document";
import {
  redactDocV2ExternalRefs,
  renderDocV2Docx,
  renderDocV2ExportHtml,
  renderDocV2Markdown,
  renderDocV2PlainText,
} from "@artiflow/domain/doc-v2-export";
import { renderDocumentExport } from "@artiflow/domain/document-export";
import { createPrintClient, type HtmlPdfPrinter } from "../adapters/print/client.ts";
import { dataUrlOf, pdfFailureOf, renderDocumentPdf } from "../adapters/print/document-pdf.ts";
import { artifactAsset, collectPublicAssetDigests } from "./assets.ts";
import { editsDocumentInApp, rendersInlineMarkdown, rendersScene } from "@artiflow/domain/kinds";
import {
  LINK_TOKEN_RE,
  assetIdsInPublicText,
  decodeSceneBytes,
  generateLinkToken,
  hashLinkToken,
  docV2AssetDigests,
  normalizedLinkOf,
  publicRenderOptionsOf,
  readPublicLinkRow,
  readPublicLinkRowById,
  resolvePublicLinkTab,
  revisionRowForTab,
  selectPublicTab,
  type NormalizedLink,
  type PreviewDocV2Override,
  type PublicLinkRow,
  type PublicLinkState,
  type PublicTabResult,
} from "./public-access.ts";
import { accessPage, missingTargetPage, NOT_FOUND_HEADERS, NOT_FOUND_PAGE } from "../viewer/chrome/theme.ts";
import { commentThreads } from "../viewer/model.ts";
import { liveLinkBanner, pinnedLinkBanner } from "../viewer/revisions.ts";
import { prepareViewer } from "../viewer/prepare.ts";
import { htmlView } from "../viewer/views/html.ts";
import {
  markdownView,
  renderShareMarkdown,
  type DeliveryDownload,
  type DeliveryTab,
} from "../viewer/views/markdown.ts";
import { renderViewOf, sceneView } from "../viewer/views/scene.ts";
import { commentTabOf, commentsOnTab } from "@artiflow/domain/comment-tabs";
import { parseSceneLink, planSceneView, sceneLinkGap } from "@artiflow/domain/scene-link";
import type { SceneV2 } from "@artiflow/domain/scene";
import { cookieMutationGuard, Rollback, sessionUserId } from "../http/index.ts";
import { publishedSceneResponse, requireScene } from "./published-scene.ts";
import { ACTIVE_ACCOUNT_STATUS } from "../identity/account-status.ts";
import { readPrincipal } from "../http/principal.ts";
import { readableArtifactPredicate } from "../adapters/postgres/artifact-access.ts";
import { postgresGenerationPorts } from "../adapters/postgres/generation-service.ts";
import { readGenerationLiveSnapshot, type GenerationLiveSnapshot } from "../domain/generation/live.ts";
import { announceShareAccessChanged } from "../collab/share-changes.ts";
import { liveReservationsOf, shareableIsCurrent } from "./generation-reader-scene.ts";
import { sceneAssetDigests } from "../adapters/postgres/asset-store.ts";
import { createPreviewAssetToken } from "./preview-token.ts";
import {
  DEFAULT_SHARE_ROLE,
  isShareRole,
  type LinkListResponse,
  type LinkReveal,
  type ShareListResponse,
  type ShareRole,
} from "@artiflow/contracts/shares";

type SharingAuth = ReturnType<typeof createAuth>;
export type SharingOptions = {
  database: Database;
  auth: SharingAuth;
  publicOrigin: string;
  principal?: true;
};

async function listShares(db: AppDb, artifactId: string) {
  return db
    .select({
      id: artifactShares.id,
      sharedWithUserId: artifactShares.sharedWithUserId,
      email: user.email,
      createdAt: artifactShares.createdAt,
      role: artifactShares.role,
    })
    .from(artifactShares)
    .innerJoin(user, eq(user.id, artifactShares.sharedWithUserId))
    .where(eq(artifactShares.artifactId, artifactId))
    .orderBy(asc(artifactShares.createdAt), asc(artifactShares.id))
    .limit(200);
}

async function findRecipient(db: AppDb, email: string) {
  return (
    await db
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(and(sql`lower(${user.email}) = lower(${email})`, eq(user.status, ACTIVE_ACCOUNT_STATUS)))
  )[0];
}

async function grantShare(db: AppDb, artifactId: string, recipientId: string, ownerId: string, role: ShareRole) {
  return (
    await db
      .insert(artifactShares)
      .values({ artifactId, sharedWithUserId: recipientId, grantedByUserId: ownerId, role })
      .onConflictDoNothing({ target: [artifactShares.artifactId, artifactShares.sharedWithUserId] })
      .returning({ id: artifactShares.id, createdAt: artifactShares.createdAt, role: artifactShares.role })
  )[0];
}

async function updateShareRole(db: AppDb, shareId: string, artifactId: string, role: ShareRole) {
  return (
    await db
      .update(artifactShares)
      .set({ role })
      .where(and(eq(artifactShares.id, shareId), eq(artifactShares.artifactId, artifactId)))
      .returning({
        id: artifactShares.id,
        role: artifactShares.role,
        sharedWithUserId: artifactShares.sharedWithUserId,
      })
  )[0];
}

async function revokeShare(db: AppDb, shareId: string, artifactId: string) {
  return db
    .delete(artifactShares)
    .where(and(eq(artifactShares.id, shareId), eq(artifactShares.artifactId, artifactId)))
    .returning({ id: artifactShares.id, sharedWithUserId: artifactShares.sharedWithUserId });
}

async function listLinks(db: AppDb, artifactId: string) {
  return db
    .select({
      id: artifactPublicLinks.id,
      name: artifactPublicLinks.name,
      createdAt: artifactPublicLinks.createdAt,
      revokedAt: artifactPublicLinks.revokedAt,
      showComments: artifactPublicLinks.showComments,
      pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
      pinnedRevisions: artifactPublicLinks.pinnedRevisions,
      pinnedTitle: artifactPublicLinks.pinnedTitle,
      tabs: artifactPublicLinks.tabs,
      downloads: artifactPublicLinks.downloads,
      showGeneration: artifactPublicLinks.showGeneration,
      pinnedRevisionNumber: artifactRevisions.revision,
      pinnedPublishedAt: artifactRevisions.createdAt,
    })
    .from(artifactPublicLinks)
    .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifactPublicLinks.pinnedRevisionId))
    .where(eq(artifactPublicLinks.artifactId, artifactId))
    .orderBy(asc(artifactPublicLinks.createdAt), asc(artifactPublicLinks.id))
    .limit(200);
}

type LinkWriteFields = {
  name?: string | null;
  showComments?: boolean;
  pinnedRevisionId?: string | null;
  pinnedRevisions?: Record<string, string> | null;
  pinnedTitle?: string | null;
  tabs?: string[] | null;
  downloads?: boolean;
  showGeneration?: boolean;
};
const LINK_NAME_MAX = 80;
const normalizeLinkName = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= LINK_NAME_MAX ? trimmed : undefined;
};
const currentRevisionIdOfTab = async (
  db: AppDb,
  artifactId: string,
  tabId: string,
  mainRevisionId: string | null,
): Promise<string | null> => {
  if (tabId === MAIN_TAB_ID) {
    if (mainRevisionId !== null && mainRevisionId.length > 0) return mainRevisionId;
    const rows = await db
      .select({ id: artifacts.currentRevisionId })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .limit(1);
    const id = Array.isArray(rows) ? (rows[0] as { id?: string | null } | undefined)?.id : undefined;
    return typeof id === "string" && id.length > 0 ? id : null;
  }
  const rows = await db
    .select({ currentRevisionId: documentTabs.currentRevisionId })
    .from(documentTabs)
    .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
    .limit(1);
  const id = Array.isArray(rows)
    ? (rows[0] as { currentRevisionId?: string | null } | undefined)?.currentRevisionId
    : undefined;
  return typeof id === "string" && id.length > 0 ? id : null;
};

async function insertLink(
  db: AppDb | AppTx,
  artifactId: string,
  tokenHash: string,
  rotatedFromId: string | null,
  fields: LinkWriteFields = {},
) {
  return (
    await db
      .insert(artifactPublicLinks)
      .values({
        artifactId,
        tokenHash,
        rotatedFromId,
        name: fields.name ?? null,
        showComments: fields.showComments ?? false,
        pinnedRevisionId: fields.pinnedRevisionId ?? null,
        tabs: fields.tabs ?? null,
        pinnedRevisions: fields.pinnedRevisions ?? null,
        pinnedTitle: fields.pinnedTitle ?? null,
        downloads: fields.downloads ?? false,
        showGeneration: fields.showGeneration ?? true,
      })
      .returning({
        id: artifactPublicLinks.id,
        name: artifactPublicLinks.name,
        createdAt: artifactPublicLinks.createdAt,
        showComments: artifactPublicLinks.showComments,
        pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
        pinnedRevisions: artifactPublicLinks.pinnedRevisions,
        tabs: artifactPublicLinks.tabs,
        downloads: artifactPublicLinks.downloads,
        showGeneration: artifactPublicLinks.showGeneration,
      })
  )[0];
}

async function linkState(db: AppDb | AppTx, linkId: string, artifactId: string) {
  return (
    await db
      .select({
        id: artifactPublicLinks.id,
        name: artifactPublicLinks.name,
        revokedAt: artifactPublicLinks.revokedAt,
        showComments: artifactPublicLinks.showComments,
        pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
        pinnedRevisions: artifactPublicLinks.pinnedRevisions,
        pinnedTitle: artifactPublicLinks.pinnedTitle,
        tabs: artifactPublicLinks.tabs,
        downloads: artifactPublicLinks.downloads,
        showGeneration: artifactPublicLinks.showGeneration,
      })
      .from(artifactPublicLinks)
      .where(and(eq(artifactPublicLinks.id, linkId), eq(artifactPublicLinks.artifactId, artifactId)))
  )[0];
}

async function revokeLink(db: AppDb | AppTx, linkId: string, artifactId: string) {
  return db
    .update(artifactPublicLinks)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(artifactPublicLinks.id, linkId),
        eq(artifactPublicLinks.artifactId, artifactId),
        isNull(artifactPublicLinks.revokedAt),
      ),
    )
    .returning({ id: artifactPublicLinks.id });
}

type LinkRefusal = "not_found" | "already_revoked";
class RollbackLink extends Rollback<LinkRefusal> {}

async function rotateLink(db: AppDb, linkId: string, artifactId: string) {
  try {
    return await db.transaction(async (tx) => {
      const current = await linkState(tx, linkId, artifactId);
      if (!current) throw new RollbackLink("not_found");
      if (current.revokedAt !== null) throw new RollbackLink("already_revoked");
      const { token, tokenHash } = generateLinkToken();
      const inserted = await insertLink(tx, artifactId, tokenHash, current.id, {
        name: current.name,
        showComments: current.showComments,
        pinnedRevisionId: current.pinnedRevisionId,
        pinnedRevisions: current.pinnedRevisions as Record<string, string> | null,
        pinnedTitle: current.pinnedTitle,
        tabs: current.tabs as string[] | null,
        downloads: current.downloads ?? false,
        showGeneration: current.showGeneration ?? true,
      });
      await revokeLink(tx, current.id, artifactId);
      return {
        ok: true as const,
        id: inserted?.id,
        token,
        name: inserted?.name ?? null,
        showComments: inserted?.showComments ?? false,
        pinnedRevisionId: inserted?.pinnedRevisionId ?? null,
        pinnedRevisions: inserted?.pinnedRevisions ?? null,
        tabs: inserted?.tabs ?? null,
        downloads: inserted?.downloads ?? false,
        showGeneration: inserted?.showGeneration !== false,
      };
    });
  } catch (error) {
    if (error instanceof RollbackLink) return { ok: false as const, error: error.carried };
    throw error;
  }
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const PUBLIC_DOWNLOAD_LABELS: Record<DocumentExportFormat, string> = {
  markdown: "Markdown (.md)",
  html: "HTML (.html)",
  text: "Plain text (.txt)",
  docx: "Word (.docx)",
  pdf: "PDF (.pdf)",
};
const PUBLIC_DOWNLOAD_FORMATS: readonly DocumentExportFormat[] = ["markdown", "html", "text", "docx", "pdf"];
const deliveryDownloadLinks = (token: string, tabId: string): DeliveryDownload[] =>
  PUBLIC_DOWNLOAD_FORMATS.map((format) => ({
    label: PUBLIC_DOWNLOAD_LABELS[format],
    href: `/share/${encodeURIComponent(token)}/export?format=${format}&tab=${encodeURIComponent(tabId)}`,
  }));

export type ShareViewerOptions = {
  database: Database;
  store: ArtifactStore;
  maxArtifactBytes?: number;
  printClient?: HtmlPdfPrinter;
  auth?: SharingAuth;
  previewSecret?: string;
};

async function ownedArtifactOf(
  db: AppDb,
  artifactId: string,
  ownerId: string,
): Promise<{ id: string; title: string | null; kind: string } | undefined> {
  return (
    await db
      .select({ id: artifacts.id, ownerId: artifacts.ownerId, title: artifacts.title, kind: artifacts.kind })
      .from(artifacts)
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.ownerId, ownerId), isNull(artifacts.deletedAt)))
  )[0];
}

async function ownedArtifactId(db: AppDb, artifactId: string, ownerId: string): Promise<string | undefined> {
  return (await ownedArtifactOf(db, artifactId, ownerId))?.id;
}

export async function canReadArtifact(db: AppDb, userId: string, artifactId: string): Promise<boolean> {
  return (
    (
      await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
    ).length > 0
  );
}

export { hashLinkToken, generateLinkToken, LINK_TOKEN_RE };
export type { PublicLinkState };

export function publicLinkState(
  row: { revokedAt?: Date | null; renewed?: boolean | null; deletedAt?: Date | null } | undefined,
): PublicLinkState {
  if (row === undefined) return "missing";
  if ((row.revokedAt !== null && row.revokedAt !== undefined) || row.renewed === true) return "link";
  if (row.deletedAt !== null && row.deletedAt !== undefined) return "missing";
  return "live";
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return email.length >= 3 && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

function guard(c: Context, publicOrigin: string, bearerServed: boolean): Response | null {
  if (bearerServed) return null;
  const rejected = cookieMutationGuard(c, publicOrigin);
  return rejected === null
    ? null
    : rejected === "origin_not_allowed"
      ? c.json({ error: rejected }, 403)
      : c.json({ error: rejected }, 415);
}

export function createSharingApp(options: SharingOptions): Hono {
  const { database, auth, publicOrigin } = options;
  const db = database.db;
  const documents = drizzleDocumentStore(database);
  const app = new Hono();
  const shareUrl = (token: string): string => `${publicOrigin}/share/${token}`;
  const linkParam = (c: Context): string | null => {
    const linkId = c.req.param("linkId");
    return linkId !== undefined && UUID_RE.test(linkId) ? linkId : null;
  };

  app.get("/api/artifacts/:id/shares", async (c) => {
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    if (!(await ownedArtifactId(db, c.req.param("id"), ownerId))) return c.json({ error: "not_found" }, 404);
    const rows = await listShares(db, c.req.param("id"));
    const shares = rows.map((row) => ({
      id: row.id,
      sharedWithUserId: row.sharedWithUserId,
      sharedWith: { email: row.email },
      createdAt: row.createdAt.toISOString(),
      role: row.role as ShareRole,
    }));
    return c.json({ shares } satisfies ShareListResponse);
  });

  app.post("/api/artifacts/:id/shares", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    if (!(await ownedArtifactId(db, c.req.param("id"), ownerId))) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { email?: unknown; role?: unknown } | null;
    const email = normalizeEmail(body?.email);
    if (!email) return c.json({ error: "invalid_email" }, 400);
    let role: ShareRole = DEFAULT_SHARE_ROLE;
    if (body?.role !== undefined) {
      if (!isShareRole(body.role)) return c.json({ error: "invalid_role" }, 400);
      role = body.role;
    }
    const recipient = await findRecipient(db, email);
    if (!recipient) return c.json({ error: "recipient_not_found" }, 404);
    if (recipient.id === ownerId) return c.json({ error: "invalid_recipient" }, 400);
    const row = await grantShare(db, c.req.param("id"), recipient.id, ownerId, role);
    if (!row) return c.json({ error: "already_shared" }, 409);
    await recordDocV2Notifications(
      db,
      shareNotificationDrafts({
        artifactId: c.req.param("id"),
        shareId: row.id,
        actorId: ownerId,
        recipientId: recipient.id,
      }),
    );
    return c.json(
      {
        id: row.id,
        sharedWith: { email: recipient.email },
        createdAt: row.createdAt.toISOString(),
        role: row.role as ShareRole,
      },
      201,
    );
  });

  app.delete("/api/artifacts/:id/shares/:shareId", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    if (!(await ownedArtifactId(db, artifactId, ownerId))) return c.json({ error: "not_found" }, 404);
    const shareId = c.req.param("shareId");
    if (!UUID_RE.test(shareId)) return c.json({ error: "not_found" }, 404);
    const revoked = await revokeShare(db, shareId, artifactId);
    if (revoked.length === 0) return c.json({ error: "not_found" }, 404);
    for (const row of revoked) announceShareAccessChanged({ artifactId, userId: row.sharedWithUserId });
    return c.json({ ok: true }, 200);
  });

  app.patch("/api/artifacts/:id/shares/:shareId", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    if (!(await ownedArtifactId(db, artifactId, ownerId))) return c.json({ error: "not_found" }, 404);
    const shareId = c.req.param("shareId");
    if (!UUID_RE.test(shareId)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { role?: unknown } | null;
    if (!isShareRole(body?.role)) return c.json({ error: "invalid_role" }, 400);
    const updated = await updateShareRole(db, shareId, artifactId, body.role);
    if (!updated) return c.json({ error: "not_found" }, 404);
    announceShareAccessChanged({ artifactId, userId: updated.sharedWithUserId });
    return c.json({ id: updated.id, role: updated.role as ShareRole }, 200);
  });

  app.get("/api/artifacts/:id/links", async (c) => {
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    if (!(await ownedArtifactId(db, c.req.param("id"), ownerId))) return c.json({ error: "not_found" }, 404);
    const rows = await listLinks(db, c.req.param("id"));
    const links = rows.map((row) => ({
      id: row.id,
      name: row.name ?? null,
      createdAt: row.createdAt.toISOString(),
      revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
      showComments: row.showComments,
      pinnedRevisionId: row.pinnedRevisionId ?? null,
      pinnedRevisionNumber: row.pinnedRevisionNumber ?? null,
      pinnedPublishedAt: row.pinnedPublishedAt === null ? null : row.pinnedPublishedAt.toISOString(),
      pinnedTitle: row.pinnedTitle ?? null,
      tabs: Array.isArray(row.tabs) ? row.tabs : null,
      pinnedRevisions:
        row.pinnedRevisions !== null && typeof row.pinnedRevisions === "object" && !Array.isArray(row.pinnedRevisions)
          ? (row.pinnedRevisions as Record<string, string>)
          : null,
      downloads: row.downloads === true,
      showGeneration: row.showGeneration !== false,
    }));
    return c.json({ links } satisfies LinkListResponse);
  });

  app.patch("/api/artifacts/:id/links/:linkId", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    const artifact = await ownedArtifactOf(db, artifactId, ownerId);
    if (!artifact) return c.json({ error: "not_found" }, 404);
    const linkId = linkParam(c);
    if (!linkId) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body !== "object" || Array.isArray(body))
      return c.json({ error: "invalid_request" }, 400);
    const updates: Record<string, unknown> = {};
    if ("name" in body) {
      const nextName = normalizeLinkName(body.name);
      if (nextName === undefined) return c.json({ error: "invalid_name" }, 400);
      updates.name = nextName;
    }
    if ("showComments" in body) {
      if (typeof body.showComments !== "boolean") return c.json({ error: "invalid_show_comments" }, 400);
      updates.showComments = body.showComments;
    }
    if ("downloads" in body || "allowDownloads" in body) {
      const value = "downloads" in body ? body.downloads : body.allowDownloads;
      if (typeof value !== "boolean") return c.json({ error: "invalid_downloads" }, 400);
      updates.downloads = value;
    }
    if ("showGeneration" in body) {
      if (typeof body.showGeneration !== "boolean") return c.json({ error: "invalid_show_generation" }, 400);
      updates.showGeneration = body.showGeneration;
    }
    const current = await linkState(db, linkId, artifactId);
    if (!current) return c.json({ error: "not_found" }, 404);
    if (current.revokedAt !== null) return c.json({ error: "already_revoked" }, 409);
    if ("tabs" in body) {
      if (!Array.isArray(body.tabs) || body.tabs.length === 0 || body.tabs.some((entry) => typeof entry !== "string"))
        return c.json({ error: "invalid_tabs" }, 400);
      const requested = body.tabs as string[];
      const unique = [...new Set(requested)];
      if (unique.some((tabId) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId)))
        return c.json({ error: "invalid_tabs" }, 400);
      const effectiveTabs = new Set(unique.filter((tabId) => tabId !== MAIN_TAB_ID));
      if (effectiveTabs.size > 0) {
        if (!rendersInlineMarkdown(artifact.kind)) return c.json({ error: "invalid_tabs" }, 400);
        const known = await documents.readTabs?.(artifactId);
        const knownIds = new Set((known ?? []).map((tab) => tab.tabId));
        if ([...effectiveTabs].some((tabId) => !knownIds.has(tabId))) return c.json({ error: "invalid_tabs" }, 400);
      }
      const previous = Array.isArray(current.tabs) ? (current.tabs as string[]) : null;
      if (previous === null && unique.some((tabId) => tabId !== MAIN_TAB_ID))
        return c.json({ error: "tabs_not_allowed" }, 403);
      updates.tabs = previous === null ? null : unique;
    }
    const repinToCurrent = body.repinToCurrent === true;
    if (repinToCurrent && ("pinnedRevisions" in body || "pinnedRevisionId" in body))
      return c.json({ error: "invalid_pinned_revisions" }, 400);
    if (repinToCurrent) {
      const allowed = Array.isArray(updates.tabs)
        ? (updates.tabs as string[])
        : Array.isArray(current.tabs)
          ? (current.tabs as string[])
          : [MAIN_TAB_ID];
      const map: Record<string, string> = {};
      let mainRevisionId: string | null = null;
      for (const tabId of allowed) {
        const currentId = await currentRevisionIdOfTab(db, artifactId, tabId, null);
        if (currentId === null) return c.json({ error: "revision_not_found" }, 404);
        const found = await revisionRowForTab(db, artifactId, tabId, currentId);
        if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
        map[tabId] = currentId;
        if (tabId === MAIN_TAB_ID) mainRevisionId = currentId;
      }
      updates.pinnedRevisions = map;
      updates.pinnedRevisionId = mainRevisionId;
      updates.pinnedTitle = artifact.title;
    }
    if ("pinnedRevisions" in body || "pinnedRevisionId" in body) {
      const rawMap = body.pinnedRevisions;
      let map: Record<string, string> | null = null;
      if (rawMap !== undefined && rawMap !== null) {
        if (typeof rawMap !== "object" || Array.isArray(rawMap))
          return c.json({ error: "invalid_pinned_revisions" }, 400);
        const entries = Object.entries(rawMap as Record<string, unknown>);
        if (entries.length === 0) return c.json({ error: "invalid_pinned_revisions" }, 400);
        map = {};
        for (const [tabId, revisionId] of entries) {
          if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId) || typeof revisionId !== "string" || !UUID_RE.test(revisionId))
            return c.json({ error: "invalid_revision_id" }, 400);
          const found = await revisionRowForTab(db, artifactId, tabId, revisionId);
          if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
          map[tabId] = revisionId;
        }
      } else if (typeof body.pinnedRevisionId === "string") {
        if (!UUID_RE.test(body.pinnedRevisionId)) return c.json({ error: "invalid_revision_id" }, 400);
        const found = await revisionRowForTab(db, artifactId, MAIN_TAB_ID, body.pinnedRevisionId);
        if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
        map = { main: body.pinnedRevisionId };
      }
      if (map === null) {
        updates.pinnedRevisions = null;
        updates.pinnedRevisionId = null;
        updates.pinnedTitle = null;
      } else {
        const allowed = Array.isArray(updates.tabs)
          ? (updates.tabs as string[])
          : Array.isArray(current.tabs)
            ? (current.tabs as string[])
            : [MAIN_TAB_ID];
        if (Object.keys(map).some((tabId) => !allowed.includes(tabId)))
          return c.json({ error: "invalid_pinned_revisions" }, 400);
        updates.pinnedRevisions = map;
        updates.pinnedRevisionId = map.main ?? null;
        updates.pinnedTitle = artifact.title;
      }
    }
    if (
      "tabs" in body &&
      Array.isArray(updates.tabs) &&
      !("pinnedRevisions" in body || "pinnedRevisionId" in body || repinToCurrent)
    ) {
      const existingPinned =
        current.pinnedRevisions !== null &&
        typeof current.pinnedRevisions === "object" &&
        !Array.isArray(current.pinnedRevisions)
          ? (current.pinnedRevisions as Record<string, string>)
          : null;
      if (existingPinned !== null) {
        const nextMap: Record<string, string> = { ...existingPinned };
        for (const tabId of updates.tabs as string[]) {
          if (nextMap[tabId] !== undefined) continue;
          const currentId = await currentRevisionIdOfTab(db, artifactId, tabId, null);
          if (currentId === null) return c.json({ error: "revision_not_found" }, 404);
          const found = await revisionRowForTab(db, artifactId, tabId, currentId);
          if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
          nextMap[tabId] = currentId;
        }
        updates.pinnedRevisions = nextMap;
        if (updates.pinnedRevisionId === undefined)
          updates.pinnedRevisionId = nextMap.main ?? current.pinnedRevisionId ?? null;
      }
    }
    if (Object.keys(updates).length === 0) return c.json({ error: "invalid_request" }, 400);
    const updated = await db
      .update(artifactPublicLinks)
      .set(updates)
      .where(
        and(
          eq(artifactPublicLinks.id, linkId),
          eq(artifactPublicLinks.artifactId, artifactId),
          isNull(artifactPublicLinks.revokedAt),
        ),
      )
      .returning({
        id: artifactPublicLinks.id,
        name: artifactPublicLinks.name,
        showComments: artifactPublicLinks.showComments,
        tabs: artifactPublicLinks.tabs,
        downloads: artifactPublicLinks.downloads,
        showGeneration: artifactPublicLinks.showGeneration,
        pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
        pinnedRevisions: artifactPublicLinks.pinnedRevisions,
      });
    if (updated.length === 0) {
      const state = await linkState(db, linkId, artifactId);
      return !state ? c.json({ error: "not_found" }, 404) : c.json({ error: "already_revoked" }, 409);
    }
    const row = updated[0]!;
    return c.json(
      {
        id: row.id,
        name: row.name ?? null,
        showComments: row.showComments,
        tabs: Array.isArray(row.tabs) ? row.tabs : null,
        downloads: row.downloads === true,
        showGeneration: row.showGeneration !== false,
        pinnedRevisionId: row.pinnedRevisionId ?? null,
        pinnedRevisions:
          row.pinnedRevisions !== null && typeof row.pinnedRevisions === "object" && !Array.isArray(row.pinnedRevisions)
            ? (row.pinnedRevisions as Record<string, string>)
            : null,
      },
      200,
    );
  });
  app.post("/api/artifacts/:id/links", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    const artifact = await ownedArtifactOf(db, artifactId, ownerId);
    if (!artifact) return c.json({ error: "not_found" }, 404);
    const rawBody = await c.req.json().catch(() => null);
    const body = (rawBody === null ? {} : rawBody) as Record<string, unknown>;
    if (typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid_request" }, 400);
    const downloadsRaw = "downloads" in body ? body.downloads : body.allowDownloads;
    if (downloadsRaw !== undefined && typeof downloadsRaw !== "boolean")
      return c.json({ error: "invalid_downloads" }, 400);
    if (body.showGeneration !== undefined && typeof body.showGeneration !== "boolean")
      return c.json({ error: "invalid_show_generation" }, 400);
    if (body.showComments !== undefined && typeof body.showComments !== "boolean")
      return c.json({ error: "invalid_show_comments" }, 400);
    let tabs: string[] | null = null;
    if (body.tabs !== undefined) {
      if (!Array.isArray(body.tabs) || body.tabs.length === 0 || body.tabs.some((entry) => typeof entry !== "string"))
        return c.json({ error: "invalid_tabs" }, 400);
      const unique = [...new Set(body.tabs as string[])];
      if (unique.some((tabId) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId)))
        return c.json({ error: "invalid_tabs" }, 400);
      const nonMain = unique.filter((tabId) => tabId !== MAIN_TAB_ID);
      if (nonMain.length > 0) {
        if (!rendersInlineMarkdown(artifact.kind)) return c.json({ error: "invalid_tabs" }, 400);
        const known = await documents.readTabs?.(artifactId);
        const knownIds = new Set((known ?? []).map((tab) => tab.tabId));
        if (nonMain.some((tabId) => !knownIds.has(tabId))) return c.json({ error: "invalid_tabs" }, 400);
      }
      tabs = unique;
    }
    const pinnedMapRaw = body.pinnedRevisions;
    const wanted = body.pinnedRevisionId;
    let pinnedRevisions: Record<string, string> | null = null;
    let pinnedTitle: string | null = null;
    let pinnedRevisionId: string | null = null;
    let pinnedRevisionNumber: number | null = null;
    if (pinnedMapRaw !== undefined && pinnedMapRaw !== null) {
      if (typeof pinnedMapRaw !== "object" || Array.isArray(pinnedMapRaw))
        return c.json({ error: "invalid_pinned_revisions" }, 400);
      const entries = Object.entries(pinnedMapRaw as Record<string, unknown>);
      if (entries.length === 0) return c.json({ error: "invalid_pinned_revisions" }, 400);
      const allowed = tabs ?? entries.map(([tabId]) => tabId);
      if (tabs === null) {
        if (allowed.some((tabId) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tabId)))
          return c.json({ error: "invalid_tabs" }, 400);
        tabs = [...new Set(allowed)];
      }
      if (entries.length !== allowed.length || entries.some(([tabId]) => !allowed.includes(tabId)))
        return c.json({ error: "invalid_pinned_revisions" }, 400);
      const map: Record<string, string> = {};
      let mainNumber: number | null = null;
      for (const [tabId, rawRevision] of entries) {
        if (typeof rawRevision !== "string" || !UUID_RE.test(rawRevision))
          return c.json({ error: "invalid_revision_id" }, 400);
        const found = await revisionRowForTab(db, artifactId, tabId, rawRevision);
        if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
        map[tabId] = rawRevision;
        if (tabId === MAIN_TAB_ID) mainNumber = found.revisionNumber;
      }
      pinnedRevisions = map;
      pinnedRevisionId = map.main ?? null;
      pinnedRevisionNumber = mainNumber;
      pinnedTitle = artifact.title;
    } else if (wanted !== undefined && wanted !== null) {
      if (typeof wanted !== "string" || !UUID_RE.test(wanted)) return c.json({ error: "invalid_revision_id" }, 400);
      const found = await revisionRow(db, artifactId, wanted);
      if (found === undefined) return c.json({ error: "revision_not_found" }, 404);
      pinnedRevisions = { main: wanted };
      pinnedRevisionId = wanted;
      pinnedRevisionNumber = found.revisionNumber;
      pinnedTitle = artifact.title;
      if (tabs !== null) {
        for (const tabId of tabs) {
          if (tabId === MAIN_TAB_ID) continue;
          const tabRows = await documents.readTabs?.(artifactId);
          const tab = (tabRows ?? []).find((entry) => entry.tabId === tabId);
          if (tab === undefined || tab.currentRevisionId === null) return c.json({ error: "revision_not_found" }, 404);
          const other = await revisionRowForTab(db, artifactId, tabId, tab.currentRevisionId);
          if (other === undefined) return c.json({ error: "revision_not_found" }, 404);
          pinnedRevisions[tabId] = other.id ?? tab.currentRevisionId;
        }
      }
    }
    const explicitTabs = tabs ?? [MAIN_TAB_ID];
    let linkName: string | null = null;
    if ("name" in body) {
      const parsedName = normalizeLinkName(body.name);
      if (parsedName === undefined) return c.json({ error: "invalid_name" }, 400);
      linkName = parsedName;
    }
    const { token, tokenHash } = generateLinkToken();
    const created = await insertLink(db, artifactId, tokenHash, null, {
      name: linkName,
      showComments: body.showComments === true,
      pinnedRevisionId,
      pinnedRevisions,
      pinnedTitle,
      tabs: explicitTabs,
      downloads: downloadsRaw === true,
      showGeneration: body.showGeneration !== false,
    });
    return c.json(
      {
        id: created?.id,
        url: shareUrl(token),
        token,
        name: created?.name ?? null,
        showComments: created?.showComments ?? false,
        pinnedRevisionId,
        pinnedRevisionNumber,
        tabs: Array.isArray(created?.tabs) ? (created.tabs as string[]) : explicitTabs,
        pinnedRevisions:
          created?.pinnedRevisions !== null &&
          typeof created?.pinnedRevisions === "object" &&
          !Array.isArray(created.pinnedRevisions)
            ? (created.pinnedRevisions as Record<string, string>)
            : pinnedRevisions,
        downloads: created?.downloads === true || downloadsRaw === true,
        showGeneration: created?.showGeneration !== false,
      } satisfies LinkReveal,
      201,
    );
  });
  app.post("/api/artifacts/:id/links/:linkId/rotate", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    if (!(await ownedArtifactId(db, artifactId, ownerId))) return c.json({ error: "not_found" }, 404);
    const linkId = linkParam(c);
    if (!linkId) return c.json({ error: "not_found" }, 404);
    const rotated = await rotateLink(db, linkId, artifactId);
    if (!rotated.ok) return c.json({ error: rotated.error }, rotated.error === "not_found" ? 404 : 409);
    return c.json(
      {
        id: rotated.id,
        url: shareUrl(rotated.token),
        token: rotated.token,
        name: rotated.name,
        showComments: rotated.showComments,
        pinnedRevisionId: rotated.pinnedRevisionId,
        tabs: Array.isArray(rotated.tabs) ? (rotated.tabs as string[]) : null,
        pinnedRevisions: (rotated.pinnedRevisions as Record<string, string> | null) ?? null,
        downloads: rotated.downloads,
        showGeneration: rotated.showGeneration,
      } satisfies LinkReveal,
      201,
    );
  });

  app.delete("/api/artifacts/:id/links/:linkId", async (c) => {
    const rejected = guard(c, publicOrigin, options.principal === true);
    if (rejected) return rejected;
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    if (!(await ownedArtifactId(db, artifactId, ownerId))) return c.json({ error: "not_found" }, 404);
    const linkId = linkParam(c);
    if (!linkId) return c.json({ error: "not_found" }, 404);
    const revoked = await revokeLink(db, linkId, artifactId);
    if (revoked.length > 0) return c.json({ ok: true }, 200);
    const state = await linkState(db, linkId, artifactId);
    return !state ? c.json({ error: "not_found" }, 404) : c.json({ error: "already_revoked" }, 409);
  });

  return app;
}

const EXPORT_LANG_RE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

const exportLangOf = (c: Context): string | undefined => {
  const query = c.req.query("lang");
  if (query !== undefined) return EXPORT_LANG_RE.test(query) ? query : undefined;
  const header = c.req.header("accept-language");
  if (header === undefined) return undefined;
  const first = header.split(",")[0]?.split(";")[0]?.trim() ?? "";
  return EXPORT_LANG_RE.test(first) ? first : undefined;
};

const contentDispositionOf = (title: string, format: DocumentExportFormat): string => {
  const extension = documentExportMime[format].includes("markdown") ? "md" : format === "text" ? "txt" : format;
  const stem =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || "document";
  const encoded = encodeURIComponent(`${title}.${extension}`).replaceAll("'", "%27");
  return `attachment; filename="${stem}.${extension}"; filename*=UTF-8''${encoded}`;
};

const rewritePreviewAssetUrls = (
  html: string,
  artifactId: string,
  token: string,
  digests: ReadonlySet<string>,
): string => {
  if (token.length === 0 || digests.size === 0) return html;
  let rewritten = html;
  const base = `/artifact/${encodeURIComponent(artifactId)}/asset/`;
  for (const digest of digests) {
    const path = `${base}${digest}`;
    rewritten = rewritten.replaceAll(path, `${path}?preview=${encodeURIComponent(token)}`);
  }
  return rewritten;
};

export function createShareViewerApp(options: ShareViewerOptions): Hono {
  const { database, store } = options;
  const db = database.db;
  const previewSecret = options.previewSecret ?? randomBytes(32).toString("hex");
  const maxBytes = Math.min(options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES, MAX_ARTIFACT_BYTES);
  const documents = drizzleDocumentStore(database);
  const deps = { db, store, documents, maxBytes };
  const printer = options.printClient ?? createPrintClient();
  const app = new Hono();
  const publicHeaders = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  };

  const linkOfToken = async (token: string): Promise<NormalizedLink | null> => {
    if (!LINK_TOKEN_RE.test(token)) return null;
    const row = await readPublicLinkRow(db, hashLinkToken(token));
    return row === undefined ? null : normalizedLinkOf(row);
  };

  const versionRefusal = (c: Context, result: Extract<PublicTabResult, { ok: false }>): Response => {
    if (result.reason === "unsupported_document_version")
      return c.json(
        {
          error: "unsupported_document_version",
          ...(result.formatVersion === undefined ? {} : { formatVersion: result.formatVersion }),
        },
        409,
        publicHeaders,
      );
    if (result.reason === "unavailable") return c.json({ error: "artifact_unavailable" }, 500, publicHeaders);
    return c.json({ error: "not_found" }, 404, publicHeaders);
  };

  const tabOfRequest = (c: Context, link: NormalizedLink): { ok: true; tabId: string } | { ok: false } => {
    const raw = c.req.query("tab") ?? c.req.query("tabId");
    const selection = selectPublicTab(link, raw);
    return selection.ok ? { ok: true, tabId: selection.tabId } : { ok: false };
  };

  const tabQueryOf = (link: NormalizedLink, tabId: string): string => {
    const defaultTab = link.allowedTabs[0] ?? MAIN_TAB_ID;
    return link.tabs !== null || tabId !== defaultTab || tabId !== MAIN_TAB_ID
      ? `tab=${encodeURIComponent(tabId)}`
      : "";
  };

  const deliveryTabsOf = async (link: NormalizedLink, baseHref: string, currentTab: string): Promise<DeliveryTab[]> => {
    if (!rendersInlineMarkdown(link.kind) || link.allowedTabs.length <= 1) return [];
    let rows: { tabId: string; name: string }[] = [];
    try {
      rows = (await documents.readTabs?.(link.artifactId)) ?? [];
    } catch {
      rows = [];
    }
    const names = new Map(rows.map((row) => [row.tabId, row.name] as const));
    const separator = baseHref.includes("?") ? "&" : "?";
    const tabs: DeliveryTab[] = [];
    for (const tabId of link.allowedTabs) {
      const name = names.get(tabId) ?? (tabId === MAIN_TAB_ID ? "Main" : undefined);
      if (name === undefined) continue;
      tabs.push({
        tabId,
        name: name.trim() === "" ? (tabId === MAIN_TAB_ID ? "Main" : tabId) : name,
        href: `${baseHref}${separator}tab=${encodeURIComponent(tabId)}`,
        current: tabId === currentTab,
      });
    }
    return tabs;
  };

  const liveConfigOf = (link: NormalizedLink, token: string, tabId: string) => {
    if (link.pinned || !link.showGeneration) return undefined;
    const encoded = encodeURIComponent(token);
    const suffix = tabQueryOf(link, tabId);
    const withQuery = (path: string, query: string): string =>
      query.length === 0 ? path : `${path}${path.includes("?") ? "&" : "?"}${query}`;
    return {
      snapshotUrl: withQuery(`/api/share/${encoded}/generation`, suffix),
      eventsUrl: withQuery(`/api/share/${encoded}/generation/events`, suffix),
      fragmentUrl: withQuery(`/api/share/${encoded}/generation/fragment`, suffix),
      metaUrl: withQuery(`/share/${encoded}?meta=1`, suffix),
    };
  };

  const publicDownload = async (c: Context, token: string): Promise<Response> => {
    const link = await linkOfToken(token);
    if (link === null || link.state !== "live") return c.json({ error: "not_found" }, 404, publicHeaders);
    if (!link.downloads) return c.json({ error: "not_found" }, 404, publicHeaders);
    if (!editsDocumentInApp(link.kind)) return c.json({ error: "wrong_kind" }, 409, publicHeaders);
    const tabSelection = tabOfRequest(c, link);
    if (!tabSelection.ok) return c.json({ error: "not_found" }, 404, publicHeaders);
    const format = documentExportFormatSchema.safeParse(c.req.query("format"));
    if (!format.success) return c.json({ error: "unknown_format" }, 400, publicHeaders);
    const result = await resolvePublicLinkTab(deps, link, tabSelection.tabId, { readBytes: true });
    if (!result.ok) return versionRefusal(c, result);
    const title = link.title === null || link.title.trim().length === 0 ? "document" : link.title;
    const publicPdf = async (): Promise<Uint8Array> => {
      if (result.formatVersion === 1) {
        return renderDocumentExport({
          text: result.text ?? "",
          format: "pdf",
          title,
          pdfRenderer: async (html) => (await printer.print(html)).pdf,
        });
      }
      if (result.doc === undefined) throw new Error("v2 public document missing");
      const options = await publicRenderOptionsOf(deps, link, token, tabSelection.tabId, result);
      const allowedAssets = await collectPublicAssetDigests({
        db,
        store,
        documents,
        link,
        artifactId: link.artifactId,
      });
      const images = new Map<string, string>();
      for (const sha256 of docV2AssetDigests(result.doc)) {
        if (!allowedAssets.has(sha256)) continue;
        const asset = await artifactAsset(db, link.artifactId, sha256);
        if (asset === undefined) continue;
        const read = await store.getAsset(asset.storageKey, sha256);
        if (!read.ok) continue;
        images.set(sha256, dataUrlOf(asset.contentType, read.value.bytes));
      }
      const { pdf } = await renderDocumentPdf(printer, {
        document: result.document ?? result.doc,
        title,
        resolveImage: (image) => {
          const src = images.get(image.sha256);
          return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
        },
        resolveInternalRef: options.resolveInternalRef,
        resolveLink: options.resolveLink,
        tabs: options.tabs,
        allowedTabIds: options.allowedTabIds,
      });
      return pdf;
    };
    const lang = exportLangOf(c);
    let bytes: Uint8Array | null = null;
    if (format.data === "pdf") {
      try {
        bytes = await publicPdf();
      } catch (error) {
        const failure = pdfFailureOf(error);
        return c.json(failure.body, failure.status, publicHeaders);
      }
    } else if (result.formatVersion === 2 && result.doc !== undefined) {
      const options = await publicRenderOptionsOf(deps, link, token, tabSelection.tabId, result);
      const allowedAssets = await collectPublicAssetDigests({
        db,
        store,
        documents,
        link,
        artifactId: link.artifactId,
      });
      const images = new Map<string, string>();
      for (const sha256 of docV2AssetDigests(result.doc)) {
        if (!allowedAssets.has(sha256)) continue;
        const asset = await artifactAsset(db, link.artifactId, sha256);
        if (asset === undefined) continue;
        const read = await store.getAsset(asset.storageKey, sha256);
        if (!read.ok) continue;
        images.set(sha256, dataUrlOf(asset.contentType, read.value.bytes));
      }
      const sanitized = redactDocV2ExternalRefs(result.doc);
      const resolveImage: DocV2ReadingRenderOptions["resolveImage"] = (image) => {
        const src = images.get(image.sha256);
        return src === undefined ? { kind: "unavailable" } : { kind: "authorized", src };
      };
      const exportOptions = {
        ...options,
        resolveInternalRef: (ref: { nodeId: string; targetNodeId: string; label: string }) => {
          const decision = options.resolveInternalRef(ref);
          if (decision.kind === "link" && (decision.href ?? "").startsWith("#")) return decision;
          return { kind: "plain" as const };
        },
        resolveLink: (linkRef: { href: string; title: string | null; text: string }) => {
          const decision = options.resolveLink(linkRef);
          if (decision.kind !== "link") return decision;
          const target = decision.href ?? linkRef.href;
          if (target.startsWith("#") || /^(?:https?:\/\/|mailto:|tel:)/i.test(target)) return decision;
          return { kind: "plain" as const };
        },
      };
      if (format.data === "html") {
        const rendered = renderDocV2ExportHtml(sanitized, {
          title,
          ...(lang === undefined ? {} : { lang }),
          mode: "screen",
          ...exportOptions,
          resolveImage,
        });
        bytes = rendered.ok ? new TextEncoder().encode(rendered.html) : null;
      } else if (format.data === "docx") {
        bytes = await renderDocV2Docx(sanitized, exportOptions);
      } else if (format.data === "text") {
        bytes = new TextEncoder().encode(renderDocV2PlainText(sanitized, exportOptions));
      } else if (format.data === "markdown") {
        bytes = new TextEncoder().encode(renderDocV2Markdown(sanitized));
      }
    } else {
      bytes = await renderDocumentExport({
        text: result.text ?? "",
        format: format.data,
        title,
        ...(lang === undefined ? {} : { lang }),
      });
    }
    if (bytes === null) {
      if (result.formatVersion === 2 && format.data !== "html")
        return c.json(
          { error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: 2, format: format.data },
          409,
          publicHeaders,
        );
      return c.json({ error: "artifact_unavailable" }, 500, publicHeaders);
    }
    return c.body(new Uint8Array(bytes), 200, {
      ...publicHeaders,
      "content-type": documentExportMime[format.data],
      "content-disposition": contentDispositionOf(title, format.data),
    });
  };

  app.get("/api/share/:token/export", (c) => publicDownload(c, c.req.param("token")));
  app.get("/share/:token/export", (c) => publicDownload(c, c.req.param("token")));
  app.get("/api/share/:token/download", (c) => publicDownload(c, c.req.param("token")));
  app.get("/share/:token/download", (c) => publicDownload(c, c.req.param("token")));

  app.get("/share/:token/comments", async (c) => {
    const token = c.req.param("token");
    const link = await linkOfToken(token);
    if (link === null || link.state !== "live") return c.json({ error: "not_found" }, 404, publicHeaders);
    if (link.pinned || !link.showComments || rendersScene(link.kind) || link.allowedTabs.length === 0)
      return c.json({ error: "not_found" }, 404, publicHeaders);
    const tabSelection = tabOfRequest(c, link);
    if (!tabSelection.ok) return c.json({ error: "not_found" }, 404, publicHeaders);
    const resolved = await resolvePublicLinkTab(deps, link, tabSelection.tabId, { metaOnly: true });
    if (!resolved.ok) {
      if (resolved.reason === "unsupported_document_version") return versionRefusal(c, resolved);
      return c.json({ error: "not_found" }, 404, publicHeaders);
    }
    const rows = commentsOnTab(await listComments(db, link.artifactId, true), tabSelection.tabId);
    const serialize = (comment: (typeof rows)[number]) => ({
      id: comment.id,
      authorId: comment.authorId,
      author: { id: comment.authorId, name: comment.authorName ?? "", image: comment.authorImage ?? null },
      anchor: comment.anchor ?? null,
      body: comment.body,
      resolvedAt: comment.resolvedAt?.toISOString() ?? null,
      createdAt: comment.createdAt.toISOString(),
      canDelete: false,
    });
    return c.json(
      {
        comments: rows
          .filter((comment) => comment.parentId === null)
          .map((comment) => ({
            ...serialize(comment),
            tabId: commentTabOf(comment),
            replies: rows.filter((reply) => reply.parentId === comment.id).map(serialize),
          })),
      },
      200,
      publicHeaders,
    );
  });

  app.get("/api/share/:token/published", async (c) => {
    c.header("cache-control", "no-store");
    c.header("x-robots-tag", "noindex");
    c.header("x-content-type-options", "nosniff");
    const token = c.req.param("token");
    const link = await linkOfToken(token);
    if (link === null || link.state !== "live") return c.json({ error: "not_found" }, 404, publicHeaders);
    const wrongKind = requireScene(c, { kind: link.kind });
    if (wrongKind) return wrongKind;
    const tabSelection = tabOfRequest(c, link);
    if (!tabSelection.ok) return c.json({ error: "not_found" }, 404, publicHeaders);
    const result = await resolvePublicLinkTab(deps, link, tabSelection.tabId, { metaOnly: true });
    if (!result.ok) return versionRefusal(c, result);
    if (result.revisionId === null || result.storageKey === null)
      return c.json({ error: "no_current_revision" }, 409, publicHeaders);
    return publishedSceneResponse(c, {
      store,
      maxArtifactBytes: options.maxArtifactBytes,
      revision: {
        artifactId: link.artifactId,
        revisionId: result.revisionId,
        revisionNumber: result.revisionNumber,
        storageKey: result.storageKey,
        sha256: result.sha256,
      },
      access: "view",
      headers: publicHeaders,
    });
  });

  app.get("/share/:token", async (c) => {
    const token = c.req.param("token");
    const missingRefusal = () => c.html(NOT_FOUND_PAGE, 404, NOT_FOUND_HEADERS);
    if (!LINK_TOKEN_RE.test(token)) return missingRefusal();
    const meta = new URL(c.req.url).searchParams.getAll("meta");
    if (meta.length > 1 || (meta.length === 1 && meta[0] !== "1")) return missingRefusal();
    const link = await linkOfToken(token);
    if (link !== null && link.state === "link") return c.html(accessPage({ reason: "link" }), 404, NOT_FOUND_HEADERS);
    if (link === null || link.state !== "live") return missingRefusal();
    const tabSelection = tabOfRequest(c, link);
    if (!tabSelection.ok) return missingRefusal();
    const tabId = tabSelection.tabId;
    const result = await resolvePublicLinkTab(
      deps,
      link,
      tabId,
      meta.length === 1 ? { metaOnly: true, readBytes: false } : { readBytes: true },
    );
    if (!result.ok) {
      if (result.reason === "unsupported_document_version") return versionRefusal(c, result);
      return missingRefusal();
    }
    const commentsShown = !link.pinned && link.showComments && !rendersScene(link.kind);
    if (meta.length === 1)
      return c.json(
        {
          revisionNumber: result.revisionNumber,
          sha256: result.sha256,
          sizeBytes: result.sizeBytes,
          kind: result.kind,
          comments: commentsShown,
          ...(link.pinned ? { pinned: true } : {}),
        },
        200,
        { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" },
      );
    const banner = link.pinned
      ? result.createdAt === null
        ? undefined
        : pinnedLinkBanner({ number: result.revisionNumber, publishedAt: result.createdAt })
      : liveLinkBanner();
    const navTabs = await deliveryTabsOf(link, `/share/${encodeURIComponent(token)}`, tabId);
    const artifact = {
      id: link.artifactId,
      ownerId: link.ownerId ?? "",
      kind: link.kind,
      title: link.title,
      revisionId: null,
      revisionNumber: result.revisionNumber,
      sha256: result.sha256,
    };
    const request = { kind: "public", token, showComments: commentsShown ? link.showComments : false } as const;
    const tabQuery = tabQueryOf(link, tabId);
    const refreshMetaUrl = `/share/${encodeURIComponent(token)}?meta=1${tabQuery === "" ? "" : `&${tabQuery}`}`;
    const preparation = {
      db,
      artifact,
      request,
      embed: false,
      pinned: link.pinned,
      commentsTabId: tabId,
      refreshMetaUrl,
      ...(banner === undefined ? {} : { banner }),
    } as const;
    if (rendersInlineMarkdown(link.kind)) {
      let fragment: string | null = null;
      let source: string | null = null;
      if (result.formatVersion === 1) {
        source = result.text ?? "";
        fragment = renderShareMarkdown(source);
      } else if (result.formatVersion === 2 && result.doc !== undefined) {
        const renderOptions = await publicRenderOptionsOf(deps, link, token, tabId, result);
        const rendered = renderDocV2Reading(result.doc, {
          mode: "screen",
          ...renderOptions,
          ...docV2SpecializedRenderOptions(),
        });
        if (!rendered.ok) return missingRefusal();
        source = projectMarkdown(result.doc).markdown;
        fragment = rendered.value.html;
      }
      if (fragment === null || source === null) return missingRefusal();
      const model = await prepareViewer({ ...preparation, source });
      const downloads = link.downloads ? deliveryDownloadLinks(token, tabId) : undefined;
      const page = markdownView(model, fragment, liveConfigOf(link, token, tabId), navTabs, downloads);
      return c.html(page.html, 200, { ...page.headers, "x-robots-tag": "noindex" });
    }
    if (rendersScene(link.kind)) {
      const sceneValue = decodeSceneBytes(result.bytes ?? new Uint8Array());
      if (sceneValue === null) return missingRefusal();
      let generatedScene: SceneV2 | null = null;
      let snapshotValue: GenerationLiveSnapshot | null = null;
      if (!link.pinned && link.showGeneration && link.row.generationKind === "canvas" && link.ownerId !== null) {
        const read = await readGenerationLiveSnapshot(postgresGenerationPorts({ database, artifactStore: store }), {
          artifactOwnerId: link.ownerId,
          artifactId: link.artifactId,
          tabId,
          publicView: true,
        });
        if (
          read.ok &&
          read.value.shareable !== null &&
          read.value.shareable.kind === "canvas" &&
          (await shareableIsCurrent(db, link.artifactId, read.value))
        ) {
          snapshotValue = read.value;
          generatedScene = read.value.shareable.scene as SceneV2;
        }
      }
      const renderedScene = generatedScene ?? sceneValue;
      const origin = originOf(c.req.url);
      const images =
        origin === null
          ? undefined
          : {
              origin,
              artifactId: link.artifactId,
              digests: await sceneAssetDigests(db, link.artifactId, renderedScene),
              token,
            };
      const model = await prepareViewer({
        ...preparation,
        source: null,
        publishedScene: snapshotValue === null ? undefined : async () => renderedScene,
      });
      const sceneLink = parseSceneLink(new URL(c.req.url).searchParams);
      const gap = sceneLinkGap(renderedScene, sceneLink);
      if (gap !== null)
        return c.html(missingTargetPage(gap, `/share/${encodeURIComponent(token)}`), 404, NOT_FOUND_HEADERS);
      const plan = planSceneView(renderedScene, sceneLink);
      const encoded = encodeURIComponent(token);
      const pageId = plan.kind === "canvas" ? plan.page : null;
      const live =
        snapshotValue === null || snapshotValue.generation?.status !== "active" || plan.kind !== "canvas"
          ? undefined
          : {
              reservations: liveReservationsOf(snapshotValue, renderedScene as SceneV2, pageId),
              config: {
                snapshotUrl: `/api/share/${encoded}/generation`,
                eventsUrl: `/api/share/${encoded}/generation/events`,
                fragmentUrl: `/api/share/${encoded}/generation/fragment${pageId === null ? "" : `?page=${encodeURIComponent(pageId)}`}`,
                metaUrl: `/share/${encoded}?meta=1`,
              },
            };
      const page = sceneView(model, {
        scene: renderedScene as SceneV2,
        frameId: plan.frameId ?? undefined,
        view: renderViewOf(plan),
        images,
        threads: commentThreads(model.comments),
        kind: link.kind,
        pageId,
        live,
      });
      return c.html(page.html, 200, { ...page.headers, "x-robots-tag": "noindex" });
    }
    const model = await prepareViewer({ ...preparation, source: null });
    const page = htmlView(model, new TextDecoder().decode(result.bytes ?? new Uint8Array()));
    return c.html(page.html, 200, { ...page.headers, "x-robots-tag": "noindex" });
  });

  const previewDocV2Of = async (
    artifactId: string,
    allowedTabs: readonly string[],
    requested: string,
  ): Promise<PreviewDocV2Override | null> => {
    if (requested === "current") {
      const tabs: Record<string, DocV2State> = {};
      for (const tabId of allowedTabs) {
        const draft = await documents.readDraft(artifactId, tabId).catch(() => null);
        if (draft === null || draft.formatVersion !== 2) return null;
        const validated = validateDocV2State(draft.state, { tabId });
        if (!validated.ok) return null;
        tabs[tabId] = validated.value;
      }
      return { tabs, label: "current content", createdAt: new Date() };
    }
    if (!UUID_RE.test(requested)) return null;
    const rows = await db
      .select({
        tabId: documentV2Versions.tabId,
        state: documentV2Versions.state,
        name: documentV2Versions.name,
        createdAt: documentV2Versions.createdAt,
      })
      .from(documentV2Versions)
      .where(and(eq(documentV2Versions.artifactId, artifactId), eq(documentV2Versions.versionId, requested)))
      .orderBy(asc(documentV2Versions.tabId));
    if (rows.length === 0) return null;
    const byTab = new Map(rows.map((row) => [row.tabId, row] as const));
    const tabs: Record<string, DocV2State> = {};
    for (const tabId of allowedTabs) {
      const row = byTab.get(tabId);
      if (row === undefined) return null;
      const validated = validateDocV2State(row.state, { tabId });
      if (!validated.ok) return null;
      tabs[tabId] = validated.value;
    }
    const first = rows[0];
    const label = first?.name !== null && first?.name !== undefined ? `“${first.name}”` : "saved";
    return { tabs, label, createdAt: first?.createdAt ?? null };
  };

  app.get("/api/artifacts/:id/delivery-preview", async (c) => {
    const auth = options.auth;
    if (auth === undefined) return c.json({ error: "not_found" }, 404, publicHeaders);
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401, publicHeaders);
    const artifactId = c.req.param("id") ?? "";
    if (!UUID_RE.test(artifactId)) return c.json({ error: "not_found" }, 404, publicHeaders);
    const missing = () => c.html(NOT_FOUND_PAGE, 404, NOT_FOUND_HEADERS);
    const url = new URL(c.req.url);
    const baseParams = new URLSearchParams(url.search);
    baseParams.delete("tab");
    const baseHref = `${url.pathname}${baseParams.toString() === "" ? "" : `?${baseParams.toString()}`}`;
    const linkId = c.req.query("linkId");
    const docV2Version = c.req.query("docv2Version")?.trim() || null;
    let link: NormalizedLink | null = null;
    if (linkId !== undefined && linkId !== "") {
      if (!UUID_RE.test(linkId)) return missing();
      if (!(await ownedArtifactOf(db, artifactId, ownerId))) return missing();
      const row = await readPublicLinkRowById(db, linkId);
      const resolved = row === undefined ? null : normalizedLinkOf(row);
      if (resolved === null || resolved.artifactId !== artifactId || resolved.state !== "live") return missing();
      link = resolved;
    } else {
      if (!(await ownedArtifactOf(db, artifactId, ownerId))) return missing();
      const artifactRows = await db
        .select({
          id: artifacts.id,
          ownerId: artifacts.ownerId,
          title: artifacts.title,
          kind: artifacts.kind,
          currentRevisionId: artifacts.currentRevisionId,
        })
        .from(artifacts)
        .where(eq(artifacts.id, artifactId))
        .limit(1);
      const artifact = Array.isArray(artifactRows) ? artifactRows[0] : undefined;
      if (artifact === undefined) return missing();
      let tabRows: { tabId: string; name: string; currentRevisionId: string | null }[] = [];
      try {
        tabRows = (await documents.readTabs?.(artifactId)) ?? [];
      } catch {
        tabRows = [];
      }
      const requested = [
        ...new Set(
          (c.req.query("tabs") ?? "")
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0),
        ),
      ];
      let allowedTabs = requested.length === 0 ? [MAIN_TAB_ID] : requested;
      if (rendersInlineMarkdown(artifact.kind)) {
        const known = new Set(tabRows.map((tab) => tab.tabId));
        if (allowedTabs.some((tabId) => tabId !== MAIN_TAB_ID && !known.has(tabId)))
          return c.json({ error: "invalid_tabs" }, 400, publicHeaders);
      } else {
        if (allowedTabs.some((tabId) => tabId !== MAIN_TAB_ID))
          return c.json({ error: "invalid_tabs" }, 400, publicHeaders);
        allowedTabs = [MAIN_TAB_ID];
      }
      const modePinned = c.req.query("mode") === "pinned";
      const showComments = c.req.query("showComments") === "1" && !rendersScene(artifact.kind);
      const downloads = c.req.query("downloads") === "1";
      const showGeneration = c.req.query("showGeneration") !== "0";
      const mainRevision =
        artifact.currentRevisionId === null ? undefined : await revisionRow(db, artifactId, artifact.currentRevisionId);
      let pinnedRevisions: Record<string, string> | null = null;
      let pinnedRevisionId: string | null = null;
      let pinnedTitle: string | null = null;
      if (modePinned && docV2Version === null) {
        const wanted = c.req.query("revision")?.trim() || artifact.currentRevisionId;
        if (wanted === null || wanted === undefined || wanted === "")
          return c.json({ error: "revision_not_found" }, 404, publicHeaders);
        const mainFound = await revisionRow(db, artifactId, wanted);
        if (mainFound === undefined) return c.json({ error: "revision_not_found" }, 404, publicHeaders);
        const map: Record<string, string> = { [MAIN_TAB_ID]: wanted };
        for (const tabId of allowedTabs) {
          if (tabId === MAIN_TAB_ID) continue;
          const tab = tabRows.find((entry) => entry.tabId === tabId);
          if (tab === undefined || tab.currentRevisionId === null)
            return c.json({ error: "revision_not_found" }, 404, publicHeaders);
          const found = await revisionRowForTab(db, artifactId, tabId, tab.currentRevisionId);
          if (found === undefined) return c.json({ error: "revision_not_found" }, 404, publicHeaders);
          map[tabId] = tab.currentRevisionId;
        }
        pinnedRevisions = map;
        pinnedRevisionId = wanted;
        pinnedTitle = artifact.title;
      }
      let draft: { state?: unknown; formatVersion?: number; seq?: number } | null = null;
      try {
        draft = (await documents.readDraft?.(artifactId, MAIN_TAB_ID)) ?? null;
      } catch {
        draft = null;
      }
      const generationRows = await db
        .select({ kind: generationSessions.kind })
        .from(generationSessions)
        .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, MAIN_TAB_ID)))
        .limit(1);
      const generationKind = Array.isArray(generationRows)
        ? ((generationRows[0] as { kind?: string | null } | undefined)?.kind ?? null)
        : null;
      const row: PublicLinkRow = {
        artifactId,
        linkId: null,
        ownerId: artifact.ownerId,
        title: artifact.title,
        kind: artifact.kind,
        showComments,
        pinnedRevisionId,
        pinnedRevisions,
        pinnedTitle,
        tabs: allowedTabs,
        downloads,
        showGeneration,
        revokedAt: null,
        renewed: false,
        deletedAt: null,
        ownerStatus: null,
        storageKey: mainRevision?.storageKey ?? null,
        sha256: mainRevision?.sha256 ?? null,
        revisionNumber: mainRevision?.revisionNumber ?? null,
        revisionId: mainRevision?.id ?? null,
        sizeBytes: mainRevision?.sizeBytes ?? null,
        formatVersion: mainRevision?.formatVersion ?? null,
        revisionCreatedAt: mainRevision?.createdAt ?? null,
        draftState: draft?.state ?? null,
        draftFormatVersion: draft?.formatVersion ?? null,
        draftSeq: draft?.seq ?? null,
        generationKind,
      };
      link = normalizedLinkOf(row);
      if (link.state !== "live") return missing();
      if (docV2Version !== null) {
        const override = await previewDocV2Of(link.artifactId, link.allowedTabs, docV2Version);
        if (override === null) return c.json({ error: "revision_not_found" }, 404, publicHeaders);
        link = {
          ...link,
          pinned: true,
          pinnedTitle: link.title,
          title: artifact.title,
          pinnedRevisions: Object.fromEntries(link.allowedTabs.map((tabId) => [tabId, "preview"])),
          previewDocV2: override,
        };
      }
    }
    const previewLinkId = link.row.linkId ?? null;
    const tabSelection = tabOfRequest(c, link);
    if (!tabSelection.ok) return missing();
    const tabId = tabSelection.tabId;
    const result = await resolvePublicLinkTab(deps, link, tabId, { readBytes: true });
    if (!result.ok) {
      if (result.reason === "unsupported_document_version") return versionRefusal(c, result);
      return missing();
    }
    const commentsShown = !link.pinned && link.showComments && !rendersScene(link.kind);
    const banner =
      link.previewDocV2 !== undefined && link.previewDocV2 !== null
        ? {
            tone: "info" as const,
            text:
              link.previewDocV2.label === "current content"
                ? "Pinned to the current version. This link keeps its title, resources and content until the owner updates it."
                : `Pinned to version ${link.previewDocV2.label}. This link keeps its title, resources and content until the owner updates it.`,
            links: [],
          }
        : link.pinned
          ? result.createdAt === null
            ? undefined
            : pinnedLinkBanner({ number: result.revisionNumber, publishedAt: result.createdAt })
          : liveLinkBanner();
    const artifact = {
      id: link.artifactId,
      ownerId: link.ownerId ?? "",
      kind: link.kind,
      title: link.title,
      revisionId: null,
      revisionNumber: result.revisionNumber,
      sha256: result.sha256,
    };
    const request = {
      kind: "public",
      token: "preview",
      showComments: commentsShown ? link.showComments : false,
    } as const;
    const navTabs = await deliveryTabsOf(link, baseHref, tabId);
    const preparation = {
      db,
      artifact,
      request,
      embed: false,
      pinned: link.pinned,
      commentsTabId: tabId,
      noRefresh: true,
      ...(banner === undefined ? {} : { banner }),
    } as const;
    if (rendersInlineMarkdown(link.kind)) {
      let fragment: string | null = null;
      let source: string | null = null;
      if (result.formatVersion === 1) {
        source = result.text ?? "";
        const digests = new Set(assetIdsInPublicText(source, link.artifactId));
        const token = createPreviewAssetToken(previewSecret, {
          artifactId: link.artifactId,
          linkId: previewLinkId,
          digests: [...digests],
        });
        fragment = rewritePreviewAssetUrls(renderShareMarkdown(source), link.artifactId, token, digests);
      } else if (result.formatVersion === 2 && result.doc !== undefined) {
        const digests = docV2AssetDigests(result.doc);
        const token = createPreviewAssetToken(previewSecret, {
          artifactId: link.artifactId,
          linkId: previewLinkId,
          digests: [...digests],
        });
        const previewQuery = `?preview=${encodeURIComponent(token)}`;
        const renderOptions = await publicRenderOptionsOf(deps, link, "preview", tabId, result, {
          baseHref,
          assetHref: (sha256) => `/artifact/${encodeURIComponent(link.artifactId)}/asset/${sha256}${previewQuery}`,
        });
        const rendered = renderDocV2Reading(result.doc, {
          mode: "screen",
          ...renderOptions,
          ...docV2SpecializedRenderOptions(),
        });
        if (!rendered.ok) return missing();
        source = projectMarkdown(result.doc).markdown;
        fragment = rendered.value.html;
      }
      if (fragment === null || source === null) return missing();
      const model = await prepareViewer({ ...preparation, source });
      const page = markdownView(model, fragment, undefined, navTabs);
      return c.html(page.html, 200, { ...page.headers, "cache-control": "no-store", "x-robots-tag": "noindex" });
    }
    if (rendersScene(link.kind)) {
      const sceneValue = decodeSceneBytes(result.bytes ?? new Uint8Array());
      if (sceneValue === null) return missing();
      const origin = originOf(c.req.url);
      const digests = await sceneAssetDigests(db, link.artifactId, sceneValue);
      const previewToken = createPreviewAssetToken(previewSecret, {
        artifactId: link.artifactId,
        linkId: previewLinkId,
        digests: [...digests],
      });
      const images =
        origin === null
          ? undefined
          : {
              origin,
              artifactId: link.artifactId,
              digests,
              previewToken,
            };
      const model = await prepareViewer({ ...preparation, source: null });
      const sceneLink = parseSceneLink(new URL(c.req.url).searchParams);
      const gap = sceneLinkGap(sceneValue, sceneLink);
      if (gap !== null) return c.html(missingTargetPage(gap, baseHref), 404, NOT_FOUND_HEADERS);
      const plan = planSceneView(sceneValue, sceneLink);
      const pageId = plan.kind === "canvas" ? plan.page : null;
      const page = sceneView(model, {
        scene: sceneValue as SceneV2,
        frameId: plan.frameId ?? undefined,
        view: renderViewOf(plan),
        images,
        threads: commentThreads(model.comments),
        kind: link.kind,
        pageId,
      });
      return c.html(page.html, 200, { ...page.headers, "cache-control": "no-store", "x-robots-tag": "noindex" });
    }
    const model = await prepareViewer({ ...preparation, source: null });
    const htmlText = new TextDecoder().decode(result.bytes ?? new Uint8Array());
    const digests = new Set(assetIdsInPublicText(htmlText, link.artifactId));
    const token = createPreviewAssetToken(previewSecret, {
      artifactId: link.artifactId,
      linkId: previewLinkId,
      digests: [...digests],
    });
    const page = htmlView(model, rewritePreviewAssetUrls(htmlText, link.artifactId, token, digests));
    return c.html(page.html, 200, { ...page.headers, "cache-control": "no-store", "x-robots-tag": "noindex" });
  });
  return app;
}
