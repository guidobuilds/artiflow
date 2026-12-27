import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../.github/workflows/nightly.yml", import.meta.url)), "utf8");

function job(name: string): string {
  const block = source.split(/^(?= {2}[a-z]+:$)/m).find((part) => part.startsWith(`  ${name}:\n`));
  assert.ok(block, `nightly.yml has no ${name} job`);
  return block;
}

function compareScript(): string {
  const block = /\n {8}run: \|\n((?: {10}.*\n)+)/.exec(job("changes"))?.[1];
  assert.ok(block, "the changes job has no script");
  return block.replace(/^ {10}/gm, "");
}

function compare(event: string, lookup: { sha?: string; status?: number }) {
  const dir = mkdtempSync(path.join(tmpdir(), "nightly-ci-"));
  try {
    const gh = path.join(dir, "gh");
    const calls = path.join(dir, "calls");
    const output = path.join(dir, "output");
    writeFileSync(
      gh,
      `#!/bin/sh\nprintf '%s ' "$@" > "${calls}"\nprintf '%s\\n' "${lookup.sha ?? ""}"\nexit ${lookup.status ?? 0}\n`,
    );
    chmodSync(gh, 0o755);
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-e", "-c", compareScript()], {
      encoding: "utf8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        GITHUB_EVENT_NAME: event,
        GITHUB_SHA: "current",
        GITHUB_OUTPUT: output,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return {
      output: readFileSync(output, "utf8"),
      stdout: result.stdout,
      calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a scheduled run skips a commit that already passed on main", () => {
  const result = compare("schedule", { sha: "current" });
  assert.equal(result.output, "run=false\n");
  assert.match(result.calls, /--workflow nightly\.yml --branch main --status success --limit 1 /);
});

test("a scheduled run repeats a commit that has not passed", () => {
  assert.equal(compare("schedule", { sha: "older" }).output, "run=true\n");
});

test("a scheduled run runs everything without a previous success", () => {
  assert.equal(compare("schedule", {}).output, "run=true\n");
});

test("a scheduled run runs everything when the lookup fails", () => {
  const result = compare("schedule", { sha: "current", status: 1 });
  assert.equal(result.output, "run=true\n");
  assert.match(result.stdout, /::warning::/);
});

test("a manual run runs everything without a lookup", () => {
  const result = compare("workflow_dispatch", { sha: "current" });
  assert.equal(result.output, "run=true\n");
  assert.equal(result.calls, "");
});

test("only the heavy jobs wait for the comparison", () => {
  for (const name of ["unit", "integration", "budgets", "images"]) {
    assert.match(job(name), /^ {4}needs: changes$/m, name);
    assert.match(job(name), /^ {4}if: \$\{\{ !cancelled\(\) && needs\.changes\.outputs\.run != 'false' \}\}$/m, name);
  }
  assert.doesNotMatch(job("audit"), /^ {4}(needs|if):/m);
  assert.match(job("changes"), /^ {4}permissions:\n {6}actions: read$/m);
});
