#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

const SCANNED_DIRS = ["apps", "packages", "plugins/opencode/src", "scripts", "test"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "drizzle", "brand"]);
const SCANNED_EXTENSIONS = new Set([".ts", ".tsx", ".mjs"]);
const DASHBOARD_ALIAS_ROOT = "apps/dashboard/src";
const EXCEPTIONS_FILE = "scripts/boundary-exceptions.json";
const ROUTES_DIR = "apps/api/src/routes";
const ROUTES_COMPOSITION = "apps/api/src/app.ts";
const API_DIR = "apps/api/src";
const API_MANIFEST = "apps/api/package.json";
const MCP_DIR = "apps/api/src/mcp";
const PANEL_DIR = "plugins/opencode/src/panel/";
const PANEL_HOST_MODULES = new Set(["@opencode/ui"]);
const TABLES_DIR = "apps/api/src/adapters/postgres/db";
const CONSTANTS_ONLY =
  /^import\s*\{\s*[A-Z][A-Z0-9_]*(?:\s+as\s+\w+)?(?:\s*,\s*[A-Z][A-Z0-9_]*(?:\s+as\s+\w+)?)*\s*,?\s*\}/;
const QUERY_CALL =
  /\b(?:db|tx)\s*\.\s*(?:select|selectDistinct|insert|update|delete|execute|query)\b|\bpool\s*\.\s*(?:query|connect)\b/g;
const DATABASE_TYPES = /^import\s+type\b[^]*\/client\.[jt]s["']$/;

const IMPORT_PATTERNS = [
  /\bimport(?:\s+|(?=[{*]))(?:type\s+)?(?:(?:[\w*{}\s,$]|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*\n)*?\bfrom\s*)?["']([^"'\n]+)["']/g,
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["']([^"'\n]+)["']/g,
  /\b(?:import|require)\s*\(\s*["'`]([^"'`$\n]+)["'`]\s*\)/g,
];

const SERVER_ONLY_MODULES = {
  dashboard: ["node:fs", "node:child_process", "node:net", "pg", "@aws-sdk/"],
  "packages/contracts": ["node:http", "hono", "pg", "@aws-sdk/"],
  "packages/sdk": ["node:http", "hono", "pg", "@aws-sdk/"],
  "packages/domain": ["node:http", "hono", "pg", "@aws-sdk/", "node:fs", "node:child_process", "node:net"],
  "packages/mcp-server": ["node:http", "hono", "pg", "@aws-sdk/"],
  "packages/mcp-apps": [
    "node:http",
    "hono",
    "pg",
    "@aws-sdk/",
    "node:fs",
    "node:child_process",
    "node:net",
    "node:crypto",
  ],
};

function fail(message) {
  console.error(`check-boundaries: ${message}`);
  process.exit(2);
}

function resolveRoot(argv) {
  const flag = argv.indexOf("--root");
  if (flag === -1) return process.cwd();
  const directory = argv[flag + 1];
  if (!directory) fail("--root requires a directory");
  return path.resolve(directory);
}

function sourceFiles(root) {
  const files = [];
  const walk = (relative) => {
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) return;
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(child);
      } else if (SCANNED_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(child);
      }
    }
  };
  for (const directory of SCANNED_DIRS) walk(directory);
  return files.sort();
}

function areaOf(file) {
  if (file.startsWith("apps/dashboard/")) return "dashboard";
  if (file.startsWith("apps/api/")) return "api";
  if (file.startsWith("apps/web/")) return "web";
  if (file.startsWith("packages/contracts/")) return "packages/contracts";
  if (file.startsWith("packages/sdk/")) return "packages/sdk";
  if (file.startsWith("packages/domain/")) return "packages/domain";
  if (file.startsWith("packages/mcp-server/")) return "packages/mcp-server";
  if (file.startsWith("packages/mcp-apps/")) return "packages/mcp-apps";
  if (file.startsWith("packages/")) return "packages";
  if (file.startsWith("plugins/opencode/src/")) return "plugin";
  return null;
}

function resolveImport(specifier, file, root) {
  if (specifier.startsWith(".")) return path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  if (specifier.startsWith("@/")) return path.posix.join(DASHBOARD_ALIAS_ROOT, specifier.slice(2));
  if (specifier === "src" || specifier.startsWith("src/")) return specifier;
  const scoped = /^@artiflow\/([^/]+)(?:\/.*)?$/.exec(specifier);
  if (scoped) {
    for (const base of ["packages", "apps"]) {
      if (existsSync(path.join(root, base, scoped[1]))) return `${base}/${scoped[1]}`;
    }
    return `packages/${scoped[1]}`;
  }
  return null;
}

function forbiddenModule(specifier, prefixes) {
  return prefixes.find((prefix) =>
    prefix.endsWith("/") ? specifier.startsWith(prefix) : specifier === prefix || specifier.startsWith(`${prefix}/`),
  );
}

function within(target, base) {
  return target === base || target.startsWith(`${base}/`);
}

function readExceptions(root) {
  const absolute = path.join(root, EXCEPTIONS_FILE);
  if (!existsSync(absolute)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    fail(`${EXCEPTIONS_FILE} is not valid JSON: ${error.message}`);
  }
  return Object.entries(parsed).flatMap(([rule, entries]) =>
    entries.map((entry) => ({ rule, file: entry.file, imports: entry.imports, used: false })),
  );
}

function excused(exceptions, rule, file, target) {
  const entry = exceptions.find((item) => item.rule === rule && item.file === file && item.imports === target);
  if (!entry) return false;
  entry.used = true;
  return true;
}

function routesAsLibrary(file, target) {
  if (target === null || !within(target, ROUTES_DIR)) return false;
  return !within(file, ROUTES_DIR) && file !== ROUTES_COMPOSITION && !within(file, "test");
}

function sqlInRoute(file, specifier, target, statement) {
  if (!within(file, ROUTES_DIR)) return false;
  if (/^(?:drizzle-orm|pg)(?:\/|$)/.test(specifier)) return true;
  if (target === null || !within(target, TABLES_DIR)) return false;
  return !CONSTANTS_ONLY.test(statement) && !DATABASE_TYPES.test(statement);
}

function mcpOutsideMcp(file, target) {
  if (target === null || !within(file, API_DIR) || file === ROUTES_COMPOSITION || within(file, MCP_DIR)) return false;
  return within(target, "packages/mcp-server") || within(target, MCP_DIR);
}

const manifests = new Map();

function manifestFor(file, root) {
  let directory = path.posix.dirname(file);
  while (true) {
    if (!manifests.has(directory)) {
      const absolute = path.join(root, directory, "package.json");
      manifests.set(directory, existsSync(absolute) ? JSON.parse(readFileSync(absolute, "utf8")) : null);
    }
    const manifest = manifests.get(directory);
    if (manifest !== null) return { file: path.posix.join(directory, "package.json"), manifest };
    if (directory === ".") return null;
    directory = path.posix.dirname(directory);
  }
}

function undeclaredPackage(specifier, file, root) {
  if (/^(?:[./#]|@\/|src(?:\/|$))|:/.test(specifier)) return null;
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  if (name === "bun" || builtinModules.includes(name)) return null;
  if (file.startsWith(PANEL_DIR) && PANEL_HOST_MODULES.has(name)) return null;
  const owner = manifestFor(file, root);
  if (owner === null || owner.manifest.name === name) return null;
  const { dependencies, devDependencies, peerDependencies } = owner.manifest;
  if (owner.file === API_MANIFEST && dependencies?.[name] === undefined && devDependencies?.[name] !== undefined)
    return `${name} is a devDependency in ${owner.file}, and the production image does not install those`;
  if ([dependencies, devDependencies, peerDependencies].some((group) => group?.[name] !== undefined)) return null;
  return `${name} is not declared in ${owner.file}, the package that imports it`;
}

function violationOf(area, specifier, file, root) {
  const serverOnly = SERVER_ONLY_MODULES[area] && forbiddenModule(specifier, SERVER_ONLY_MODULES[area]);
  if (serverOnly) return `server-only module ${serverOnly} is not importable from ${area}`;
  const target = resolveImport(specifier, file, root);
  if (target === null) return null;
  if (
    area === "dashboard" &&
    !within(target, "apps/dashboard") &&
    !within(target, "packages/domain") &&
    !within(target, "packages/contracts") &&
    !within(target, "packages/sdk")
  )
    return `dashboard may only import its own sources and @artiflow/domain, contracts or sdk, not ${target}`;
  if (area === "packages/contracts" && !within(target, "packages/contracts"))
    return `contracts is a leaf: it must not import other packages or app code: ${target}`;
  if (area === "packages/sdk" && !within(target, "packages/sdk") && !within(target, "packages/contracts"))
    return `sdk may only depend on contracts, not ${target}`;
  if (area.startsWith("packages") && !target.startsWith("packages/"))
    return `packages must not import app code: ${target}`;
  if (area === "api" && /^(apps\/dashboard\/|plugins\/|src\/)/.test(target))
    return `api must not import dashboard, plugin or legacy web code: ${target}`;
  if (area === "plugin" && target.startsWith("apps/")) return `plugin must not import app internals: ${target}`;
  return null;
}

const root = resolveRoot(process.argv.slice(2));
const files = sourceFiles(root);
const exceptions = readExceptions(root);
const violations = [];

for (const file of files) {
  const area = areaOf(file);
  const text = readFileSync(path.join(root, file), "utf8");
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const reasons = area ? [violationOf(area, match[1], file, root), undeclaredPackage(match[1], file, root)] : [];
      const target = resolveImport(match[1], file, root);
      if (routesAsLibrary(file, target) && !excused(exceptions, "routes-as-library", file, target))
        reasons.push(`routes is not a library: only ${ROUTES_COMPOSITION} and other routes may import ${target}`);
      if (sqlInRoute(file, match[1], target, match[0]) && !excused(exceptions, "sql-in-routes", file, "sql"))
        reasons.push("routes hold no SQL: move the query to apps/api/src/adapters/postgres");
      if (mcpOutsideMcp(file, target) && !excused(exceptions, "mcp-outside-mcp", file, target))
        reasons.push(`only ${ROUTES_COMPOSITION} and ${MCP_DIR} may import ${target}`);
      const line = text.slice(0, match.index).split("\n").length;
      for (const reason of reasons) if (reason) violations.push(`${file}:${line}: import "${match[1]}" — ${reason}`);
    }
  }
}

for (const file of files) {
  if (!within(file, ROUTES_DIR)) continue;
  const text = readFileSync(path.join(root, file), "utf8");
  for (const match of text.matchAll(QUERY_CALL)) {
    if (excused(exceptions, "sql-in-routes", file, "sql")) continue;
    const line = text.slice(0, match.index).split("\n").length;
    violations.push(
      `${file}:${line}: ${match[0]} — routes hold no SQL: move the query to apps/api/src/adapters/postgres`,
    );
  }
}

for (const entry of exceptions) {
  if (entry.used) continue;
  violations.push(
    `${EXCEPTIONS_FILE}: ${entry.rule} no longer needs ${entry.file} -> ${entry.imports}; delete the entry, the list only shrinks`,
  );
}

if (violations.length > 0) {
  for (const violation of violations.sort()) console.error(violation);
  console.error(`check-boundaries: ${violations.length} forbidden import(s) in ${files.length} files`);
  process.exit(1);
}

console.log(`check-boundaries: ${files.length} files, no forbidden imports`);
