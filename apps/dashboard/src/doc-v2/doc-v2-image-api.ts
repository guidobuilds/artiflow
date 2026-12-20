import { DOC_V2_IMAGE_MAX_BYTES, isAllowedImageType, safeImageSourceUrl } from "./doc-v2-image-actions.ts";

export type DocV2AssetInfo = {
  sha256: string;
  contentType: string;
  sizeBytes: number;
};

export type DocV2ImageAssetResult = { ok: true; asset: DocV2AssetInfo } | { ok: false; error: string };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const docV2AssetUrl = (artifactId: string, sha256: string): string =>
  `/artifact/${encodeURIComponent(artifactId)}/asset/${sha256}`;

const parseAsset = (body: unknown): DocV2AssetInfo | null => {
  if (!record(body)) return null;
  const sha = typeof body.id === "string" ? body.id : typeof body.sha256 === "string" ? body.sha256 : "";
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  if (typeof body.contentType !== "string" || typeof body.sizeBytes !== "number") return null;
  return { sha256: sha, contentType: body.contentType, sizeBytes: body.sizeBytes };
};

const errorOf = (body: unknown, fallback: string): string => {
  if (record(body) && typeof body.error === "string" && body.error !== "") return body.error;
  return fallback;
};

export async function listDocV2Assets(
  artifactId: string,
): Promise<{ ok: true; assets: DocV2AssetInfo[] } | { ok: false; error: string }> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/assets`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, error: errorOf(payload, `http_${response.status}`) };
  const list = record(payload) && Array.isArray(payload.assets) ? payload.assets : [];
  const assets: DocV2AssetInfo[] = [];
  for (const entry of list) {
    if (!record(entry)) continue;
    const sha = typeof entry.sha256 === "string" ? entry.sha256 : "";
    if (!/^[0-9a-f]{64}$/.test(sha)) continue;
    if (typeof entry.contentType !== "string" || typeof entry.sizeBytes !== "number") continue;
    assets.push({ sha256: sha, contentType: entry.contentType, sizeBytes: entry.sizeBytes });
  }
  return { ok: true, assets };
}

export async function uploadDocV2Image(artifactId: string, file: Blob): Promise<DocV2ImageAssetResult> {
  if (!isAllowedImageType(file.type)) return { ok: false, error: "unsupported_content_type" };
  if (file.size === 0) return { ok: false, error: "empty_asset" };
  if (file.size > DOC_V2_IMAGE_MAX_BYTES) return { ok: false, error: "too_large" };
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/assets`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "content-type": file.type,
        accept: "application/json",
        origin: window.location.origin,
      },
      body: file,
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, error: errorOf(payload, `http_${response.status}`) };
  const asset = parseAsset(payload);
  return asset === null ? { ok: false, error: "unreadable_answer" } : { ok: true, asset };
}

const dataUrlBlob = (url: string): Blob | null => {
  const match = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,(.*)$/.exec(url);
  if (match === null) return null;
  try {
    const binary = atob(match[2] ?? "");
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: (match[1] ?? "").replace("image/jpg", "image/jpeg") });
  } catch {
    return null;
  }
};

export async function importDocV2ImageUrl(artifactId: string, raw: string): Promise<DocV2ImageAssetResult> {
  const url = safeImageSourceUrl(raw);
  if (url === null) return { ok: false, error: "invalid_url" };
  if (url.startsWith("data:")) {
    const blob = dataUrlBlob(url);
    if (blob === null) return { ok: false, error: "invalid_url" };
    return uploadDocV2Image(artifactId, blob);
  }
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/assets/from-url`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: window.location.origin,
      },
      body: JSON.stringify({ url }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, error: errorOf(payload, `http_${response.status}`) };
  const asset = parseAsset(payload);
  return asset === null ? { ok: false, error: "unreadable_answer" } : { ok: true, asset };
}
