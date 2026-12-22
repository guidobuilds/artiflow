import {
  fail,
  ok,
  type ObjectInfo,
  type Result,
  type StorageDriver,
  type StorageErrorKind,
} from "../../apps/api/src/adapters/storage/driver.ts";
import { ArtifactStore } from "../../apps/api/src/application/storage/artifact-store.ts";

export type StoredObject = { bytes: Uint8Array<ArrayBuffer>; contentType: string; lastModified: Date };

export type MemoryDriverOptions = {
  failPut?: StorageErrorKind;
  failGet?: StorageErrorKind;
  failHead?: StorageErrorKind;
  failDelete?: StorageErrorKind;
  failList?: StorageErrorKind;
  reportedSize?: number | ((key: string, actualSize: number) => number);
  overlongGetOn?: (key: string) => boolean;
  onPut?: (key: string, bytes: Uint8Array, contentType: string) => void;
  onGet?: (key: string) => void;
  onHead?: (key: string) => void;
  failReason?: string;
};

const INJECTED = "injected_failure";

const reasonOf = (options: MemoryDriverOptions): string => options.failReason ?? INJECTED;

const reportedSizeOf = (options: MemoryDriverOptions, key: string, actualSize: number): number => {
  const reported = options.reportedSize;
  if (reported === undefined) return actualSize;
  return typeof reported === "number" ? reported : reported(key, actualSize);
};

const compareKeys = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

export class MemoryDriver implements StorageDriver {
  readonly objects = new Map<string, StoredObject>();
  readonly options: MemoryDriverOptions;

  constructor(options: MemoryDriverOptions = {}, seed: Record<string, StoredObject> = {}) {
    this.options = options;
    for (const [key, value] of Object.entries(seed)) this.objects.set(key, value);
  }

  seed(key: string, bytes: Uint8Array, contentType = "application/octet-stream", lastModified = new Date()): this {
    this.objects.set(key, { bytes: Uint8Array.from(bytes), contentType, lastModified });
    return this;
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<Result<{ size: number }>> {
    if (this.options.failPut !== undefined) return fail(this.options.failPut, reasonOf(this.options));
    this.options.onPut?.(key, bytes, contentType);
    this.objects.set(key, { bytes: Uint8Array.from(bytes), contentType, lastModified: new Date() });
    return ok({ size: bytes.length });
  }

  async get(key: string, maxBytes: number): Promise<Result<{ bytes: Uint8Array<ArrayBuffer>; size: number }>> {
    if (this.options.failGet !== undefined) return fail(this.options.failGet, reasonOf(this.options));
    this.options.onGet?.(key);
    const stored = this.objects.get(key);
    if (stored === undefined) return fail("not_found", "object_not_found");
    if (reportedSizeOf(this.options, key, stored.bytes.length) > maxBytes) {
      return fail("too_large", "stored_object_exceeds_read_cap");
    }
    const overlong = this.options.overlongGetOn?.(key) === true;
    const bytes = overlong ? new Uint8Array(maxBytes + 1) : stored.bytes;
    if (bytes.length > maxBytes) return fail("too_large", "streamed_object_exceeds_read_cap");
    if (bytes.length === 0) return fail("conflict", "stored_object_is_empty");
    return ok({ bytes, size: bytes.length });
  }

  async head(key: string): Promise<Result<{ size: number }>> {
    if (this.options.failHead !== undefined) return fail(this.options.failHead, reasonOf(this.options));
    this.options.onHead?.(key);
    const stored = this.objects.get(key);
    if (stored === undefined) return fail("not_found", "object_not_found");
    return ok({ size: reportedSizeOf(this.options, key, stored.bytes.length) });
  }

  async delete(key: string): Promise<Result<void>> {
    if (this.options.failDelete !== undefined) return fail(this.options.failDelete, reasonOf(this.options));
    this.objects.delete(key);
    return ok(undefined);
  }

  async list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Result<{ objects: ObjectInfo[]; nextCursor?: string }>> {
    if (this.options.failList !== undefined) return fail(this.options.failList, reasonOf(this.options));
    const pageSize = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 1000) : 1000;
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort(compareKeys);
    const remaining = cursor === undefined ? keys : keys.filter((key) => key > cursor);
    const page = remaining.slice(0, pageSize);
    const objects: ObjectInfo[] = [];
    for (const key of page) {
      const stored = this.objects.get(key);
      if (stored === undefined) continue;
      objects.push({ key, size: stored.bytes.length, lastModified: stored.lastModified });
    }
    return ok({ objects, nextCursor: remaining.length > page.length ? page[page.length - 1] : undefined });
  }

  async health(): Promise<void> {
    return undefined;
  }

  close(): void {
    return undefined;
  }
}

export function memoryDriver(options: MemoryDriverOptions = {}): MemoryDriver {
  return new MemoryDriver(options);
}

export function memoryStore(options: MemoryDriverOptions = {}): { store: ArtifactStore; driver: MemoryDriver } {
  const driver = new MemoryDriver(options);
  return { store: new ArtifactStore(driver), driver };
}

export function seededStore(storageKey: string, bytes: Uint8Array): ArtifactStore {
  const { store, driver } = memoryStore();
  driver.seed(storageKey, bytes);
  return store;
}
