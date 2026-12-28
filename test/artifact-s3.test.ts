import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

import { MAX_ARTIFACT_BYTES } from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { createStorage, type Storage } from "../apps/api/src/adapters/storage/client.ts";
import {
  ARTIFACT_KEY_PREFIX,
  ArtifactStore,
  isRevisionStorageKey,
  newRevisionStorageKey,
} from "../apps/api/src/application/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const ENV_READY = Boolean(
  process.env.ARTIFLOW_S3_ENDPOINT &&
  process.env.ARTIFLOW_S3_BUCKET &&
  process.env.ARTIFLOW_S3_ACCESS_KEY_ID &&
  process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY,
);
const storageTest = (name: string, run: (store: ArtifactStore, storage: Storage) => Promise<void>): void => {
  test(name, { skip: ENV_READY ? false : "S3 not configured; run with --env-file=.env.local" }, async () => {
    const endpoint = new URL(process.env.ARTIFLOW_S3_ENDPOINT ?? "");
    assert.equal(
      ["127.0.0.1", "localhost"].includes(endpoint.hostname) || process.env.ARTIFLOW_TEST_S3 === "1",
      true,
      "test storage must be loopback or ARTIFLOW_TEST_S3=1",
    );
    const storage = createStorage({
      endpoint: endpoint.origin,
      region: (process.env.ARTIFLOW_S3_REGION ?? "us-east-1").trim() || "us-east-1",
      bucket: process.env.ARTIFLOW_S3_BUCKET ?? "",
      accessKeyId: process.env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.ARTIFLOW_S3_SECRET_ACCESS_KEY ?? "",
      forcePathStyle: true,
    });
    try {
      await run(new ArtifactStore(new S3Driver(storage)), storage);
    } finally {
      storage.destroy();
    }
  });
};

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const payload = (size = 64): Buffer => randomBytes(size);

test("identical bytes written twice occupy two distinct keys, both digest-verified", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(512);
  const sha256 = digestOf(bytes);
  const first = await store.putRevisionAtKey(newRevisionStorageKey(), bytes, sha256);
  const second = await store.putRevisionAtKey(newRevisionStorageKey(), bytes, sha256);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.notEqual(first.value.storageKey, second.value.storageKey, "one key per write, never reused");
  for (const ref of [first.value, second.value]) {
    assert.equal(isRevisionStorageKey(ref.storageKey), true, "the key is prefix plus a lowercase id");
    assert.notEqual(ref.storageKey, `${ARTIFACT_KEY_PREFIX}${sha256}`, "the key is never derived from the digest");
    assert.equal(ref.storageKey.includes(sha256), false, "the digest does not appear in the key");
    const got = await store.getRevision(ref.storageKey, sha256);
    assert.equal(got.ok, true, "both copies stay readable");
    if (got.ok) assert.deepEqual(Buffer.from(got.value.bytes), bytes);
  }
  assert.equal(driver.objects.size, 2, "two objects hold the same content");
  assert.equal((await store.deleteRevision(first.value.storageKey)).ok, true);
  const gone = await store.getRevision(first.value.storageKey, sha256);
  assert.equal(gone.ok ? "ok" : gone.kind, "not_found");
  assert.equal(
    (await store.getRevision(second.value.storageKey, sha256)).ok,
    true,
    "deleting one key never reaches the other",
  );
});

test("stored bytes that disagree with the declared digest fail closed on read", async () => {
  const bytes = payload(256);
  const sha256 = digestOf(bytes);
  const storageKey = newRevisionStorageKey();
  const { store, driver } = memoryStore();
  assert.equal((await store.putRevisionAtKey(storageKey, bytes, sha256)).ok, true);
  driver.seed(storageKey, payload(256));
  const got = await store.getRevision(storageKey, sha256);
  assert.equal(got.ok, false, "unverified bytes are never returned");
  if (got.ok) return;
  assert.equal(got.kind, "digest_mismatch");
  assert.equal(got.reason, "stored_bytes_do_not_match_declared_digest");
});

test("a mismatched declared digest is refused before any provider write", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(64);
  const declared = digestOf(payload(64));
  const put = await store.putRevisionAtKey(newRevisionStorageKey(), bytes, declared);
  assert.equal(put.ok, false);
  if (!put.ok) assert.deepEqual([put.kind, put.reason], ["digest_mismatch", "payload_does_not_match_declared_digest"]);
  assert.equal(driver.objects.size, 0, "no object was created");
});

test("an invalid key shape or a foreign prefix is refused by put, get and delete", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(32);
  const sha256 = digestOf(bytes);
  const invalid = [
    "",
    "artifacts",
    "artifacts/",
    "artifacts/UPPER",
    "artifacts/with_underscore",
    "artifacts/two/segments",
    "artifacts/../escape",
    `artifacts/${"a".repeat(200)}`,
    "staging/abcdef",
    "other/abcdef",
  ];
  for (const storageKey of invalid) {
    for (const result of [
      await store.putRevisionAtKey(storageKey, bytes, sha256),
      await store.getRevision(storageKey, sha256),
      await store.deleteRevision(storageKey),
    ]) {
      assert.equal(result.ok, false, `refused key ${JSON.stringify(storageKey)}`);
      if (!result.ok) assert.deepEqual([result.kind, result.reason], ["validation", "storage_key_invalid"]);
    }
  }
  assert.equal(driver.objects.size, 0, "no provider call was made for a refused key");
});

test("an invalid declared digest is refused even with a well-formed key", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(8);
  for (const sha256 of ["", "A".repeat(64), "a".repeat(63), "z".repeat(64)]) {
    const storageKey = newRevisionStorageKey();
    const put = await store.putRevisionAtKey(storageKey, bytes, sha256);
    assert.equal(put.ok, false);
    if (!put.ok) assert.deepEqual([put.kind, put.reason], ["validation", "digest_not_lowercase_hex_sha256"]);
    const got = await store.getRevision(storageKey, sha256);
    assert.equal(got.ok, false);
    if (!got.ok) assert.deepEqual([got.kind, got.reason], ["validation", "digest_not_lowercase_hex_sha256"]);
  }
  assert.equal(driver.objects.size, 0);
});

test("caps bound the write and both read paths", async () => {
  const { store, driver } = memoryStore();
  const over = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
  const refused = await store.putRevisionAtKey(newRevisionStorageKey(), over, digestOf(over));
  assert.equal(refused.ok ? "ok" : refused.kind, "too_large");
  assert.equal(driver.objects.size, 0, "an over-cap payload creates no object");

  const bytes = payload(4096);
  const sha256 = digestOf(bytes);
  const storageKey = newRevisionStorageKey();
  assert.equal((await store.putRevisionAtKey(storageKey, bytes, sha256)).ok, true);
  const capped = await store.getRevision(storageKey, sha256, 1024);
  assert.equal(capped.ok ? "ok" : capped.kind, "too_large", "the head refuses a body above the cap");

  const lying = memoryStore({ reportedSize: () => 64 });
  assert.equal((await lying.store.putRevisionAtKey(storageKey, bytes, sha256)).ok, true);
  const streamed = await lying.store.getRevision(storageKey, sha256, 1024);
  assert.equal(streamed.ok ? "ok" : streamed.kind, "too_large");
  if (!streamed.ok) assert.equal(streamed.reason, "streamed_object_exceeds_read_cap");

  for (const maxBytes of [0, -1, 1.5, MAX_ARTIFACT_BYTES + 1]) {
    const got = await store.getRevision(storageKey, sha256, maxBytes);
    assert.equal(got.ok, false);
    if (!got.ok) assert.deepEqual([got.kind, got.reason], ["validation", "max_bytes_out_of_range"]);
  }
});

test("a missing key is not_found and deleting an absent key is idempotent success", async () => {
  const { store } = memoryStore();
  const storageKey = newRevisionStorageKey();
  const sha256 = digestOf(payload(32));
  const got = await store.getRevision(storageKey, sha256);
  assert.equal(got.ok, false);
  if (!got.ok) assert.deepEqual([got.kind, got.reason], ["not_found", "revision_not_stored"]);
  assert.equal((await store.deleteRevision(storageKey)).ok, true, "absent is the required end state");
  assert.equal((await store.deleteRevision(storageKey)).ok, true, "a retry stays success");
});

test("a provider failure is a retryable conflict, never a silent success", async () => {
  const bytes = payload(16);
  const sha256 = digestOf(bytes);
  const storageKey = newRevisionStorageKey();
  const failing = memoryStore({ failPut: "conflict", failReason: "storage_request_failed" }).store;
  const put = await failing.putRevisionAtKey(storageKey, bytes, sha256);
  assert.equal(put.ok, false);
  if (!put.ok) assert.deepEqual([put.kind, put.reason], ["conflict", "storage_request_failed"]);

  const seeded = memoryStore({ failGet: "conflict", failReason: "storage_request_failed" });
  seeded.driver.seed(storageKey, bytes);
  const got = await seeded.store.getRevision(storageKey, sha256);
  assert.equal(got.ok, false);
  if (!got.ok) assert.deepEqual([got.kind, got.reason], ["conflict", "storage_request_failed"]);
});

type Stored = { storageKey: string; sha256: string };

async function putOwn(store: ArtifactStore, bytes: Uint8Array): Promise<Stored> {
  const sha256 = digestOf(bytes);
  const storageKey = newRevisionStorageKey();
  const put = await store.putRevisionAtKey(storageKey, bytes, sha256);
  assert.equal(put.ok, true, "owned S3 accepted one revision body");
  return { storageKey, sha256 };
}

async function expectZeroOwnKeys(store: ArtifactStore, stored: Stored[]): Promise<number> {
  let remaining = 0;
  for (const { storageKey, sha256 } of stored) {
    await store.deleteRevision(storageKey);
    if ((await store.getRevision(storageKey, sha256)).ok) remaining += 1;
  }
  return remaining;
}

storageTest("put then get returns the exact bytes for the declared digest", async (store) => {
  const bytes = payload(4096);
  const sha256 = digestOf(bytes);
  const own = await putOwn(store, bytes);
  try {
    const got = await store.getRevision(own.storageKey, sha256);
    assert.equal(got.ok, true);
    if (!got.ok) return;
    assert.equal(got.value.sizeBytes, bytes.length);
    assert.equal(got.value.storageKey, own.storageKey);
    assert.deepEqual(Buffer.from(got.value.bytes), bytes);
    assert.equal(digestOf(got.value.bytes), sha256);
  } finally {
    assert.deepEqual(await expectZeroOwnKeys(store, [own]), 0);
  }
});

storageTest("an over-cap payload is refused without a write", async (store) => {
  const over = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
  const sha256 = digestOf(over);
  const storageKey = newRevisionStorageKey();
  const put = await store.putRevisionAtKey(storageKey, over, sha256);
  assert.equal(put.ok, false);
  if (put.ok) return;
  assert.equal(put.kind, "too_large");
  const got = await store.getRevision(storageKey, sha256);
  assert.equal(got.ok, false);
  if (got.ok) return;
  assert.equal(got.kind, "not_found");
});

storageTest("an anonymous read of a stored revision is denied", async (store, storage) => {
  const bytes = payload(128);
  const sha256 = digestOf(bytes);
  const own = await putOwn(store, bytes);
  try {
    const endpoint = (process.env.ARTIFLOW_S3_ENDPOINT ?? "").replace(/\/+$/, "");
    const response = await fetch(`${endpoint}/${storage.bucket}/${own.storageKey}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    assert.equal([401, 403].includes(response.status), true, `anonymous read returned ${response.status}`);
    assert.equal((await store.getRevision(own.storageKey, sha256)).ok, true);
  } finally {
    assert.deepEqual(await expectZeroOwnKeys(store, [own]), 0);
  }
});

storageTest("delete is idempotent and a deleted revision is not_found", async (store) => {
  const bytes = payload(256);
  const sha256 = digestOf(bytes);
  const own = await putOwn(store, bytes);
  try {
    assert.equal((await store.deleteRevision(own.storageKey)).ok, true);
    const got = await store.getRevision(own.storageKey, sha256);
    assert.equal(got.ok, false);
    if (!got.ok) assert.equal(got.kind, "not_found");
    assert.equal((await store.deleteRevision(own.storageKey)).ok, true);
  } finally {
    assert.deepEqual(await expectZeroOwnKeys(store, [own]), 0);
  }
});
