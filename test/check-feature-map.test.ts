import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const checker = path.join(repoRoot, "scripts/check-feature-map.mjs");

function runChecker(root: string) {
  return spawnSync(process.execPath, [checker, "--root", root], { cwd: repoRoot, encoding: "utf8" });
}

const ROUTER = [
  'const a = createRoute({ path: "/" });',
  'const b = createRoute({ path: "/library" });',
  'const c = createRoute({ path: "/deck/$artifactId" });',
  "",
].join("\n");

const INDEX = [
  "# Map",
  "",
  "## Features",
  "",
  "- [Library](./library.md) covers the list.",
  "",
  "## Not mapped yet",
  "",
  "- `/deck/$artifactId` has no recipe yet.",
  "",
].join("\n");

async function writeFixture(root: string, files: Record<string, string>) {
  const all = {
    "apps/dashboard/src/router.tsx": ROUTER,
    "skills/verify-dashboard/features/README.md": INDEX,
    "skills/verify-dashboard/features/library.md": '---\nroutes: ["/", "/library"]\n---\n\n# Library\n',
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

test("check-feature-map accepts a map that covers every route or lists it as not mapped", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-feature-map-"));
  try {
    await writeFixture(fixture, {});
    const result = runChecker(fixture);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /3 routes, 2 mapped in 1 features, 1 listed as not mapped/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-feature-map fails when a router route has no recipe and is not listed", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-feature-map-"));
  try {
    await writeFixture(fixture, {
      "apps/dashboard/src/router.tsx": `${ROUTER}const d = createRoute({ path: "/new-screen" });\n`,
    });
    const result = runChecker(fixture);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /route \/new-screen has no recipe and is not in Not mapped yet/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-feature-map fails on a claimed route the router does not declare", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-feature-map-"));
  try {
    await writeFixture(fixture, {
      "skills/verify-dashboard/features/library.md": '---\nroutes: ["/", "/library", "/ghost"]\n---\n\n# Library\n',
    });
    const result = runChecker(fixture);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /claims a route the dashboard router does not declare: \/ghost/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-feature-map fails on a feature file missing from the index and an index link with no file", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-feature-map-"));
  try {
    await writeFixture(fixture, {
      "skills/verify-dashboard/features/canvas.md": "---\nroutes: []\n---\n\n# Canvas\n",
      "skills/verify-dashboard/features/README.md": INDEX.replace(
        "- [Library](./library.md)",
        "- [Library](./library.md)\n- [Canvas](./canvas.md)\n- [Gone](./gone.md)",
      ),
    });
    const result = runChecker(fixture);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /canvas\.md is not linked from|the index links a feature file that does not exist: gone\.md/,
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
