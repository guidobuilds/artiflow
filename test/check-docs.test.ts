import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const checker = path.join(repoRoot, "scripts/check-docs.mjs");

function runChecker(root: string, extra: string[] = []) {
  return spawnSync(process.execPath, [checker, ...extra], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

const KINDS = `export const ARTIFACT_KINDS = ["html", "markdown", "canvas", "deck"] as const;\n`;
const TOOLS = `server.registerTool("artifact_get", { title: "Read" }, async () => {});\nserver.registerTool("artifact_write", { title: "Write" }, async () => {});\nfor (const operation of ["resolve", "unresolve"] as const) {\n  server.registerTool(\`artifact_\${operation}_comment\`, { title: operation }, async () => {});\n}\n`;

async function writeFixture(root: string, files: Record<string, string>) {
  const all = {
    "packages/domain/src/kinds.ts": KINDS,
    "packages/mcp-server/src/server.ts": TOOLS,
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

test("check-docs reports kind and tool contradictions and exits 1", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    await writeFixture(fixture, {
      "README.md": [
        "Thirteen tools for publishing.",
        "Artifacts of two kinds.",
        "Not available today: Canvas and other artifact kinds.",
        'Optional kind (`"html"` default or `"markdown"`).',
        "",
      ].join("\n"),
      "skills/using-artiflow/SKILL.md": "Eleven tools exist.\n",
    });
    const result = runChecker(fixture, ["--root", fixture]);
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    for (const snippet of [
      "README.md:1:",
      "states 13 MCP tools",
      "packages/mcp-server/src/server.ts",
      "README.md:2:",
      "states 2 artifact kinds",
      "packages/domain/src/kinds.ts",
      "README.md:3:",
      "not available",
      "README.md:4:",
      "omits canvas, deck",
      "skills/using-artiflow/SKILL.md:1:",
      "states 11 MCP tools",
      "Fix the doc from the source of truth",
      "Do not hardcode a count.",
    ]) {
      assert.ok(output.includes(snippet), `missing ${snippet} in:\n${output}`);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-docs accepts docs that match the source of truth", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    await writeFixture(fixture, {
      "README.md": [
        "Kind is `html` (the default), `markdown`, `canvas` or `deck`.",
        "See [the runbook](docs/runbook.md).",
        "",
      ].join("\n"),
      "docs/runbook.md": "The tools are registered in the server.\n",
    });
    const result = runChecker(fixture, ["--root", fixture]);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /check-docs: \d+ relative links/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-docs requires every site page to declare its quadrant, reader and next step", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    const page = (frontmatter: string, body = "Text.\n") => `---\ntitle: Page\n${frontmatter}---\n\n${body}`;
    await writeFixture(fixture, {
      "apps/web/src/page-meta.mjs":
        'export const QUADRANTS = { tutorial: "Tutorial" };\nexport const READERS = { operator: "Operators" };\n',
      "apps/web/src/content/docs/docs/ready.md": page(
        "quadrant: tutorial\nreader: operator\nnext:\n  link: /docs/ready/\n  label: Ready\n",
      ),
      "apps/web/src/content/docs/docs/bare.md": page(
        "quadrant: guide\n",
        "See [nowhere](/docs/nowhere/).\n\nOne idea — then another.\n",
      ),
    });
    const result = runChecker(fixture, ["--root", fixture]);
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    for (const snippet of [
      "apps/web/src/content/docs/docs/bare.md:1: declares no quadrant",
      "apps/web/src/content/docs/docs/bare.md:1: declares no reader",
      "apps/web/src/content/docs/docs/bare.md:1: declares no next step",
      "site link /docs/nowhere/ does not resolve to a page.",
      "apps/web/src/content/docs/docs/bare.md:8: uses an em dash",
    ]) {
      assert.ok(output.includes(snippet), `missing ${snippet} in:\n${output}`);
    }
    assert.ok(!output.includes("ready.md"), output);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-docs keeps technical terms and special punctuation off User pages", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    const page = (reader: string) =>
      `---\ntitle: Page\nquadrant: tutorial\nreader: ${reader}\nnext:\n  link: /docs/user/\n  label: User\n---\n\nA format 2 draft with DATABASE_URL.\n`;
    await writeFixture(fixture, {
      "apps/web/src/page-meta.mjs":
        'export const QUADRANTS = { tutorial: "Tutorial" };\nexport const READERS = { user: "People", developer: "Developers" };\n',
      "apps/web/src/content/docs/docs/user.md": `${page("user")}\nChoose Share\u2026 now.\n`,
      "apps/web/src/content/docs/docs/developer.md": page("developer"),
    });
    const result = runChecker(fixture, ["--root", fixture]);
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 1, output);
    for (const snippet of ["contains a format version", "contains an environment variable", 'uses "\u2026"']) {
      assert.ok(output.includes(snippet), `missing ${snippet} in:\n${output}`);
    }
    assert.ok(!output.includes("developer.md"), output);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("check-docs rejects a missing --root directory and exits 2", () => {
  const result = runChecker(repoRoot, ["--root"]);
  assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /--root requires a directory/);
});

test("check-docs passes on the current workspace", () => {
  const result = runChecker(repoRoot);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /\d+ kinds and \d+ tools/);
});
