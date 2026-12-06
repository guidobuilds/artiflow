import type { Storage } from "./client.ts";
import { ok, type StorageResult } from "./driver.ts";
import { S3Driver } from "./s3-driver.ts";
import { ArtifactStore, stagingStorageKey } from "../../domain/storage/artifact-store.ts";

export type { StorageErrorKind, StorageFailure, StorageResult } from "./driver.ts";
export {
  ASSET_KEY_PREFIX,
  ARTIFACT_KEY_PREFIX as REVISION_KEY_PREFIX,
  STAGING_KEY_PREFIX,
  assetStorageKey,
  isAssetStorageKey,
  isRevisionStorageKey,
  newRevisionStorageKey,
  stagingStorageKey,
} from "../../domain/storage/artifact-store.ts";

export type RevisionRef = { storageKey: string; sizeBytes: number };
export type RevisionBytes = { storageKey: string; bytes: Uint8Array<ArrayBuffer>; sizeBytes: number };
export type ListedRevisionObject = { storageKey: string; lastModified: Date };
export type ListedRevisionKeys = { objects: ListedRevisionObject[]; nextToken?: string };
export type ListRevisionKeysInput = { storage: Storage; continuationToken?: string; maxKeys?: number };
export type PutRevisionInput = { storage: Storage; storageKey: string; sha256: string; bytes: Uint8Array };
export type GetRevisionInput = { storage: Storage; storageKey: string; sha256: string; maxBytes?: number };
export type PutAssetInput = { storage: Storage; sha256: string; contentType: string; bytes: Uint8Array };
export type GetAssetInput = { storage: Storage; storageKey: string; sha256: string };
export type ListAssetKeysInput = ListRevisionKeysInput;
export type ListedAssetKeys = ListedRevisionKeys;
export type DeleteRevisionInput = { storage: Storage; storageKey: string };
export type DeletedRevision = { storageKey: string };
export type DeleteAssetInput = DeleteRevisionInput;
export type DeleteStagingChunkInput = { storage: Storage; sha256: string };

type Bridge = { driver: S3Driver; store: ArtifactStore };

const bridges = new WeakMap<Storage, Bridge>();

const bridgeFor = (storage: Storage): Bridge => {
  const cached = bridges.get(storage);
  if (cached !== undefined) return cached;
  const driver = new S3Driver(storage);
  const bridge = { driver, store: new ArtifactStore(driver) };
  bridges.set(storage, bridge);
  return bridge;
};

const storeFor = (storage: Storage): ArtifactStore => bridgeFor(storage).store;

export function artifactStoreFor(storage: Storage): ArtifactStore {
  return storeFor(storage);
}

export async function putRevisionBytes(input: PutRevisionInput): Promise<StorageResult<RevisionRef>> {
  const { storage, storageKey, sha256, bytes } = input;
  return storeFor(storage).putRevisionAtKey(storageKey, bytes, sha256);
}

export async function getRevisionBytes(input: GetRevisionInput): Promise<StorageResult<RevisionBytes>> {
  const { storage, storageKey, sha256, maxBytes } = input;
  return storeFor(storage).getRevision(storageKey, sha256, maxBytes);
}

export async function putAssetBytes(input: PutAssetInput): Promise<StorageResult<RevisionRef>> {
  const { storage, sha256, contentType, bytes } = input;
  return storeFor(storage).putAsset(bytes, sha256, contentType);
}

export async function getAssetBytes(input: GetAssetInput): Promise<StorageResult<RevisionBytes>> {
  const { storage, storageKey, sha256 } = input;
  return storeFor(storage).getAsset(storageKey, sha256);
}

export async function listRevisionKeys(input: ListRevisionKeysInput): Promise<StorageResult<ListedRevisionKeys>> {
  return storeFor(input.storage).listRevisions(input.continuationToken, input.maxKeys);
}

export async function listAssetKeys(input: ListAssetKeysInput): Promise<StorageResult<ListedAssetKeys>> {
  return storeFor(input.storage).listAssets(input.continuationToken, input.maxKeys);
}

export async function deleteRevisionBytes(input: DeleteRevisionInput): Promise<StorageResult<DeletedRevision>> {
  const { storage, storageKey } = input;
  const deleted = await storeFor(storage).deleteRevision(storageKey);
  if (!deleted.ok) return deleted;
  return ok({ storageKey });
}

export async function deleteAssetBytes(input: DeleteAssetInput): Promise<StorageResult<DeletedRevision>> {
  const { storage, storageKey } = input;
  const deleted = await storeFor(storage).deleteAsset(storageKey);
  if (!deleted.ok) return deleted;
  return ok({ storageKey });
}

export async function putStagingChunk(storage: Storage, sha256: string, bytes: Uint8Array): Promise<boolean> {
  const stored = await storeFor(storage).putStagingChunk(sha256, bytes);
  return stored.ok;
}

export async function getStagingChunk(storage: Storage, sha256: string): Promise<Uint8Array | undefined> {
  const chunk = await storeFor(storage).getStagingChunk(sha256);
  return chunk.ok ? chunk.value.bytes : undefined;
}

export async function deleteStagingChunk(input: DeleteStagingChunkInput): Promise<StorageResult<DeletedRevision>> {
  const { storage, sha256 } = input;
  const deleted = await storeFor(storage).deleteStagingChunk(sha256);
  if (!deleted.ok) return deleted;
  return ok({ storageKey: stagingStorageKey(sha256) });
}
