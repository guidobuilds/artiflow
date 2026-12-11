#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LINT_EXTENSIONS = new Set([".ts", ".tsx", ".mjs"]);
const CHUNK_SIZE = 100;

const USAGE = `lint-changed: fail when files added or modified since a base revision have oxlint findings.

Usage: node scripts/lint-changed.mjs [base-ref]   (default HEAD^1; CI passes BASE_SHA)

Every .ts/.tsx/.mjs file the change set adds or modifies (git diff --name-only
--diff-filter=ACM) must be free of oxlint errors AND warnings. Warnings count
because the oxlint rule set here (.oxlintrc.json) is the anti-slop set: the
correctness category plus no-debugger, no-new-func, no-var, no-duplicate-imports,
no-unreachable and no-explicit-any — no stylistic or pedantic-only categories.
The rest of the repository keeps its tolerated warnings; this gate only judges
the files a change touches. If a future config change enables categories that
legacy code violates (stylistic/pedantic), narrow this gate back to errors plus
the anti-slop rules instead of re-enabling blanket --deny-warnings.`;

function git(args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`lint-changed: git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
    process.exit(1);
  }
  return result.stdout.trim();
}

function binary(name) {
  return path.join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function main() {
  if (process.argv.slice(2).includes("--help")) {
    console.log(USAGE);
    return;
  }

  const base = process.argv[2] ?? process.env.BASE_SHA ?? "HEAD^1";
  const diff = git(["diff", "--name-only", "--diff-filter=ACM", base, "HEAD"]);
  const files = [
    ...new Set(
      diff
        .split("\n")
        .map((file) => file.trim())
        .filter((file) => LINT_EXTENSIONS.has(path.extname(file)))
        .filter((file) => existsSync(path.join(root, file))),
    ),
  ].sort();

  if (files.length === 0) {
    console.log(`lint-changed: base ${base.slice(0, 10)} — no changed .ts/.tsx/.mjs files to lint`);
    return;
  }

  console.log(`lint-changed: base ${base.slice(0, 10)} — linting ${files.length} changed file(s) with --deny-warnings`);

  let ok = true;
  for (const batch of chunk(files, CHUNK_SIZE)) {
    const result = spawnSync(binary("oxlint"), ["--deny-warnings", ...batch], {
      cwd: root,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (result.error) {
      console.error(`lint-changed: oxlint failed to start: ${result.error.message}`);
      ok = false;
      continue;
    }
    ok = result.status === 0 && ok;
  }

  if (!ok) {
    console.error("lint-changed: changed files must be free of oxlint errors and warnings — fix the findings above.");
    process.exitCode = 1;
    return;
  }

  console.log("lint-changed: no findings in changed files");
}

main();
