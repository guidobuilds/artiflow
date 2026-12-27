import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveConfig } from "vite";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const lifecycle = pathToFileURL(path.join(repoRoot, "scripts/e2e-lifecycle.mjs")).href;

const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require("node:fs");
const [command, ...args] = process.argv.slice(2);
const pause = () => new Promise((resolve) => setTimeout(resolve, 600));
const record = (line) => fs.appendFileSync(process.env.FAKE_LOG, line + "\\n");
(async () => {
  record([command, ...args].join(" "));
  if (command === "create") {
    if (process.env.FAKE_CREATE === "conflict") process.exit(1);
    await pause();
    process.stdout.write("owned-id\\n");
  }
  if (command === "rm") {
    await pause();
    record("removed " + args.at(-1));
  }
})();
`;

const HARNESS = `
import { createSupervisor } from ${JSON.stringify(lifecycle)};
const supervisor = createSupervisor({ env: process.env, cwd: process.cwd() });
supervisor.handleSignals();
try {
  await supervisor.createContainer("image", ["--name", "taken-name"]);
  if (process.env.HARNESS_WORK === "hang") {
    await supervisor.run("work", process.execPath, ["-e", "console.log('working'); setTimeout(() => {}, 30000)"]);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await supervisor.close();
}
`;

type Scenario = { env?: Record<string, string>; signalOn?: string; signal?: NodeJS.Signals };

async function lifecycleRun({ env = {}, signalOn, signal = "SIGTERM" }: Scenario) {
  const dir = mkdtempSync(path.join(tmpdir(), "run-e2e-"));
  const log = path.join(dir, "docker.log");
  writeFileSync(path.join(dir, "docker"), FAKE_DOCKER);
  chmodSync(path.join(dir, "docker"), 0o755);
  writeFileSync(path.join(dir, "harness.mjs"), HARNESS);
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  try {
    const child = spawn("node", [path.join(dir, "harness.mjs")], {
      cwd: dir,
      env: { ...env, PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, FAKE_LOG: log },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    if (signalOn !== undefined) {
      const deadline = Date.now() + 20_000;
      while (!`${calls()}\n${output}`.includes(signalOn)) {
        assert.ok(Date.now() < deadline, `never saw ${signalOn}: ${output}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      child.kill(signal);
    }
    const code = await closed;
    return { code, output, calls: calls() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed container creation removes nothing", async () => {
  const result = await lifecycleRun({ env: { FAKE_CREATE: "conflict" } });
  assert.equal(result.code, 1);
  assert.match(result.output, /docker create failed/);
  assert.doesNotMatch(result.calls, /^rm /m);
});

test("the created container is removed by its id", async () => {
  const result = await lifecycleRun({});
  assert.equal(result.code, 0, result.output);
  assert.match(result.calls, /^rm --force --volumes owned-id$/m);
  assert.match(result.calls, /^removed owned-id$/m);
});

test("a signal during creation waits for the id and removes that container", async () => {
  const result = await lifecycleRun({ signalOn: "create " });
  assert.equal(result.code, 1);
  assert.match(result.output, /interrupted by SIGTERM/);
  assert.match(result.calls, /^removed owned-id$/m);
});

test("a signal during work stops it and removes the container", async () => {
  const result = await lifecycleRun({ env: { HARNESS_WORK: "hang" }, signalOn: "working", signal: "SIGINT" });
  assert.equal(result.code, 1);
  assert.match(result.output, /interrupted by SIGINT/);
  assert.match(result.calls, /^removed owned-id$/m);
});

test("a first signal during cleanup does not stop the removal", async () => {
  const result = await lifecycleRun({ signalOn: "rm " });
  assert.equal(result.code, 1, result.output);
  assert.match(result.calls, /^removed owned-id$/m);
});

test("the dashboard build and preview read no env files during an e2e run", async () => {
  const configFile = path.join(repoRoot, "apps/dashboard/vite.config.ts");
  const previous = process.env.ARTIFLOW_E2E_DIST;
  const build = () => resolveConfig({ configFile, logLevel: "silent" }, "build", "production", "production");
  const preview = () => resolveConfig({ configFile, logLevel: "silent" }, "serve", "production", "production", true);
  try {
    delete process.env.ARTIFLOW_E2E_DIST;
    assert.equal(typeof (await build()).envDir, "string");
    process.env.ARTIFLOW_E2E_DIST = path.join(tmpdir(), "e2e-dist");
    assert.equal((await build()).envDir, false);
    assert.equal((await preview()).envDir, false);
  } finally {
    if (previous === undefined) delete process.env.ARTIFLOW_E2E_DIST;
    else process.env.ARTIFLOW_E2E_DIST = previous;
  }
});

test("CI starts the e2e runner with node, which loads no env file", () => {
  const workflow = readFileSync(path.join(repoRoot, ".github/workflows/verify.yml"), "utf8");
  const { scripts } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.match(workflow, /run: node scripts\/run-e2e\.mjs --shard "\$SHARD"/);
  assert.equal(Object.values(scripts).join("\n").includes("run-e2e"), false);
});
