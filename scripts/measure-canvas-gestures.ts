#!/usr/bin/env node
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import { AUTOSAVE_MS } from "../apps/dashboard/src/canvas/autosave.ts";
import { moveFrame, surfaceLayout } from "../apps/dashboard/src/canvas/scene-api.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { SceneGesture } from "../apps/dashboard/src/canvas/scene-gesture.ts";
import { anchoredZoom } from "../apps/dashboard/src/canvas/hooks/useViewport.ts";

type Policy = { readonly label: string; readonly settle: boolean };

const POLICIES: readonly Policy[] = [
  { label: "before: one publication per move", settle: false },
  { label: "after: one settle per gesture", settle: true },
];

const ARTBOARDS = 30;
const MOVES = 120;
const PAUSE_AT = MOVES / 2;
const PAUSE_MS = AUTOSAVE_MS + 60;

const artboard = (index: number): SceneFrame =>
  ({
    id: `frame-${String(index).padStart(2, "0")}`,
    name: `Screen ${index}`,
    x: (index % 6) * 480,
    y: Math.floor(index / 6) * 760,
    w: 390,
    h: 640,
    html: `<!doctype html><html><body><h1>Screen ${index}</h1></body></html>`,
    mode: "fixed",
  }) as unknown as SceneFrame;

const scene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  frames: Array.from({ length: ARTBOARDS }, (_entry, index) => artboard(index)),
});

const savedAt = (seq: number) => ({
  ok: true as const,
  value: {
    artifactId: "measure",
    seq,
    headSeq: seq,
    publishedSeq: seq,
    frozen: true,
    applied: 1,
    revisionId: `revision-${seq}`,
    publish: "published" as const,
    publishFailure: null,
  },
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Step = {
  readonly name: string;
  readonly moves: number;
  readonly rootCommits: number;
  readonly perFrameCommits: number;
  readonly sceneSerializations: number;
  readonly saves: number;
  readonly savesDuringGesture: number;
  readonly historyEntries: number;
  readonly paints: number;
};

const step = (name: string, counters: Omit<Step, "name" | "moves" | "perFrameCommits">): Step => ({
  name,
  moves: MOVES,
  perFrameCommits: Number((counters.rootCommits / MOVES).toFixed(4)),
  ...counters,
});

const dragStep = async (policy: Policy): Promise<Step> => {
  const snapshot = scene();
  const placements = surfaceLayout(snapshot.frames ?? [], []).placements;
  let rootCommits = 0;
  let sceneSerializations = 0;
  let saves = 0;
  let savesDuringGesture = 0;
  let historyEntries = 0;
  let paints = 0;
  let live = true;
  const session: SceneAutosave = new SceneAutosave(
    { revisionId: "revision-0", seq: 4, publishedSeq: 2, scene: snapshot },
    async () => {
      saves += 1;
      if (live) savesDuringGesture += 1;
      return savedAt(session.state.seq + 1);
    },
    () => {},
    () => {},
  );
  const write = (next: Scene) => {
    rootCommits += 1;
    sceneSerializations += 1;
    session.change(next);
  };
  const paint = () => {
    paints += 1;
  };
  const drag = (step: number) => moveFrame(snapshot, placements, "frame-00", step, step);
  if (policy.settle) {
    const gesture = new SceneGesture({
      scene: snapshot,
      writer: { hold: () => session.hold(), release: () => session.release(), change: write },
      paint,
    });
    for (let at = 1; at <= MOVES; at += 1) {
      gesture.move(drag(at), { x: at, y: at });
      if (at === PAUSE_AT) await sleep(PAUSE_MS);
    }
    live = false;
    if (gesture.settle().changed) historyEntries += 1;
    await sleep(PAUSE_MS);
  } else {
    for (let at = 1; at <= MOVES; at += 1) {
      write(drag(at));
      if (at === PAUSE_AT) await sleep(PAUSE_MS);
    }
    live = false;
    historyEntries += 1;
    await sleep(PAUSE_MS);
  }
  session.dispose();
  return step("drag", { rootCommits, sceneSerializations, saves, savesDuringGesture, historyEntries, paints });
};

const panStep = (policy: Policy): Step => {
  let rootCommits = 0;
  let paints = 0;
  for (let at = 1; at <= MOVES; at += 1) {
    if (policy.settle) paints += 1;
    else rootCommits += 1;
  }
  if (policy.settle) rootCommits += 1;
  return step("pan", {
    rootCommits,
    sceneSerializations: 0,
    saves: 0,
    savesDuringGesture: 0,
    historyEntries: 0,
    paints,
  });
};

const zoomStep = (policy: Policy): Step => {
  let rootCommits = 0;
  let paints = 0;
  let scale = 1;
  let view = { x: 0, y: 0 };
  for (let at = 1; at <= MOVES; at += 1) {
    const next = anchoredZoom(scale, view, 160, 120, at % 2 === 0 ? 1.05 : 0.95);
    if (next !== null) {
      scale = next.scale;
      view = next.view;
    }
    if (policy.settle) paints += 1;
    else rootCommits += 1;
  }
  if (policy.settle) rootCommits += 1;
  return step("zoom", {
    rootCommits,
    sceneSerializations: 0,
    saves: 0,
    savesDuringGesture: 0,
    historyEntries: 0,
    paints,
  });
};

type Scenario = { readonly label: string; readonly steps: Step[] };

const run = async (policy: Policy): Promise<Scenario> => ({
  label: policy.label,
  steps: [await dragStep(policy), panStep(policy), zoomStep(policy)],
});

const totals = (scenario: Scenario) =>
  scenario.steps.reduce(
    (sum, entry) => ({
      rootCommits: sum.rootCommits + entry.rootCommits,
      sceneSerializations: sum.sceneSerializations + entry.sceneSerializations,
      saves: sum.saves + entry.saves,
      savesDuringGesture: sum.savesDuringGesture + entry.savesDuringGesture,
      historyEntries: sum.historyEntries + entry.historyEntries,
    }),
    { rootCommits: 0, sceneSerializations: 0, saves: 0, savesDuringGesture: 0, historyEntries: 0 },
  );

const render = (scenarios: Scenario[]): string => {
  const first = scenarios[0];
  if (first === undefined) return "";
  const width = Math.max(...first.steps.map((entry) => entry.name.length), "total".length);
  const column = 30;
  const cellOf = (entry: Step) =>
    `${entry.rootCommits} commits / ${entry.sceneSerializations} serializations / ${entry.saves} saves`;
  const rows = [
    ["step".padEnd(width), ...scenarios.map((scenario) => scenario.label.padEnd(column))].join("  "),
    ["-".repeat(width), ...scenarios.map(() => "-".repeat(column))].join("  "),
  ];
  for (const [index, entry] of first.steps.entries()) {
    rows.push(
      [
        entry.name.padEnd(width),
        ...scenarios.map((scenario) => cellOf(scenario.steps[index] ?? entry).padEnd(column)),
      ].join("  "),
    );
  }
  rows.push(
    [
      "total".padEnd(width),
      ...scenarios
        .map((scenario) => {
          const sum = totals(scenario);
          return `${sum.rootCommits} commits / ${sum.sceneSerializations} serializations / ${sum.saves} saves`.padEnd(
            column,
          );
        })
        .join("  "),
    ].join("  "),
  );
  return rows.join("\n");
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--json");
  if (unknown.length > 0) {
    console.error(`measure-canvas-gestures: unknown argument ${unknown[0]}`);
    process.exit(2);
  }
  const scenarios: Scenario[] = [];
  for (const policy of POLICIES) scenarios.push(await run(policy));
  if (args.includes("--json")) {
    console.log(JSON.stringify(scenarios, null, 2));
    return;
  }
  console.log(render(scenarios));
};

await main();
