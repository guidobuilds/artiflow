import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const installer = path.join(repoRoot, "scripts/dev-skills.mjs");

function runInstaller(root: string, extra: string[] = []) {
  return spawnSync(process.execPath, [installer, "--root", root, ...extra], { cwd: repoRoot, encoding: "utf8" });
}

async function writeFixture(root: string) {
  const files: Record<string, string> = {
    "scripts/build-harness-skills.mjs": 'const SKILLS = ["packaged"];\n',
    "skills/packaged/SKILL.md": "# Packaged\n",
    "skills/repo-skill/SKILL.md": "# Repo skill\n",
  };
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

test("dev-skills links only the repository-only skills into each harness directory", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-dev-skills-"));
  try {
    await writeFixture(fixture);
    const installed = runInstaller(fixture);
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /4 links in place across 4 harness directories for claude, opencode, pi, agents/);
    for (const target of [".claude/skills", ".opencode/skills", ".agents/skills", ".pi/skills"]) {
      const link = path.join(fixture, target, "repo-skill");
      assert.equal((await lstat(link)).isSymbolicLink(), true);
      assert.equal(await readlink(link), "../../skills/repo-skill");
      await assert.rejects(lstat(path.join(fixture, target, "packaged")));
    }
    assert.equal(runInstaller(fixture).status, 0);
    const checked = runInstaller(fixture, ["--check"]);
    assert.equal(checked.status, 0, checked.stderr);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("dev-skills --check fails on a missing link and --remove deletes the links", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-dev-skills-"));
  try {
    await writeFixture(fixture);
    assert.equal(runInstaller(fixture).status, 0);
    await rm(path.join(fixture, ".pi/skills/repo-skill"));
    const checked = runInstaller(fixture, ["--check"]);
    assert.equal(checked.status, 1);
    assert.match(checked.stderr, /missing link \.pi\/skills\/repo-skill/);
    const removed = runInstaller(fixture, ["--remove"]);
    assert.equal(removed.status, 0, removed.stderr);
    assert.match(removed.stdout, /removed 3 links/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("dev-skills --agents links only the named harnesses", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-dev-skills-"));
  try {
    await writeFixture(fixture);
    const claude = runInstaller(fixture, ["--agents", "claude"]);
    assert.equal(claude.status, 0, claude.stderr);
    assert.match(claude.stdout, /1 links in place across 1 harness directories for claude/);
    await lstat(path.join(fixture, ".claude/skills/repo-skill"));
    await assert.rejects(lstat(path.join(fixture, ".pi/skills/repo-skill")));

    const two = runInstaller(fixture, ["--agents=pi,opencode"]);
    assert.equal(two.status, 0, two.stderr);
    await lstat(path.join(fixture, ".pi/skills/repo-skill"));
    await lstat(path.join(fixture, ".opencode/skills/repo-skill"));
    await assert.rejects(lstat(path.join(fixture, ".agents/skills/repo-skill")));

    const all = runInstaller(fixture, ["--agents", "all"]);
    assert.equal(all.status, 0, all.stderr);
    await lstat(path.join(fixture, ".agents/skills/repo-skill"));

    const unknown = runInstaller(fixture, ["--agents", "cursor"]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown harness "cursor"/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("dev-skills refuses to replace a path that is not its link", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-dev-skills-"));
  try {
    await writeFixture(fixture);
    const dir = path.join(fixture, ".claude/skills/repo-skill");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "SKILL.md"), "# Local copy\n");
    const installed = runInstaller(fixture);
    assert.equal(installed.status, 2);
    assert.match(installed.stderr, /exists and is not this checkout's link/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
