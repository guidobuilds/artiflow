#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const MINIMUM_NODE_MAJOR = 24;
const major = Number(process.versions.node.split(".")[0]);

if (!Number.isFinite(major) || major < MINIMUM_NODE_MAJOR) {
  console.error(`Artiflow requires Node ${MINIMUM_NODE_MAJOR} or newer; this process is ${process.versions.node}.`);
  console.error("Use the version in .nvmrc (`nvm use`) and run `bun install --frozen-lockfile` again.");
  process.exit(1);
}

const pluginSources = path.join(process.cwd(), "plugins", "opencode", "package.json");
const pluginModules = path.join(process.cwd(), "node_modules");
if (!existsSync(pluginSources) || !existsSync(pluginModules)) {
  console.error("The OpenCode plugin workspace dependencies are missing.");
  console.error("Run `bun install --frozen-lockfile` (or `bun run setup:plugin`), then retry.");
  process.exit(1);
}

const MINIMUM_BUN = [1, 5, 0];
if (process.argv.includes("--bun")) {
  const version = spawnSync("bun", ["--version"], { encoding: "utf8" }).stdout?.trim() ?? "";
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  const difference = MINIMUM_BUN.map((part, index) => (parts[index] ?? 0) - part).find((part) => part !== 0) ?? 0;
  if (version === "" || Number.isNaN(difference) || difference < 0) {
    const required = MINIMUM_BUN.join(".");
    console.error(`Artiflow requires Bun ${required} or newer; found ${version || "none"} on PATH.`);
    console.error(`Install it with \`curl -fsSL https://bun.com/install | bash -s "bun-v${required}"\`, then retry.`);
    process.exit(1);
  }
}
