#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PROFILE_PATH = "/etc/apparmor.d/artiflow-ci-chromium";
const USERNS_RESTRICTION_PATH = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const ABI_4_PATH = "/etc/apparmor.d/abi/4.0";
const BROWSER_FILES = new Set(["chrome", "chrome-headless-shell", "headless_shell", "chromium"]);
const SYSTEM_BROWSERS = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/opt/google/chrome/chrome",
];
const SAFE_PATH = /^\/[A-Za-z0-9_./+@%-]+$/;

export function playwrightCacheRoot(platform = process.platform, env = process.env, home = os.homedir()) {
  if (env.PLAYWRIGHT_BROWSERS_PATH !== undefined && env.PLAYWRIGHT_BROWSERS_PATH.length > 0) {
    return env.PLAYWRIGHT_BROWSERS_PATH;
  }
  if (platform === "darwin") return path.join(home, "Library", "Caches", "ms-playwright");
  if (platform === "win32") return path.join(env.LOCALAPPDATA ?? home, "ms-playwright");
  return path.join(home, ".cache", "ms-playwright");
}

export function discoverPlaywrightBrowsers(cacheRoot = playwrightCacheRoot()) {
  if (!existsSync(cacheRoot)) return [];
  const found = new Set();
  for (const entry of readdirSync(cacheRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !BROWSER_FILES.has(entry.name)) continue;
    const full = path.join(entry.parentPath, entry.name);
    const top = path.relative(cacheRoot, full).split(path.sep)[0] ?? "";
    if (!top.startsWith("chromium")) continue;
    try {
      const real = realpathSync(full);
      if (statSync(real).isFile()) found.add(real);
    } catch {
      continue;
    }
  }
  return [...found].sort();
}

export function discoverSystemBrowsers(candidates = SYSTEM_BROWSERS) {
  const found = new Set();
  for (const candidate of candidates) {
    try {
      const real = realpathSync(candidate);
      if (statSync(real).isFile()) found.add(real);
    } catch {
      continue;
    }
  }
  return [...found].sort();
}

export function chromiumExecutables(platform = process.platform) {
  const playwright = discoverPlaywrightBrowsers(playwrightCacheRoot(platform));
  if (platform !== "linux") return playwright;
  return [...new Set([...playwright, ...discoverSystemBrowsers()])].sort();
}

export function renderAppArmorProfile(executables, { abi = existsSync(ABI_4_PATH) } = {}) {
  if (executables.length === 0) {
    throw new Error("no Chromium executables were found to allow user namespaces for");
  }
  const lines = [];
  if (abi) lines.push("abi <abi/4.0>,", "include <tunables/global>", "");
  for (const [index, executable] of executables.entries()) {
    if (!SAFE_PATH.test(executable)) {
      throw new Error(`refusing to write an AppArmor profile for unexpected path: ${executable}`);
    }
    const name = `artiflow-ci-chromium-${index}`;
    lines.push(
      `profile ${name} ${executable} flags=(unconfined) {`,
      "  userns,",
      "",
      `  include if exists <local/${name}>`,
      "}",
      "",
    );
  }
  return lines.join("\n");
}

export function appArmorRestrictsUserNamespaces(pathname = USERNS_RESTRICTION_PATH) {
  try {
    return readFileSync(pathname, "utf8").trim() === "1";
  } catch {
    return false;
  }
}

const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw new Error(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim();
    throw new Error(`${[command, ...args].join(" ")} failed with exit ${result.status ?? "signal"}: ${detail}`);
  }
  return result;
};

export function configureAppArmor(
  executables,
  { platform = process.platform, restricted = appArmorRestrictsUserNamespaces(), root = false } = {},
) {
  if (platform !== "linux") {
    return { configured: false, reason: `AppArmor is Linux-only; ${platform} sandboxing is handled by the platform` };
  }
  if (!restricted) {
    return { configured: false, reason: "unprivileged user namespaces are not restricted by AppArmor" };
  }
  if (executables.length === 0) {
    throw new Error("no Chromium executables were found; install Playwright browsers before configuring the sandbox");
  }
  const profile = renderAppArmorProfile(executables);
  const elevated = (command, args) => {
    if (root || process.getuid?.() === 0) return run(command, args);
    return run("sudo", ["-n", command, ...args]);
  };
  const parser =
    ["/usr/sbin/apparmor_parser", "/sbin/apparmor_parser"].find((candidate) => existsSync(candidate)) ??
    "apparmor_parser";
  const directory = mkdtempSync(path.join(os.tmpdir(), "artiflow-chromium-sandbox-"));
  const staged = path.join(directory, "artiflow-ci-chromium");
  try {
    writeFileSync(staged, profile, { mode: 0o600 });
    elevated("install", ["-m", "0644", staged, PROFILE_PATH]);
    elevated(parser, ["-r", PROFILE_PATH]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return { configured: true, profilePath: PROFILE_PATH, profiles: executables.length };
}

export async function verifySandboxedPrint() {
  const { chromium } = await import("playwright-core");
  const { chromiumLaunchOptions, resolveChromiumTarget } = await import("../apps/api/src/adapters/print/chromium.ts");
  const resolution = resolveChromiumTarget();
  if (!resolution.ok) throw new Error(`Chromium is unavailable for the sandbox smoke check: ${resolution.reason}`);
  const browser = await chromium.launch(chromiumLaunchOptions(resolution.target, 30_000));
  try {
    const page = await browser.newPage();
    await page.setContent("<!doctype html><html><body><p>sandbox check</p></body></html>", { timeout: 15_000 });
    const pdf = Buffer.from(await page.pdf({ format: "A4" }));
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new Error("the sandbox smoke print did not produce a PDF");
    }
    return { source: resolution.target.source, bytes: pdf.length };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function main(argv) {
  const executables = chromiumExecutables();
  if (argv.includes("--print-profile")) {
    process.stdout.write(renderAppArmorProfile(executables));
    return 0;
  }
  const setup = configureAppArmor(executables);
  if (setup.configured) {
    console.log(
      `chromium sandbox: AppArmor user namespace profile loaded at ${setup.profilePath} for ${setup.profiles} executable(s)`,
    );
  } else {
    console.log(`chromium sandbox: AppArmor setup skipped: ${setup.reason}`);
  }
  const smoke = await verifySandboxedPrint();
  console.log(`chromium sandbox: verified with ${smoke.source} Chromium (${smoke.bytes} byte PDF)`);
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`ci-chromium-sandbox: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
