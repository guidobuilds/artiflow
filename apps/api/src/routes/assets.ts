import { Hono, type Context } from "hono";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { frameHtmlOf, frameNodesOf, readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { rendersScene } from "@artiflow/domain/kinds";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";

import type { createAuth } from "../auth.ts";
import {
  MAX_ARTIFACT_BYTES,
  MAX_ASSET_BYTES,
  artifactAssets,
  artifactPublicLinks,
  artifactRevisions,
  artifactShares,
  artifacts,
  assets,
  generationSessions,
} from "../adapters/postgres/db/artifact-schema.ts";
import { MAIN_TAB_ID } from "../domain/documents/service.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { isUuid, jsonError, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import { isRasterType, storeArtifactAsset } from "../adapters/postgres/asset-store.ts";
import { readableArtifactPredicate } from "../adapters/postgres/artifact-access.ts";
import { hashLinkToken, publicLinkState } from "./sharing.ts";

type AssetsAuth = ReturnType<typeof createAuth>;
export type AssetsOptions = {
  database: Database;
  auth: AssetsAuth;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MISSING_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};
const REVOCABLE_HEADERS = MISSING_HEADERS;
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

type ReadableAsset = { storageKey: string; contentType: string; sizeBytes: number };
type PublicAssetTarget = {
  artifactId: string;
  kind: string;
  pinnedRevisionId: string | null;
  storageKey: string;
  sha256: string;
};

const currentRevision = alias(artifactRevisions, "currentRevision");
const pinnedRevision = alias(artifactRevisions, "pinnedRevision");

async function deliverableAsset(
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

async function artifactAsset(db: AppDb, artifactId: string, sha256: string): Promise<ReadableAsset | undefined> {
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

async function livePublicAssetTarget(
  db: AppDb,
  artifactId: string,
  tokenHash: string,
): Promise<PublicAssetTarget | undefined> {
  const row = (
    await db
      .select({
        artifactId: artifactPublicLinks.artifactId,
        revokedAt: artifactPublicLinks.revokedAt,
        renewed: sql<boolean>`exists (select 1 from ${artifactPublicLinks} renewed_link where renewed_link."rotatedFromId" = ${artifactPublicLinks.id})`,
        deletedAt: artifacts.deletedAt,
        kind: artifacts.kind,
        pinnedRevisionId: artifactPublicLinks.pinnedRevisionId,
        currentRevisionId: artifacts.currentRevisionId,
        currentStorageKey: currentRevision.storageKey,
        currentSha256: currentRevision.sha256,
        pinnedStorageKey: pinnedRevision.storageKey,
        pinnedSha256: pinnedRevision.sha256,
      })
      .from(artifactPublicLinks)
      .innerJoin(artifacts, eq(artifacts.id, artifactPublicLinks.artifactId))
      .leftJoin(currentRevision, eq(currentRevision.id, artifacts.currentRevisionId))
      .leftJoin(pinnedRevision, eq(pinnedRevision.id, artifactPublicLinks.pinnedRevisionId))
      .where(and(eq(artifactPublicLinks.tokenHash, tokenHash), eq(artifactPublicLinks.artifactId, artifactId)))
  )[0];
  if (row === undefined || publicLinkState(row) !== "live") return undefined;
  const pinned = typeof row.pinnedRevisionId === "string" && row.pinnedRevisionId !== "";
  const storageKey = pinned ? row.pinnedStorageKey : row.currentStorageKey;
  const sha256 = pinned ? row.pinnedSha256 : row.currentSha256;
  if (!storageKey || !sha256) return undefined;
  return {
    artifactId: row.artifactId,
    kind: row.kind,
    pinnedRevisionId: pinned ? row.pinnedRevisionId : null,
    storageKey,
    sha256,
  };
}

const assetIdsInText = (text: string, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  const pattern = new RegExp(`/artifact/${artifactId}/asset/([0-9a-f]{64})`, "g");
  for (const match of text.matchAll(pattern)) if (match[1] !== undefined) used.add(match[1]);
  return used;
};

const sceneAssetIdsOf = (scene: Scene | SceneV2, artifactId: string): ReadonlySet<string> => {
  const used = new Set<string>();
  for (const frame of scene.frames) {
    for (const node of frameNodesOf(frame)) if (node.type === "image") used.add(node.assetId);
    const html = frameHtmlOf(frame);
    if (html !== null) for (const digest of assetIdsInText(html, artifactId)) used.add(digest);
  }
  for (const node of scene.nodes ?? []) if (node.type === "image") used.add(node.assetId);
  return used;
};

async function deliveredAssetIds(store: ArtifactStore, target: PublicAssetTarget): Promise<ReadonlySet<string> | null> {
  const read = await store.getRevision(target.storageKey, target.sha256, MAX_ARTIFACT_BYTES);
  if (!read.ok) return null;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(read.value.bytes);
  if (!rendersScene(target.kind)) return assetIdsInText(text, target.artifactId);
  const scene = readScene(text);
  if (!scene.ok) return null;
  return sceneAssetIdsOf(scene.value, target.artifactId);
}

async function shareableSceneAssetIds(db: AppDb, artifactId: string): Promise<ReadonlySet<string>> {
  const row = (
    await db
      .select({ shareable: generationSessions.shareable })
      .from(generationSessions)
      .where(and(eq(generationSessions.artifactId, artifactId), eq(generationSessions.tabId, MAIN_TAB_ID)))
  )[0];
  const shareable = row?.shareable;
  if (typeof shareable !== "object" || shareable === null) return new Set();
  const scene = (shareable as { scene?: unknown }).scene;
  if (scene === undefined) return new Set();
  const parsed = readScene(JSON.stringify(scene));
  return parsed.ok ? sceneAssetIdsOf(parsed.value, artifactId) : new Set();
}

export function createAssetsApp(options: AssetsOptions): Hono {
  const { database, auth, store, publicOrigin } = options;
  const db = database.db;
  const app = new Hono();

  const missing = (c: Context): Response => c.json({ error: "not_found" }, 404, MISSING_HEADERS);
  const tooLarge = (c: Context): Response => c.json({ error: "too_large", maxBytes: MAX_ASSET_BYTES }, 413);

  app.post("/api/artifacts/:id/assets", async (c) => {
    const artifactId = c.req.param("id") ?? "";
    if (!options.principal && c.req.header("origin") !== publicOrigin) return jsonError(c, "origin_not_allowed", 403);
    const contentType = c.req.header("content-type")?.trim().toLowerCase();
    if (!isRasterType(contentType)) return jsonError(c, "unsupported_content_type", 415);
    if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
    const userId = options.principal
      ? (readPrincipal(c.req.raw.headers)?.userId ?? null)
      : await sessionUserId(auth, c.req.raw.headers);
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
    const userId = await sessionUserId(auth, c.req.raw.headers);
    if (userId === null && tokenHash === null) return jsonError(c, "unauthorized", 401);
    if (userId !== null) {
      const row = await deliverableAsset(db, { artifactId, sha256, userId });
      if (!row) return missing(c);
      const read = await store.getAsset(row.storageKey, sha256);
      if (!read.ok) return missing(c);
      return c.body(read.value.bytes, 200, { ...IMMUTABLE_HEADERS, "content-type": row.contentType });
    }
    const target = await livePublicAssetTarget(db, artifactId, tokenHash as string);
    if (target === undefined) return missing(c);
    const row = await artifactAsset(db, artifactId, sha256);
    if (!row) return missing(c);
    const delivered = await deliveredAssetIds(store, target);
    if (delivered === null) return missing(c);
    let allowed = delivered.has(sha256);
    if (!allowed && target.pinnedRevisionId === null && target.kind === "canvas") {
      allowed = (await shareableSceneAssetIds(db, artifactId)).has(sha256);
    }
    if (!allowed) return missing(c);
    const read = await store.getAsset(row.storageKey, sha256);
    if (!read.ok) return missing(c);
    const still = await livePublicAssetTarget(db, artifactId, tokenHash as string);
    if (
      still === undefined ||
      still.pinnedRevisionId !== target.pinnedRevisionId ||
      still.storageKey !== target.storageKey ||
      still.sha256 !== target.sha256
    )
      return missing(c);
    return c.body(read.value.bytes, 200, { ...REVOCABLE_HEADERS, "content-type": row.contentType });
  });

  return app;
}
