import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/ci-chromium-sandbox.mjs", import.meta.url));

const executableAt = (root: string, relative: string): string => {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, "#!/bin/sh\n");
  chmodSync(target, 0o755);
  return realpathSync(target);
};

const runScript = (cacheRoot: string) =>
  spawnSync(process.execPath, [SCRIPT, "--print-profile"], {
    encoding: "utf8",
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cacheRoot },
  });

test("the CI profile grants user namespaces only to the two Chromium binaries in the Playwright cache", () => {
  const cacheRoot = mkdtempSync(path.join(tmpdir(), "ci-chromium-sandbox-ok-"));
  try {
    const chrome = executableAt(cacheRoot, "chromium-9999/chrome-linux64/chrome");
    const headless = executableAt(
      cacheRoot,
      "chromium_headless_shell-9999/chrome-headless-shell-linux64/chrome-headless-shell",
    );
    const firefox = executableAt(cacheRoot, "firefox-1/firefox");
    const result = runScript(cacheRoot);
    assert.equal(result.status, 0, result.stderr);
    const profiles = result.stdout.split("\n").filter((entry) => entry.startsWith("profile "));
    assert.equal(profiles.length, 2);
    assert.deepEqual(profiles, [
      `profile artiflow-ci-chromium-0 ${chrome} flags=(unconfined) {`,
      `profile artiflow-ci-chromium-1 ${headless} flags=(unconfined) {`,
    ]);
    assert.ok(result.stdout.includes("  userns,"));
    assert.ok(result.stdout.includes("include if exists <local/artiflow-ci-chromium-0>"));
    assert.ok(!result.stdout.includes(firefox));
    assert.ok(!result.stdout.includes("/opt/google/chrome"));
    assert.ok(!result.stdout.includes("/usr/bin/chromium"));
    assert.ok(!result.stdout.includes("--no-sandbox"));
    assert.ok(!result.stdout.includes("chromiumSandbox"));
  } finally {
    rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("the CI profile ignores Chromium binaries reached through symlinks outside the Playwright cache", () => {
  const cacheRoot = mkdtempSync(path.join(tmpdir(), "ci-chromium-sandbox-links-"));
  const outsideRoot = mkdtempSync(path.join(tmpdir(), "ci-chromium-sandbox-outside-"));
  try {
    const chrome = executableAt(cacheRoot, "chromium-1/chrome-linux64/chrome");
    const outsideChrome = executableAt(outsideRoot, "chromium-2/chrome-linux64/chrome");
    symlinkSync(outsideRoot, path.join(cacheRoot, "chromium-escaped"));
    mkdirSync(path.join(cacheRoot, "chromium-3/chrome-linux64"), { recursive: true });
    symlinkSync(outsideChrome, path.join(cacheRoot, "chromium-3/chrome-linux64/chrome"));
    const result = runScript(cacheRoot);
    assert.equal(result.status, 0, result.stderr);
    const profiles = result.stdout.split("\n").filter((entry) => entry.startsWith("profile "));
    assert.deepEqual(profiles, [`profile artiflow-ci-chromium-0 ${chrome} flags=(unconfined) {`]);
    assert.ok(!result.stdout.includes(outsideRoot));
    assert.ok(!result.stdout.includes(outsideChrome));
  } finally {
    rmSync(cacheRoot, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test("the CI profile fails closed when the Playwright cache has no Chromium binaries", () => {
  const cacheRoot = mkdtempSync(path.join(tmpdir(), "ci-chromium-sandbox-empty-"));
  try {
    const result = runScript(cacheRoot);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no Chromium executables were found to allow user namespaces for/);
  } finally {
    rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("AppArmor setup fails closed on restricted Linux without Playwright Chromium binaries", () => {
  const scriptUrl = JSON.stringify(pathToFileURL(SCRIPT).href);
  const code =
    `const mod = await import(${scriptUrl});` +
    `try { mod.configureAppArmor([], { platform: "linux", restricted: true }); console.error("missing failure"); process.exit(2); }` +
    ` catch (error) { console.error(error.message); }`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /install Playwright browsers before configuring the sandbox/);
});

test("the CI profile refuses executable paths that would break AppArmor syntax", () => {
  const cacheRoot = mkdtempSync(path.join(tmpdir(), "ci-chromium-sandbox-space-"));
  try {
    executableAt(cacheRoot, "chromium-1/chrome with space/chrome");
    const result = runScript(cacheRoot);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refusing to write an AppArmor profile for unexpected path/);
  } finally {
    rmSync(cacheRoot, { recursive: true, force: true });
  }
});
