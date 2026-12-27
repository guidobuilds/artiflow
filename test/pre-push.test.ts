import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const narrative = `export const value = 1; ${"/" + "/"} narrative\n`;
const clean = "export const value = 1;\n";
const zero = "0".repeat(40);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "pre-push-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = (command: string, args: string[], input = "") =>
    spawnSync(command, args, { cwd: dir, encoding: "utf8", env, input });
  const git = (...args: string[]) => {
    const result = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = async (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
    git("add", "-A");
    git("commit", "-qm", "change", "--allow-empty");
    return git("rev-parse", "HEAD");
  };
  await mkdir(path.join(dir, "scripts"));
  await mkdir(path.join(dir, ".githooks"));
  await copyFile(path.join(repoRoot, "scripts/check-comments.mjs"), path.join(dir, "scripts/check-comments.mjs"));
  await copyFile(path.join(repoRoot, ".githooks/pre-push"), path.join(dir, ".githooks/pre-push"));
  await chmod(path.join(dir, ".githooks/pre-push"), 0o755);
  await symlink(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"));
  git("init", "-qb", "main");
  git("config", "core.excludesFile", "/dev/null");
  await writeFile(path.join(dir, ".git/info/exclude"), "node_modules\n");
  const comments = () => run(process.execPath, ["scripts/check-comments.mjs", "--changed", "origin/main"]);
  const full = () => run(process.execPath, ["scripts/check-comments.mjs"]);
  const publish = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
  const hook = (input: string) => run("bash", [".githooks/pre-push"], input);
  return { dir, git, commit, comments, full, publish, hook };
}

test("--changed ignores untouched files and accepts an empty change set", async (t) => {
  const repo = await fixture(t);
  await repo.commit({ "old.ts": narrative });
  repo.publish();

  const empty = repo.comments();
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /in 0 file\(s\)/);

  await repo.commit({ "new.ts": clean, "notes.md": narrative });
  const added = repo.comments();
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /in 1 file\(s\)/);
  assert.equal(repo.full().status, 1);
});

test("--changed reads odd filenames and renames, and skips deletions", async (t) => {
  const repo = await fixture(t);
  await repo.commit({ "gone.ts": clean, "moved.ts": narrative });
  repo.publish();
  repo.git("rm", "-q", "gone.ts");
  repo.git("mv", "moved.ts", "renamed.ts");
  await repo.commit({ " sp ace.ts": narrative, "ñandú.ts": narrative, "-dash.ts": narrative });

  const result = repo.comments();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /4 disallowed comment/);
  for (const name of [" sp ace.ts", "ñandú.ts", "-dash.ts", "renamed.ts"]) {
    assert.ok(result.stderr.includes(name), name);
  }
});

test("--changed scans everything when the base cannot be resolved", async (t) => {
  const repo = await fixture(t);
  await repo.commit({ "old.ts": narrative });

  const result = repo.comments();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /scanning every tracked file/);
});

test("the hook skips a push that only deletes refs", async (t) => {
  const repo = await fixture(t);
  const sha = await repo.commit({});

  const result = repo.hook(`(delete) ${zero} refs/heads/gone ${sha}\n`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /nothing to check/);
});

test("the hook refuses a disallowed comment on a new branch, even next to a deletion", async (t) => {
  const repo = await fixture(t);
  await repo.commit({});
  repo.publish();
  repo.git("switch", "-qc", "topic");
  const sha = await repo.commit({ "bad.ts": narrative });

  const result = repo.hook(
    `(delete) ${zero} refs/heads/gone ${sha}\nrefs/heads/topic ${sha} refs/heads/topic ${zero}\n`,
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /failed:.*check-comments/);
  assert.match(result.stderr, /bad\.ts:1/);
});
