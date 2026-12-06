import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import type { Storage } from "../apps/api/src/adapters/storage/client.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";

type Sent = { name: string; input: Record<string, unknown> };
type Handler = (name: string, input: Record<string, unknown>) => unknown;

const providerError = (status: number): Error =>
  Object.assign(new Error(`provider ${status}`), { $metadata: { httpStatusCode: status } });

const payload = (size = 32): Buffer => randomBytes(size);

const harness = (handler: Handler): { driver: S3Driver; sent: Sent[]; storage: Storage; health: () => number } => {
  const sent: Sent[] = [];
  let healthCalls = 0;
  const storage: Storage = {
    client: {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> => {
        sent.push({ name: command.constructor.name, input: command.input });
        return handler(command.constructor.name, command.input);
      },
    } as unknown as Storage["client"],
    bucket: "test-bucket",
    checkBucket: async (): Promise<void> => {
      healthCalls += 1;
    },
    destroy: (): void => undefined,
  };
  return { driver: new S3Driver(storage), sent, storage, health: () => healthCalls };
};

const streamOf = (chunks: readonly Uint8Array[]): AsyncIterable<Uint8Array> =>
  (async function* (): AsyncIterable<Uint8Array> {
    for (const chunk of chunks) yield chunk;
  })();

type Failed = { ok: false; kind: string; reason: string };

const failureOf = (result: unknown): Failed => {
  assert.equal((result as { ok: boolean }).ok, false, "the call is expected to fail");
  return result as Failed;
};

test("put streams the bytes with the caller content type and the bucket", async () => {
  const { driver, sent } = harness(() => ({}));
  const bytes = payload(128);
  const put = await driver.put("artifacts/one", bytes, "image/png");
  assert.equal(put.ok, true);
  if (put.ok) assert.deepEqual(put.value, { size: bytes.length });
  assert.deepEqual(
    sent.map((entry) => entry.name),
    ["PutObjectCommand"],
  );
  const input = sent[0]?.input ?? {};
  assert.equal(input.Bucket, "test-bucket");
  assert.equal(input.Key, "artifacts/one");
  assert.equal(input.ContentType, "image/png");
  assert.equal(input.ContentLength, bytes.length);
  assert.deepEqual(Buffer.from(input.Body as Uint8Array), bytes);
});

test("a failed put is a retryable conflict", async () => {
  const { driver } = harness(() => {
    throw providerError(500);
  });
  const failed = failureOf(await driver.put("artifacts/one", payload(8), "text/html"));
  assert.deepEqual([failed.kind, failed.reason], ["conflict", "storage_request_failed"]);
});

test("a missing object is not_found, and deleting it is success", async () => {
  const { driver, sent } = harness((name) => {
    if (name === "DeleteObjectCommand") throw providerError(404);
    throw providerError(404);
  });
  const head = failureOf(await driver.head("artifacts/missing"));
  assert.deepEqual([head.kind, head.reason], ["not_found", "object_not_found"]);
  const got = failureOf(await driver.get("artifacts/missing", 1024));
  assert.deepEqual([got.kind, got.reason], ["not_found", "object_not_found"]);
  assert.equal((await driver.delete("artifacts/missing")).ok, true);
  assert.deepEqual(
    sent.map((entry) => entry.name),
    ["HeadObjectCommand", "HeadObjectCommand", "DeleteObjectCommand"],
  );
});

test("a failing delete other than a miss is a conflict", async () => {
  const { driver } = harness(() => {
    throw providerError(500);
  });
  const failed = failureOf(await driver.delete("artifacts/one"));
  assert.deepEqual([failed.kind, failed.reason], ["conflict", "storage_request_failed"]);
});

test("a head above the cap refuses the read before the body is streamed", async () => {
  const { driver, sent } = harness((name) => {
    if (name === "HeadObjectCommand") return { ContentLength: 4096 };
    return { Body: streamOf([payload(4096)]) };
  });
  const failed = failureOf(await driver.get("artifacts/one", 1024));
  assert.deepEqual([failed.kind, failed.reason], ["too_large", "stored_object_exceeds_read_cap"]);
  assert.deepEqual(
    sent.map((entry) => entry.name),
    ["HeadObjectCommand"],
    "the body was never requested",
  );
});

test("a stream that outgrows the cap is too_large", async () => {
  const { driver } = harness((name) => {
    if (name === "HeadObjectCommand") return { ContentLength: 8 };
    return { Body: streamOf([payload(700), payload(700)]) };
  });
  const failed = failureOf(await driver.get("artifacts/one", 1024));
  assert.deepEqual([failed.kind, failed.reason], ["too_large", "streamed_object_exceeds_read_cap"]);
});

test("a body is returned whole when it fits, and an absent or empty body is a conflict", async () => {
  const bytes = payload(256);
  const { driver } = harness((name) => {
    if (name === "HeadObjectCommand") return { ContentLength: bytes.length };
    return { Body: streamOf([bytes]) };
  });
  const got = await driver.get("artifacts/one", 1024);
  assert.equal(got.ok, true);
  if (got.ok) {
    assert.deepEqual(Buffer.from(got.value.bytes), bytes);
    assert.equal(got.value.size, bytes.length);
  }

  const headless = harness((name) => (name === "HeadObjectCommand" ? { ContentLength: 4 } : {}));
  const noBody = failureOf(await headless.driver.get("artifacts/one", 1024));
  assert.deepEqual([noBody.kind, noBody.reason], ["conflict", "storage_response_without_body"]);

  const empty = harness((name) => (name === "HeadObjectCommand" ? { ContentLength: 0 } : { Body: streamOf([]) }));
  const noBytes = failureOf(await empty.driver.get("artifacts/one", 1024));
  assert.deepEqual([noBytes.kind, noBytes.reason], ["conflict", "stored_object_is_empty"]);
});

test("a read failure after a good head is a retryable conflict", async () => {
  const { driver } = harness((name) => {
    if (name === "HeadObjectCommand") return { ContentLength: 8 };
    throw providerError(500);
  });
  const failed = failureOf(await driver.get("artifacts/one", 1024));
  assert.deepEqual([failed.kind, failed.reason], ["conflict", "storage_request_failed"]);
});

test("head reports the content length from the provider", async () => {
  const { driver, sent } = harness(() => ({ ContentLength: 4096 }));
  const head = await driver.head("artifacts/one");
  assert.equal(head.ok, true);
  if (head.ok) assert.equal(head.value.size, 4096);
  assert.deepEqual(sent[0]?.input, { Bucket: "test-bucket", Key: "artifacts/one" });
});

test("list paginates on the provider truncation flag and maps the objects", async () => {
  const old = new Date("2026-01-01T00:00:00.000Z");
  const { driver, sent } = harness((_name, input) => {
    const first = input.ContinuationToken === undefined;
    return {
      Contents: first
        ? [
            { Key: "artifacts/a", LastModified: old, Size: 10 },
            { Key: "artifacts/b", LastModified: "not-a-date", Size: 11 },
          ]
        : [{ Key: "artifacts/c", LastModified: old, Size: 12 }],
      IsTruncated: first,
      NextContinuationToken: first ? "artifacts/b" : undefined,
    };
  });
  const page = await driver.list("artifacts/", undefined, 2);
  assert.equal(page.ok, true);
  if (!page.ok) return;
  assert.deepEqual(page.value.objects, [{ key: "artifacts/a", size: 10, lastModified: old }]);

  const second = await driver.list("artifacts/", page.value.nextCursor, 2);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.deepEqual(second.value.nextCursor, undefined, "the final page reports no cursor");
  assert.deepEqual(
    second.value.objects.map((object) => object.key),
    ["artifacts/c"],
  );
  assert.deepEqual(sent[0]?.input, {
    Bucket: "test-bucket",
    Prefix: "artifacts/",
    MaxKeys: 2,
    ContinuationToken: undefined,
  });
  assert.deepEqual(sent[1]?.input, {
    Bucket: "test-bucket",
    Prefix: "artifacts/",
    MaxKeys: 2,
    ContinuationToken: "artifacts/b",
  });
});

test("an empty continuation token is not a cursor", async () => {
  const { driver } = harness(() => ({ Contents: [], IsTruncated: true, NextContinuationToken: "" }));
  const page = await driver.list("staging/", undefined, 10);
  assert.equal(page.ok, true);
  if (page.ok) assert.deepEqual(page.value, { objects: [], nextCursor: undefined });
});

test("a failed list is a retryable conflict", async () => {
  const { driver } = harness(() => {
    throw providerError(500);
  });
  const failed = failureOf(await driver.list("assets/", undefined, 10));
  assert.deepEqual([failed.kind, failed.reason], ["conflict", "storage_request_failed"]);
});

test("health runs the bucket check and a broken bucket surfaces", async () => {
  const { driver, health } = harness(() => ({}));
  await driver.health();
  assert.equal(health(), 1);

  const broken = harness(() => ({}));
  broken.storage.checkBucket = async (): Promise<void> => {
    throw providerError(503);
  };
  const failing = new S3Driver(broken.storage);
  await assert.rejects(failing.health(), /provider 503/);
});

test("close is a no-op that leaves the shared client alone", () => {
  const { driver } = harness(() => ({}));
  assert.equal(driver.close(), undefined);
});
