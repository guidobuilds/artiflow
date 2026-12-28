#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

import { createSupervisor } from "./e2e-lifecycle.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DASHBOARD = path.join(ROOT, "apps/dashboard");
const PLAYWRIGHT = createRequire(import.meta.url).resolve("@playwright/test/cli");
const VITE = path.join(ROOT, "node_modules/vite/bin/vite.js");
const IMAGE = "postgres:16-alpine";
const INHERITED =
  /^(PATH|HOME|USER|SHELL|TERM|LANG|LC_.+|TMPDIR|CI|GITHUB_ACTIONS|FORCE_COLOR|NO_COLOR|DEBUG|PWDEBUG|DISPLAY|XDG_.+|DOCKER_.+|PLAYWRIGHT_.+|(HTTPS?|NO)_PROXY|(https?|no)_proxy|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/;
const BASE_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => INHERITED.test(name))),
  PATH: [path.join(DASHBOARD, "node_modules/.bin"), path.join(ROOT, "node_modules/.bin"), process.env.PATH].join(
    path.delimiter,
  ),
};

const supervisor = createSupervisor({ env: BASE_ENV, cwd: ROOT });
const { launch, run, shielded } = supervisor;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startPostgres() {
  const container = await supervisor.createContainer(IMAGE, [
    "--name",
    `artiflow-e2e-${randomBytes(6).toString("hex")}`,
    "--shm-size=256mb",
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_DB=artiflow",
    "--env",
    "POSTGRES_USER=artiflow_test",
    "--env",
    "POSTGRES_PASSWORD=artiflow_test_local_only",
  ]);
  await run("docker start", "docker", ["start", container], { stdio: ["ignore", "ignore", "inherit"] });
  const port = (await shielded("docker port", "docker", ["port", container, "5432/tcp"])).split(":").pop();
  const deadline = Date.now() + 60_000;
  const ready = ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "artiflow_test", "-d", "artiflow"];
  for (;;) {
    supervisor.throwIfInterrupted();
    const { code } = await launch("docker", ready, { stdio: "ignore" }).closed;
    if (code === 0) break;
    if (Date.now() > deadline) throw new Error("PostgreSQL did not become ready within 60s");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const psql = ["exec", container, "psql", "-U", "artiflow_test", "-d", "artiflow", "-v", "ON_ERROR_STOP=1", "-c"];
  await run("create role", "docker", [...psql, "CREATE ROLE artiflow_e2e LOGIN PASSWORD 'artiflow_e2e_local_only';"]);
  await run("create database", "docker", [...psql, "CREATE DATABASE artiflow_e2e OWNER artiflow_e2e;"]);
  return `postgres://artiflow_e2e:artiflow_e2e_local_only@127.0.0.1:${port}/artiflow_e2e`;
}

async function e2e(runtime, args) {
  const dist = path.join(runtime, "dist");
  await run("browser install", process.execPath, [PLAYWRIGHT, "install", "chromium"]);
  await run(
    "dashboard build",
    process.execPath,
    [VITE, "build", "--config", "apps/dashboard/vite.config.ts", "--outDir", dist],
    { env: { ...BASE_ENV, ARTIFLOW_E2E_DIST: dist } },
  );

  const databaseUrl = await startPostgres();
  const apiPort = await freePort();
  const uiPort = await freePort();
  const origins = {
    ARTIFLOW_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    ARTIFLOW_PUBLIC_ORIGIN: `http://127.0.0.1:${uiPort}`,
  };
  const storage = path.join(runtime, "storage");
  mkdirSync(storage);
  const apiEnv = {
    ...BASE_ENV,
    ...origins,
    NODE_ENV: "development",
    DATABASE_URL: databaseUrl,
    ARTIFLOW_STORAGE_DRIVER: "local",
    ARTIFLOW_STORAGE_LOCAL_ROOT: storage,
    ARTIFLOW_AUTH_SECRET: "artiflow-e2e-ci-only-not-a-production-secret",
    ARTIFLOW_DEMO_AUTH: "1",
    ARTIFLOW_API_HOST: "127.0.0.1",
    ARTIFLOW_API_PORT: String(apiPort),
    ARTIFLOW_E2E_RUNTIME: runtime,
    ARTIFLOW_DASHBOARD_DIST: dist,
  };

  await run("migrate", process.execPath, ["apps/api/src/adapters/postgres/db/migrate.ts"], { env: apiEnv });

  const log = openSync(path.join(runtime, "api.log"), "a");
  const api = launch(process.execPath, ["apps/api/src/server.ts"], { env: apiEnv, stdio: ["ignore", log, log] });
  await Promise.race([
    run("API health check", process.execPath, ["scripts/wait-e2e-api.mjs"], { env: apiEnv }),
    api.closed.then(({ code }) => {
      supervisor.throwIfInterrupted();
      throw new Error(`the API exited with ${code} before it was healthy`);
    }),
  ]);

  await run("seed", process.execPath, ["scripts/seed-e2e.mjs"], { env: apiEnv });

  await run("playwright", process.execPath, [PLAYWRIGHT, "test", ...args], {
    cwd: DASHBOARD,
    env: {
      ...BASE_ENV,
      ...origins,
      ...parseEnv(readFileSync(path.join(runtime, "e2e-ids.env"), "utf8")),
      ARTIFLOW_E2E_PORT: String(uiPort),
      ARTIFLOW_E2E_DIST: dist,
    },
  });
}

function printApiLog(runtime) {
  try {
    const lines = readFileSync(path.join(runtime, "api.log"), "utf8").trimEnd().split("\n");
    console.error(`--- API log (last 80 lines) ---\n${lines.slice(-80).join("\n")}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function main() {
  supervisor.handleSignals();
  mkdirSync(path.join(ROOT, ".runtime"), { recursive: true });
  const runtime = mkdtempSync(path.join(ROOT, ".runtime/e2e-run-"));
  try {
    await e2e(runtime, process.argv.slice(2));
  } catch (error) {
    console.error(`e2e: ${error.message}`);
    printApiLog(runtime);
    process.exitCode = error.exitCode ?? 1;
  } finally {
    try {
      await supervisor.close();
    } catch (error) {
      console.error(`e2e: ${error.message}`);
      process.exitCode ||= 1;
    }
    rmSync(runtime, { recursive: true, force: true });
  }
}

await main();
