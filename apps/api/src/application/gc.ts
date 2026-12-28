import { and, eq, gte, inArray, lt, ne, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";
import {
  artifactAssets,
  artifactChunks,
  artifactRevisions,
  artifactUploads,
  assets,
} from "../adapters/postgres/db/artifact-schema.ts";

import type { Result } from "../adapters/storage/driver.ts";
import { ASSET_KEY_PREFIX, type ArtifactStore, type ListedKeys } from "./storage/artifact-store.ts";

export type StagingSweepResult = {
  expiredUploads: number;
  candidates: number;
  deleted: number;
  failed: number;
};

export type DeleteStagingChunkFn = (sha256: string) => Promise<Result<void>>;

export type SweepStagingInput = {
  db: AppDb;
  artifactStore: ArtifactStore;
  now: Date;
  deleteStagingChunkFn?: DeleteStagingChunkFn;
};

export async function sweepStagingGarbage(input: SweepStagingInput): Promise<StagingSweepResult> {
  const { db, artifactStore, now } = input;
  const deleteChunk = input.deleteStagingChunkFn ?? ((sha256: string) => artifactStore.deleteStagingChunk(sha256));

  const expired = and(lt(artifactUploads.expiresAt, now), ne(artifactUploads.status, "complete"));
  const expiredUploads = await db.select({ id: artifactUploads.id }).from(artifactUploads).where(expired);
  const expiredDigests = await db
    .selectDistinct({ sha256: artifactChunks.sha256 })
    .from(artifactChunks)
    .innerJoin(artifactUploads, eq(artifactUploads.id, artifactChunks.uploadId))
    .where(expired);
  const openChunks = alias(artifactChunks, "openChunks");
  const terminalDigests = await db
    .selectDistinct({ sha256: artifactChunks.sha256 })
    .from(artifactChunks)
    .where(
      notExists(
        db
          .select({ id: openChunks.id })
          .from(openChunks)
          .innerJoin(artifactUploads, eq(artifactUploads.id, openChunks.uploadId))
          .where(
            and(
              eq(openChunks.sha256, artifactChunks.sha256),
              eq(artifactUploads.status, "open"),
              gte(artifactUploads.expiresAt, now),
            ),
          ),
      ),
    );

  const candidates = [
    ...new Set([...expiredDigests.map((row) => row.sha256), ...terminalDigests.map((row) => row.sha256)]),
  ].sort();
  let deleted = 0;
  let failed = 0;
  const collected = new Set<string>();
  for (const sha256 of candidates) {
    const result = await deleteChunk(sha256);
    if (result.ok) {
      deleted += 1;
      collected.add(sha256);
    } else {
      failed += 1;
    }
  }

  let removedUploads = 0;
  for (const row of expiredUploads) {
    const claimed = await db
      .select({ sha256: artifactChunks.sha256 })
      .from(artifactChunks)
      .where(eq(artifactChunks.uploadId, row.id));
    const unresolved = claimed.some((chunk) => !collected.has(chunk.sha256));
    if (unresolved) continue;
    const removed = await db
      .delete(artifactUploads)
      .where(and(eq(artifactUploads.id, row.id), expired))
      .returning({ id: artifactUploads.id });
    removedUploads += removed.length;
  }
  if (collected.size > 0) {
    await db
      .delete(artifactChunks)
      .where(
        and(
          inArray(
            artifactChunks.uploadId,
            db.select({ id: artifactUploads.id }).from(artifactUploads).where(ne(artifactUploads.status, "open")),
          ),
          inArray(artifactChunks.sha256, [...collected]),
        ),
      );
  }
  return { expiredUploads: removedUploads, candidates: candidates.length, deleted, failed };
}

export const REVISION_GC_GRACE_MS = 24 * 60 * 60_000;
export const REVISION_GC_PAGE_SIZE = 200;
export const REVISION_GC_MAX_KEYS_PER_RUN = 2_000;

export type RevisionSweepResult = {
  examined: number;
  candidates: number;
  deleted: number;
  failed: number;
  listFailed: boolean;
};

export type ExistingRevisionKeysFn = (db: AppDb, storageKeys: readonly string[]) => Promise<string[]>;
export type ListRevisionsFn = (input: { continuationToken?: string; maxKeys?: number }) => Promise<Result<ListedKeys>>;
export type DeleteRevisionFn = (storageKey: string) => Promise<Result<void>>;

export async function findExistingRevisionKeys(db: AppDb, storageKeys: readonly string[]): Promise<string[]> {
  if (storageKeys.length === 0) return [];
  const rows = await db
    .select({ storageKey: artifactRevisions.storageKey })
    .from(artifactRevisions)
    .where(inArray(artifactRevisions.storageKey, [...storageKeys]));
  return rows.map((row) => row.storageKey);
}

export type SweepRevisionsInput = {
  db: AppDb;
  artifactStore: ArtifactStore;
  now: Date;
  graceMs?: number;
  maxKeysPerRun?: number;
  pageSize?: number;
  existingRevisionKeysFn?: ExistingRevisionKeysFn;
  listRevisionsFn?: ListRevisionsFn;
  deleteRevisionFn?: DeleteRevisionFn;
};

export async function sweepRevisionOrphans(input: SweepRevisionsInput): Promise<RevisionSweepResult> {
  const { db, artifactStore, now } = input;
  const list =
    input.listRevisionsFn ??
    ((page: { continuationToken?: string; maxKeys?: number }) =>
      artifactStore.listRevisions(page.continuationToken, page.maxKeys));
  const lookup = input.existingRevisionKeysFn ?? findExistingRevisionKeys;
  const remove = input.deleteRevisionFn ?? ((storageKey: string) => artifactStore.deleteRevision(storageKey));
  const graceMs = input.graceMs ?? REVISION_GC_GRACE_MS;
  const maxKeys = input.maxKeysPerRun ?? REVISION_GC_MAX_KEYS_PER_RUN;
  const pageSize = Math.max(1, Math.min(input.pageSize ?? REVISION_GC_PAGE_SIZE, maxKeys));
  const cutoffMs = now.getTime() - graceMs;
  let examined = 0;
  let candidates = 0;
  let deleted = 0;
  let failed = 0;
  let listFailed = false;
  let continuationToken: string | undefined;
  while (examined < maxKeys) {
    const page = await list({
      continuationToken,
      maxKeys: Math.min(pageSize, maxKeys - examined),
    });
    if (!page.ok) {
      listFailed = true;
      break;
    }
    const objects = page.value.objects.slice(0, maxKeys - examined);
    examined += objects.length;
    const aged = objects.filter((object) => object.lastModified.getTime() < cutoffMs);
    const agedKeys = aged.map((object) => object.storageKey);
    const named = new Set(agedKeys.length === 0 ? [] : await lookup(db, agedKeys));
    for (const object of aged) {
      if (named.has(object.storageKey)) continue;
      candidates += 1;
      const result = await remove(object.storageKey);
      if (result.ok) deleted += 1;
      else failed += 1;
    }
    continuationToken = page.value.nextToken;
    if (continuationToken === undefined || objects.length === 0) break;
  }
  return { examined, candidates, deleted, failed, listFailed };
}

export const ASSET_GC_GRACE_MS = 24 * 60 * 60_000;
export const ASSET_GC_PAGE_SIZE = 200;
export const ASSET_GC_MAX_KEYS_PER_RUN = 2_000;

export type AssetSweepResult = {
  examined: number;
  candidates: number;
  deleted: number;
  failed: number;
  kept: number;
  listFailed: boolean;
};

export type ReferencedAssetDigestsFn = (db: AppDb, digests: readonly string[]) => Promise<string[]>;
export type ListAssetsFn = (input: { continuationToken?: string; maxKeys?: number }) => Promise<Result<ListedKeys>>;
export type DeleteAssetFn = (storageKey: string) => Promise<Result<void>>;
export type DropAssetRowFn = (db: AppDb, sha256: string) => Promise<boolean>;

export async function findReferencedAssetDigests(db: AppDb, digests: readonly string[]): Promise<string[]> {
  if (digests.length === 0) return [];
  const rows = await db
    .select({ sha256: artifactAssets.assetSha256 })
    .from(artifactAssets)
    .where(inArray(artifactAssets.assetSha256, [...digests]));
  return [...new Set(rows.map((row) => row.sha256))];
}

export async function dropAssetRow(db: AppDb, sha256: string): Promise<boolean> {
  const referenced = await db
    .select({ sha256: artifactAssets.assetSha256 })
    .from(artifactAssets)
    .where(eq(artifactAssets.assetSha256, sha256))
    .limit(1);
  if (referenced.length > 0) return false;
  await db.delete(assets).where(eq(assets.sha256, sha256));
  return true;
}

export type SweepAssetsInput = {
  db: AppDb;
  artifactStore: ArtifactStore;
  now: Date;
  graceMs?: number;
  maxKeysPerRun?: number;
  pageSize?: number;
  referencedAssetDigestsFn?: ReferencedAssetDigestsFn;
  listAssetsFn?: ListAssetsFn;
  deleteAssetFn?: DeleteAssetFn;
  dropAssetRowFn?: DropAssetRowFn;
};

export async function sweepAssetOrphans(input: SweepAssetsInput): Promise<AssetSweepResult> {
  const { db, artifactStore, now } = input;
  const list =
    input.listAssetsFn ??
    ((page: { continuationToken?: string; maxKeys?: number }) =>
      artifactStore.listAssets(page.continuationToken, page.maxKeys));
  const referenced = input.referencedAssetDigestsFn ?? findReferencedAssetDigests;
  const removeObject = input.deleteAssetFn ?? ((storageKey: string) => artifactStore.deleteAsset(storageKey));
  const dropRow = input.dropAssetRowFn ?? dropAssetRow;
  const graceMs = input.graceMs ?? ASSET_GC_GRACE_MS;
  const maxKeys = input.maxKeysPerRun ?? ASSET_GC_MAX_KEYS_PER_RUN;
  const pageSize = Math.max(1, Math.min(input.pageSize ?? ASSET_GC_PAGE_SIZE, maxKeys));
  const cutoffMs = now.getTime() - graceMs;
  let examined = 0;
  let candidates = 0;
  let deleted = 0;
  let failed = 0;
  let kept = 0;
  let listFailed = false;
  let continuationToken: string | undefined;
  while (examined < maxKeys) {
    const page = await list({ continuationToken, maxKeys: Math.min(pageSize, maxKeys - examined) });
    if (!page.ok) {
      listFailed = true;
      break;
    }
    const objects = page.value.objects.slice(0, maxKeys - examined);
    examined += objects.length;
    const aged = objects.filter((object) => object.lastModified.getTime() < cutoffMs);
    const digests = aged.map((object) => object.storageKey.slice(ASSET_KEY_PREFIX.length));
    const holding = new Set(digests.length === 0 ? [] : await referenced(db, digests));
    for (const [index, object] of aged.entries()) {
      const digest = digests[index] as string;
      if (holding.has(digest)) continue;
      candidates += 1;
      if (!(await dropRow(db, digest))) {
        kept += 1;
        continue;
      }
      const result = await removeObject(object.storageKey);
      if (result.ok) deleted += 1;
      else failed += 1;
    }
    continuationToken = page.value.nextToken;
    if (continuationToken === undefined || objects.length === 0) break;
  }
  return { examined, candidates, deleted, failed, kept, listFailed };
}

export const STAGING_GC_STARTUP_DELAY_MS = 15_000;
export const STAGING_GC_INTERVAL_MS = 15 * 60_000;
export const REVISION_GC_STARTUP_DELAY_MS = 60_000;
export const REVISION_GC_INTERVAL_MS = 24 * 60 * 60_000;
export const ASSET_GC_STARTUP_DELAY_MS = 90_000;
export const ASSET_GC_INTERVAL_MS = 24 * 60 * 60_000;

type SweepLoop = { stop: () => void };
export type StagingGcLoop = SweepLoop;
export type RevisionGcLoop = SweepLoop;
export type AssetGcLoop = SweepLoop;

type SweepLoopInput<R> = {
  sweepFn: () => Promise<R>;
  log: (line: string) => void;
  tag: string;
  describe: (result: R) => string;
  intervalMs: number;
  startupDelayMs: number;
};

function startSweepLoop<R>(input: SweepLoopInput<R>): SweepLoop {
  const { sweepFn, log, tag, describe, intervalMs, startupDelayMs } = input;
  let running = false;
  let stopped = false;
  const runSweep = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      const result = await sweepFn();
      log(`[${tag}] ${describe(result)}`);
    } catch (error) {
      log(`[${tag}] sweep failed: ${error instanceof Error ? error.name : "unknown error"}`);
    } finally {
      running = false;
    }
  };
  const interval = setInterval(() => {
    void runSweep();
  }, intervalMs);
  interval.unref?.();
  const startup = setTimeout(() => {
    void runSweep();
  }, startupDelayMs);
  startup.unref?.();
  return {
    stop: (): void => {
      stopped = true;
      clearInterval(interval);
      clearTimeout(startup);
    },
  };
}

export type StartStagingGcLoopInput = {
  database: Database;
  artifactStore: ArtifactStore;
  sweepFn?: () => Promise<StagingSweepResult>;
  log?: (line: string) => void;
  intervalMs?: number;
  startupDelayMs?: number;
};

export function startStagingGcLoop(input: StartStagingGcLoopInput): StagingGcLoop {
  return startSweepLoop<StagingSweepResult>({
    sweepFn:
      input.sweepFn ??
      ((): Promise<StagingSweepResult> =>
        sweepStagingGarbage({ db: input.database.db, artifactStore: input.artifactStore, now: new Date() })),
    log: input.log ?? ((line: string): void => console.log(line)),
    tag: "staging-gc",
    describe: (result) =>
      `expiredUploads=${result.expiredUploads} candidates=${result.candidates} deleted=${result.deleted} failed=${result.failed}`,
    intervalMs: input.intervalMs ?? STAGING_GC_INTERVAL_MS,
    startupDelayMs: input.startupDelayMs ?? STAGING_GC_STARTUP_DELAY_MS,
  });
}

export type StartRevisionGcLoopInput = {
  database: Database;
  artifactStore: ArtifactStore;
  sweepFn?: () => Promise<RevisionSweepResult>;
  log?: (line: string) => void;
  intervalMs?: number;
  startupDelayMs?: number;
};

export function startRevisionGcLoop(input: StartRevisionGcLoopInput): RevisionGcLoop {
  return startSweepLoop<RevisionSweepResult>({
    sweepFn:
      input.sweepFn ??
      ((): Promise<RevisionSweepResult> =>
        sweepRevisionOrphans({ db: input.database.db, artifactStore: input.artifactStore, now: new Date() })),
    log: input.log ?? ((line: string): void => console.log(line)),
    tag: "revision-gc",
    describe: (result) =>
      `examined=${result.examined} candidates=${result.candidates} deleted=${result.deleted} failed=${result.failed} listFailed=${result.listFailed}`,
    intervalMs: input.intervalMs ?? REVISION_GC_INTERVAL_MS,
    startupDelayMs: input.startupDelayMs ?? REVISION_GC_STARTUP_DELAY_MS,
  });
}

export type StartAssetGcLoopInput = {
  database: Database;
  artifactStore: ArtifactStore;
  sweepFn?: () => Promise<AssetSweepResult>;
  log?: (line: string) => void;
  intervalMs?: number;
  startupDelayMs?: number;
};

export function startAssetGcLoop(input: StartAssetGcLoopInput): AssetGcLoop {
  return startSweepLoop<AssetSweepResult>({
    sweepFn:
      input.sweepFn ??
      ((): Promise<AssetSweepResult> =>
        sweepAssetOrphans({ db: input.database.db, artifactStore: input.artifactStore, now: new Date() })),
    log: input.log ?? ((line: string): void => console.log(line)),
    tag: "asset-gc",
    describe: (result) =>
      `examined=${result.examined} candidates=${result.candidates} deleted=${result.deleted} failed=${result.failed} kept=${result.kept} listFailed=${result.listFailed}`,
    intervalMs: input.intervalMs ?? ASSET_GC_INTERVAL_MS,
    startupDelayMs: input.startupDelayMs ?? ASSET_GC_STARTUP_DELAY_MS,
  });
}
