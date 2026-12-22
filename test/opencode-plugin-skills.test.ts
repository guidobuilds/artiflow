import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HOWTO_LINK_POLICY, HOWTO_TOPICS } from "@artiflow/mcp-server/howto-topics";
import plugin from "../plugins/opencode/src/index.ts";
import { skillFilePath } from "../plugins/opencode/src/skill-files.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const entry = new URL("../plugins/opencode/src/index.ts", import.meta.url);
const packageRoot = fileURLToPath(new URL("../plugins/opencode", import.meta.url));
const rootSkill = (name: string) => new URL(`../skills/${name}/SKILL.md`, import.meta.url);
const pluginSkill = (name: string) => join(packageRoot, "skills", name, "SKILL.md");

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const generator = join(repositoryRoot, "scripts", "build-harness-skills.mjs");

const SKILLS = ["creating-artifacts", "designing-artifacts", "using-artiflow", "opencode-large-artifacts"];
const NATIVE_TOOLS = [
  ...toolDefinitions.map((definition) => `artiflow_${definition.name}`),
  "artiflow_howto",
  "artiflow_viewer_url",
];
const UNSERVED = ["artiflow_update_metadata", "artiflow_start_upload", "artiflow_put_chunk", "artiflow_commit"];

async function withInstanceUrl(body: () => Promise<void>) {
  const saved = process.env.ARTIFLOW_URL;
  process.env.ARTIFLOW_URL = "https://artiflow.example";
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env.ARTIFLOW_URL;
    else process.env.ARTIFLOW_URL = saved;
  }
}

function harness() {
  const stored = new Map<string, unknown>();
  const skills: {
    id: string;
    name: string;
    description?: string;
    path: string;
    content: string;
  }[] = [];
  const registration = { dispose: async () => {}, events: { emit: async () => {} } };
  const ctx = {
    options: {},
    storage: {
      get: async (key: string) => stored.get(key),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    },
    rpc: { register: async () => registration },
    command: { transform: async () => registration },
    skill: {
      transform: async (callback: (editor: { add: (value: (typeof skills)[number]) => void }) => void) => {
        callback({ add: (value) => skills.push(value) });
        return registration;
      },
    },
    tool: {
      transform: async (
        callback: (editor: { namespace: (value: unknown) => void; add: (value: unknown) => void }) => void,
      ) => {
        callback({ namespace: () => {}, add: () => {} });
        return registration;
      },
    },
    session: { synthetic: async () => ({}) },
  };
  return { ctx, skills };
}

async function registeredSkills() {
  const { ctx, skills } = harness();
  let captured: typeof skills = [];
  await withInstanceUrl(async () => {
    ctx.skill.transform = async (callback) => {
      callback({ add: (value) => skills.push(value) });
      captured = skills;
      return { dispose: async () => {}, events: { emit: async () => {} } };
    };
    await plugin.setup(ctx as never);
  });
  return captured;
}

test("the server registers one plugin-scoped skill per bundled skill directory", async () => {
  const skills = await registeredSkills();
  assert.deepEqual(
    skills.map((skill) => skill.id),
    SKILLS.map((name) => `artiflow:${name}`),
  );
  assert.deepEqual(
    skills.map((skill) => skill.name),
    SKILLS,
  );
  for (const skill of skills) {
    assert.equal(skill.path, pluginSkill(skill.name), `${skill.name} must resolve inside the plugin package`);
    assert.equal(skill.content, readFileSync(pluginSkill(skill.name), "utf8"));
    assert.equal(skill.description, skill.content.match(/^description: (.+)$/m)?.[1]);
    assert.ok(skill.description && skill.description.length > 0, `${skill.name} has no frontmatter description`);
  }
});

for (const name of SKILLS) {
  test(`registered ${name} carries no MCP instructions`, () => {
    const content = readFileSync(pluginSkill(name), "utf8");
    assert.doesNotMatch(
      content,
      /\bartifact_(write|commit|get|get_markdown|edit_lines|start_upload|put_chunk|list_comments|add_comment|reply_comment|resolve_comment|unresolve_comment|update_metadata)\b/,
      `${name} still names MCP tools`,
    );
    assert.doesNotMatch(content, /\bMCP\b/, `${name} still mentions MCP`);
    assert.doesNotMatch(content, /ui:\/\//, `${name} still points at an MCP Apps resource`);
    for (const tool of UNSERVED) assert.ok(!content.includes(tool), `${name} names unserved tool ${tool}`);
    assert.doesNotMatch(content, /staged upload/i, `${name} still describes the staged upload flow`);
  });

  test(`registered ${name} only names tools the plugin actually exposes`, () => {
    const content = readFileSync(pluginSkill(name), "utf8");
    const named = [...content.matchAll(/artiflow_[a-z][a-z0-9_]*/g)].map((match) => match[0]);
    assert.ok(named.length > 0, `${name} names no native tool`);
    assert.deepEqual(
      [...new Set(named)].filter((tool) => !NATIVE_TOOLS.includes(tool)),
      [],
      `${name} names a tool the plugin does not expose`,
    );
  });
}

for (const [name, expected] of [
  ["creating-artifacts", NATIVE_TOOLS],
  [
    "designing-artifacts",
    [
      "artiflow_howto",
      "artiflow_write",
      "artiflow_scene_outline",
      "artiflow_scene_apply",
      "artiflow_scene_read",
      "artiflow_scene_system",
      "artiflow_generation_start",
      "artiflow_generation_update",
    ],
  ],
  ["using-artiflow", NATIVE_TOOLS],
  ["opencode-large-artifacts", ["artiflow_write", "artiflow_write_file", "artiflow_viewer_url"]],
] as const)
  test(`registered ${name} documents its native tools`, () => {
    const content = readFileSync(pluginSkill(name), "utf8");
    for (const tool of expected) assert.ok(content.includes(tool), `${name} does not name ${tool}`);
  });

function runGenerator(...args: string[]) {
  return spawnSync("node", [generator, ...args], { cwd: repositoryRoot, encoding: "utf8" });
}

test("the generated plugin skills say the plugin opens created artifacts and never delegates to the agent", () => {
  for (const name of ["creating-artifacts", "designing-artifacts", "using-artiflow"]) {
    const content = readFileSync(pluginSkill(name), "utf8");
    assert.match(content, /plugin opens created Artiflow artifacts/i);
    assert.match(content, /never delegates opening to you/i);
    assert.match(content, /Never open an Artiflow link yourself in the plugin/i);
    assert.ok(!content.includes(HOWTO_LINK_POLICY.mcp), `${name} carries no MCP link-opening policy`);
    assert.ok(
      !content.includes("unless the client is known to have already opened it"),
      `${name} leaves opening to the plugin`,
    );
    assert.ok(
      !content.includes("through the environment capability"),
      `${name} never tells a plugin agent to open a link`,
    );
  }
  const large = readFileSync(pluginSkill("opencode-large-artifacts"), "utf8");
  assert.match(large, /never starts\s+with `artiflow_write` or `artiflow_write_file`/i);
  assert.match(large, /whatever its size/i);
  assert.match(large, /artiflow_generation_start/);
  assert.match(large, /Markdown is only the exchange projection/i);
});

test("the committed plugin copies match what the generator writes today", () => {
  const result = runGenerator("--check");
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /every harness copy matches the canonical skills/);
});

test("the generator refuses a plugin copy that drifted from the canonical skill", async () => {
  const target = pluginSkill("creating-artifacts");
  const original = readFileSync(target, "utf8");
  try {
    await writeFile(target, `${original}\nhand edit that never went through the generator\n`);
    const result = runGenerator("--check");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /differs from the canonical skill/);
    assert.match(result.stderr, /run `bun run skills:build` and commit the result/);
  } finally {
    await writeFile(target, original);
  }
  assert.equal(runGenerator("--check").status, 0, "the generator restores a clean tree");
});

test("the generator refuses an unmarked canonical passage that only one surface may serve", async () => {
  const source = rootSkill("creating-artifacts");
  const original = readFileSync(source, "utf8");
  try {
    await writeFile(source, `${original}\nUploads stage chunks over MCP before the commit.\n`);
    const result = runGenerator("--check");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /the OpenCode plugin copy would keep harness-only text/);
    assert.match(result.stderr, /mark it with <!-- harness:mcp-only -->/);
  } finally {
    await writeFile(source, original);
  }
  assert.equal(runGenerator("--check").status, 0, "the generator restores a clean tree");
});

test("a tool the plugin serves under the same name is still renamed in the plugin copies", () => {
  const copy = readFileSync(pluginSkill("creating-artifacts"), "utf8");
  for (const name of ["scene_outline", "scene_apply"]) {
    assert.ok(copy.includes(`artiflow_${name}`), `the plugin copy names ${name} the way the plugin serves it`);
    assert.doesNotMatch(copy, new RegExp(`\\b${name}\\b`), `${name} never leaks into the copy unrenamed`);
  }
});

test("the canonical root skills keep their MCP-consumer content untouched", () => {
  for (const name of ["creating-artifacts", "using-artiflow"]) {
    const canonical = readFileSync(rootSkill(name), "utf8");
    for (const marker of [
      "artifact_get",
      "document_read",
      "document_apply",
      "artifact_start_upload",
      "artifact_put_chunk",
      "artifact_commit",
    ])
      assert.ok(canonical.includes(marker), `root skill ${name} lost its MCP consumer content: ${marker}`);
    assert.notEqual(canonical, readFileSync(pluginSkill(name), "utf8"), `${name} is a plugin-scoped adaptation`);
    assert.match(canonical, /\bMCP\b/, `root skill ${name} is still written for MCP consumers`);
  }
  assert.match(
    HOWTO_TOPICS.find((topic) => topic.id === "artifacts")?.body ?? "",
    /ui:\/\/artiflow\/artifact-viewer/,
    "the canonical creation skill moved its MCP Apps resource into the howto topic that carries it",
  );
});

for (const name of ["creating-artifacts", "using-artiflow"])
  test(`the plugin package resolves ${name} without reaching for the repository skills`, () => {
    const path = skillFilePath(entry, name);
    assert.equal(path, join(packageRoot, "skills", name, "SKILL.md"));
    assert.equal(skillFilePath(fileURLToPath(entry), name), path);
    assert.ok(existsSync(path));
    assert.ok(!readFileSync(path).equals(readFileSync(rootSkill(name))));
  });

async function temporaryLayout(local: boolean): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "artiflow-skills-layout-"));
  const module = join(root, "plugins/opencode/src/index.ts");
  await mkdir(dirname(module), { recursive: true });
  await writeFile(module, "");
  await writeFile(join(root, "plugins/opencode/package.json"), "{}");
  await mkdir(join(root, "skills/using-artiflow"), { recursive: true });
  await writeFile(join(root, "skills/using-artiflow/SKILL.md"), "# repository root skill\n");
  if (local) {
    const staged = join(root, "plugins/opencode/skills/using-artiflow");
    await mkdir(staged, { recursive: true });
    await writeFile(join(staged, "SKILL.md"), readFileSync(pluginSkill("using-artiflow")));
  }
  return root;
}

test("a package-local skill ships with the tarball and is the only resolved source", async () => {
  const root = await temporaryLayout(true);
  try {
    const path = skillFilePath(join(root, "plugins/opencode/src/index.ts"), "using-artiflow");
    assert.equal(path, join(root, "plugins/opencode/skills/using-artiflow/SKILL.md"));
    assert.ok(readFileSync(path).equals(readFileSync(pluginSkill("using-artiflow"))));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a package without its own skill file never falls back to the repository root skills", async () => {
  const root = await temporaryLayout(false);
  try {
    const packageDirectory = join(root, "plugins/opencode");
    assert.throws(() => skillFilePath(join(packageDirectory, "src/index.ts"), "using-artiflow"), {
      message: `Artiflow skill using-artiflow: expected plugin skill file not found: ${join(packageDirectory, "skills/using-artiflow/SKILL.md")}`,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing skill file is a clear error naming its plugin path", async () => {
  const root = await temporaryLayout(false);
  try {
    const packageDirectory = join(root, "plugins/opencode");
    assert.throws(() => skillFilePath(join(packageDirectory, "src/index.ts"), "missing-skill"), {
      message: `Artiflow skill missing-skill: expected plugin skill file not found: ${join(packageDirectory, "skills/missing-skill/SKILL.md")}`,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
