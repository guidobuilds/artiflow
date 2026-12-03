import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

import { SceneAutosave } from "../../apps/dashboard/src/canvas/scene-autosave.ts";
import type { InteriorBatch } from "../../apps/dashboard/src/canvas/interior-queue.ts";
import { retainWriter } from "../../apps/dashboard/src/canvas/canvas-retention.ts";
import { FIXTURE_PAGE } from "../scene-fixtures.ts";

export const TAB = "artifact-tab";
export const DIGEST = "b".repeat(64);

export const scene = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "frame-1",
      page: FIXTURE_PAGE.id,
      name: "Home",
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      nodes: [{ id: "rect-1", type: "rect", x: 40, y: 40, w: 200, h: 120, fill: "#e5e7eb" }],
    },
  ],
});

export const draft = () => ({
  kind: "canvas" as const,
  artifactId: TAB,
  seq: 4,
  publishedSeq: 2,
  revisionId: "r1",
  scene: scene(),
});

export const saved = (seq = 5) => ({
  artifactId: TAB,
  seq,
  publishedSeq: seq,
  frozen: true,
  applied: 1,
  revisionId: `r${seq}`,
  publish: "published" as const,
  publishFailure: null,
});

export const failure = (code: string) => ({ ok: false as const, error: "refused", code, signInRequired: false });

export const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

export const textBatch = (overrides: Partial<InteriorBatch> = {}): InteriorBatch => ({
  frameId: "frame-1",
  ops: [{ kind: "content", nodeId: "hero", html: '<h1 id="hero">Hello</h1>' }],
  fallback: null,
  opId: "op-text-1",
  baseSeq: 4,
  baseDigest: DIGEST,
  from: DIGEST,
  ...overrides,
});

export type Saver = ConstructorParameters<typeof SceneAutosave>[1];

export const keptWriter = (save: Saver) => {
  const writer = new SceneAutosave(
    draft(),
    save,
    () => {},
    () => {},
  );
  retainWriter(TAB, writer);
  return writer;
};

export type UnloadEvent = { prevented: boolean; returnValue: unknown; preventDefault: () => void };

export const unloadEvent = (): UnloadEvent => {
  const event: UnloadEvent = {
    prevented: false,
    returnValue: "",
    preventDefault: () => {
      event.prevented = true;
    },
  };
  return event;
};
