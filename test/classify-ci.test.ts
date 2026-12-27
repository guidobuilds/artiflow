import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const classifier = path.join(repoRoot, "scripts/classify-ci-changes.mjs");
const workflow = readFileSync(path.join(repoRoot, ".github/workflows/verify.yml"), "utf8");

const PAGE = "apps/web/src/content/docs/docs/use/pages.md";
const SHOT = "apps/web/src/assets/docs/library.png";
const QUICKSTART = "apps/web/src/content/docs/docs/developers/mcp-quickstart.md";
const CODE = "apps/api/src/server.ts";
const DOCS_ONLY = "docs_only=true\n";
const FULL = "docs_only=false\n";

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "user.name=ci", "-c", "user.email=ci@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
}

function write(root: string, file: string, content: string) {
  mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
}

function run(cwd: string, event: string) {
  const output = path.join(cwd, ".git", "ci-output");
  writeFileSync(output, "");
  const result = spawnSync("node", [classifier], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  return { output: readFileSync(output, "utf8"), stdout: result.stdout };
}

function classify(change: (root: string) => void, event = "pull_request") {
  const root = mkdtempSync(path.join(tmpdir(), "classify-ci-"));
  try {
    git(root, "init", "--quiet", "--initial-branch=main");
    for (const file of [PAGE, SHOT, QUICKSTART, CODE]) write(root, file, `${file}\n`.repeat(5));
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "-m", "base");
    git(root, "switch", "--quiet", "-c", "pr");
    change(root);
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--allow-empty", "-m", "change");
    git(root, "switch", "--quiet", "main");
    write(root, "main-only/moved.ts", "main moved\n");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "-m", "main moves");
    git(root, "merge", "--quiet", "--no-ff", "--no-edit", "pr");
    return run(root, event);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("documentation changes are documentation-only", () => {
  for (const file of [PAGE, SHOT, "README.md", "CONTRIBUTING.md", "SECURITY.md"]) {
    assert.equal(classify((root) => write(root, file, "new\n")).output, DOCS_ONLY, file);
  }
  assert.equal(classify((root) => write(root, "apps/web/src/content/docs/docs/new.mdx", "new\n")).output, DOCS_ONLY);
});

test("any other or unknown path runs everything, alone or beside documentation", () => {
  const paths = [
    CODE,
    QUICKSTART,
    "unknown.md",
    "docs/notes.md",
    "apps/web/README.md",
    "apps/web/package.json",
    "apps/web/public/openapi.json",
    "apps/web/src/content.config.ts",
    "apps/web/src/content/docs/docs/component.ts",
    "skills/using-artiflow/SKILL.md",
    "plugins/opencode/README.md",
    "packages/mcp-server/skills/using-artiflow/SKILL.md",
    "test/fixtures/docs/links.md",
    ".github/workflows/verify.yml",
    "docker/web.Dockerfile",
    "brand/BRAND.md",
  ];
  for (const file of paths) {
    assert.equal(classify((root) => write(root, file, "new\n")).output, FULL, file);
    const mixed = classify((root) => {
      write(root, PAGE, "new\n");
      write(root, file, "new\n");
    });
    assert.equal(mixed.output, FULL, `${file} with documentation`);
  }
});

test("deletions are classified by the deleted path", () => {
  assert.equal(classify((root) => rmSync(path.join(root, PAGE))).output, DOCS_ONLY);
  assert.equal(classify((root) => rmSync(path.join(root, CODE))).output, FULL);
  assert.equal(classify((root) => rmSync(path.join(root, QUICKSTART))).output, FULL);
});

test("a rename across the documentation boundary runs everything", () => {
  const rename = (from: string, to: string) => (root: string) => {
    mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
    git(root, "mv", from, to);
  };
  assert.equal(classify(rename(CODE, "apps/web/src/content/docs/docs/server.md")).output, FULL);
  assert.equal(classify(rename(PAGE, "apps/api/src/pages.md")).output, FULL);
  assert.equal(classify(rename(PAGE, "apps/web/src/content/docs/docs/moved.md")).output, DOCS_ONLY);
});

test("a pull request with no changed path runs everything", () => {
  assert.equal(classify(() => {}).output, FULL);
});

test("events other than a pull request run everything", () => {
  for (const event of ["push", "workflow_dispatch", "workflow_call", "schedule"]) {
    assert.equal(classify((root) => write(root, PAGE, "new\n"), event).output, FULL, event);
  }
});

test("a failed lookup runs everything and says so", () => {
  const root = mkdtempSync(path.join(tmpdir(), "classify-ci-"));
  try {
    git(root, "init", "--quiet", "--initial-branch=main");
    write(root, PAGE, "page\n");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "-m", "not a merge");
    const result = run(root, "pull_request");
    assert.equal(result.output, FULL);
    assert.match(result.stdout, /::warning::/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no page that only the heavy jobs read counts as documentation", async () => {
  const { isDocsPath } = (await import(classifier)) as { isDocsPath: (file: string) => boolean };
  const files = [
    ...readdirSync(path.join(repoRoot, "test"))
      .filter((file) => file.endsWith(".integration.ts"))
      .map((file) => `test/${file}`),
    ...readdirSync(path.join(repoRoot, "apps/dashboard/e2e"), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => `apps/dashboard/e2e/${file}`),
  ];
  const cited = files.flatMap((file) =>
    [
      ...readFileSync(path.join(repoRoot, file), "utf8").matchAll(
        /apps\/web\/src\/(?:content|assets)\/docs\/[\w./-]+\.\w+|(?<=["'`](?:\.\.\/)+)(?:README|CONTRIBUTING|SECURITY)\.md/g,
      ),
    ].map((match) => match[0]),
  );
  assert.ok(cited.includes(QUICKSTART), "the scan no longer finds the page it is known to need");
  for (const page of cited) assert.equal(isDocsPath(page), false, `${page} is read by a skippable job`);
});

function job(name: string): string {
  const block = workflow.split(/^(?= {2}[a-z0-9-]+:$)/m).find((part) => part.startsWith(`  ${name}:\n`));
  assert.ok(block, `verify.yml has no ${name} job`);
  return block;
}

test("the integration check accepts only success or the intended skip", () => {
  const block = /\n {8}run: \|\n((?: {10}.*\n)+)/.exec(job("integration"))?.[1];
  assert.ok(block, "the integration job has no script");
  const script = block.replace(/^ {10}/gm, "");
  const results = ["success", "failure", "cancelled", "skipped", ""];
  for (const RESULT of results) {
    for (const CHANGES of results) {
      for (const DOCS_ONLY of ["true", "false", ""]) {
        const { status } = spawnSync("bash", ["-e", "-c", script], {
          env: { PATH: process.env.PATH ?? "", RESULT, CHANGES, DOCS_ONLY },
        });
        const passes = RESULT === "success" || (RESULT === "skipped" && CHANGES === "success" && DOCS_ONLY === "true");
        assert.equal(status === 0, passes, `${RESULT}/${CHANGES}/${DOCS_ONLY}`);
      }
    }
  }
});

test("the heavy jobs skip only for a documentation-only change", () => {
  for (const name of ["integration-shard", "images"]) {
    assert.match(job(name), /^ {4}needs: changes$/m, name);
    assert.match(
      job(name),
      /^ {4}if: >-\n {6}\$\{\{ !cancelled\(\) && !github\.event\.pull_request\.draft &&\n {6}needs\.changes\.outputs\.docs_only != 'true' \}\}$/m,
      name,
    );
  }
  assert.match(job("integration"), /^ {4}if: \$\{\{ always\(\) && !github\.event\.pull_request\.draft \}\}$/m);
  for (const name of ["verify", "opencode-plugin", "measures"]) assert.doesNotMatch(job(name), /needs|docs_only/, name);
  assert.doesNotMatch(workflow, /^\s+paths(-ignore)?:/m);
});

test("both e2e checks always report, and skip their steps for documentation", () => {
  const e2e = job("e2e");
  assert.match(e2e, /^ {4}name: e2e \(dashboard, Playwright\)$/m);
  assert.match(e2e, /^ {8}shard: \[1\/2, 2\/2\]$/m);
  assert.match(e2e, /^ {4}if: \$\{\{ !cancelled\(\) && !github\.event\.pull_request\.draft \}\}$/m);
  const [notice, ...steps] = e2e.split(/^(?= {6}- )/m).slice(1);
  assert.match(notice ?? "", /if: needs\.changes\.outputs\.docs_only == 'true'/);
  for (const step of steps) {
    if (step.includes("if: ${{ failure() }}")) continue;
    assert.match(step, /^ {8}if: needs\.changes\.outputs\.docs_only != 'true'$/m, step);
  }
});
