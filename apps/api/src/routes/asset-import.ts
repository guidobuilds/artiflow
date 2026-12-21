import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { MAX_ASSET_BYTES } from "../adapters/postgres/db/artifact-schema.ts";
import { isRasterType } from "../adapters/postgres/asset-store.ts";

const MAX_URL_LENGTH = 2_048;
const MAX_REDIRECTS = 3;
const MAX_REDIRECT_HOPS = 3;

export type RemoteRasterFailure = {
  ok: false;
  code: "invalid_url" | "unsupported_content_type" | "too_large" | "fetch_failed" | "timeout";
  status: 400 | 413 | 415 | 502 | 504;
};

export type RemoteRasterResult =
  { ok: true; bytes: Uint8Array; contentType: string; finalUrl: string } | RemoteRasterFailure;

const isPrivateIpv4 = (host: string): boolean => {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
};

const isPrivateIpv6 = (host: string): boolean => {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (normalized.startsWith("fe80") || normalized.startsWith("ff")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped !== null) return isPrivateIpv4(mapped[1] as string);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mappedHex !== null) {
    const high = Number.parseInt(mappedHex[1] as string, 16);
    const low = Number.parseInt(mappedHex[2] as string, 16);
    return isPrivateIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  return false;
};

const hostnameIsLocal = (host: string): boolean => {
  const value = host.toLowerCase();
  return (
    value === "localhost" ||
    value.endsWith(".localhost") ||
    value.endsWith(".local") ||
    value.endsWith(".internal") ||
    value === "metadata.google.internal"
  );
};

export function safeImageImportUrl(raw: string, publicOrigin: string): URL | null {
  const value = raw.trim();
  if (value === "" || value.length > MAX_URL_LENGTH || /\s/.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  let publicBase: URL | null = null;
  try {
    publicBase = new URL(publicOrigin);
  } catch {
    publicBase = null;
  }
  if (publicBase !== null && parsed.origin === publicBase.origin) return parsed;
  if (parsed.protocol !== "https:") return null;
  if (hostnameIsLocal(parsed.hostname)) return null;
  const literal = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) === 4 && isPrivateIpv4(literal)) return null;
  if (isIP(literal) === 6 && isPrivateIpv6(literal)) return null;
  return parsed;
}

const hostIsPublic = async (url: URL, publicOrigin: string): Promise<boolean> => {
  let publicBase: URL;
  try {
    publicBase = new URL(publicOrigin);
  } catch {
    return false;
  }
  if (url.origin === publicBase.origin) return true;
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) !== 0) return !(isPrivateIpv4(literal) || isPrivateIpv6(literal));
  try {
    const addresses = await lookup(url.hostname, { all: true, verbatim: false });
    if (addresses.length === 0) return false;
    return addresses.every((entry) =>
      entry.family === 4 ? !isPrivateIpv4(entry.address) : !isPrivateIpv6(entry.address),
    );
  } catch {
    return false;
  }
};

const readLimitedBytes = async (response: Response, maxBytes: number): Promise<Uint8Array | "too_large"> => {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const declaredBytes = Number(declared);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) return "too_large";
  }
  if (response.body === null) return "too_large";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    const chunk = result.value;
    total += chunk.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
};

export async function fetchRemoteRaster(
  url: URL,
  options: { publicOrigin: string; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<RemoteRasterResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (hop > 0 && !(await hostIsPublic(current, options.publicOrigin))) {
      return { ok: false, code: "invalid_url", status: 400 };
    }
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "image/png,image/jpeg,image/webp,image/gif" },
        signal: AbortSignal.timeout(options.timeoutMs ?? 8_000),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        return { ok: false, code: "timeout", status: 504 };
      }
      return { ok: false, code: "fetch_failed", status: 502 };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (location === null || hop === MAX_REDIRECT_HOPS) {
        return { ok: false, code: "fetch_failed", status: 502 };
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, code: "fetch_failed", status: 502 };
      }
      const safeNext = safeImageImportUrl(next.toString(), options.publicOrigin);
      if (safeNext === null) return { ok: false, code: "invalid_url", status: 400 };
      current = safeNext;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, code: "fetch_failed", status: 502 };
    }
    const rawType = response.headers.get("content-type")?.trim().toLowerCase() ?? "";
    const contentType = rawType.split(";")[0]?.trim() ?? "";
    if (!isRasterType(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, code: "unsupported_content_type", status: 415 };
    }
    let bytes: Uint8Array | "too_large";
    try {
      bytes = await readLimitedBytes(response, MAX_ASSET_BYTES);
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") return { ok: false, code: "timeout", status: 504 };
      return { ok: false, code: "fetch_failed", status: 502 };
    }
    if (bytes === "too_large") return { ok: false, code: "too_large", status: 413 };
    if (bytes.length === 0) return { ok: false, code: "fetch_failed", status: 502 };
    return { ok: true, bytes, contentType, finalUrl: current.toString() };
  }
  return { ok: false, code: "fetch_failed", status: 502 };
}
