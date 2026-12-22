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
    "packages/mcp-server/src/tools/artifacts.ts": TOOLS,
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
      "packages/mcp-server/src/tools",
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

const MANIFEST = JSON.stringify({ scripts: { "check:docs": "node scripts/check-docs.mjs", dev: "node dev.mjs" } });

async function checkCitations(files: Record<string, string>) {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    await writeFixture(fixture, { "package.json": MANIFEST, ...files });
    const result = runChecker(fixture, ["--root", fixture]);
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

test("check-docs rejects a citation of a file that does not exist", async () => {
  const { status, output } = await checkCitations({
    "AGENTS.md": "Read `skills/gone/SKILL.md`.\n",
    "CONTRIBUTING.md": "Types live in `apps/api/src/db/client.ts:12`.\n",
    "README.md": "The parser is `document-blocks.ts`.\n\nThe page is `canvas/scene-gone.ts`.\n",
    "skills/developing/SKILL.md": "```text\nroute -> apps/api/src/gone.ts\n```\n\nSuites: `test/*.missing.ts`.\n",
    "docs/tilde.md": "~~~text\napps/api/src/gone-tilde.ts\n~~~\n",
  });
  assert.equal(status, 1, output);
  for (const snippet of [
    "AGENTS.md:1: cites skills/gone/SKILL.md, which does not exist",
    "CONTRIBUTING.md:1: cites apps/api/src/db/client.ts, which does not exist",
    "README.md:1: cites document-blocks.ts, which does not exist",
    "README.md:3: cites canvas/scene-gone.ts, which does not exist",
    "skills/developing/SKILL.md:2: cites apps/api/src/gone.ts, which does not exist",
    "docs/tilde.md:2: cites apps/api/src/gone-tilde.ts, which does not exist",
    "skills/developing/SKILL.md:5: cites test/*.missing.ts, which does not exist",
  ]) {
    assert.ok(output.includes(snippet), `missing ${snippet} in:\n${output}`);
  }
});

test("check-docs rejects a bun run command no manifest declares", async () => {
  const { status, output } = await checkCitations({
    "AGENTS.md": "Run `bun run check:gone` first.\n",
    "skills/developing/SKILL.md": "```sh\nbun run dev\nbun run nothing\n```\n",
  });
  assert.equal(status, 1, output);
  assert.match(output, /AGENTS\.md:1: cites bun run check:gone, which no package\.json declares/);
  assert.match(output, /skills\/developing\/SKILL\.md:3: cites bun run nothing, which no package\.json declares/);
  assert.ok(!output.includes("bun run dev,"), output);
});

test("check-docs accepts real files, globs, placeholders, generated output and declared commands", async () => {
  const { status, output } = await checkCitations({
    "AGENTS.md": "Run `bun run check:docs`, then `bun run\ndev`. We bun run and wait.\n",
    "README.md": [
      "`packages/domain/src/kinds.ts:1`, `kinds.ts`, `domain/src/kinds.ts`, `packages/domain/` and `k*.ts`.",
      "`packages/{domain,mcp-server}/src/*.ts`, `skills/<name>`, `apps/web/dist` and `.runtime/verify/env.sh`.",
      "Documented in the packages/skills docs. Only `.ts` files count.",
      "",
    ].join("\n"),
    "plugins/opencode/README.md": "Run `node scripts/pack.mjs` and `bun run prepack`.\n",
    "plugins/opencode/package.json": JSON.stringify({ scripts: { prepack: "node scripts/pack.mjs" } }),
    "plugins/opencode/node_modules/dep/README.md": "Run `bun run gone`.\n",
    "plugins/opencode/scripts/pack.mjs": "export const pack = 1;\n",
  });
  assert.equal(status, 0, output);
  assert.match(output, /cited paths and commands/);
});

test("check-docs exits 2 when it finds no tool names", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "artiflow-docs-"));
  try {
    await writeFixture(fixture, { "packages/mcp-server/src/tools/artifacts.ts": "export const none = 0;\n" });
    const result = runChecker(fixture, ["--root", fixture]);
    assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /could not read registerTool names from packages\/mcp-server\/src\/tools/);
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
