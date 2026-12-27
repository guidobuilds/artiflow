import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

import { chromium } from "playwright-core";

export type ChromiumTarget = {
  readonly executablePath?: string;
  readonly source: "playwright" | "explicit" | "environment" | "system";
};

export type ChromiumResolution =
  { readonly ok: true; readonly target: ChromiumTarget } | { readonly ok: false; readonly reason: string };

const CHROMIUM_ENV_VAR = "ARTIFLOW_PDF_CHROMIUM_EXECUTABLE";

const CHROMIUM_ARGS = [
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--disable-file-system",
  "--disable-sync",
  "--hide-scrollbars",
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--metrics-recording-only",
  "--mute-audio",
  "--no-default-browser-check",
  "--no-first-run",
  "--password-store=basic",
  "--safebrowsing-disable-auto-update",
  "--use-mock-keychain",
];

const ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "FONTCONFIG_PATH",
  "FONTCONFIG_FILE",
  "SYSTEMROOT",
  "WINDIR",
];

const isExecutable = (candidate: string): boolean => {
  const trimmed = candidate.trim();
  if (trimmed.length === 0) return false;
  try {
    if (!statSync(trimmed).isFile()) return false;
    accessSync(trimmed, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const pathCandidates = (names: readonly string[]): string[] => {
  const directories = (process.env.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0);
  return directories.flatMap((directory) => names.map((name) => join(directory, name)));
};

const systemCandidates = (): string[] => {
  if (process.platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];
  }
  if (process.platform === "win32") {
    const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(
      (entry): entry is string => entry !== undefined && entry.length > 0,
    );
    return roots.flatMap((root) => [
      join(root, "Google", "Chrome", "Application", "chrome.exe"),
      join(root, "Chromium", "Application", "chrome.exe"),
      join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
    ]);
  }
  return [
    ...pathCandidates(["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]),
    "/snap/bin/chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
};

const playwrightExecutableAvailable = (): boolean => {
  try {
    return isExecutable(chromium.executablePath());
  } catch {
    return false;
  }
};

export function resolveChromiumTarget(explicitPath?: string): ChromiumResolution {
  if (explicitPath !== undefined) {
    const trimmed = explicitPath.trim();
    if (trimmed.length === 0) return { ok: false, reason: "the configured Chromium path is empty" };
    if (!isExecutable(trimmed)) return { ok: false, reason: `Chromium is not executable at ${trimmed}` };
    return { ok: true, target: { executablePath: trimmed, source: "explicit" } };
  }
  const configured = process.env[CHROMIUM_ENV_VAR]?.trim();
  if (configured !== undefined && configured.length > 0) {
    if (!isExecutable(configured)) {
      return { ok: false, reason: `${CHROMIUM_ENV_VAR} does not point to an executable: ${configured}` };
    }
    return { ok: true, target: { executablePath: configured, source: "environment" } };
  }
  if (playwrightExecutableAvailable()) return { ok: true, target: { source: "playwright" } };
  for (const candidate of systemCandidates()) {
    if (isExecutable(candidate)) {
      return { ok: true, target: { executablePath: candidate, source: "system" } };
    }
  }
  return { ok: false, reason: `no Chromium executable was found; set ${CHROMIUM_ENV_VAR} or install one` };
}

export function chromiumLaunchArgs(): string[] {
  return [...CHROMIUM_ARGS];
}

export function safeChromiumEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of ENVIRONMENT_KEYS) {
    const value = source[key];
    if (value !== undefined && value.length > 0) environment[key] = value;
  }
  return environment;
}

const LAUNCH_GRACE_MS = 3_000;

export function chromiumLaunchOptions(
  target: ChromiumTarget,
  timeoutMs: number,
): Parameters<typeof chromium.launch>[0] {
  return {
    headless: true,
    args: chromiumLaunchArgs(),
    env: safeChromiumEnvironment(),
    timeout: timeoutMs + LAUNCH_GRACE_MS,
    chromiumSandbox: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    ...(target.executablePath === undefined ? {} : { executablePath: target.executablePath }),
  };
}
