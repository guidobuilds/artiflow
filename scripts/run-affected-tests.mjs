#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

const PACKAGE_IDS = {
  api: "apps/api",
  dashboard: "apps/dashboard",
  web: "apps/web",
  contracts: "packages/contracts",
  domain: "packages/domain",
  "mcp-apps": "packages/mcp-apps",
  "mcp-server": "packages/mcp-server",
  "plugin-core": "packages/plugin-core",
  sdk: "packages/sdk",
  opencode: "plugins/opencode",
};

const PACKAGE_DIR_TO_ID = new Map(Object.entries(PACKAGE_IDS).map(([id, dir]) => [dir, id]));

function exportsPaths(packageDir) {
  const manifest = path.join(root, packageDir, "package.json");
  if (!existsSync(manifest)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"));
  } catch {
    return [];
  }
  const entries = Object.values(parsed.exports ?? {});
  return entries.filter((entry) => typeof entry === "string");
}

const PACKAGE_SUBPATH_TARGETS = new Map(
  Object.entries(PACKAGE_IDS)
    .filter(([id]) => id !== "opencode")
    .map(([id, dir]) => {
      const prefix = id === "opencode" ? "opencode-plugin" : id;
      const targets = exportsPaths(dir).map((entry) => {
        const target = entry.replace(/^\.\//, "").replace(/\.ts$/, "");
        return target.endsWith("/index") ? target.slice(0, -"/index".length) : target;
      });
      return [`@artiflow/${prefix}/`, targets];
    }),
);

function packageIdForSubpath(specifier) {
  const scopeEnd = specifier.indexOf("/", "@artiflow/".length);
  const prefix = PACKAGE_SUBPATH_TARGETS.get(specifier.slice(0, scopeEnd + 1));
  if (!prefix) return null;
  const subpath = specifier.slice(scopeEnd + 1);
  const id = specifier.slice("@artiflow/".length, scopeEnd);
  return prefix.includes(subpath) ? null : id;
}

function packageIdForImport(importerRelativeFile, specifier) {
  if (specifier.startsWith("@artiflow/")) return packageIdForSubpath(specifier);
  if (!specifier.startsWith(".")) return null;
  const importerDir = path.posix.dirname(importerRelativeFile);
  const resolved = path.posix.normalize(path.posix.join(importerDir, specifier));
  if (!resolved.startsWith("../")) {
    for (const [dir, id] of PACKAGE_DIR_TO_ID) {
      if (resolved === dir || resolved.startsWith(`${dir}/`)) return id;
    }
    if (resolved.startsWith("scripts/")) return "root";
  }
  return null;
}

const SCRIPT_PACKAGE_CONSUMERS = new Map([
  ["scripts/api-token.mjs", "root"],
  ["scripts/audit.mjs", "root"],
  ["scripts/boundary-exceptions.json", "root"],
  ["scripts/build-server.mjs", "opencode"],
  ["scripts/check-boundaries.mjs", "root"],
  ["scripts/check-built.mjs", "web"],
  ["scripts/check-comments.mjs", "root"],
  ["scripts/check-docs.mjs", "root"],
  ["scripts/check-effect-fetches.mjs", "root"],
  ["scripts/check-reference.mjs", "web"],
  ["scripts/ci-chromium-sandbox.mjs", "root"],
  ["scripts/dev-runtime.ts", "root"],
  ["scripts/measure-artboard-previews.ts", "dashboard"],
  ["scripts/measure-canvas-gestures.ts", "dashboard"],
  ["scripts/pack-plugin.mjs", "opencode"],
]);

const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]*?\s*from\s*)?["']([^"'\n]+)["']/g,
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["']([^"'\n]+)["']/g,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  /["`](\.{1,2}\/[^"`\n]+)["`]/g,
];

function importsOf(file) {
  const absolute = path.join(root, file);
  if (!existsSync(absolute)) return [];
  let text;
  try {
    text = readFileSync(absolute, "utf8");
  } catch {
    return [];
  }
  const specifiers = [];
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers;
}

function repoReferenceTargets(text) {
  const targets = new Set();
  for (const match of text.matchAll(/"[^"]*?((?:apps|packages|plugins|scripts)\/[A-Za-z0-9_./-]+)"/g)) {
    targets.add(match[1].replace(/\.(ts|tsx|mjs)$/, ""));
  }
  return targets;
}

function listTestFiles() {
  const testsDir = path.join(root, "test");
  if (!existsSync(testsDir)) return [];
  const tests = [];
  for (const entry of readdirSync(testsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".integration.ts")) continue;
    if (entry.name.endsWith(".test.ts")) tests.push(`test/${entry.name}`);
  }
  return tests;
}

function classifyPackage(file) {
  for (const [dir, id] of PACKAGE_DIR_TO_ID) {
    if (file === dir || file.startsWith(`${dir}/`)) return id;
  }
  if (file.startsWith("test/")) return "root";
  return null;
}

function packageOfChangedFile(file) {
  const scriptsMatch = file.match(/^scripts\/([a-z0-9-]+)\.(mjs|ts|json)$/);
  if (scriptsMatch) {
    const consumers = SCRIPT_PACKAGE_CONSUMERS.get(`scripts/${scriptsMatch[1]}.${scriptsMatch[2]}`);
    if (consumers) return consumers;
  }
  if (file.startsWith("packages/")) {
    const segments = file.split("/");
    const manifestDir = segments.length >= 2 ? `packages/${segments[1]}` : null;
    return manifestDir ? (PACKAGE_DIR_TO_ID.get(manifestDir) ?? null) : null;
  }
  for (const [dir, id] of PACKAGE_DIR_TO_ID) {
    if (file === dir || file.startsWith(`${dir}/`)) return id;
  }
  return null;
}

function git(args, allowFailure = false) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function resolveBase(ref) {
  for (const candidate of [ref, "origin/main", "main"]) {
    const mergeBase = git(["merge-base", candidate, "HEAD"], true);
    if (mergeBase) return mergeBase;
    const revision = git(["rev-parse", candidate], true);
    if (revision) return revision;
  }
  throw new Error(
    `Cannot resolve a base ref (${ref}). Pass one explicitly, or fetch origin/main first: ` +
      `node scripts/run-affected-tests.mjs <base>`,
  );
}

const USAGE = `usage: node scripts/run-affected-tests.mjs [--print] [--verbose] [base]

Calculates the files changed since <base> (default: origin/main), maps them to
packages, and runs only the test/*.test.ts files that exercise those packages.
Integration tests never run here; they run in the integration workflow job.
--print lists the selected tests without running them.`;

function parseArgs(argv) {
  let print = false;
  let verbose = false;
  let base = null;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--print") {
      print = true;
      continue;
    }
    if (arg === "--verbose") {
      verbose = true;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`run-affected-tests: unknown option ${arg}`);
    if (base !== null) throw new Error("run-affected-tests: only one base ref is accepted");
    base = arg;
  }
  return { print, verbose, base };
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

const base = resolveBase(options.base ?? process.env.BASE_SHA ?? "origin/main");
const committed = git(["diff", "--name-only", "--diff-filter=ACMR", base, "HEAD"], true) ?? "";
const workingTree = git(["diff", "--name-only", "--diff-filter=ACMR", "HEAD"], true) ?? "";
const changedFiles = [
  ...new Set(
    [...committed.split("\n"), ...workingTree.split("\n")]
      .map((file) => file.trim())
      .filter(Boolean)
      .filter((file) => existsSync(path.join(root, file))),
  ),
].sort();

const tests = listTestFiles();

const changedPackageIds = new Set();
for (const file of changedFiles) {
  const id = packageOfChangedFile(file);
  if (id) changedPackageIds.add(id);
}

const changedTargets = new Set();
for (const file of changedFiles) {
  changedTargets.add(file);
  changedTargets.add(file.replace(/\.(ts|tsx|mts|mjs)$/, ""));
}

const testTargets = new Map();
for (const test of tests) {
  const own = new Set();
  for (const specifier of importsOf(test)) {
    const id = packageIdForImport(test, specifier);
    if (id) own.add(id);
  }
  const source = path.join(root, test);
  let text = "";
  try {
    text = readFileSync(source, "utf8");
  } catch {
    text = "";
  }
  const references = repoReferenceTargets(text);
  for (const target of references) {
    for (const [dir, id] of PACKAGE_DIR_TO_ID) {
      if (target === dir || target.startsWith(`${dir}/`) || dir.startsWith(`${target}/`)) own.add(id);
    }
    if (target.startsWith("scripts/")) own.add("root");
  }
  for (const file of changedFiles) {
    if (file === test) own.add(classifyPackage(file) ?? "root");
    else if (changedTargets.has(file) && text.includes(file)) own.add(packageOfChangedFile(file) ?? "root");
  }
  testTargets.set(test, own);
}

function selects(test, packages) {
  const targets = testTargets.get(test);
  if (!targets || targets.size === 0) return true;
  for (const id of packages) if (targets.has(id)) return true;
  return false;
}

const selected = [];
for (const test of tests) {
  if (changedPackageIds.size === 0 || selects(test, changedPackageIds)) selected.push(test);
}

if (options.print) {
  for (const test of selected) console.log(test);
  console.error(
    `run-affected-tests: base ${base.slice(0, 10)} — ${changedFiles.length} changed file(s), ` +
      `packages: ${changedPackageIds.size === 0 ? "none" : [...changedPackageIds].join(", ")}, ` +
      `${selected.length}/${tests.length} test file(s) selected`,
  );
  process.exit(0);
}

if (selected.length === 0) {
  console.log(`run-affected-tests: no test file exercises ${changedFiles.length} changed file(s); nothing to run.`);
  process.exit(0);
}

console.log(
  `run-affected-tests: base ${base.slice(0, 10)} — ${changedFiles.length} changed file(s), ` +
    `packages: ${changedPackageIds.size === 0 ? "none" : [...changedPackageIds].join(", ")}, ` +
    `running ${selected.length}/${tests.length} test file(s)`,
);

const CHUNK_SIZE = 40;
const batches = [];
for (let index = 0; index < selected.length; index += CHUNK_SIZE) {
  batches.push(selected.slice(index, index + CHUNK_SIZE));
}

let ok = true;
for (const batch of batches) {
  const result = spawnSync("bun", ["test", "--parallel", "--timeout", "60000", ...batch.map((file) => `./${file}`)], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) ok = false;
}

if (!ok) process.exitCode = 1;
