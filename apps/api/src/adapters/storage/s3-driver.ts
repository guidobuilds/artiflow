import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

import type { Storage } from "./client.ts";
import { fail, ok, type ObjectInfo, type Result, type StorageDriver, type StorageFailure } from "./driver.ts";

const MISSING = "object_not_found";

const statusOf = (error: unknown): number | undefined =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

const failureOf = (error: unknown): StorageFailure => {
  if (statusOf(error) === 404) return fail("not_found", MISSING);
  return fail("conflict", "storage_request_failed");
};

export class S3Driver implements StorageDriver {
  private readonly storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<Result<{ size: number }>> {
    try {
      await this.storage.client.send(
        new PutObjectCommand({
          Bucket: this.storage.bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: contentType,
        }),
      );
    } catch (error) {
      return failureOf(error);
    }
    return ok({ size: bytes.length });
  }

  async get(key: string, maxBytes: number): Promise<Result<{ bytes: Uint8Array<ArrayBuffer>; size: number }>> {
    try {
      const head = await this.storage.client.send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      if ((head.ContentLength ?? 0) > maxBytes) return fail("too_large", "stored_object_exceeds_read_cap");
    } catch (error) {
      return failureOf(error);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      const response = await this.storage.client.send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      if (!response.Body) return fail("conflict", "storage_response_without_body");
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > maxBytes) return fail("too_large", "streamed_object_exceeds_read_cap");
        chunks.push(chunk);
      }
    } catch (error) {
      return failureOf(error);
    }
    if (size === 0) return fail("conflict", "stored_object_is_empty");
    return ok({ bytes: Buffer.concat(chunks, size), size });
  }

  async head(key: string): Promise<Result<{ size: number }>> {
    try {
      const head = await this.storage.client.send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      return ok({ size: head.ContentLength ?? 0 });
    } catch (error) {
      return failureOf(error);
    }
  }

  async delete(key: string): Promise<Result<void>> {
    try {
      await this.storage.client.send(new DeleteObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      return ok(undefined);
    } catch (error) {
      if (statusOf(error) === 404) return ok(undefined);
      return fail("conflict", "storage_request_failed");
    }
  }

  async list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Result<{ objects: ObjectInfo[]; nextCursor?: string }>> {
    try {
      const response = await this.storage.client.send(
        new ListObjectsV2Command({
          Bucket: this.storage.bucket,
          Prefix: prefix,
          MaxKeys: limit,
          ContinuationToken: cursor,
        }),
      );
      const objects: ObjectInfo[] = [];
      for (const entry of response.Contents ?? []) {
        const { Key: key, LastModified: lastModified, Size: size } = entry;
        if (typeof key !== "string") continue;
        if (!(lastModified instanceof Date) || Number.isNaN(lastModified.getTime())) continue;
        objects.push({ key, size: size ?? 0, lastModified });
      }
      const truncated = response.IsTruncated === true ? response.NextContinuationToken : undefined;
      const nextCursor = truncated === undefined || truncated === "" ? undefined : truncated;
      return ok({ objects, nextCursor });
    } catch {
      return fail("conflict", "storage_request_failed");
    }
  }

  async health(): Promise<void> {
    await this.storage.checkBucket();
  }

  close(): void {
    return undefined;
  }
}
