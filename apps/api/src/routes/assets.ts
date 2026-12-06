import { Hono, type Context } from "hono";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";

import type { createAuth } from "../auth.ts";
import {
  MAX_ASSET_BYTES,
  artifactAssets,
  artifactPublicLinks,
  artifactShares,
  artifacts,
  assets,
} from "../adapters/postgres/db/artifact-schema.ts";
import { getAssetBytes } from "../adapters/storage/s3.ts";
import type { Storage } from "../adapters/storage/client.ts";
import { isUuid, jsonError, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import { isRasterType, storeArtifactAsset } from "../adapters/postgres/asset-store.ts";
import { artifactStoreFor } from "../adapters/storage/s3.ts";
import { readableArtifactPredicate } from "../adapters/postgres/artifact-access.ts";
import { hashLinkToken } from "./sharing.ts";

type AssetsAuth = ReturnType<typeof createAuth>;
export type AssetsOptions = {
  database: Database;
  auth: AssetsAuth;
  storage: Storage;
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

async function deliverableAsset(
  db: AppDb,
  input: { artifactId: string; sha256: string; userId: string | null; tokenHash: string | null },
): Promise<ReadableAsset | undefined> {
  const access =
    input.userId !== null
      ? readableArtifactPredicate(input.userId)
      : input.tokenHash !== null
        ? sql`exists (select 1 from ${artifactPublicLinks} where ${artifactPublicLinks.artifactId} = ${artifacts.id} and ${artifactPublicLinks.tokenHash} = ${input.tokenHash} and ${artifactPublicLinks.revokedAt} is null)`
        : sql`false`;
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
      .where(and(eq(artifactAssets.artifactId, input.artifactId), eq(assets.sha256, input.sha256), access))
  )[0];
}

export function createAssetsApp(options: AssetsOptions): Hono {
  const { database, auth, storage, publicOrigin } = options;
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
    const stored = await storeArtifactAsset({ db, artifactStore: artifactStoreFor(storage), artifactId, contentType, bytes });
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
    const row = await deliverableAsset(db, { artifactId, sha256, userId, tokenHash });
    if (!row) return missing(c);
    const read = await getAssetBytes({ storage, storageKey: row.storageKey, sha256 });
    if (!read.ok) return missing(c);
    return c.body(read.value.bytes, 200, { ...IMMUTABLE_HEADERS, "content-type": row.contentType });
  });

  return app;
}
