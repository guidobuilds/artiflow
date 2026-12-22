import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, chmod, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import {
  ARTIFACT_KEY_PREFIX,
  ArtifactStore,
  newRevisionStorageKey,
} from "../apps/api/src/application/storage/artifact-store.ts";
import { LocalDriver, nodeLocalIo, type LocalDriverIo } from "../apps/api/src/adapters/storage/local-driver.ts";

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const payload = (size = 64): Buffer => randomBytes(size);

type Failed = { ok: false; kind: string; reason: string };

const failureOf = (result: unknown): Failed => {
  assert.equal((result as { ok: boolean }).ok, false, "the call is expected to fail");
  return result as Failed;
};

const expectFailure = (result: unknown, kind: string): Failed => {
  const failed = failureOf(result);
  assert.equal(failed.kind, kind);
  return failed;
};

const scratch = async (t: TestContext): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "artiflow-local-driver-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
};

const codedError = (code: string): Error => Object.assign(new Error(`injected ${code}`), { code });

const ioFailingOn = (operation: "open" | "rename", code: string): LocalDriverIo => ({
  ...nodeLocalIo,
  [operation]: async (): Promise<never> => {
    throw codedError(code);
  },
});

test("an atomic write leaves exactly one object behind with mode 0600", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root);
  const key = newRevisionStorageKey();
  const bytes = payload(1024);
  const put = await driver.put(key, bytes, "text/html; charset=utf-8");
  assert.equal(put.ok, true);
  const directory = join(root, "artifacts");
  assert.deepEqual(await readdir(directory), [key.slice(ARTIFACT_KEY_PREFIX.length)], "no temp file survives");
  const info = await stat(join(root, key));
  assert.equal(info.mode & 0o777, 0o600, "the object is readable and writable by the owner only");
  const got = await driver.get(key, bytes.length);
  assert.equal(got.ok, true);
  if (got.ok) assert.deepEqual(Buffer.from(got.value.bytes), bytes);
});

test("a nested key creates its parent directories inside the root", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root);
  const key = `${ARTIFACT_KEY_PREFIX}nested/deep/object`;
  assert.equal((await driver.put(key, payload(8), "text/html")).ok, true);
  const info = await stat(join(root, "artifacts", "nested", "deep", "object"));
  assert.equal(info.isFile(), true);
  const page = await driver.list(ARTIFACT_KEY_PREFIX, undefined, 10);
  assert.equal(page.ok, true);
  if (page.ok)
    assert.deepEqual(
      page.value.objects.map((object) => object.key),
      [key],
    );
});

test("a key that tries to leave the root is refused and nothing is written", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root);
  const hostile = [
    "",
    "../escape",
    "/etc/passwd",
    "artifacts/../../escape",
    "artifacts/../escape",
    "artifacts/./escape",
    "artifacts//escape",
    "artifacts\\escape",
    `${ARTIFACT_KEY_PREFIX}with\0nul`,
    "passwd",
    "tenants/acme/artifacts/x",
    "artifacts-other/x",
  ];
  for (const key of hostile) {
    const failed = expectFailure(await driver.put(key, payload(8), "text/html"), "validation");
    assert.equal(failed.reason.length > 0, true);
    expectFailure(await driver.get(key, 1024), "validation");
    expectFailure(await driver.head(key), "validation");
    expectFailure(await driver.delete(key), "validation");
  }
  const outside = await readdir(parent);
  assert.deepEqual(outside, [], "nothing was created in the parent directory, not even the root");
  expectFailure(await driver.list("../", undefined, 10), "validation");
});

test("a traversal key never touches a sibling of the root", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root);
  const sibling = join(parent, "escaped");
  expectFailure(await driver.put(`artifacts/../../escaped`, payload(8), "text/html"), "validation");
  const entries = await readdir(parent);
  assert.deepEqual(entries, [], "the refused write created nothing");
  const outside = await readdir(sibling).then(
    () => "created",
    () => "missing",
  );
  assert.equal(outside, "missing", "the escaped target was never created");
});

test("a missing object is not_found and deleting it still succeeds", async (t: TestContext) => {
  const parent = await scratch(t);
  const driver = new LocalDriver(join(parent, "root"));
  const key = `${ARTIFACT_KEY_PREFIX}missing`;
  expectFailure(await driver.get(key, 1024), "not_found");
  expectFailure(await driver.head(key), "not_found");
  assert.equal((await driver.delete(key)).ok, true);
  assert.equal((await driver.delete(key)).ok, true);
  const empty = await driver.list(ARTIFACT_KEY_PREFIX, undefined, 10);
  assert.equal(empty.ok, true);
  if (empty.ok) assert.deepEqual(empty.value.objects, []);
});

test("a full device maps to too_large and leaves no temp file behind", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root, ioFailingOn("open", "ENOSPC"));
  const failed = expectFailure(await driver.put(newRevisionStorageKey(), payload(8), "text/html"), "too_large");
  assert.equal(failed.reason, "storage_device_out_of_space");
  const directory = join(root, "artifacts");
  assert.deepEqual(await readdir(directory), [], "the failed write cleaned up its temp file");

  const quota = new LocalDriver(root, ioFailingOn("rename", "EDQUOT"));
  expectFailure(await quota.put(newRevisionStorageKey(), payload(8), "text/html"), "too_large");
  assert.deepEqual(await readdir(directory), [], "a failed rename removes its temp file");
});

test("a permission failure maps to validation and leaves no temp file behind", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root, ioFailingOn("open", "EACCES"));
  const failed = expectFailure(await driver.put(newRevisionStorageKey(), payload(8), "text/html"), "validation");
  assert.equal(failed.reason, "storage_permission_denied");
  assert.deepEqual(await readdir(join(root, "artifacts")), []);

  const denied = new LocalDriver(root, ioFailingOn("rename", "EPERM"));
  expectFailure(await denied.put(newRevisionStorageKey(), payload(8), "text/html"), "validation");
  assert.deepEqual(await readdir(join(root, "artifacts")), []);
});

test("an unexpected filesystem failure maps to conflict", async (t: TestContext) => {
  const parent = await scratch(t);
  const driver = new LocalDriver(join(parent, "root"), ioFailingOn("open", "EIO"));
  const failed = expectFailure(await driver.put(newRevisionStorageKey(), payload(8), "text/html"), "conflict");
  assert.equal(failed.reason, "storage_request_failed");
});

test("read caps refuse an oversized object with the shared messages", async (t: TestContext) => {
  const parent = await scratch(t);
  const driver = new LocalDriver(join(parent, "root"));
  const key = newRevisionStorageKey();
  const bytes = payload(512);
  assert.equal((await driver.put(key, bytes, "text/html")).ok, true);
  const capped = expectFailure(await driver.get(key, 256), "too_large");
  assert.equal(capped.reason, "stored_object_exceeds_read_cap");
  const head = await driver.head(key);
  assert.equal(head.ok, true);
  if (head.ok) assert.equal(head.value.size, bytes.length);
});

test("list pages by key with the object mtime as lastModified", async (t: TestContext) => {
  const parent = await scratch(t);
  const driver = new LocalDriver(join(parent, "root"));
  const keys = ["a", "b", "c", "d"].map((id) => `${ARTIFACT_KEY_PREFIX}${id}`);
  for (const key of keys) assert.equal((await driver.put(key, payload(8), "text/html")).ok, true);
  const first = await driver.list(ARTIFACT_KEY_PREFIX, undefined, 3);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.deepEqual(
    first.value.objects.map((object) => object.key),
    keys.slice(0, 3),
  );
  assert.equal(first.value.nextCursor, keys[2]);
  const info = await stat(join(parent, "root", keys[0] as string));
  assert.deepEqual(first.value.objects[0]?.lastModified, info.mtime);

  const second = await driver.list(ARTIFACT_KEY_PREFIX, first.value.nextCursor, 3);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.deepEqual(
    second.value.objects.map((object) => object.key),
    [keys[3] as string],
  );
  assert.equal(second.value.nextCursor, undefined, "the last page reports no cursor");

  const clamped = await driver.list(ARTIFACT_KEY_PREFIX, undefined, 0);
  assert.equal(clamped.ok, true);
  if (clamped.ok) assert.equal(clamped.value.objects.length, 1, "a zero limit clamps to one");
});

test("health accepts the root and close is a no-op", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const driver = new LocalDriver(root);
  await driver.health();
  assert.equal((await stat(root)).isDirectory(), true);
  assert.equal(driver.close(), undefined);
  await chmod(root, 0o700);
});

test("a store over the local driver round-trips a revision inside the temp root", async (t: TestContext) => {
  const parent = await scratch(t);
  const root = join(parent, "root");
  const store = new ArtifactStore(new LocalDriver(root));
  const bytes = payload(2048);
  const sha256 = digestOf(bytes);
  const stored = await store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true);
  if (!stored.ok) return;
  assert.equal(stored.value.storageKey.startsWith(ARTIFACT_KEY_PREFIX), true);
  assert.equal((await stat(join(root, stored.value.storageKey))).mode & 0o777, 0o600);

  const got = await store.getRevision(stored.value.storageKey, sha256);
  assert.equal(got.ok, true);
  if (!got.ok) return;
  assert.deepEqual(Buffer.from(got.value.bytes), bytes);
  assert.equal(got.value.sizeBytes, bytes.length);

  const listed = await store.listRevisions();
  assert.equal(listed.ok, true);
  if (listed.ok)
    assert.deepEqual(
      listed.value.objects.map((object) => object.storageKey),
      [stored.value.storageKey],
    );

  assert.equal((await store.deleteRevision(stored.value.storageKey)).ok, true);
  expectFailure(await store.getRevision(stored.value.storageKey, sha256), "not_found");
  const after = await store.listRevisions();
  assert.equal(after.ok, true);
  if (after.ok) assert.deepEqual(after.value.objects, []);
  store.close();
});
