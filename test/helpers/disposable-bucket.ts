import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";

const headStatus = async (client: S3Client, bucket: string): Promise<number> => {
  try {
    const response = await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return response.$metadata.httpStatusCode ?? 0;
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status !== undefined) return status;
    throw error;
  }
};

export async function listBucketKeys(client: S3Client, bucket: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const response = await client.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: cursor }));
    for (const object of response.Contents ?? []) {
      if (typeof object.Key === "string") keys.push(object.Key);
    }
    if (response.IsTruncated !== true || response.NextContinuationToken === undefined) return keys;
    cursor = response.NextContinuationToken;
  }
}

export function newDisposableBucketName(prefix: string): string {
  const bucket = `${prefix}-${randomUUID().replaceAll("-", "")}`;
  assert.match(bucket, /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "the disposable bucket name is valid");
  return bucket;
}

export async function createDisposableBucket(client: S3Client, bucket: string): Promise<void> {
  assert.equal(await headStatus(client, bucket), 404, "the disposable bucket does not exist before creation");
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  assert.equal(await headStatus(client, bucket), 200, "the disposable bucket exists before seed");
  assert.deepEqual(await listBucketKeys(client, bucket), [], "the disposable bucket is empty before seed");
}

export async function disposeBucket(client: S3Client, bucket: string): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt(async () => {
    const keys = await listBucketKeys(client, bucket);
    for (const key of keys) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        failures.push(error);
      }
    }
    assert.deepEqual(
      await listBucketKeys(client, bucket),
      [],
      "the disposable bucket is empty after its objects are deleted",
    );
  });
  await attempt(async () => {
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
  });
  await attempt(async () => {
    assert.equal(await headStatus(client, bucket), 404, "the disposable bucket no longer exists");
  });
  if (failures.length > 0) throw failures[0];
}
