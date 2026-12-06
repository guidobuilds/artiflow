#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = ["creating-artifacts", "designing-artifacts", "using-artiflow", "opencode-large-artifacts"];
const FORBIDDEN = [
  { pattern: /\bMCP\b/, label: "MCP" },
  { pattern: /ui:\/\//, label: "MCP Apps resource" },
  { pattern: /staged upload/i, label: "staged upload flow" },
  {
    pattern:
      /\bartifact_(write|commit|get|get_markdown|edit_lines|start_upload|put_chunk|list_comments|add_comment|reply_comment|resolve_comment|unresolve_comment|update_metadata)\b/,
    label: "MCP tool name",
  },
];
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const readManifest = () => JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));

const versionAt = (text) => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

const compareVersions = (left, right) => {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
};

const coversDevelopment = (text, development) => {
  const floor = versionAt(text);
  if (floor && compareVersions(floor, development) > 0) return false;
  const upper = /<\s*(\d+\.\d+\.\d+)/.exec(text);
  return !upper || compareVersions(versionAt(upper[1]), development) > 0;
};

const packageNameOf = (specifier) => {
  const [scope, name] = specifier.split("/");
  return specifier.startsWith("@") ? `${scope}/${name}` : scope;
};

const bundleExternals = (target) => {
  const path = join(packageRoot, target);
  if (!existsSync(path))
    throw new Error(
      `Artiflow packaging: built bundle not found: ${path}; run npm run build and npm run build:server first`,
    );
  const source = readFileSync(path, "utf8");
  const specifiers = [
    ...[...source.matchAll(/^import\s.*?\bfrom\s*"([^"]+)";$/gm)].map((match) => match[1]),
    ...[...source.matchAll(/\brequire\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]),
  ];
  return [...new Set(specifiers.filter((specifier) => !isBuiltin(specifier)).map(packageNameOf))].sort();
};

const runtimeBundles = (manifest) =>
  [...new Set(Object.values(manifest.exports ?? {}).filter((target) => /^\.\/dist\/.+\.(c|m)js$/.test(target)))].sort();

const verifySkills = () => {
  for (const name of SKILLS) {
    const path = join(packageRoot, "skills", name, "SKILL.md");
    if (!existsSync(path)) throw new Error(`Artiflow packaging: plugin skill not found: ${path}`);
    const content = readFileSync(path, "utf8");
    for (const { pattern, label } of FORBIDDEN)
      if (pattern.test(content))
        throw new Error(`Artiflow packaging: plugin skill ${name} is not plugin-scoped (${label}): ${path}`);
  }
};

const verifyPeers = (manifest) => {
  if (typeof manifest.exports?.["./server"] !== "string")
    throw new Error("Artiflow packaging: the manifest declares no ./server export");
  const required = bundleExternals(manifest.exports["./server"]);
  const externals = [...new Set(runtimeBundles(manifest).flatMap((target) => bundleExternals(target)))].sort();
  const peers = manifest.peerDependencies ?? {};
  const meta = manifest.peerDependenciesMeta ?? {};
  const devDependencies = manifest.devDependencies ?? {};
  for (const name of externals)
    if (!(name in peers))
      throw new Error(`Artiflow packaging: bundle external ${name} is not declared in peerDependencies`);
  for (const [name, range] of Object.entries(peers)) {
    const text = typeof range === "string" ? range.trim() : "";
    if (!/\d/.test(text))
      throw new Error(`Artiflow packaging: peer ${name} must declare a version range, not "${text}"`);
    if (!(name in devDependencies)) throw new Error(`Artiflow packaging: peer ${name} is missing from devDependencies`);
    const development = versionAt(String(devDependencies[name]));
    if (development && !coversDevelopment(text, development))
      throw new Error(
        `Artiflow packaging: peer ${name} declares "${text}", which does not cover the development version ${development.join(".")}`,
      );
  }
  for (const [name, settings] of Object.entries(meta)) {
    if (!(name in peers))
      throw new Error(`Artiflow packaging: peerDependenciesMeta names ${name}, which peerDependencies omits`);
    if (settings?.optional === true && required.includes(name))
      throw new Error(`Artiflow packaging: peer ${name} is optional but the server bundle requires it`);
  }
};

async function verify() {
  verifySkills();
  verifyPeers(readManifest());
}

if (process.argv[2] !== "verify") throw new Error("Usage: pack-plugin.mjs verify");
await verify();
