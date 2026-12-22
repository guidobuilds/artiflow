import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";

import {
  MAX_ARTIFACT_BYTES,
  MAX_ASSET_BYTES,
  MAX_CHUNK_BYTES,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import {
  ARTIFACT_KEY_PREFIX,
  ASSET_KEY_PREFIX,
  STAGING_KEY_PREFIX,
} from "../apps/api/src/application/storage/artifact-store.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const payload = (size = 64): Uint8Array<ArrayBuffer> => Uint8Array.from(randomBytes(size));

type Failed = { ok: false; kind: string; reason: string };

const failureOf = (result: unknown): Failed => {
  assert.equal((result as { ok: boolean }).ok, false, "the call is expected to fail");
  return result as Failed;
};

const expectFailure = (result: unknown, kind: string, reason: string): void => {
  const failed = failureOf(result);
  assert.deepEqual([failed.kind, failed.reason], [kind, reason]);
};

test("a declared digest that does not match the bytes is refused before any write", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(64);
  const put = await store.putRevision(bytes, digestOf(payload(64)));
  expectFailure(put, "digest_mismatch", "payload_does_not_match_declared_digest");
  assert.equal(driver.objects.size, 0, "no object was created");
});

test("stored bytes that disagree with the declared digest fail closed on read", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(256);
  const sha256 = digestOf(bytes);
  const stored = await store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true);
  if (!stored.ok) return;
  driver.objects.set(stored.value.storageKey, {
    bytes: payload(256),
    contentType: "text/html; charset=utf-8",
    lastModified: new Date(),
  });
  const got = await store.getRevision(stored.value.storageKey, sha256);
  expectFailure(got, "digest_mismatch", "stored_bytes_do_not_match_declared_digest");
});

test("an over-cap artifact or asset is refused without a write", async () => {
  const { store, driver } = memoryStore();
  const artifact = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
  expectFailure(await store.putRevision(artifact, digestOf(artifact)), "too_large", "payload_exceeds_artifact_cap");
  const asset = Buffer.alloc(MAX_ASSET_BYTES + 1);
  expectFailure(await store.putAsset(asset, digestOf(asset), "image/png"), "too_large", "payload_exceeds_asset_cap");
  assert.equal(driver.objects.size, 0, "an over-cap payload creates no object");
});

test("a non-raster content type is refused before any write", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(16);
  expectFailure(await store.putAsset(bytes, digestOf(bytes), "text/html"), "validation", "content_type_not_raster");
  assert.equal(driver.objects.size, 0);
});

test("an empty or non-bytes payload is refused", async () => {
  const { store } = memoryStore();
  expectFailure(await store.putRevision(new Uint8Array(0), digestOf(new Uint8Array(0))), "validation", "empty_payload");
  expectFailure(
    await store.putRevision({} as unknown as Uint8Array, digestOf(new Uint8Array(0))),
    "validation",
    "bytes_required",
  );
  const bytes = payload(8);
  expectFailure(await store.putRevision(bytes, "A".repeat(64)), "validation", "digest_not_lowercase_hex_sha256");
});

test("malformed revision and asset keys are refused on every path", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(32);
  const sha256 = digestOf(bytes);
  const badRevisionKeys = [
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
  for (const storageKey of badRevisionKeys) {
    expectFailure(await store.getRevision(storageKey, sha256), "validation", "storage_key_invalid");
    expectFailure(await store.deleteRevision(storageKey), "validation", "storage_key_invalid");
    expectFailure(await store.putRevisionAtKey(storageKey, bytes, sha256), "validation", "storage_key_invalid");
  }
  for (const storageKey of ["", "assets", "assets/", "assets/NOT-A-DIGEST", "artifacts/" + sha256]) {
    expectFailure(await store.getAsset(storageKey, sha256), "validation", "storage_key_invalid");
    expectFailure(await store.deleteAsset(storageKey), "validation", "storage_key_invalid");
  }
  expectFailure(await store.deleteStagingChunk("not-a-digest"), "validation", "digest_not_lowercase_hex_sha256");
  assert.equal(driver.objects.size, 0, "no provider call was made for a refused key");
});

test("maxBytes outside the artifact cap is refused on read", async () => {
  const { store } = memoryStore();
  const bytes = payload(8);
  const sha256 = digestOf(bytes);
  const stored = await store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true);
  if (!stored.ok) return;
  for (const maxBytes of [0, -1, 1.5, MAX_ARTIFACT_BYTES + 1]) {
    expectFailure(
      await store.getRevision(stored.value.storageKey, sha256, maxBytes),
      "validation",
      "max_bytes_out_of_range",
    );
  }
});

test("maxKeys outside the listing range is refused", async () => {
  const { store } = memoryStore();
  for (const maxKeys of [0, -1, 1.5, 1001]) {
    expectFailure(await store.listRevisions(undefined, maxKeys), "validation", "max_keys_out_of_range");
    expectFailure(await store.listAssets(undefined, maxKeys), "validation", "max_keys_out_of_range");
  }
});

test("a staging chunk round-trips through Result and a missing chunk is not_found", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(MAX_CHUNK_BYTES);
  const sha256 = digestOf(bytes);
  const put = await store.putStagingChunk(sha256, bytes);
  assert.deepEqual(put, { ok: true, value: undefined }, "the writer reports success without a payload");
  const stagingKey = `${STAGING_KEY_PREFIX}${sha256}`;
  assert.deepEqual(driver.objects.get(stagingKey)?.contentType, "application/octet-stream");
  const got = await store.getStagingChunk(sha256);
  assert.equal(got.ok, true);
  if (!got.ok) return;
  assert.deepEqual(got.value.bytes, bytes);
  assert.equal(got.value.storageKey, stagingKey);
  expectFailure(await store.getStagingChunk("b".repeat(64)), "not_found", "staging_chunk_not_stored");
  const tampered = `${STAGING_KEY_PREFIX}${"c".repeat(64)}`;
  driver.objects.set(tampered, {
    bytes: payload(8),
    contentType: "application/octet-stream",
    lastModified: new Date(),
  });
  expectFailure(
    await store.getStagingChunk("c".repeat(64)),
    "digest_mismatch",
    "stored_bytes_do_not_match_declared_digest",
  );
});

test("delete is idempotent for revisions, assets and staging chunks", async () => {
  const { store, driver } = memoryStore();
  const bytes = payload(48);
  const sha256 = digestOf(bytes);
  const revision = await store.putRevision(bytes, sha256);
  const asset = await store.putAsset(bytes, sha256, "image/png");
  assert.equal(revision.ok && asset.ok, true);
  if (!revision.ok || !asset.ok) return;
  assert.equal((await store.deleteRevision(revision.value.storageKey)).ok, true);
  assert.equal((await store.deleteRevision(revision.value.storageKey)).ok, true);
  assert.equal((await store.deleteAsset(asset.value.storageKey)).ok, true);
  assert.equal((await store.deleteAsset(asset.value.storageKey)).ok, true);
  assert.equal((await store.deleteStagingChunk(sha256)).ok, true);
  assert.equal((await store.deleteStagingChunk(sha256)).ok, true);
  assert.equal(driver.objects.size, 0);
});

test("the key layout is generated here and an asset key is its digest", async () => {
  const { store } = memoryStore();
  const first = payload(64);
  const second = payload(64);
  const firstSha = digestOf(first);
  const secondSha = digestOf(second);
  const one = await store.putRevision(first, firstSha);
  const two = await store.putRevision(first, firstSha);
  const asset = await store.putAsset(second, secondSha, "image/webp");
  assert.equal(one.ok && two.ok && asset.ok, true);
  if (!one.ok || !two.ok || !asset.ok) return;
  assert.notEqual(one.value.storageKey, two.value.storageKey, "one key per write, never reused");
  for (const ref of [one.value, two.value]) {
    assert.equal(ref.storageKey.startsWith(ARTIFACT_KEY_PREFIX), true);
    assert.equal(ref.storageKey.includes(firstSha), false, "a revision key is never derived from the digest");
    assert.equal(ref.sizeBytes, first.length);
  }
  assert.equal(asset.value.storageKey, `${ASSET_KEY_PREFIX}${secondSha}`);
  assert.equal(asset.value.sizeBytes, second.length);
});

test("list pages by key inside one namespace and skips foreign keys", async () => {
  const { store, driver } = memoryStore();
  const keys: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    const bytes = payload(32);
    const stored = await store.putRevision(bytes, digestOf(bytes));
    assert.equal(stored.ok, true);
    if (stored.ok) keys.push(stored.value.storageKey);
  }
  const assetBytes = payload(16);
  const digest = digestOf(assetBytes);
  assert.equal((await store.putAsset(assetBytes, digest, "image/gif")).ok, true);
  driver.objects.set("artifacts/Not-A-Revision-Id", {
    bytes: payload(4),
    contentType: "text/html",
    lastModified: new Date(),
  });
  driver.objects.set(`${ASSET_KEY_PREFIX}not-a-digest`, {
    bytes: payload(4),
    contentType: "image/png",
    lastModified: new Date(),
  });
  driver.objects.set(`${STAGING_KEY_PREFIX}${digest}`, {
    bytes: payload(4),
    contentType: "application/octet-stream",
    lastModified: new Date(),
  });

  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await store.listRevisions(cursor, 2);
    assert.equal(page.ok, true);
    if (!page.ok) return;
    pages += 1;
    assert.equal(page.value.objects.length <= 2, true);
    seen.push(...page.value.objects.map((object) => object.storageKey));
    cursor = page.value.nextToken;
  } while (cursor !== undefined);
  assert.equal(pages, 3, "five valid keys page as two, two and one");
  assert.deepEqual(
    seen,
    [...keys].sort((left, right) => (left < right ? -1 : 1)),
  );
  assert.equal(seen.includes("artifacts/Not-A-Revision-Id"), false, "a malformed revision key stays out of the sweep");

  const assets = await store.listAssets();
  assert.equal(assets.ok, true);
  if (!assets.ok) return;
  assert.deepEqual(
    assets.value.objects.map((object) => object.storageKey),
    [`${ASSET_KEY_PREFIX}${digest}`],
  );
  assert.equal(assets.value.nextToken, undefined);
  for (const object of assets.value.objects) assert.equal(object.lastModified instanceof Date, true);
});

test("a driver that reports an inflated size yields too_large instead of a crash", async () => {
  const bytes = payload(64);
  const sha256 = digestOf(bytes);
  const headFirst = memoryStore({ reportedSize: () => MAX_ARTIFACT_BYTES + 1 });
  const stored = await headFirst.store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true);
  if (!stored.ok) return;
  expectFailure(
    await headFirst.store.getRevision(stored.value.storageKey, sha256),
    "too_large",
    "stored_object_exceeds_read_cap",
  );

  const overlong = memoryStore({ overlongGetOn: () => true });
  const overlongStored = await overlong.store.putRevision(bytes, sha256);
  assert.equal(overlongStored.ok, true);
  if (!overlongStored.ok) return;
  expectFailure(
    await overlong.store.getRevision(overlongStored.value.storageKey, sha256, bytes.length),
    "too_large",
    "streamed_object_exceeds_read_cap",
  );
});

test("a driver failure other than a miss is passed through unchanged", async () => {
  const bytes = payload(24);
  const sha256 = digestOf(bytes);
  const { store } = memoryStore();
  const stored = await store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true);
  if (!stored.ok) return;

  const failingPut = memoryStore({ failPut: "conflict" });
  expectFailure(await failingPut.store.putRevision(bytes, sha256), "conflict", "injected_failure");

  const failingRead = memoryStore({ failGet: "conflict" });
  expectFailure(
    await failingRead.store.getAsset(`${ASSET_KEY_PREFIX}${sha256}`, sha256),
    "conflict",
    "injected_failure",
  );

  const failingList = memoryStore({ failList: "conflict" });
  expectFailure(await failingList.store.listRevisions(), "conflict", "injected_failure");
});

test("an absent revision is not_found with the revision message and an absent asset with its own", async () => {
  const { store } = memoryStore();
  const sha256 = digestOf(payload(16));
  expectFailure(await store.getRevision(`${ARTIFACT_KEY_PREFIX}missing`, sha256), "not_found", "revision_not_stored");
  expectFailure(await store.getAsset(`${ASSET_KEY_PREFIX}${sha256}`, sha256), "not_found", "asset_not_stored");
});
