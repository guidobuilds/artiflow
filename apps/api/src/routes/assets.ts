import { Hono, type Context } from "hono";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { frameHtmlOf, frameNodesOf, readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import type { DocV2Document } from "@artiflow/domain/doc-v2";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";

import type { createAuth } from "../auth.ts";
import {
  MAX_ASSET_BYTES,
  artifactAssets,
  artifactShares,
  artifacts,
  assets,
  generationSessions,
} from "../adapters/postgres/db/artifact-schema.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { fetchRemoteRaster, safeImageImportUrl } from "./asset-import.ts";
import { isUuid, jsonError, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import { isRasterType, storeArtifactAsset } from "../adapters/postgres/asset-store.ts";
import { readableArtifactPredicate } from "../adapters/postgres/artifact-access.ts";
import {
  LINK_TOKEN_RE,
  PUBLIC_DOC_HEADERS,
  assetIdsInPublicText,
  decodeSceneBytes,
  docV2AssetDigests,
  hashLinkToken,
  normalizedLinkOf,
  publicDocumentOf,
  readPublicLinkRow,
  readPublicLinkRowById,
  resolvePublicLinkTab,
  type NormalizedLink,
} from "./public-access.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { withoutPendingBlocks } from "@artiflow/domain/document-export";
import { verifyPreviewAssetToken } from "./preview-token.ts";

type AssetsAuth = ReturnType<typeof createAuth>;
export type AssetsOptions = {
  database: Database;
  auth: AssetsAuth;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  imageImportFetch?: typeof fetch;
  previewSecret?: string;
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const MISSING_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};
const IMMUTABLE_HEADERS = {
  "cache-control": "public, max-age=31536000, immutable",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};

async function editableArtifact(db: AppDb, userId: string, artifactId: string) {
  return (
    await db
      .select({
        id: artifacts.id,
        access: sql<string>`case when ${artifacts.ownerId} = ${userId} then 'owner' else coalesce(${artifactShares.role}, 'none') end`,
      })
      .from(artifacts)
      .leftJoin(
        artifactShares,
        and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
      )
      .where(
        and(
          eq(artifacts.id, artifactId),
          isNull(artifacts.deletedAt),
          or(eq(artifacts.ownerId, userId), isNotNull(artifactShares.sharedWithUserId)),
        ),
      )
  )[0];
}

const canEdit = (access: string): boolean => access === "owner" || access === "editor";

export type ReadableAsset = { storageKey: string; contentType: string; sizeBytes: number };

export async function deliverableAsset(
  db: AppDb,
  input: { artifactId: string; sha256: string; userId: string },
): Promise<ReadableAsset | undefined> {
  return (
    await db
      .select({
        storageKey: assets.storageKey,
        contentType: assets.contentType,
        sizeBytes: assets.sizeBytes,
      })
      .from(assets)
      .innerJoin(artifactAssets, eq(artifactAssets.assetSha256, assets.sha256))
      .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
      .where(
        and(
          eq(artifactAssets.artifactId, input.artifactId),
          eq(assets.sha256, input.sha256),
          readableArtifactPredicate(input.userId),
        ),
      )
  )[0];
}

export async function artifactAsset(db: AppDb, artifactId: string, sha256: string): Promise<ReadableAsset | undefined> {
  return (
    await db
      .select({
        storageKey: assets.storageKey,
        contentType: assets.contentType,
        sizeBytes: assets.sizeBytes,
      })
      .from(assets)
      .innerJoin(artifactAssets, eq(artifactAssets.assetSha256, assets.sha256))
      .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
      .where(and(eq(artifactAssets.artifactId, artifactId), eq(assets.sha256, sha256), isNull(artifacts.deletedAt)))
  )[0];
}
const sceneAssetIdsOf = (scene: Scene | SceneV2, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) {
    for (const node of frameNodesOf(frame)) if (node.type === "image") used.add(node.assetId);
    const html = frameHtmlOf(frame);
    if (html !== null) for (const digest of assetIdsInPublicText(html, artifactId)) used.add(digest);
  }
  for (const node of scene.nodes ?? []) if (node.type === "image") used.add(node.assetId);
  return used;
};

const publicLinkSignature = (link: NormalizedLink): string =>
  JSON.stringify({
    state: link.state,
    artifactId: link.artifactId,
    tabs: link.allowedTabs,
    pinned: link.pinned,
    pinnedRevisions: link.pinnedRevisions,
    downloads: link.downloads,
    showGeneration: link.showGeneration,
  });

type GenerationShareableRow = {
  kind?: unknown;
  shareable?: unknown;
  plan?: unknown;
};

const publicGenerationDigests = (row: GenerationShareableRow, artifactId: string): Set<string> => {
  const digests = new Set<string>();
  const shareable = row.shareable;
  if (typeof shareable !== "object" || shareable === null) return digests;
  const record = shareable as Record<string, unknown>;
  if (row.kind === "canvas" || (typeof record.scene === "object" && record.scene !== null)) {
    const parsed = readScene(JSON.stringify(record.scene));
    if (parsed.ok) for (const digest of sceneAssetIdsOf(parsed.value, artifactId)) digests.add(digest);
    return digests;
  }
  if (record.formatVersion === 2 && record.doc !== undefined) {
    const plan = Array.isArray(row.plan)
      ? (row.plan as { id?: unknown; label?: unknown; state?: unknown; guard?: unknown }[]).filter(
          (
            entry,
          ): entry is { id: string; label: string; state: "pending" | "completed" | "withdrawn"; guard?: string } =>
            typeof entry.id === "string" &&
            typeof entry.label === "string" &&
            (entry.state === "pending" || entry.state === "completed" || entry.state === "withdrawn"),
        )
      : [];
    const content = publicDocumentOf({ formatVersion: 2, kind: "doc", doc: record.doc as DocV2Document }, plan);
    if (content !== null && content.formatVersion === 2)
      for (const digest of docV2AssetDigests(content)) digests.add(digest);
    return digests;
  }
  if (typeof record.text === "string")
    for (const digest of assetIdsInPublicText(withoutPendingBlocks(record.text), artifactId)) digests.add(digest);
  return digests;
};

export async function collectPublicAssetDigests(input: {
  db: AppDb;
  store: ArtifactStore;
  documents: Pick<import("../domain/documents/service.ts").DocumentStore, "readDraft" | "readTabs">;
  link: NormalizedLink;
  artifactId: string;
}): Promise<Set<string>> {
  const { db, store, documents, link, artifactId } = input;
  const digests = new Set<string>();
  if (link.state !== "live" || link.artifactId !== artifactId) return digests;
  const deps = { db, store, documents };
  for (const tabId of link.allowedTabs) {
    const result = await resolvePublicLinkTab(deps, link, tabId, { readBytes: true });
    if (!result.ok) continue;
    if (result.formatVersion === 2 && result.doc !== undefined) {
      for (const digest of docV2AssetDigests(result.doc)) digests.add(digest);
    } else if (result.formatVersion === 1 && result.text !== undefined) {
      for (const digest of assetIdsInPublicText(result.text, artifactId)) digests.add(digest);
    } else if (result.bytes !== undefined) {
      const scene = decodeSceneBytes(result.bytes);
      if (scene !== null) for (const digest of sceneAssetIdsOf(scene, artifactId)) digests.add(digest);
    }
  }
  if (!link.pinned && link.showGeneration) {
    for (const tabId of link.allowedTabs) {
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
      const row = Array.isArray(rows) ? (rows[0] as GenerationShareableRow | undefined) : undefined;
      if (row === undefined || row.kind === "markdown") continue;
      for (const digest of publicGenerationDigests(row, artifactId)) digests.add(digest);
    }
  }
  return digests;
}

export function createAssetsApp(options: AssetsOptions): Hono {
  const { database, auth, store, publicOrigin } = options;
  const previewSecret = options.previewSecret ?? "";
  const db = database.db;
  const documents = drizzleDocumentStore(database);
  const app = new Hono();

  const missing = (c: Context): Response => c.json({ error: "not_found" }, 404, MISSING_HEADERS);
  const tooLarge = (c: Context): Response => c.json({ error: "too_large", maxBytes: MAX_ASSET_BYTES }, 413);
  const userIdOf = async (c: Context): Promise<string | null> =>
    options.principal
      ? (readPrincipal(c.req.raw.headers)?.userId ?? null)
      : await sessionUserId(auth, c.req.raw.headers);

  app.get("/api/artifacts/:id/assets", async (c) => {
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
    const userId = await userIdOf(c);
    if (!userId) return jsonError(c, "unauthorized", 401);
    const rows = await db
      .select({
        sha256: assets.sha256,
        contentType: assets.contentType,
        sizeBytes: assets.sizeBytes,
      })
      .from(artifactAssets)
      .innerJoin(assets, eq(artifactAssets.assetSha256, assets.sha256))
      .innerJoin(artifacts, eq(artifacts.id, artifactAssets.artifactId))
      .where(and(eq(artifactAssets.artifactId, artifactId), readableArtifactPredicate(userId)))
      .limit(200);
    return c.json({ assets: rows });
  });

  app.post("/api/artifacts/:id/assets/from-url", async (c) => {
    const artifactId = c.req.param("id") ?? "";
    if (!options.principal && c.req.header("origin") !== publicOrigin) return jsonError(c, "origin_not_allowed", 403);
    if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
    const userId = await userIdOf(c);
    if (!userId) return jsonError(c, "unauthorized", 401);
    const artifact = await editableArtifact(db, userId, artifactId);
    if (!artifact) return jsonError(c, "not_found", 404);
    if (!canEdit(artifact.access)) return jsonError(c, "forbidden", 403);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError(c, "invalid_url", 400);
    }
    const rawUrl = typeof body === "object" && body !== null ? (body as { url?: unknown }).url : undefined;
    if (typeof rawUrl !== "string") return jsonError(c, "invalid_url", 400);
    const target = safeImageImportUrl(rawUrl, publicOrigin);
    if (target === null) return jsonError(c, "invalid_url", 400);
    const remote = await fetchRemoteRaster(target, {
      publicOrigin,
      ...(options.imageImportFetch === undefined ? {} : { fetchImpl: options.imageImportFetch }),
    });
    if (!remote.ok) {
      if (remote.code === "too_large") return c.json({ error: "too_large", maxBytes: MAX_ASSET_BYTES }, remote.status);
      return c.json({ error: remote.code }, remote.status);
    }
    const stored = await storeArtifactAsset({
      db,
      artifactStore: store,
      artifactId,
      contentType: remote.contentType,
      bytes: remote.bytes,
    });
    if (!stored.ok)
      return c.json(
        { error: stored.code, ...(stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes }) },
        stored.status,
      );
    return c.json(
      { id: stored.value.sha256, sizeBytes: stored.value.sizeBytes, contentType: stored.value.contentType },
      201,
    );
  });

  app.post("/api/artifacts/:id/assets", async (c) => {
    const artifactId = c.req.param("id") ?? "";
    if (!options.principal && c.req.header("origin") !== publicOrigin) return jsonError(c, "origin_not_allowed", 403);
    const contentType = c.req.header("content-type")?.trim().toLowerCase();
    if (!isRasterType(contentType)) return jsonError(c, "unsupported_content_type", 415);
    if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
    const userId = await userIdOf(c);
    if (!userId) return jsonError(c, "unauthorized", 401);
    const artifact = await editableArtifact(db, userId, artifactId);
    if (!artifact) return jsonError(c, "not_found", 404);
    if (!canEdit(artifact.access)) return jsonError(c, "forbidden", 403);
    const declared = c.req.header("content-length");
    if (declared === undefined) return c.json({ error: "content_length_required" }, 411);
    const declaredBytes = Number(declared);
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0) return jsonError(c, "invalid_content_length", 400);
    if (declaredBytes > MAX_ASSET_BYTES) return tooLarge(c);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length !== declaredBytes) return jsonError(c, "size_mismatch", 400);
    const stored = await storeArtifactAsset({ db, artifactStore: store, artifactId, contentType, bytes });
    if (!stored.ok)
      return c.json(
        { error: stored.code, ...(stored.maxBytes === undefined ? {} : { maxBytes: stored.maxBytes }) },
        stored.status,
      );
    return c.json(
      { id: stored.value.sha256, sizeBytes: stored.value.sizeBytes, contentType: stored.value.contentType },
      201,
    );
  });

  app.get("/artifact/:id/asset/:sha256", async (c) => {
    const artifactId = c.req.param("id");
    const sha256 = c.req.param("sha256");
    if (!isUuid(artifactId) || !HEX_SHA256.test(sha256)) return missing(c);
    const token = c.req.query("token");
    const tokenHash = token !== undefined && LINK_TOKEN_RE.test(token) ? hashLinkToken(token) : null;
    const previewToken = c.req.query("preview");
    const userId = await sessionUserId(auth, c.req.raw.headers);
    if (previewToken !== undefined) {
      const grant = verifyPreviewAssetToken(previewSecret, previewToken);
      if (grant === null || grant.artifactId !== artifactId || !grant.digests.includes(sha256)) return missing(c);
      if (grant.linkId !== null && grant.linkId !== undefined) {
        const publicRow = await readPublicLinkRowById(db, grant.linkId);
        const link = publicRow === undefined ? null : normalizedLinkOf(publicRow);
        if (link === null || link.state !== "live" || link.artifactId !== artifactId) return missing(c);
        const allowed = await collectPublicAssetDigests({ db, store, documents, link, artifactId });
        if (!allowed.has(sha256)) return missing(c);
      }
      const row = await artifactAsset(db, artifactId, sha256);
      if (!row) return missing(c);
      const read = await store.getAsset(row.storageKey, sha256);
      if (!read.ok) return missing(c);
      return c.body(read.value.bytes, 200, { ...PUBLIC_DOC_HEADERS, "content-type": row.contentType });
    }
    if (userId === null && tokenHash === null) return jsonError(c, "unauthorized", 401);
    if (tokenHash !== null) {
      const publicRow = await readPublicLinkRow(db, tokenHash);
      const link = publicRow === undefined ? null : normalizedLinkOf(publicRow);
      if (link === null || link.state !== "live" || link.artifactId !== artifactId) return missing(c);
      const row = await artifactAsset(db, artifactId, sha256);
      if (!row) return missing(c);
      const signature = publicLinkSignature(link);
      const allowed = await collectPublicAssetDigests({ db, store, documents, link, artifactId });
      if (!allowed.has(sha256)) return missing(c);
      const read = await store.getAsset(row.storageKey, sha256);
      if (!read.ok) return missing(c);
      const stillRow = await readPublicLinkRow(db, tokenHash);
      const still = stillRow === undefined ? null : normalizedLinkOf(stillRow);
      if (still === null || still.state !== "live" || still.artifactId !== artifactId) return missing(c);
      if (publicLinkSignature(still) !== signature) {
        const stillAllowed = await collectPublicAssetDigests({ db, store, documents, link: still, artifactId });
        if (!stillAllowed.has(sha256)) return missing(c);
      }
      return c.body(read.value.bytes, 200, { ...PUBLIC_DOC_HEADERS, "content-type": row.contentType });
    }
    if (userId === null) return jsonError(c, "unauthorized", 401);
    const row = await deliverableAsset(db, { artifactId, sha256, userId });
    if (!row) return missing(c);
    const read = await store.getAsset(row.storageKey, sha256);
    if (!read.ok) return missing(c);
    return c.body(read.value.bytes, 200, { ...IMMUTABLE_HEADERS, "content-type": row.contentType });
  });

  return app;
}
