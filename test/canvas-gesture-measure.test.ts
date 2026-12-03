import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

type Step = {
  name: string;
  moves: number;
  rootCommits: number;
  perFrameCommits: number;
  sceneSerializations: number;
  saves: number;
  savesDuringGesture: number;
  historyEntries: number;
  paints: number;
};

type Scenario = { label: string; steps: Step[] };

const measured = (): Scenario[] => {
  const result = spawnSync(process.execPath, ["scripts/measure-canvas-gestures.ts", "--json"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Scenario[];
};

const scenarios = measured();
const stepOf = (scenario: Scenario | undefined, name: string): Step => {
  const found = scenario?.steps.find((entry) => entry.name === name);
  assert.ok(found, `the measurement script still reports the ${name} step`);
  return found;
};

test("the measurement script counts one root commit per move before and one per gesture after", () => {
  const [before, after] = scenarios;
  const previous = stepOf(before, "drag");
  assert.equal(previous.moves, 120);
  assert.equal(previous.rootCommits, 120, "the previous path re-renders the root on every pointer move");
  assert.equal(previous.sceneSerializations, 120, "and serializes the whole scene on every pointer move");
  assert.equal(previous.savesDuringGesture, 1, "a pause inside the gesture reaches the server");

  const current = stepOf(after, "drag");
  assert.deepEqual(
    {
      rootCommits: current.rootCommits,
      sceneSerializations: current.sceneSerializations,
      paints: current.paints,
      historyEntries: current.historyEntries,
    },
    { rootCommits: 1, sceneSerializations: 1, paints: 120, historyEntries: 1 },
    "the release is the only commit, serialization and history entry",
  );
  assert.equal(current.perFrameCommits, 0.0083, "the root commits once for the whole gesture");
  assert.deepEqual(
    { saves: current.saves, savesDuringGesture: current.savesDuringGesture },
    { saves: 1, savesDuringGesture: 0 },
    "one gesture is one write and nothing lands while the pointer moves",
  );
});

test("pan and zoom never write and commit the root once per gesture", () => {
  const [before, after] = scenarios;
  for (const name of ["pan", "zoom"] as const) {
    const previous = stepOf(before, name);
    const current = stepOf(after, name);
    assert.equal(previous.rootCommits, 120, `the previous ${name} re-rendered the root on every step`);
    assert.deepEqual(
      {
        rootCommits: current.rootCommits,
        paints: current.paints,
        saves: current.saves,
        sceneSerializations: current.sceneSerializations,
        historyEntries: current.historyEntries,
      },
      { rootCommits: 1, paints: 120, saves: 0, sceneSerializations: 0, historyEntries: 0 },
      `${name} paints every step, commits once and never writes`,
    );
  }
});

test("the measurement script rejects an argument it does not know", () => {
  const result = spawnSync(process.execPath, ["scripts/measure-canvas-gestures.ts", "--nope"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument --nope/);
});
