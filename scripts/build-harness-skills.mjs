#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  adaptHarnessText,
  harnessViolations,
  mcpOnlyClose,
  mcpOnlyOpen,
  normalizeText,
  toolNameMap,
} from "../plugins/opencode/src/harness-text.ts";

const SCRIPT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const SKILLS = ["creating-artifacts", "designing-artifacts", "using-artiflow"];

const HARNESSES = [
  {
    id: "opencode",
    label: "OpenCode plugin",
    outputDir: "plugins/opencode/skills",
    sources: ["plugins/opencode/src/tool-definitions.ts", "plugins/opencode/src/index.ts"],
  },
];

const MCP_SERVER = { label: "MCP server", outputDir: "packages/mcp-server/skills" };

function parseArgs(argv) {
  const options = { check: false, root: SCRIPT_ROOT };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--root") {
      index += 1;
      const value = argv[index];
      if (!value) throw new Error("--root needs a directory");
      options.root = path.resolve(value);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

async function nativeToolNames(root, harness) {
  const names = [];
  for (const source of harness.sources) {
    const file = path.join(root, source);
    if (!existsSync(file)) throw new Error(`${harness.label}: missing source ${source}`);
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/^\s+name: "([a-z][a-z0-9_]*)",$/gm))
      if (!names.includes(match[1])) names.push(match[1]);
  }
  if (names.length === 0) throw new Error(`${harness.label}: no native tool names found in its sources`);
  return names;
}

function splitFrontmatter(text, file) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: expected frontmatter`);
  return { frontmatter: match[1], body: match[2] };
}

function scalar(frontmatter, key) {
  return new RegExp(`^${key}: (.+)$`, "m").exec(frontmatter)?.[1]?.trim();
}

function nested(frontmatter, block) {
  const lines = frontmatter.split("\n");
  const start = lines.indexOf(`${block}:`);
  const values = {};
  if (start < 0) return values;
  for (const line of lines.slice(start + 1)) {
    const match = /^ {2}([a-z0-9-]+): (.+)$/.exec(line);
    if (!match) break;
    values[match[1]] = match[2].trim();
  }
  return values;
}

function violationReport(text) {
  const report = [];
  text.split("\n").forEach((line, index) => {
    const labels = harnessViolations(line);
    if (labels.length > 0) report.push(`  ${index + 1}: ${labels.join(", ")}: ${line.trim()}`);
  });
  return report;
}

function descriptionFor(harness, frontmatter, map, file) {
  const canonical = scalar(frontmatter, "description");
  if (!canonical) throw new Error(`${file}: frontmatter has no description`);
  const adapted = adaptHarnessText(canonical, map).trim();
  if (harnessViolations(adapted).length === 0) return adapted;
  const override = nested(frontmatter, harness.id).description;
  if (!override)
    throw new Error(
      `${file}: the description names ${harnessViolations(adapted).join(", ")} and frontmatter has no ${harness.id}.description`,
    );
  const resolved = adaptHarnessText(override, map).trim();
  const violations = harnessViolations(resolved);
  if (violations.length > 0) throw new Error(`${file}: ${harness.id}.description names ${violations.join(", ")}`);
  return resolved;
}

function noteFor(harness, name, nativeNames) {
  const tools = nativeNames.map((native) => `\`artiflow_${native}\``).join(", ");
  return [
    `Generated from \`skills/${name}/SKILL.md\` by \`bun run skills:build\`; edit the canonical skill, never this file.`,
    "",
    `Native tools served by the ${harness.label}: ${tools}.`,
    "",
    "Use these names only; tool names from other harnesses do not exist here.",
    "",
    "The plugin opens created Artiflow artifacts for the person itself: in its integrated viewer panel on OpenCode Desktop, or in the system browser when no Desktop GUI is attached. The plugin never delegates opening to you: never open an Artiflow link yourself in the plugin, keep delivering and never wait for the page to load.",
  ].join("\n");
}

function withNote(body, note) {
  const lines = body.split("\n");
  const heading = lines.findIndex((line) => line.startsWith("# "));
  if (heading < 0) throw new Error("the skill body has no H1 heading");
  const rest = lines
    .slice(heading + 1)
    .join("\n")
    .replace(/^\n+/, "");
  return [...lines.slice(0, heading + 1), "", note, "", rest].join("\n");
}

function provideSkill(harness, name, text, relative) {
  const result = spawnSync("bun", ["fmt", "--no-script", `--stdin-filepath=${relative}`], {
    cwd: SCRIPT_ROOT,
    input: text,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim();
    throw new Error(`${harness.label}: bun fmt could not format ${relative}: ${reason}`);
  }
  return result.stdout;
}

async function buildSkill(harness, name, canonical, nativeNames, map) {
  const file = `skills/${name}/SKILL.md`;
  const { frontmatter, body } = splitFrontmatter(canonical, file);
  const declared = scalar(frontmatter, "name");
  if (declared !== name) throw new Error(`${file}: frontmatter name ${declared} does not match its directory ${name}`);
  const description = descriptionFor(harness, frontmatter, map, file);
  const adapted = adaptHarnessText(body, map);
  const report = violationReport(adapted);
  if (report.length > 0)
    throw new Error(
      `${file}: the ${harness.label} copy would keep harness-only text; mark it with ${mcpOnlyOpen} ... ${mcpOnlyClose} or rewrite it:\n${report.join("\n")}`,
    );
  const generated = adaptHarnessText(
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${withNote(adapted, noteFor(harness, name, nativeNames))}`,
    map,
  );
  return provideSkill(harness, name, generated, path.join(harness.outputDir, name, "SKILL.md"));
}

function withoutMarkers(body, file) {
  const unmarked = body
    .split(mcpOnlyOpen)
    .map((part, index) => {
      const closes = part.split(mcpOnlyClose).length - 1;
      if (closes !== (index === 0 ? 0 : 1)) throw new Error(`${file}: unbalanced ${mcpOnlyOpen} markers`);
      return part.replace(mcpOnlyClose, "");
    })
    .join("");
  const unknown = /<!--\s*\/?\s*harness[^>]*>/.exec(unmarked);
  if (unknown) throw new Error(`${file}: unknown marker ${unknown[0]}`);
  return unmarked;
}

const servedLinks = (body) => body.replace(/\]\(\.\.\/([a-z0-9-]+)\/SKILL\.md\)/g, "](skill://$1/SKILL.md)");

async function buildServedSkill(name, canonical) {
  const file = `skills/${name}/SKILL.md`;
  const { frontmatter, body } = splitFrontmatter(canonical, file);
  const declared = scalar(frontmatter, "name");
  if (declared !== name) throw new Error(`${file}: frontmatter name ${declared} does not match its directory ${name}`);
  const description = scalar(frontmatter, "description");
  if (!description) throw new Error(`${file}: frontmatter has no description`);
  const unmarked = servedLinks(withoutMarkers(body, file));
  const served = normalizeText(`---\nname: ${name}\ndescription: ${description}\n---\n\n${unmarked}`);
  return provideSkill(MCP_SERVER, name, served, path.join(MCP_SERVER.outputDir, name, "SKILL.md"));
}

function report(at, current, content) {
  const before = current === null ? [] : current.split("\n");
  const after = content.split("\n");
  const length = Math.max(before.length, after.length);
  const lines = [];
  for (let index = 0; index < length; index += 1)
    if (before[index] !== after[index])
      lines.push(`  ${index + 1}: has ${JSON.stringify(before[index])}, wants ${JSON.stringify(after[index])}`);
  return [`${at}: differs from the canonical skill`, ...lines.slice(0, 20)].join("\n");
}

async function canonicalSkill(root, name) {
  const source = path.join(root, "skills", name, "SKILL.md");
  if (!existsSync(source)) throw new Error(`missing canonical skill ${path.relative(root, source)}`);
  return readFile(source, "utf8");
}

async function driftOf(root, outputDir, name, content) {
  const target = path.join(root, outputDir, name, "SKILL.md");
  const current = existsSync(target) ? await readFile(target, "utf8") : null;
  return current === content ? [] : [{ target, current, content }];
}

async function unexpectedFiles(root, outputDir) {
  const directory = path.join(root, outputDir);
  if (!existsSync(directory)) return [];
  const expected = new Set(SKILLS.map((name) => path.join(directory, name, "SKILL.md")));
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !expected.has(file));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const drifted = [];
  for (const harness of HARNESSES) {
    const nativeNames = await nativeToolNames(options.root, harness);
    const map = toolNameMap(nativeNames);
    for (const name of SKILLS) {
      const content = await buildSkill(harness, name, await canonicalSkill(options.root, name), nativeNames, map);
      drifted.push(...(await driftOf(options.root, harness.outputDir, name, content)));
    }
  }
  for (const name of SKILLS) {
    const content = await buildServedSkill(name, await canonicalSkill(options.root, name));
    drifted.push(...(await driftOf(options.root, MCP_SERVER.outputDir, name, content)));
  }
  const unexpected = await unexpectedFiles(options.root, MCP_SERVER.outputDir);
  if (options.check) {
    for (const file of unexpected)
      console.error(
        `${path.relative(options.root, file)}: the ${MCP_SERVER.label} would serve a file no skill generates`,
      );
    for (const entry of drifted)
      console.error(report(path.relative(options.root, entry.target), entry.current, entry.content));
    if (drifted.length > 0 || unexpected.length > 0) {
      console.error("build-harness-skills: run `bun run skills:build` and commit the result");
      process.exitCode = 1;
      return;
    }
    console.log("build-harness-skills: every harness copy matches the canonical skills");
    return;
  }
  for (const entry of drifted) {
    await mkdir(path.dirname(entry.target), { recursive: true });
    await writeFile(entry.target, entry.content);
    console.log(`build-harness-skills: wrote ${path.relative(options.root, entry.target)}`);
  }
  for (const file of unexpected) {
    await rm(file);
    console.log(`build-harness-skills: removed ${path.relative(options.root, file)}`);
  }
  if (drifted.length + unexpected.length === 0) console.log("build-harness-skills: every harness copy already matches");
}

await main();
