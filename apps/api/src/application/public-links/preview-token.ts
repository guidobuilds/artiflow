import { createHmac, timingSafeEqual } from "node:crypto";

export const PREVIEW_ASSET_TOKEN_TTL_MS = 5 * 60_000;

export type PreviewAssetGrant = {
  artifactId: string;
  digests: readonly string[];
  linkId?: string | null;
  embedSessionId?: string | null;
};

type PreviewTokenPayload = {
  v: 1;
  a: string;
  l: string | null;
  d: string[];
  e: number;
  s?: string;
};

const DIGEST_RE = /^[0-9a-f]{64}$/;
const LINK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const signatureOf = (secret: string, payload: string): string =>
  createHmac("sha256", secret).update(`preview-asset:${payload}`).digest("base64url");

export function createPreviewAssetToken(
  secret: string,
  grant: PreviewAssetGrant,
  now: number = Date.now(),
  ttlMs: number = PREVIEW_ASSET_TOKEN_TTL_MS,
): string {
  if (secret.length === 0) return "";
  const linkId = typeof grant.linkId === "string" && LINK_ID_RE.test(grant.linkId) ? grant.linkId.toLowerCase() : null;
  let embedSessionId: string | undefined;
  if (grant.embedSessionId !== undefined && grant.embedSessionId !== null) {
    if (typeof grant.embedSessionId !== "string" || !LINK_ID_RE.test(grant.embedSessionId.toLowerCase())) return "";
    embedSessionId = grant.embedSessionId.toLowerCase();
  }
  const payload: PreviewTokenPayload = {
    v: 1,
    a: grant.artifactId,
    l: linkId,
    d: [...new Set(grant.digests)].filter((digest) => DIGEST_RE.test(digest)),
    e: now + ttlMs,
    ...(embedSessionId === undefined ? {} : { s: embedSessionId }),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signatureOf(secret, encoded)}`;
}

export function verifyPreviewAssetToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): PreviewAssetGrant | null {
  if (secret.length === 0 || token.length === 0) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (payload === undefined || signature === undefined || payload.length === 0 || signature.length === 0) return null;
  const expected = signatureOf(secret, payload);
  const providedBytes = Buffer.from(signature, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  if (providedBytes.length !== expectedBytes.length || !timingSafeEqual(providedBytes, expectedBytes)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.v !== 1 || typeof record.a !== "string" || record.a.length === 0) return null;
  if (!Array.isArray(record.d) || record.d.some((entry) => typeof entry !== "string" || !DIGEST_RE.test(entry)))
    return null;
  if (typeof record.e !== "number" || !Number.isFinite(record.e) || record.e <= now) return null;
  let embedSessionId: string | null = null;
  if (record.s !== undefined) {
    if (typeof record.s !== "string" || !LINK_ID_RE.test(record.s.toLowerCase())) return null;
    embedSessionId = record.s.toLowerCase();
  }
  if (record.l === undefined || record.l === null) {
    return { artifactId: record.a, digests: record.d as string[], linkId: null, embedSessionId };
  }
  if (typeof record.l !== "string" || !LINK_ID_RE.test(record.l.toLowerCase())) return null;
  return {
    artifactId: record.a,
    digests: record.d as string[],
    linkId: record.l.toLowerCase(),
    embedSessionId,
  };
}
