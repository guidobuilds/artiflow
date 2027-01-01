import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(repoRoot, "plugins", "opencode");
const distDirectory = path.join(pluginRoot, "dist");
const lockPath = path.join(distDirectory, ".build.lock");
const BUNDLES = ["dist/server.mjs", "gui/init.js"];
const LOCK_POLL_MS = 250;
const LOCK_TIMEOUT_MS = 5 * 60 * 1000;

const bundlesPresent = (): boolean => BUNDLES.every((name) => existsSync(path.join(pluginRoot, name)));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function build(): boolean {
  const gui = spawnSync("npm", ["run", "build"], {
    cwd: pluginRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const server = spawnSync(process.execPath, [path.join(pluginRoot, "scripts", "build-server.mjs")], {
    cwd: pluginRoot,
    stdio: "inherit",
  });
  return gui.status === 0 && server.status === 0;
}

export async function ensurePluginBundles(): Promise<void> {
  if (bundlesPresent()) return;

  mkdirSync(distDirectory, { recursive: true });

  let lockFd: number | null = null;
  for (let waited = 0; waited < LOCK_TIMEOUT_MS; waited += LOCK_POLL_MS) {
    try {
      lockFd = openSync(lockPath, "wx");
      break;
    } catch {
      if (bundlesPresent()) return;
      await sleep(LOCK_POLL_MS);
    }
  }

  if (lockFd === null) {
    throw new Error(`ensure-plugin-bundles: another build held ${lockPath} for over ${LOCK_TIMEOUT_MS / 1000}s`);
  }

  try {
    if (!build()) throw new Error("ensure-plugin-bundles: the plugin build failed");
  } finally {
    closeSync(lockFd);
    unlinkSync(lockPath);
  }
}
