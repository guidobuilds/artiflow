import { Hono, type Context } from "hono";

import { fetchRemoteRaster, safeImageImportUrl } from "../adapters/http/asset-import.ts";
import {
  artifactAsset,
  deliverableAsset,
  editableArtifact,
  readableArtifactAssets,
} from "../adapters/postgres/asset-access.ts";
import { isRasterType, storeArtifactAsset } from "../adapters/postgres/asset-store.ts";
import { MAX_ASSET_BYTES } from "../adapters/postgres/db/artifact-schema.ts";
import type { Database } from "../adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { readPublicLinkRow, readPublicLinkRowById } from "../adapters/postgres/public-links.ts";
import { canEdit } from "../application/access/document-access.ts";
import { collectPublicAssetDigests } from "../application/public-links/asset-digests.ts";
import {
  LINK_TOKEN_RE,
  hashLinkToken,
  normalizedLinkOf,
  publicLinkSignature,
} from "../application/public-links/link.ts";
import { verifyPreviewAssetToken } from "../application/public-links/preview-token.ts";
import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import type { createAuth } from "../auth.ts";
import type { EmbedSessions } from "../application/embed-sessions.ts";
import { embedSession } from "../http/embed-session.ts";
import { PUBLIC_DOC_HEADERS, isUuid, jsonError, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";

type AssetsAuth = ReturnType<typeof createAuth>;
export type AssetsOptions = {
  database: Database;
  auth: AssetsAuth;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  imageImportFetch?: typeof fetch;
  previewSecret?: string;
  embedSessions?: Pick<EmbedSessions, "resolve" | "resolveById">;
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
    return c.json({ assets: await readableArtifactAssets(db, userId, artifactId) });
  });

  app.post("/api/artifacts/:id/assets/from-url", async (c) => {
    const artifactId = c.req.param("id") ?? "";
    if (!options.principal && c.req.header("origin") !== publicOrigin) return jsonError(c, "origin_not_allowed", 403);
    if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
    const userId = await userIdOf(c);
    if (!userId) return jsonError(c, "unauthorized", 401);
    const artifact = await editableArtifact(db, userId, artifactId);
    if (!artifact) return jsonError(c, "not_found", 404);
    if (!canEdit(artifact)) return jsonError(c, "forbidden", 403);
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
    if (!canEdit(artifact)) return jsonError(c, "forbidden", 403);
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
      const embedSessionId = grant.embedSessionId ?? null;
      if (embedSessionId !== null) {
        const sessions = options.embedSessions;
        if (sessions === undefined) return missing(c);
        const session = await sessions.resolveById(embedSessionId);
        if (session === null) return missing(c);
        const row = await deliverableAsset(db, { artifactId, sha256, userId: session.userId });
        if (!row) return missing(c);
        const read = await store.getAsset(row.storageKey, sha256);
        if (!read.ok) return missing(c);
        return c.body(read.value.bytes, 200, { ...PUBLIC_DOC_HEADERS, "content-type": row.contentType });
      }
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
    const embed = userId === null && tokenHash === null ? await embedSession(c, options.embedSessions) : null;
    const effectiveUserId = userId ?? embed?.userId ?? null;
    if (effectiveUserId === null && tokenHash === null) return jsonError(c, "unauthorized", 401);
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
    if (effectiveUserId === null) return jsonError(c, "unauthorized", 401);
    const row = await deliverableAsset(db, { artifactId, sha256, userId: effectiveUserId });
    if (!row) return missing(c);
    const read = await store.getAsset(row.storageKey, sha256);
    if (!read.ok) return missing(c);
    return c.body(read.value.bytes, 200, {
      ...(embed !== null ? PUBLIC_DOC_HEADERS : IMMUTABLE_HEADERS),
      "content-type": row.contentType,
    });
  });

  return app;
}
