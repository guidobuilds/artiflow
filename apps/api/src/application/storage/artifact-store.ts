import { createHash, randomUUID } from "node:crypto";

import {
  ASSET_CONTENT_TYPES,
  MAX_ARTIFACT_BYTES,
  MAX_ASSET_BYTES,
  MAX_CHUNK_BYTES,
} from "../../adapters/postgres/db/artifact-schema.ts";
import { fail, ok, type Result, type StorageDriver } from "../../adapters/storage/driver.ts";

export const ARTIFACT_KEY_PREFIX = "artifacts/";
export const ASSET_KEY_PREFIX = "assets/";
export const STAGING_KEY_PREFIX = "staging/";

const REVISION_KEY_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
const ASSET_KEY_ID = /^[0-9a-f]{64}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;

export const isHexDigest = (value: unknown): value is string => typeof value === "string" && HEX_SHA256.test(value);

export const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export const newRevisionStorageKey = (): string => `${ARTIFACT_KEY_PREFIX}${randomUUID()}`;

export const assetStorageKey = (sha256: string): string => `${ASSET_KEY_PREFIX}${sha256}`;

export const stagingStorageKey = (sha256: string): string => `${STAGING_KEY_PREFIX}${sha256}`;

export const isAssetStorageKey = (storageKey: unknown): storageKey is string =>
  typeof storageKey === "string" &&
  storageKey.startsWith(ASSET_KEY_PREFIX) &&
  ASSET_KEY_ID.test(storageKey.slice(ASSET_KEY_PREFIX.length));

export const isRevisionStorageKey = (storageKey: unknown): storageKey is string =>
  typeof storageKey === "string" &&
  storageKey.startsWith(ARTIFACT_KEY_PREFIX) &&
  REVISION_KEY_ID.test(storageKey.slice(ARTIFACT_KEY_PREFIX.length));

export type RevisionRef = { storageKey: string; sizeBytes: number };

export type RevisionBytes = { storageKey: string; bytes: Uint8Array<ArrayBuffer>; sizeBytes: number };

export type ListedObject = { storageKey: string; lastModified: Date };

export type ListedKeys = { objects: ListedObject[]; nextToken?: string };

type ReadVerifiedInput = {
  storageKey: string;
  sha256: string;
  cap: number;
  missingReason: string;
};

type KeyGuard = (storageKey: unknown) => storageKey is string;

export class ArtifactStore {
  private readonly driver: StorageDriver;

  constructor(driver: StorageDriver) {
    this.driver = driver;
  }

  async health(): Promise<void> {
    await this.driver.health();
  }

  close(): void {
    this.driver.close();
  }

  async putRevision(bytes: Uint8Array, sha256: string): Promise<Result<RevisionRef>> {
    return this.putRevisionAtKey(newRevisionStorageKey(), bytes, sha256);
  }

  async putRevisionAtKey(storageKey: string, bytes: Uint8Array, sha256: string): Promise<Result<RevisionRef>> {
    if (!isRevisionStorageKey(storageKey)) return fail("validation", "storage_key_invalid");
    if (!isHexDigest(sha256)) return fail("validation", "digest_not_lowercase_hex_sha256");
    if (!(bytes instanceof Uint8Array)) return fail("validation", "bytes_required");
    if (bytes.length === 0) return fail("validation", "empty_payload");
    if (bytes.length > MAX_ARTIFACT_BYTES) return fail("too_large", "payload_exceeds_artifact_cap");
    if (digestOf(bytes) !== sha256) return fail("digest_mismatch", "payload_does_not_match_declared_digest");
    const stored = await this.driver.put(storageKey, bytes, "text/html; charset=utf-8");
    if (!stored.ok) return stored;
    return ok({ storageKey, sizeBytes: bytes.length });
  }

  async getRevision(storageKey: string, sha256: string, maxBytes?: number): Promise<Result<RevisionBytes>> {
    if (!isRevisionStorageKey(storageKey)) return fail("validation", "storage_key_invalid");
    if (!isHexDigest(sha256)) return fail("validation", "digest_not_lowercase_hex_sha256");
    const cap = maxBytes ?? MAX_ARTIFACT_BYTES;
    if (!Number.isInteger(cap) || cap < 1 || cap > MAX_ARTIFACT_BYTES)
      return fail("validation", "max_bytes_out_of_range");
    return this.readVerified({ storageKey, sha256, cap, missingReason: "revision_not_stored" });
  }

  async putAsset(bytes: Uint8Array, sha256: string, contentType: string): Promise<Result<RevisionRef>> {
    if (!isHexDigest(sha256)) return fail("validation", "digest_not_lowercase_hex_sha256");
    if (!(ASSET_CONTENT_TYPES as readonly string[]).includes(contentType))
      return fail("validation", "content_type_not_raster");
    if (!(bytes instanceof Uint8Array)) return fail("validation", "bytes_required");
    if (bytes.length === 0) return fail("validation", "empty_payload");
    if (bytes.length > MAX_ASSET_BYTES) return fail("too_large", "payload_exceeds_asset_cap");
    if (digestOf(bytes) !== sha256) return fail("digest_mismatch", "payload_does_not_match_declared_digest");
    const storageKey = assetStorageKey(sha256);
    const stored = await this.driver.put(storageKey, bytes, contentType);
    if (!stored.ok) return stored;
    return ok({ storageKey, sizeBytes: bytes.length });
  }

  async getAsset(storageKey: string, sha256: string): Promise<Result<RevisionBytes>> {
    if (!isAssetStorageKey(storageKey)) return fail("validation", "storage_key_invalid");
    if (!isHexDigest(sha256)) return fail("validation", "digest_not_lowercase_hex_sha256");
    return this.readVerified({ storageKey, sha256, cap: MAX_ASSET_BYTES, missingReason: "asset_not_stored" });
  }

  async putStagingChunk(sha256: string, bytes: Uint8Array): Promise<Result<void>> {
    const stored = await this.driver.put(stagingStorageKey(sha256), bytes, "application/octet-stream");
    if (!stored.ok) return stored;
    return ok(undefined);
  }

  async getStagingChunk(sha256: string): Promise<Result<RevisionBytes>> {
    return this.readVerified({
      storageKey: stagingStorageKey(sha256),
      sha256,
      cap: MAX_CHUNK_BYTES,
      missingReason: "staging_chunk_not_stored",
    });
  }

  async listRevisions(cursor?: string, maxKeys?: number): Promise<Result<ListedKeys>> {
    return this.listKeys(ARTIFACT_KEY_PREFIX, isRevisionStorageKey, cursor, maxKeys);
  }

  async listAssets(cursor?: string, maxKeys?: number): Promise<Result<ListedKeys>> {
    return this.listKeys(ASSET_KEY_PREFIX, isAssetStorageKey, cursor, maxKeys);
  }

  async deleteRevision(storageKey: string): Promise<Result<void>> {
    if (!isRevisionStorageKey(storageKey)) return fail("validation", "storage_key_invalid");
    return this.driver.delete(storageKey);
  }

  async deleteAsset(storageKey: string): Promise<Result<void>> {
    if (!isAssetStorageKey(storageKey)) return fail("validation", "storage_key_invalid");
    return this.driver.delete(storageKey);
  }

  async deleteStagingChunk(sha256: string): Promise<Result<void>> {
    if (!isHexDigest(sha256)) return fail("validation", "digest_not_lowercase_hex_sha256");
    return this.driver.delete(stagingStorageKey(sha256));
  }

  private async readVerified(input: ReadVerifiedInput): Promise<Result<RevisionBytes>> {
    const { storageKey, sha256, cap, missingReason } = input;
    const fetched = await this.driver.get(storageKey, cap);
    if (!fetched.ok) {
      if (fetched.kind === "not_found") return fail("not_found", missingReason);
      return fetched;
    }
    const { bytes } = fetched.value;
    if (bytes.length === 0) return fail("conflict", "stored_object_is_empty");
    if (digestOf(bytes) !== sha256) return fail("digest_mismatch", "stored_bytes_do_not_match_declared_digest");
    return ok({ storageKey, bytes, sizeBytes: bytes.length });
  }

  private async listKeys(
    prefix: string,
    accept: KeyGuard,
    cursor: string | undefined,
    maxKeys: number | undefined,
  ): Promise<Result<ListedKeys>> {
    const limit = maxKeys ?? 1000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return fail("validation", "max_keys_out_of_range");
    const page = await this.driver.list(prefix, cursor, limit);
    if (!page.ok) return page;
    const objects: ListedObject[] = [];
    for (const object of page.value.objects) {
      if (!accept(object.key)) continue;
      objects.push({ storageKey: object.key, lastModified: object.lastModified });
    }
    return ok({ objects, nextToken: page.value.nextCursor });
  }
}
