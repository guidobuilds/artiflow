#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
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

const TESTED_HOST_VERSIONS = { "@opencode/plugin": ["2.6.6", "2.6.7", "2.7.0"] };

const versionAt = (text) => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

const tupleAt = (match, offset = 1) => [Number(match[offset]), Number(match[offset + 1]), Number(match[offset + 2])];

const compareVersions = (left, right) => {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
};

const caretUpper = ([major, minor, patch]) =>
  major > 0 ? [major + 1, 0, 0] : minor > 0 ? [0, minor + 1, 0] : [0, 0, patch + 1];

const parseRange = (text) => {
  const exact = /^=?\s*(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (exact) {
    const version = tupleAt(exact);
    return { from: version, until: [version[0], version[1], version[2] + 1] };
  }
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (caret) {
    const version = tupleAt(caret);
    return { from: version, until: caretUpper(version) };
  }
  const tilde = /^~(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (tilde) {
    const version = tupleAt(tilde);
    return { from: version, until: [version[0], version[1] + 1, 0] };
  }
  const floor = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (floor) return { from: tupleAt(floor), until: null };
  const window = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (window) return { from: tupleAt(window), until: tupleAt(window, 4) };
  return null;
};

const coversVersion = (range, version) =>
  compareVersions(version, range.from) >= 0 && (range.until === null || compareVersions(version, range.until) < 0);

const isHostSpecifier = (specifier) =>
  !isBuiltin(specifier) && !specifier.startsWith(".") && !specifier.startsWith("/");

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
    ...[...source.matchAll(/^export\s.*?\bfrom\s*"([^"]+)";$/gm)].map((match) => match[1]),
    ...[...source.matchAll(/\brequire\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]),
    ...[...source.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)].map((match) => match[1]),
  ];
  return [...new Set(specifiers.filter(isHostSpecifier).map(packageNameOf))].sort();
};

const runtimeBundles = (manifest) =>
  [...new Set(Object.values(manifest.exports ?? {}).filter((target) => /^\.\/dist\/.+\.(c|m)js$/.test(target)))].sort();

const GUI_EXPORT = "./gui-experimental";
const GUI_MANIFEST = "./gui/plugin.toml";
const GUI_VERSION_CONTRACT = "1.22";
const GUI_SIZE_LIMIT = 2 * 1024 * 1024;

const tomlString = (source, key) => {
  const match = new RegExp(`^${key}\\s*=\\s*"([^"]*)"\\s*$`, "m").exec(source);
  return match ? match[1] : undefined;
};

const tomlArray = (source, key) => {
  const match = new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]\\s*$`, "m").exec(source);
  if (!match) return undefined;
  return [...match[1].matchAll(/"([^"]*)"/g)].map((item) => item[1]);
};

const GUI_CAPABILITIES = ["server-rpc", "embeds"];

const verifyGuiManifest = (manifest) => {
  const manifestPath = join(packageRoot, "gui/plugin.toml");
  if (!existsSync(manifestPath)) throw new Error(`Artiflow packaging: GUI manifest not found: ${manifestPath}`);
  const source = readFileSync(manifestPath, "utf8");
  const entry = tomlString(source, "entry");
  if (entry === undefined) throw new Error(`Artiflow packaging: GUI manifest declares no entry: ${manifestPath}`);
  const guiDirectory = resolve(packageRoot, "gui");
  const entryPath = resolve(guiDirectory, entry);
  if (entryPath === guiDirectory || !entryPath.startsWith(`${guiDirectory}${sep}`))
    throw new Error(`Artiflow packaging: GUI entry ${entry} is not inside gui/`);
  if (!existsSync(entryPath)) throw new Error(`Artiflow packaging: GUI entry is missing: gui/${entry}`);
  if (statSync(entryPath).size >= GUI_SIZE_LIMIT)
    throw new Error(`Artiflow packaging: GUI entry is 2 MiB or larger: gui/${entry}`);
  const version = tomlString(source, "version");
  if (version !== manifest.version)
    throw new Error(
      `Artiflow packaging: GUI manifest version ${version ?? "missing"} does not match package.json version ${manifest.version}`,
    );
  const contract = tomlString(source, "contract");
  if (contract !== GUI_VERSION_CONTRACT)
    throw new Error(
      `Artiflow packaging: GUI manifest contract ${contract ?? "missing"} is not ${GUI_VERSION_CONTRACT}`,
    );
  const capabilities = tomlArray(source, "capabilities");
  if (
    !capabilities ||
    capabilities.length !== GUI_CAPABILITIES.length ||
    !capabilities.every((capability, index) => capability === GUI_CAPABILITIES[index])
  )
    throw new Error(`Artiflow packaging: GUI manifest capabilities must be ${GUI_CAPABILITIES.join(", ")}`);
  const bundle = readFileSync(entryPath, "utf8");
  const specifiers = [...bundle.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
  const unexpected = [
    ...new Set(
      specifiers.filter(
        (specifier) =>
          specifier !== "@opencode/plugin" && specifier !== "@opencode/ui" && !specifier.startsWith("@rune/"),
      ),
    ),
  ];
  if (unexpected.length > 0)
    throw new Error(
      `Artiflow packaging: GUI bundle requires modules the host does not provide: ${unexpected.join(", ")}`,
    );
};

const verifyExports = (manifest) => {
  const exports = manifest.exports ?? {};
  if (Object.keys(exports).length === 0) throw new Error("Artiflow packaging: the manifest declares no exports");
  const files = manifest.files ?? [];
  if (!files.includes("dist")) throw new Error("Artiflow packaging: the packaged files omit dist");
  if (!files.includes("gui")) throw new Error("Artiflow packaging: the packaged files omit gui");
  for (const [name, target] of Object.entries(exports)) {
    if (name === GUI_EXPORT) {
      if (target !== GUI_MANIFEST)
        throw new Error(`Artiflow packaging: export ${name} points at ${String(target)}, not ${GUI_MANIFEST}`);
      continue;
    }
    if (typeof target !== "string" || !/^\.\/dist\/.+\.(c|m)js$/.test(target))
      throw new Error(
        `Artiflow packaging: export ${name} points at ${String(target)}, which is not a built bundle under dist/`,
      );
    if (!existsSync(join(packageRoot, target)))
      throw new Error(`Artiflow packaging: export ${name} target is missing: ${target}`);
  }
  verifyGuiManifest(manifest);
};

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
    if (!externals.includes(name))
      throw new Error(`Artiflow packaging: peer ${name} is not external in any runtime bundle`);
    if (!/\d/.test(text))
      throw new Error(`Artiflow packaging: peer ${name} must declare a version range, not "${text}"`);
    const parsed = parseRange(text);
    if (!parsed)
      throw new Error(
        `Artiflow packaging: peer ${name} declares "${text}", which this check cannot interpret; use ^x.y.z, ~x.y.z, >=x.y.z <x.y.z or an exact version`,
      );
    if (!(name in devDependencies)) throw new Error(`Artiflow packaging: peer ${name} is missing from devDependencies`);
    const declared = String(devDependencies[name]);
    const development = versionAt(declared);
    if (!development)
      throw new Error(`Artiflow packaging: peer ${name} declares no version in devDependencies ("${declared}")`);
    if (!coversVersion(parsed, development))
      throw new Error(
        `Artiflow packaging: peer ${name} declares "${text}", which does not cover the development version ${development.join(".")}`,
      );
    for (const tested of TESTED_HOST_VERSIONS[name] ?? []) {
      const version = versionAt(tested);
      if (!version || !coversVersion(parsed, version))
        throw new Error(
          `Artiflow packaging: peer ${name} declares "${text}", which does not cover the tested version ${tested}`,
        );
    }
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
  const manifest = readManifest();
  verifyExports(manifest);
  verifyPeers(manifest);
}

if (process.argv[2] !== "verify") throw new Error("Usage: pack-plugin.mjs verify");
await verify();
