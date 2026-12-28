#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  integrationTestFiles,
  missingIntegrationEnv,
  readIntegrationEnvNames,
  shardFiles,
} from "./integration-env.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TEST_TIMEOUT_MS = "300000";

const usage = `usage: node --env-file=test/integration-config.example scripts/run-integration.mjs [--shard <n>/<total>] [--file <path>...]

Runs test/*.integration.ts, plus every test/*.test.ts that reads a variable from
test/integration-config.example, against the disposable stack: one \`bun test\` process
per file, serially. The other test/*.test.ts files need no services and run in
\`bun run test\`.
Exits 1 when any variable declared in test/integration-config.example is missing or
blank, when a file runs no test, or when any test skips. A skip is not a pass.
--file replaces the default selection; repeat it for more than one file.
--shard runs one part of the selection, balanced with the seconds per file in
scripts/integration-durations.json. A file that is not listed there still runs.
--print lists the selected files without running them.`;

class UsageError extends Error {}

function parseShard(value) {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? "");
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || index < 1 || index > total) throw new UsageError("integration: --shard needs <n>/<total>, such as 1/4");
  return { index, total };
}

function parseArgs(argv) {
  const files = [];
  let shard = null;
  let print = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help") return { help: true, print, shard, files };
    if (arg === "--print") {
      print = true;
      continue;
    }
    if (arg !== "--file" && arg !== "--shard") throw new UsageError(`integration: unknown option ${arg}`);
    const value = argv[index + 1];
    if (arg === "--shard") {
      shard = parseShard(value);
    } else {
      if (value === undefined || value.startsWith("--")) throw new UsageError("integration: --file needs a path");
      files.push(value);
    }
    index += 1;
  }
  return { help: false, print, shard, files: files.length > 0 ? files : null };
}

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function skippedTests(reportPath) {
  const report = readFileSync(reportPath, "utf8");
  const skipped = [];
  for (const match of report.matchAll(/<testcase name="([^"]*)"[^>]*[^/]>\s*<skipped\b/g)) {
    skipped.push(match[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, entity) => XML_ENTITIES[entity]));
  }
  return skipped;
}

function runFile(file, reportPath) {
  const startedAt = Date.now();
  const result = runBunTest(file, reportPath);
  return { ...result, seconds: Math.round((Date.now() - startedAt) / 1000) };
}

function runBunTest(file, reportPath) {
  rmSync(reportPath, { force: true });
  const child = spawnSync(
    "bun",
    [
      "test",
      "--timeout",
      TEST_TIMEOUT_MS,
      "--reporter=junit",
      `--reporter-outfile=${reportPath}`,
      path.resolve(repoRoot, file),
    ],
    {
      cwd: repoRoot,
      stdio: "inherit",
      env: { ...process.env, BUN_OPTIONS: `${process.env.BUN_OPTIONS ?? ""} --no-env-file`.trim() },
    },
  );
  if (child.error) return { file, problem: `failed to start bun: ${child.error.message}`, skipped: [] };
  const reported = existsSync(reportPath);
  const skipped = reported ? skippedTests(reportPath) : [];
  if (child.status !== 0) {
    return { file, problem: `test run failed with exit ${child.status ?? child.signal}`, skipped };
  }
  return { file, problem: reported ? null : "no test ran", skipped };
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage);
    return 2;
  }
  if (options.help) {
    console.log(usage);
    return 0;
  }

  let names;
  try {
    names = readIntegrationEnvNames();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const selection = options.files ?? integrationTestFiles(repoRoot, names);
  const files = options.shard === null ? selection : shardFiles(selection, options.shard);
  if (options.print) {
    for (const file of files) console.log(file);
    return 0;
  }

  const missing = missingIntegrationEnv(process.env, names);
  if (missing.length > 0) {
    console.error(`integration: missing required environment: ${missing.join(", ")}`);
    console.error(
      "integration: refusing to run. A skipped test does not prove the invariant; set every variable in test/integration-config.example.",
    );
    return 1;
  }

  if (files.length === 0) {
    console.error("integration: the selection is empty; use fewer shards");
    return 1;
  }

  const dir = mkdtempSync(path.join(tmpdir(), "artiflow-integration-"));
  let results;
  try {
    results = files.map((file) => runFile(file, path.join(dir, "report.xml")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const slowest = results.filter((result) => result.seconds >= 3).sort((a, b) => b.seconds - a.seconds);
  if (slowest.length > 0) console.log("integration: files that took 3 seconds or more");
  for (const result of slowest) console.log(`  ${result.seconds}s ${result.file}`);

  const skipped = results.flatMap((result) => result.skipped.map((name) => `${result.file} ${name}`));
  if (skipped.length > 0) {
    console.error(`integration: ${skipped.length} test(s) skipped; a skip does not prove the invariant`);
    for (const line of skipped.slice(0, 30)) console.error(`  ${line}`);
    if (skipped.length > 30) console.error(`  and ${skipped.length - 30} more`);
  }
  const failed = results.filter((result) => result.problem !== null);
  for (const result of failed) console.error(`integration: ${result.file}: ${result.problem}`);
  if (failed.length > 0 || skipped.length > 0) return 1;

  console.log("integration: passed with no skipped tests");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
