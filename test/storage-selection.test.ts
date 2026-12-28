import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { LocalDriver } from "../apps/api/src/adapters/storage/local-driver.ts";
import { S3Driver } from "../apps/api/src/adapters/storage/s3-driver.ts";
import { createStorageBackend } from "../apps/api/src/adapters/storage/select.ts";
import {
  ConfigError,
  loadConfig,
  storageWarnings,
  type AppConfig,
  type LocalStorageConfig,
  type S3StorageConfig,
} from "../apps/api/src/config.ts";
import { ARTIFACT_KEY_PREFIX } from "../apps/api/src/application/storage/artifact-store.ts";

const DATABASE_URL = "postgres://artiflow:local-db-secret@127.0.0.1:5432/artiflow";

const baseEnv = (): Record<string, string> => ({
  NODE_ENV: "development",
  ARTIFLOW_API_HOST: "127.0.0.1",
  ARTIFLOW_API_PORT: "8787",
  ARTIFLOW_PUBLIC_ORIGIN: "http://127.0.0.1:5173",
  ARTIFLOW_DEMO_AUTH: "1",
  ARTIFLOW_AUTH_SECRET: "test-only-fixed-nonsecret-value-0123456789",
  DATABASE_URL,
});

const s3Env = (): Record<string, string> => ({
  ...baseEnv(),
  ARTIFLOW_S3_ENDPOINT: "http://127.0.0.1:9000",
  ARTIFLOW_S3_REGION: "us-east-1",
  ARTIFLOW_S3_BUCKET: "artiflow-local",
  ARTIFLOW_S3_ACCESS_KEY_ID: "local-access-key",
  ARTIFLOW_S3_SECRET_ACCESS_KEY: "local-secret-key",
});

const localEnv = (root: string): Record<string, string> => ({
  ...baseEnv(),
  ARTIFLOW_STORAGE_DRIVER: "local",
  ARTIFLOW_STORAGE_LOCAL_ROOT: root,
});

const s3Storage = (config: AppConfig): S3StorageConfig => {
  assert.equal(config.storage.driver, "s3", "the fixture profile selects the s3 driver");
  return config.storage as S3StorageConfig;
};

const localStorage = (config: AppConfig): LocalStorageConfig => {
  assert.equal(config.storage.driver, "local", "the fixture profile selects the local driver");
  return config.storage as LocalStorageConfig;
};

const configError = (run: () => unknown): ConfigError => {
  try {
    run();
  } catch (error) {
    assert.equal(error instanceof ConfigError, true, "the refusal is a ConfigError");
    return error as ConfigError;
  }
  assert.fail("the configuration was expected to be refused");
};

const scratch = async (t: TestContext): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "artiflow-storage-selection-"));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
};

test("S10: the four S3 variables alone still select the s3 driver", () => {
  const config = loadConfig(s3Env());

  assert.equal(config.storage.driver, "s3");
  assert.equal(s3Storage(config).endpoint, "http://127.0.0.1:9000");
  assert.equal(s3Storage(config).bucket, "artiflow-local");
  assert.deepEqual(storageWarnings(config), [], "s3 selection carries no warning");
});

test("S10: the local root alone selects the local driver without an explicit switch", () => {
  const config = loadConfig({ ...baseEnv(), ARTIFLOW_STORAGE_LOCAL_ROOT: "/var/lib/artiflow/storage" });

  assert.equal(localStorage(config).root, "/var/lib/artiflow/storage");
});

test("S10: the explicit switch wins over the variables that would otherwise be inferred", () => {
  const env = { ...s3Env(), ARTIFLOW_STORAGE_DRIVER: "local", ARTIFLOW_STORAGE_LOCAL_ROOT: "/srv/artiflow" };
  assert.equal(localStorage(loadConfig(env)).root, "/srv/artiflow");

  const s3 = { ...localEnv("/srv/artiflow"), ARTIFLOW_STORAGE_DRIVER: "s3", ...s3Env() };
  assert.equal(s3Storage(loadConfig(s3)).bucket, "artiflow-local");
});

test("S10: an unknown driver name is refused and names the accepted values", () => {
  const error = configError(() => loadConfig({ ...s3Env(), ARTIFLOW_STORAGE_DRIVER: "gcs" }));

  assert.equal(
    error.message,
    'ARTIFLOW_STORAGE_DRIVER must be s3 or local (got "gcs"); ' +
      "unset it to derive the driver from the configured variables.",
  );
});

test("S10: an explicit s3 switch without the S3 variables reports each missing value", () => {
  const error = configError(() => loadConfig({ ...baseEnv(), ARTIFLOW_STORAGE_DRIVER: "s3" }));

  assert.equal(
    error.message,
    "Missing required configuration values: ARTIFLOW_S3_ENDPOINT, ARTIFLOW_S3_BUCKET, " +
      "ARTIFLOW_S3_ACCESS_KEY_ID, ARTIFLOW_S3_SECRET_ACCESS_KEY. " +
      "Run bun run setup:local to create the ignored .env.local file.",
  );
});

test("S4: a relative local root is refused because bytes must land on a mounted volume", () => {
  const error = configError(() => loadConfig(localEnv("var/lib/artiflow/storage")));

  assert.equal(
    error.message,
    "ARTIFLOW_STORAGE_LOCAL_ROOT must be an absolute path such as /var/lib/artiflow/storage; " +
      "a relative root is rejected because stored bytes must land on a mounted volume.",
  );
});

test("S4 production allows the local driver and warns about the mounted volume", () => {
  const env: Record<string, string> = {
    ...localEnv("/var/lib/artiflow/storage"),
    NODE_ENV: "production",
    ARTIFLOW_PUBLIC_ORIGIN: "https://artifacts.example.com",
    DATABASE_URL: "postgres://artiflow:local-db-secret@db.example.com:5432/artiflow?sslmode=require",
  };
  delete env.ARTIFLOW_DEMO_AUTH;

  const config = loadConfig(env);
  assert.equal(localStorage(config).root, "/var/lib/artiflow/storage");
  assert.deepEqual(
    storageWarnings(config),
    [
      "storage driver local writes artifacts under /var/lib/artiflow/storage. " +
        "ARTIFLOW_STORAGE_LOCAL_ROOT must stay an absolute path on a mounted volume: without the volume " +
        "a rebuilt container loses every stored artifact.",
    ],
    "the warning names the root and the volume it depends on",
  );
});

test("S4 production still rejects a plain http S3 endpoint", () => {
  const env: Record<string, string> = {
    ...s3Env(),
    NODE_ENV: "production",
    ARTIFLOW_PUBLIC_ORIGIN: "https://artifacts.example.com",
    DATABASE_URL: "postgres://artiflow:local-db-secret@db.example.com:5432/artiflow?sslmode=require",
  };
  delete env.ARTIFLOW_DEMO_AUTH;

  const error = configError(() => loadConfig(env));
  assert.equal(error.message.startsWith("ARTIFLOW_S3_ENDPOINT must use https in production;"), true);
});

test("S10: the s3 selection builds the s3 driver and reports no warning", (t: TestContext) => {
  const backend = createStorageBackend(loadConfig(s3Env()).storage);
  t.after(() => backend.close());

  assert.equal(backend.driver instanceof S3Driver, true, "the backend built the s3 driver");
  assert.deepEqual(backend.warnings, [], "the s3 driver carries no warning");
});

test("S12: the selected local backend round-trips artifact bytes under the configured root", async (t: TestContext) => {
  const root = await scratch(t);
  const backend = createStorageBackend(loadConfig(localEnv(root)).storage);
  t.after(() => backend.close());

  assert.equal(backend.driver instanceof LocalDriver, true, "the backend built the local driver");
  assert.equal(backend.warnings.length, 1, "the local backend reports its volume warning");

  const bytes = Buffer.from("<!doctype html><p>local backend</p>", "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const stored = await backend.store.putRevision(bytes, sha256);
  assert.equal(stored.ok, true, "the local backend stored the revision");
  if (!stored.ok) return;
  assert.equal(stored.value.storageKey.startsWith(ARTIFACT_KEY_PREFIX), true, "the key keeps the artifact prefix");

  const read = await backend.store.getRevision(stored.value.storageKey, sha256);
  assert.equal(read.ok, true, "the local backend read the revision back");
  if (read.ok) assert.deepEqual(Buffer.from(read.value.bytes), bytes, "the bytes survive the round trip");

  const missing = await backend.store.getRevision(stored.value.storageKey, "0".repeat(64));
  assert.deepEqual(
    { ok: missing.ok, kind: missing.ok ? null : missing.kind, reason: missing.ok ? null : missing.reason },
    { ok: false, kind: "digest_mismatch", reason: "stored_bytes_do_not_match_declared_digest" },
    "the local backend verifies the digest it was given",
  );

  assert.equal(await backend.store.health(), undefined, "readiness resolves once the root exists");

  const namespaces = (await readdir(root)).sort();
  assert.deepEqual(namespaces, ["artifacts"], "only the artifact namespace received bytes");
});
