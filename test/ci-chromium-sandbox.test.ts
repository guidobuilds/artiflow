import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

test("the CI profile grants user namespaces only to discovered Chromium binaries", () => {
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
    assert.ok(result.stdout.includes(`profile artiflow-ci-chromium-0 ${chrome} flags=(unconfined) {`));
    assert.ok(result.stdout.includes(`profile artiflow-ci-chromium-1 ${headless} flags=(unconfined) {`));
    assert.ok(result.stdout.includes("  userns,"));
    assert.ok(result.stdout.includes("include if exists <local/artiflow-ci-chromium-0>"));
    assert.ok(!result.stdout.includes(firefox));
    assert.ok(!result.stdout.includes("--no-sandbox"));
    assert.ok(!result.stdout.includes("chromiumSandbox"));
    for (const line of result.stdout.split("\n").filter((entry) => entry.startsWith("profile "))) {
      assert.match(line, /^profile artiflow-ci-chromium-\d+ \/[A-Za-z0-9_./+@%-]+ flags=\(unconfined\) \{$/);
    }
  } finally {
    rmSync(cacheRoot, { recursive: true, force: true });
  }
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
