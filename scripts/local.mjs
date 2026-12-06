#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKSPACE = fs.realpathSync(ROOT);
const ENV_FILE = path.join(ROOT, ".env.local");
const EXAMPLE_FILE = path.join(ROOT, ".env.example");
const AUTH_KEY = "ARTIFLOW_AUTH_SECRET";
const ENCRYPTION_KEY = "ARTIFLOW_SECRET_ENCRYPTION_KEY";
const MIN_SECRET_LENGTH = 32;
const DRIVER_KEY = "ARTIFLOW_STORAGE_DRIVER";
const LOCAL_ROOT_KEY = "ARTIFLOW_STORAGE_LOCAL_ROOT";
const LOCAL_ROOT_PATH = path.join(WORKSPACE, ".runtime", "storage");
const S3_REQUIRED_KEYS = [
  "ARTIFLOW_S3_ENDPOINT",
  "ARTIFLOW_S3_BUCKET",
  "ARTIFLOW_S3_ACCESS_KEY_ID",
  "ARTIFLOW_S3_SECRET_ACCESS_KEY",
];

function log(message) {
  console.log(`[local] ${message}`);
}

function fail(message) {
  console.error(`[local] error: ${message}`);
  process.exit(1);
}

function assertWorkspace() {
  const cwd = fs.realpathSync(process.cwd());
  if (cwd !== WORKSPACE) {
    fail(`run this script from ${WORKSPACE} (current directory: ${cwd})`);
  }
}

function parseEnvFile(text) {
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function readValue(env, key) {
  const value = (env[key] ?? "").trim();
  return value ? value : null;
}

function storageDriver(env) {
  const explicit = readValue(env, DRIVER_KEY);
  if (explicit === "s3" || explicit === "local") return explicit;
  if (S3_REQUIRED_KEYS.every((key) => readValue(env, key) !== null)) return "s3";
  if (readValue(env, LOCAL_ROOT_KEY) !== null) return "local";
  return "s3";
}

function setEnvValue(text, key, value) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trimStart().startsWith(`${key}=`));
  if (index === -1) {
    const separator = text.length === 0 || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}${key}=${value}\n`;
  }
  lines[index] = `${key}=${value}`;
  return lines.join("\n");
}

function setupArgs(argv) {
  let driver = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--storage" || arg.startsWith("--storage=")) {
      const value = arg === "--storage" ? argv[index + 1] : arg.slice("--storage=".length);
      if (value !== "local" && value !== "s3") {
        fail(`--storage takes local or s3 (got ${value === undefined ? "nothing" : value})`);
      }
      driver = value;
      if (arg === "--storage") index += 1;
      continue;
    }
    fail(`unknown argument ${arg}; usage: node scripts/local.mjs <setup|check> [--storage local|s3]`);
  }
  return driver;
}

function applyStorageSelection(text, driver) {
  if (driver === "s3") return { text: setEnvValue(text, DRIVER_KEY, "s3"), root: null };
  fs.mkdirSync(LOCAL_ROOT_PATH, { recursive: true, mode: 0o700 });
  return {
    text: setEnvValue(setEnvValue(text, DRIVER_KEY, "local"), LOCAL_ROOT_KEY, LOCAL_ROOT_PATH),
    root: LOCAL_ROOT_PATH,
  };
}

function reportSelection(selection) {
  if (selection.root === null) {
    log(`${DRIVER_KEY}=s3 written to .env.local; fill the ARTIFLOW_S3_* values for your bucket.`);
  } else {
    log(`${DRIVER_KEY}=local written to .env.local with ${LOCAL_ROOT_KEY}=${selection.root}.`);
  }
  log("Edit DATABASE_URL to point at your PostgreSQL server.");
  log("Next: bun run check:local");
}

function assertOwnedEnvFile() {
  const stat = fs.lstatSync(ENV_FILE);
  const owned = typeof process.getuid !== "function" || stat.uid === process.getuid();
  if (!stat.isFile() || !owned) {
    fail(".env.local is not an owned regular file; refusing to read or modify it.");
  }
}

function ensureSecret(text) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trimStart().startsWith(`${AUTH_KEY}=`));
  const secret = crypto.randomBytes(32).toString("base64url");

  if (index === -1) {
    const separator = text.length === 0 || text.endsWith("\n") ? "" : "\n";
    return { text: `${text}${separator}${AUTH_KEY}=${secret}\n`, generated: true };
  }

  const line = lines[index];
  const value = line
    .slice(line.indexOf("=") + 1)
    .trim()
    .replace(/^(['"])(.*)\1$/, "$2");
  if (value.length >= MIN_SECRET_LENGTH) {
    return { text, generated: false };
  }
  if (value.length > 0) {
    fail(
      `${AUTH_KEY} exists but is shorter than ${MIN_SECRET_LENGTH} characters; refusing to overwrite it. Replace it yourself, then rerun.`,
    );
  }
  lines[index] = `${AUTH_KEY}=${secret}`;
  return { text: lines.join("\n"), generated: true };
}

function ensureEncryptionKey(text) {
  const present = text.split(/\r?\n/).some((line) => {
    if (!line.trimStart().startsWith(`${ENCRYPTION_KEY}=`)) return false;
    return (
      line
        .slice(line.indexOf("=") + 1)
        .trim()
        .replace(/^(['"])(.*)\1$/, "$2").length > 0
    );
  });
  if (present) return { text, generated: false };
  const key = crypto.randomBytes(32).toString("base64");
  const separator = text.length === 0 || text.endsWith("\n") ? "" : "\n";
  return { text: `${text}${separator}${ENCRYPTION_KEY}=${key}\n`, generated: true };
}

function setup(argv) {
  assertWorkspace();
  const requested = setupArgs(argv);

  if (fs.existsSync(ENV_FILE)) {
    assertOwnedEnvFile();
    fs.chmodSync(ENV_FILE, 0o600);
    const current = fs.readFileSync(ENV_FILE, "utf8");
    const sealed = ensureSecret(current);
    const { text, generated } = ensureEncryptionKey(sealed.text);
    const selected = applyStorageSelection(text, requested ?? storageDriver(parseEnvFile(text)));
    if (selected.text !== current) {
      fs.writeFileSync(ENV_FILE, selected.text, { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(ENV_FILE, 0o600);
    }
    log(".env.local exists; preserved (mode 0600).");
    if (sealed.generated) log(`${AUTH_KEY} added to .env.local; value not printed.`);
    if (generated) log(`${ENCRYPTION_KEY} added to .env.local; value not printed.`);
    reportSelection(selected);
    return;
  }

  if (!fs.existsSync(EXAMPLE_FILE)) {
    fail("missing .env.example; cannot create .env.local.");
  }
  const sealed = ensureSecret(fs.readFileSync(EXAMPLE_FILE, "utf8"));
  const { text } = ensureEncryptionKey(sealed.text);
  const selected = applyStorageSelection(text, requested ?? "local");
  fs.writeFileSync(ENV_FILE, selected.text, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(ENV_FILE, 0o600);
  log("wrote .env.local from .env.example (mode 0600); values not printed.");
  reportSelection(selected);
}

function placeholderGroups(env) {
  const groups = [];
  const database = env.DATABASE_URL ?? "";
  if (database.includes("USER:PASSWORD@HOST") || database.includes("/DBNAME")) groups.push("DATABASE_URL");
  if (storageDriver(env) === "s3") {
    const endpoint = env.ARTIFLOW_S3_ENDPOINT ?? "";
    const accessKey = env.ARTIFLOW_S3_ACCESS_KEY_ID ?? "";
    const bucket = env.ARTIFLOW_S3_BUCKET ?? "";
    if (
      /S3_ENDPOINT|ACCOUNT_ID|example\.com/.test(endpoint) ||
      /REPLACE_WITH|YOUR_|your-/.test(accessKey) ||
      /REPLACE_WITH|YOUR_|your-/.test(bucket)
    ) {
      groups.push("ARTIFLOW_S3_*");
    }
  }
  return groups;
}

async function check() {
  assertWorkspace();
  if (!fs.existsSync(ENV_FILE)) {
    fail("missing .env.local; run bun run setup:local first.");
  }
  assertOwnedEnvFile();
  const env = parseEnvFile(fs.readFileSync(ENV_FILE, "utf8"));

  const placeholders = placeholderGroups(env);
  if (placeholders.length > 0) {
    fail(
      `${placeholders.join(" and ")} still contain template placeholders. ` +
        "Edit .env.local with the connection details of your external services.",
    );
  }

  const { loadConfig, ConfigError } = await import("../apps/api/src/config.ts");
  const { createDatabase } = await import("../apps/api/src/adapters/postgres/db/client.ts");
  const { createStorageBackend } = await import("../apps/api/src/adapters/storage/select.ts");

  let config;
  try {
    config = loadConfig({ ...process.env, ...env });
  } catch (error) {
    const reason = error instanceof ConfigError ? error.message : "invalid configuration";
    fail(reason);
  }

  const database = createDatabase(config.databaseUrl);
  const backend = createStorageBackend(config.storage);
  let failed = false;

  try {
    await database.check();
    log("database: ok");
  } catch {
    failed = true;
    log("database: error (check DATABASE_URL, host, port, credentials and TLS)");
  }

  try {
    await backend.store.health();
    log(`storage: ok (${config.storage.driver} driver)`);
  } catch {
    failed = true;
    log(
      config.storage.driver === "local"
        ? `storage: error (check that ${config.storage.root} is writable by this user)`
        : "storage: error (check ARTIFLOW_S3_ENDPOINT, bucket, region, credentials and forcePathStyle)",
    );
  } finally {
    backend.close();
    await database.close();
  }

  if (failed) {
    fail("one or more external services are not reachable.");
  }
  log("external services are reachable.");
}

const [command, ...rest] = process.argv.slice(2);
if (command === "setup") {
  setup(rest);
} else if (command === "check") {
  if (rest.length > 0) fail(`check takes no arguments (got ${rest.join(" ")})`);
  await check();
} else {
  fail("usage: node scripts/local.mjs <setup|check> [--storage local|s3]");
}
