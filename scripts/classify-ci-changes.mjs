#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DOCS_PATHS = [
  /^apps\/web\/src\/content\/docs\/.+\.mdx?$/,
  /^apps\/web\/src\/assets\/docs\/.+\.(?:png|jpe?g|gif|webp|svg)$/,
  /^(?:README|CONTRIBUTING|SECURITY)\.md$/,
];

const TESTED_PAGES = new Set(["apps/web/src/content/docs/docs/developers/mcp-quickstart.md"]);

export function isDocsPath(path) {
  return !TESTED_PAGES.has(path) && DOCS_PATHS.some((pattern) => pattern.test(path));
}

export function isDocsOnly(paths) {
  return paths.length > 0 && paths.every(isDocsPath);
}

export function changedPaths(cwd = process.cwd()) {
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) {
      throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
    }
    return result.stdout;
  };
  git("rev-parse", "--verify", "--quiet", "HEAD^2");
  return git("diff", "--name-only", "--no-renames", "--ignore-submodules=none", "-z", "HEAD^1", "HEAD")
    .split("\0")
    .filter(Boolean);
}

function classify() {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request") return false;
  try {
    const paths = changedPaths();
    const full = paths.filter((path) => !isDocsPath(path));
    console.log(`classify-ci-changes: ${paths.length} changed path(s), ${full.length} outside documentation`);
    for (const path of full.slice(0, 20)) console.log(`  ${JSON.stringify(path)}`);
    return isDocsOnly(paths);
  } catch (error) {
    console.log(`::warning::Cannot list the changed files, so every job runs. ${error.message.split("\n")[0]}`);
    return false;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const line = `docs_only=${classify()}`;
  console.log(line);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
}
