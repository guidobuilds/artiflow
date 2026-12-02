#!/usr/bin/env node
import { STARTER_DESIGN_SYSTEM, type DesignSystem } from "@artiflow/domain/design-system";
import type { SceneFrame } from "@artiflow/domain/scene";

import {
  artboardPreviewKeyOf,
  createArtboardPreviewCache,
  designSystemSignatureOf,
  previewScheduleOf,
  type ArtboardPreviewState,
} from "../apps/dashboard/src/canvas/artboard-preview.ts";

const DESIGN_ID = "4a1f9c58-2d3e-4f60-9d17-0c7b7f3c2a10";
const REVISION_ID = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const HTML_SHA = "b".repeat(64);
const ARTBOARDS = 30;

type Policy = { readonly label: string; readonly sequence: boolean; readonly deferHeld: boolean };

const POLICIES: readonly Policy[] = [
  { label: "before: sequence identity", sequence: true, deferHeld: false },
  { label: "after: content identity", sequence: false, deferHeld: true },
];

const artboard = (index: number, html: string, extra: Record<string, unknown> = {}): SceneFrame =>
  ({
    id: `frame-${String(index).padStart(2, "0")}`,
    name: `Screen ${index}`,
    x: (index % 6) * 480,
    y: Math.floor(index / 6) * 760,
    w: 390,
    h: 640,
    html,
    mode: "fixed",
    ...extra,
  }) as unknown as SceneFrame;

const htmlOf = (index: number, take = 1): string =>
  `<!doctype html><html><body><h1 id="hero">Screen ${index}, take ${take}</h1></body></html>`;

const page = (): SceneFrame[] => Array.from({ length: ARTBOARDS }, (_entry, index) => artboard(index, htmlOf(index)));

const system = (primary = "#ff6a2b"): DesignSystem => ({
  ...STARTER_DESIGN_SYSTEM,
  tokens: STARTER_DESIGN_SYSTEM.tokens.map((token) => (token.id === "primary" ? { ...token, value: primary } : token)),
});

const keyOf = (policy: Policy, frame: SceneFrame, systemSignature: string, sequence: number): string | null => {
  const content = artboardPreviewKeyOf(DESIGN_ID, frame, systemSignature);
  if (content === null) return null;
  return policy.sequence ? JSON.stringify([content, sequence]) : content;
};

type Card = { readonly frameId: string; applied: string | null; restarts: number };
type Step = { readonly name: string; requests: number; restarts: number };
type Scenario = { readonly label: string; readonly steps: Step[] };

type Scene = {
  readonly requestCount: () => number;
  readonly restartCount: () => number;
  readonly settle: (
    frames: readonly SceneFrame[],
    designSystem: DesignSystem,
    held?: boolean,
    save?: boolean,
  ) => Promise<void>;
};

const openScene = async (policy: Policy): Promise<Scene> => {
  const requests: string[] = [];
  const requester = async (_designId: string, frameId: string): Promise<ArtboardPreviewState> => {
    requests.push(frameId);
    return {
      status: "ready",
      preview: {
        html: `<!doctype html><html><body>${frameId}</body></html>`,
        htmlSha256: HTML_SHA,
        revisionId: REVISION_ID,
      },
    };
  };
  const cache = createArtboardPreviewCache(requester);
  let frames = page();
  let designSystem = system();
  let sequence = 1;
  let systemSignature = designSystemSignatureOf(designSystem);
  const cards: Card[] = frames.map((frame) => ({
    frameId: frame.id,
    applied: keyOf(policy, frame, systemSignature, sequence),
    restarts: 1,
  }));
  for (const card of cards) {
    if (card.applied !== null) await cache.request(card.applied, DESIGN_ID, card.frameId);
  }
  const settle = async (
    next: readonly SceneFrame[],
    nextSystem: DesignSystem,
    held = false,
    save = true,
  ): Promise<void> => {
    frames = [...next];
    designSystem = nextSystem;
    systemSignature = designSystemSignatureOf(designSystem);
    if (save) sequence += 1;
    for (const card of cards) {
      const frame = frames.find((entry) => entry.id === card.frameId);
      if (frame === undefined) continue;
      const deferred = held && policy.deferHeld;
      const schedule = previewScheduleOf(card.applied, keyOf(policy, frame, systemSignature, sequence), deferred);
      if (schedule.applied === card.applied) continue;
      card.applied = schedule.applied;
      if (schedule.restart) card.restarts += 1;
      if (card.applied !== null) await cache.request(card.applied, DESIGN_ID, card.frameId);
    }
  };
  return {
    requestCount: () => requests.length,
    restartCount: () => cards.reduce((total, card) => total + card.restarts, 0),
    settle,
  };
};

const run = async (policy: Policy): Promise<Scenario> => {
  const scene = await openScene(policy);
  const steps: Step[] = [
    { name: "open the design (30 artboards mount)", requests: scene.requestCount(), restarts: scene.restartCount() },
  ];
  const record = async (name: string, action: () => Promise<void>): Promise<void> => {
    const requests = scene.requestCount();
    const restarts = scene.restartCount();
    await action();
    steps.push({ name, requests: scene.requestCount() - requests, restarts: scene.restartCount() - restarts });
  };
  const frames = page();
  const replace = (index: number, frame: SceneFrame): SceneFrame[] => {
    frames[index] = frame;
    return [...frames];
  };
  let designSystem = system();

  await record("save the scene after moving one artboard", async () => {
    const moved = frames.map((frame, index) => (index === 7 ? { ...frame, x: frame.x + 96 } : frame));
    moved.forEach((frame, index) => {
      frames[index] = frame;
    });
    await scene.settle([...frames], designSystem);
  });
  await record("save the scene after selecting another artboard", async () => {
    await scene.settle([...frames], designSystem);
  });
  await record("change one artboard's HTML", async () => {
    await scene.settle(replace(12, artboard(12, htmlOf(12, 2))), designSystem);
  });
  await record("change one artboard's overrides", async () => {
    await scene.settle(
      replace(
        4,
        artboard(4, htmlOf(4), {
          overrides: { entries: [{ key: "#hero", selector: "#hero", textHint: "", text: "Start free" }] },
        }),
      ),
      designSystem,
    );
  });
  await record("change the shared design system", async () => {
    designSystem = system("#0f766e");
    await scene.settle([...frames], designSystem);
  });
  await record("change one artboard while a gesture is held", async () => {
    await scene.settle(replace(2, artboard(2, htmlOf(2, 2))), designSystem, true);
  });
  await record("release the gesture", async () => {
    await scene.settle([...frames], designSystem, false, false);
  });
  return { label: policy.label, steps };
};

const totals = (scenario: Scenario): Step =>
  scenario.steps.reduce(
    (total, step) => ({
      name: "total",
      requests: total.requests + step.requests,
      restarts: total.restarts + step.restarts,
    }),
    { name: "total", requests: 0, restarts: 0 } satisfies Step,
  );

const render = (scenarios: readonly Scenario[]): string => {
  const first = scenarios[0];
  if (first === undefined) return "";
  const width = Math.max(...first.steps.map((step) => step.name.length), "total".length);
  const column = 24;
  const cellOf = (step: Step) => `${step.requests} requests / ${step.restarts} restarts`;
  const rows = [
    ["step".padEnd(width), ...scenarios.map((scenario) => scenario.label.padEnd(column))].join("  "),
    ["-".repeat(width), ...scenarios.map(() => "-".repeat(column))].join("  "),
  ];
  for (const [index, step] of first.steps.entries()) {
    rows.push(
      [
        step.name.padEnd(width),
        ...scenarios.map((scenario) => cellOf(scenario.steps[index] ?? step).padEnd(column)),
      ].join("  "),
    );
  }
  rows.push(
    ["total".padEnd(width), ...scenarios.map((scenario) => cellOf(totals(scenario)).padEnd(column))].join("  "),
  );
  return rows.join("\n");
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--json");
  if (unknown.length > 0) {
    console.error(`measure-artboard-previews: unknown argument ${unknown[0]}`);
    process.exit(2);
  }
  const scenarios = await Promise.all(POLICIES.map((policy) => run(policy)));
  if (args.includes("--json")) {
    console.log(
      JSON.stringify(
        scenarios.map((scenario) => ({
          label: scenario.label,
          steps: scenario.steps,
          total: totals(scenario),
        })),
        null,
        2,
      ),
    );
    return;
  }
  console.log(render(scenarios));
};

await main();
