import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const measure = (): { label: string; steps: { name: string; requests: number; restarts: number }[] }[] => {
  const result = spawnSync(process.execPath, ["scripts/measure-artboard-previews.ts", "--json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as ReturnType<typeof measure>;
};

test("the measurement script counts no preview request for a moved artboard", () => {
  const [before, after] = measure();
  assert.ok(before !== undefined && after !== undefined);
  assert.equal(before.steps[0]?.requests, 30, "the design opens all thirty artboards");
  assert.equal(after.steps[0]?.requests, 30);
  assert.equal(before.steps[1]?.requests, 30, "the previous identity reloads every artboard on a save");
  assert.equal(before.steps[1]?.restarts, 30);
  assert.deepEqual(
    { requests: after.steps[1]?.requests, restarts: after.steps[1]?.restarts },
    { requests: 0, restarts: 0 },
    "moving one artboard asks for no preview and restarts no frame",
  );
});

test("the measurement script updates exactly the artboard whose content changed", () => {
  const [, after] = measure();
  assert.deepEqual(
    {
      html: after?.steps[3]?.requests,
      overrides: after?.steps[4]?.requests,
      system: after?.steps[5]?.requests,
    },
    { html: 1, overrides: 1, system: 30 },
  );
  assert.deepEqual(
    { held: after?.steps[6]?.requests, released: after?.steps[7]?.requests },
    { held: 0, released: 1 },
    "a change during a gesture waits for the release",
  );
});

test("the measurement script rejects an argument it does not know", () => {
  const result = spawnSync(process.execPath, ["scripts/measure-artboard-previews.ts", "--nope"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument --nope/);
});
