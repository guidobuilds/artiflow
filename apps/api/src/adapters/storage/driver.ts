export type StorageErrorKind = "validation" | "too_large" | "digest_mismatch" | "conflict" | "not_found";

export type StorageFailure = { ok: false; kind: StorageErrorKind; reason: string };

export type Result<T> = { ok: true; value: T } | StorageFailure;

export type StorageResult<T> = Result<T>;

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

export const fail = (kind: StorageErrorKind, reason: string): StorageFailure => ({ ok: false, kind, reason });

export type ObjectInfo = { key: string; size: number; lastModified: Date };

export interface StorageDriver {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<Result<{ size: number }>>;
  get(key: string, maxBytes: number): Promise<Result<{ bytes: Uint8Array<ArrayBuffer>; size: number }>>;
  head(key: string): Promise<Result<{ size: number }>>;
  delete(key: string): Promise<Result<void>>;
  list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Result<{ objects: ObjectInfo[]; nextCursor?: string }>>;
  health(): Promise<void>;
  close(): void;
}
