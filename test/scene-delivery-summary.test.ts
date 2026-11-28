import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { deliverySummary, deliverySummaryText } from "@artiflow/domain/scene-delivery";

const ARTIFACT_ONE = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";
const ARTIFACT_TWO = "5b0c7d81-2a4e-4f6b-9c3d-7e8f9a0b1c22";
const REVISION_ONE = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const REVISION_TWO = "c1b2a3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

const source = (artifactId: string, revisionId: string) => ({ artifactId, revisionId, mode: "fixed" });

const frame = (id: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  nodes: [],
  ...extra,
});

const scene = (frames: Record<string, unknown>[], delivery?: Record<string, unknown>): Scene =>
  ({
    formatVersion: SCENE_FORMAT_VERSION,
    frames,
    ...(delivery === undefined ? {} : { delivery }),
  }) as Scene;

test("the summary lists each frame decision with its pinned revision", () => {
  const summary = deliverySummary(
    scene(
      [
        frame("home", "Home", { delivery: "approved", source: source(ARTIFACT_ONE, REVISION_ONE) }),
        frame("promo", "Promo", { delivery: "exploratory", source: source(ARTIFACT_TWO, REVISION_TWO) }),
        frame("spec", "Spec"),
      ],
      { startFrameId: "promo", notes: "Two directions, one approved." },
    ),
  );
  assert.equal(summary.title, "Home");
  assert.equal(summary.startFrameId, "promo");
  assert.equal(summary.notes, "Two directions, one approved.");
  assert.deepEqual(summary.tally, { approved: 1, exploratory: 1, undecided: 1 });
  assert.deepEqual(summary.pins, [
    { artifactId: ARTIFACT_ONE, revisionId: REVISION_ONE },
    { artifactId: ARTIFACT_TWO, revisionId: REVISION_TWO },
  ]);
  assert.deepEqual(summary.frames, [
    {
      frameId: "home",
      name: "Home",
      page: null,
      status: "approved",
      pin: { artifactId: ARTIFACT_ONE, revisionId: REVISION_ONE },
    },
    {
      frameId: "promo",
      name: "Promo",
      page: null,
      status: "exploratory",
      pin: { artifactId: ARTIFACT_TWO, revisionId: REVISION_TWO },
    },
    { frameId: "spec", name: "Spec", page: null, status: null, pin: null },
  ]);
});

test("a repeated pinned revision is listed once", () => {
  const summary = deliverySummary(
    scene([
      frame("one", "One", { source: source(ARTIFACT_ONE, REVISION_ONE) }),
      frame("two", "Two", { source: source(ARTIFACT_ONE, REVISION_ONE) }),
      frame("three", "Three", { source: source(ARTIFACT_ONE, REVISION_TWO) }),
    ]),
  );
  assert.deepEqual(summary.pins, [
    { artifactId: ARTIFACT_ONE, revisionId: REVISION_ONE },
    { artifactId: ARTIFACT_ONE, revisionId: REVISION_TWO },
  ]);
});

test("the summary has no start when the handoff names none", () => {
  const summary = deliverySummary(scene([frame("one", "One"), frame("two", "Two", { delivery: "approved" })]));
  assert.equal(summary.startFrameId, null);
  assert.equal(deliverySummary(scene([])).title, "Design");
  assert.equal(deliverySummary(scene([])).startFrameId, null);
});

test("the summary never substitutes another frame for an unusable start", () => {
  const marked = deliverySummary(scene([frame("one", "One", { delivery: "approved" })], { startFrameId: "missing" }));
  assert.equal(marked.startFrameId, null);
  const unmarked = deliverySummary(
    scene([frame("one", "One", { delivery: "approved" }), frame("two", "Two")], { startFrameId: "two" }),
  );
  assert.equal(unmarked.startFrameId, null, "a start frame without a mark is not a start");
});

test("the portable text carries the tally, decisions and pins", () => {
  const text = deliverySummaryText(
    deliverySummary(
      scene(
        [
          frame("home", "Home", { delivery: "approved", source: source(ARTIFACT_ONE, REVISION_ONE) }),
          frame("spec", "Spec", { page: "flows" }),
        ],
        { startFrameId: "home", notes: "One direction approved." },
      ),
    ),
  );
  assert.equal(
    text,
    [
      "# Delivery: Home",
      "",
      "Approved 1, exploratory 0, undecided 1.",
      "Start frame: home.",
      "",
      "One direction approved.",
      "",
      "## Decisions",
      "",
      "- Home (home): approved",
      "- Spec (spec): undecided",
      "",
      "## Pinned revisions",
      "",
      `- ${ARTIFACT_ONE}@${REVISION_ONE}`,
      "",
    ].join("\n"),
  );
});

test("an empty scene still produces a readable portable text", () => {
  const text = deliverySummaryText(deliverySummary(scene([])));
  assert.equal(
    text,
    [
      "# Delivery: Design",
      "",
      "Approved 0, exploratory 0, undecided 0.",
      "Start frame: none.",
      "",
      "## Decisions",
      "",
      "",
      "## Pinned revisions",
      "",
      "- none",
      "",
    ].join("\n"),
  );
});
