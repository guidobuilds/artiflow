import { manageRequest } from "../lib/auth-client.ts";

const REVISION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type ArtboardPick = {
  readonly frameId: string;
  readonly revisionId: string | null;
  readonly htmlSha256: string | null;
  readonly nonce: string;
  readonly html: string;
};

export const parseArtboardPick = (body: unknown): ArtboardPick | null => {
  if (!record(body)) return null;
  if (typeof body.frameId !== "string" || body.frameId === "") return null;
  const revisionId = typeof body.revisionId === "string" && REVISION_ID.test(body.revisionId) ? body.revisionId : null;
  const htmlSha256 =
    typeof body.htmlSha256 === "string" && /^[0-9a-f]{64}$/.test(body.htmlSha256) ? body.htmlSha256 : null;
  if (revisionId === null && htmlSha256 === null) return null;
  if (typeof body.nonce !== "string" || body.nonce === "") return null;
  if (typeof body.html !== "string" || body.html === "") return null;
  return { frameId: body.frameId, revisionId, htmlSha256, nonce: body.nonce, html: body.html };
};

export const artboardPickPath = (
  designId: string,
  frameId: string,
  published = false,
  revision?: string | null,
): string => {
  const id = encodeURIComponent(designId);
  const frame = encodeURIComponent(frameId);
  const path = published
    ? `/api/artifacts/${id}/published/frames/${frame}/pick`
    : `/api/artifacts/${id}/frames/${frame}/pick`;
  if (!published || revision === undefined || revision === null || revision === "") return path;
  return `${path}?revision=${encodeURIComponent(revision)}`;
};

export const fetchArtboardPick = async (
  designId: string,
  frameId: string,
  published = false,
  revision?: string | null,
): Promise<ArtboardPick | null> => {
  const result = await manageRequest(
    artboardPickPath(designId, frameId, published, revision),
    "GET",
    parseArtboardPick,
  );
  return result.ok ? result.value : null;
};
