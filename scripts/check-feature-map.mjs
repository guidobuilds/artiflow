#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROUTER_FILE = "apps/dashboard/src/router.tsx";
const FEATURES_DIR = "skills/verify-dashboard/features";
const INDEX_NAME = "README.md";
const UNMAPPED_HEADING = "## Not mapped yet";
const ROUTE_PATTERN = /path:\s*"([^"]+)"/g;

function fail(message) {
  console.error(`check-feature-map: ${message}`);
  process.exit(2);
}

function resolveRoot(argv) {
  const flag = argv.indexOf("--root");
  if (flag === -1) return SCRIPT_ROOT;
  const directory = argv[flag + 1];
  if (!directory) fail("--root requires a directory");
  return path.resolve(directory);
}

function routerRoutes(root) {
  const file = path.join(root, ROUTER_FILE);
  if (!fs.existsSync(file)) fail(`missing ${ROUTER_FILE}`);
  const routes = new Set();
  for (const match of fs.readFileSync(file, "utf8").matchAll(ROUTE_PATTERN)) routes.add(match[1]);
  return routes;
}

function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return match === null ? "" : match[1];
}

function claimedRoutes(text, file) {
  const block = frontmatter(text);
  const line = block
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith("routes:"));
  if (line === undefined) fail(`${file} has no frontmatter routes list`);
  const value = line.slice("routes:".length).trim();
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((route) => typeof route !== "string")) {
      fail(`${file} routes must be a JSON array of path strings`);
    }
    return parsed;
  } catch {
    fail(`${file} routes must be a JSON array of path strings`);
  }
}

function unmappedRoutes(indexText) {
  const start = indexText.indexOf(UNMAPPED_HEADING);
  if (start === -1) return new Set();
  const rest = indexText.slice(start + UNMAPPED_HEADING.length);
  const nextHeading = rest.search(/\r?\n## /);
  const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
  const routes = new Set();
  for (const match of section.matchAll(/`(\/[^`\s]*)`/g)) routes.add(match[1]);
  return routes;
}

const root = resolveRoot(process.argv.slice(2));
const routes = routerRoutes(root);
const featuresDir = path.join(root, FEATURES_DIR);
if (!fs.existsSync(featuresDir)) fail(`missing ${FEATURES_DIR}`);
const indexPath = path.join(featuresDir, INDEX_NAME);
if (!fs.existsSync(indexPath)) fail(`missing ${FEATURES_DIR}/${INDEX_NAME}`);
const indexText = fs.readFileSync(indexPath, "utf8");

const featureFiles = fs
  .readdirSync(featuresDir)
  .filter((name) => name.endsWith(".md") && name !== INDEX_NAME)
  .sort();
const mapped = new Set();
const problems = [];
for (const name of featureFiles) {
  const file = `${FEATURES_DIR}/${name}`;
  const claims = claimedRoutes(fs.readFileSync(path.join(featuresDir, name), "utf8"), file);
  for (const route of claims) {
    if (!routes.has(route)) problems.push(`${file} claims a route the dashboard router does not declare: ${route}`);
    mapped.add(route);
  }
  if (!indexText.includes(`./${name}`)) problems.push(`${file} is not linked from ${FEATURES_DIR}/${INDEX_NAME}`);
}
for (const match of indexText.matchAll(/\]\(\.\/([^)]+\.md)\)/g)) {
  if (!featureFiles.includes(match[1]))
    problems.push(`the index links a feature file that does not exist: ${match[1]}`);
}

const unmapped = unmappedRoutes(indexText);
for (const route of unmapped) {
  if (!routes.has(route)) problems.push(`the Not mapped yet list names a route the router does not declare: ${route}`);
}
for (const route of routes) {
  if (!mapped.has(route) && !unmapped.has(route)) {
    problems.push(
      `route ${route} has no recipe and is not in Not mapped yet; add it to a feature file's routes list or to ${FEATURES_DIR}/${INDEX_NAME}`,
    );
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-feature-map: ${problem}`);
  process.exit(1);
}
console.log(
  `check-feature-map: ${routes.size} routes, ${mapped.size} mapped in ${featureFiles.length} features, ${unmapped.size} listed as not mapped`,
);
