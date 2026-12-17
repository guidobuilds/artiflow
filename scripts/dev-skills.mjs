#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SKILLS_DIR = "skills";
const BUILD_SCRIPT = "scripts/build-harness-skills.mjs";
const HARNESSES = {
  claude: [".claude/skills"],
  opencode: [".opencode/skills"],
  pi: [".pi/skills"],
  agents: [".agents/skills"],
};
const HARNESS_IDS = Object.keys(HARNESSES);
const PACKAGED_PATTERN = /const SKILLS = \[([^\]]*)\]/;
const USAGE =
  "usage: node scripts/dev-skills.mjs [--agents all|claude|opencode|pi|agents] [--check] [--remove] [--root <dir>]";

function fail(message) {
  console.error(`dev-skills: ${message}`);
  process.exit(2);
}

function resolveRoot(argv) {
  const flag = argv.indexOf("--root");
  if (flag === -1) return SCRIPT_ROOT;
  const directory = argv[flag + 1];
  if (!directory) fail("--root requires a directory");
  return path.resolve(directory);
}

function option(argv, flag) {
  return argv.includes(flag);
}

function agentValues(argv) {
  const values = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--agents") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) fail(`--agents needs a value; ${USAGE}`);
      values.push(value);
      index += 1;
    } else if (arg.startsWith("--agents=")) values.push(arg.slice("--agents=".length));
  }
  return values;
}

function selectedHarnesses(argv) {
  const values = agentValues(argv);
  if (values.length === 0) return HARNESS_IDS;
  const chosen = new Set();
  for (const value of values) {
    for (const part of value.split(",").map((entry) => entry.trim())) {
      if (part === "") continue;
      if (part === "all") {
        for (const id of HARNESS_IDS) chosen.add(id);
        continue;
      }
      if (HARNESSES[part] === undefined) fail(`unknown harness "${part}"; ${USAGE}`);
      chosen.add(part);
    }
  }
  if (chosen.size === 0) fail(`--agents needs at least one harness; ${USAGE}`);
  return HARNESS_IDS.filter((id) => chosen.has(id));
}

function packagedSkills(root) {
  const file = path.join(root, BUILD_SCRIPT);
  if (!fs.existsSync(file)) fail(`missing ${BUILD_SCRIPT}`);
  const match = PACKAGED_PATTERN.exec(fs.readFileSync(file, "utf8"));
  if (match === null) fail(`no SKILLS list in ${BUILD_SCRIPT}`);
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]));
}

function repositorySkills(root) {
  const dir = path.join(root, SKILLS_DIR);
  if (!fs.existsSync(dir)) fail(`missing ${SKILLS_DIR}`);
  const packaged = packagedSkills(root);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !packaged.has(entry.name))
    .filter((entry) => fs.existsSync(path.join(dir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function linkPlan(root, harnessIds) {
  const skills = repositorySkills(root);
  const targets = harnessIds.flatMap((id) => HARNESSES[id] ?? []);
  const plan = [];
  for (const target of targets) {
    for (const skill of skills) {
      const linkPath = path.join(root, target, skill);
      const relative = path.relative(path.dirname(linkPath), path.join(root, SKILLS_DIR, skill));
      plan.push({ target, skill, linkPath, relative });
    }
  }
  return { plan, targetCount: targets.length };
}

function currentLink(linkPath) {
  try {
    return fs.lstatSync(linkPath).isSymbolicLink() ? fs.readlinkSync(linkPath) : null;
  } catch {
    return null;
  }
}

function install(root, harnessIds) {
  const { plan, targetCount } = linkPlan(root, harnessIds);
  const linked = [];
  const kept = [];
  for (const entry of plan) {
    const existing = currentLink(entry.linkPath);
    if (existing === entry.relative) {
      kept.push(entry);
      continue;
    }
    if (fs.existsSync(entry.linkPath) || existing !== null) {
      fail(`${path.relative(root, entry.linkPath)} exists and is not this checkout's link; run --remove first`);
    }
    fs.mkdirSync(path.dirname(entry.linkPath), { recursive: true });
    fs.symlinkSync(entry.relative, entry.linkPath);
    linked.push(entry);
  }
  for (const entry of linked) console.log(`linked ${entry.target}/${entry.skill} -> ${entry.relative}`);
  console.log(
    `dev-skills: ${plan.length} links in place across ${targetCount} harness directories for ${harnessIds.join(", ")} (${linked.length} new, ${kept.length} already linked)`,
  );
}

function check(root, harnessIds) {
  const { plan } = linkPlan(root, harnessIds);
  const broken = [];
  for (const entry of plan) {
    const existing = currentLink(entry.linkPath);
    if (existing !== entry.relative) broken.push(entry);
  }
  if (broken.length > 0) {
    for (const entry of broken) console.error(`dev-skills: missing link ${entry.target}/${entry.skill}`);
    console.error(`dev-skills: run \`bun run skills:dev\` to install the development skills`);
    process.exit(1);
  }
  console.log(`dev-skills: ${plan.length} links in place`);
}

function remove(root, harnessIds) {
  const { plan } = linkPlan(root, harnessIds);
  let removed = 0;
  for (const entry of plan) {
    if (currentLink(entry.linkPath) === entry.relative) {
      fs.unlinkSync(entry.linkPath);
      removed += 1;
    }
  }
  for (const target of harnessIds.flatMap((id) => HARNESSES[id] ?? [])) {
    const dir = path.join(root, target);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
  console.log(`dev-skills: removed ${removed} links`);
}

const argv = process.argv.slice(2);
if (option(argv, "--help") || option(argv, "-h")) {
  console.log(USAGE);
  process.exit(0);
}
const root = resolveRoot(argv);
const harnessIds = selectedHarnesses(argv);
if (option(argv, "--remove")) remove(root, harnessIds);
else if (option(argv, "--check")) check(root, harnessIds);
else install(root, harnessIds);
