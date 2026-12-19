import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { RESERVATION_DEFAULT_SIZE, RESERVATION_GAP, reservationBoxesOf } from "@artiflow/domain/generation-layout";
import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame } from "@artiflow/domain/scene";

import {
  agentAbsorptionOf,
  announcementPageOf,
  canvasAnnouncementOf,
  canvasReservationsOf,
  emptyArrivals,
  followScaleOf,
  missingAgentFramesOf,
  nextArrivals,
  planKeyOf,
  readerSceneOf,
  withAddedFrames,
} from "../apps/dashboard/src/canvas/canvas-live.ts";
import { nextCanvasOpening } from "../apps/dashboard/src/canvas/canvas-opening.ts";
import { SceneAutosave } from "../apps/dashboard/src/canvas/scene-autosave.ts";
import { moveFrame, surfaceLayout } from "../apps/dashboard/src/canvas/scene-api.ts";
import type { GenerationLiveSnapshot } from "../apps/dashboard/src/generation-live.ts";
import {
  agentTargetOf,
  EDIT_ANNOUNCEMENT_TTL_MS,
  generationPhaseLabel,
  generationPhaseOf,
} from "../apps/dashboard/src/generation-presence.ts";
import { SHARE_CANVAS_LIVE_SCRIPT } from "../apps/api/src/viewer/share-canvas-live-script.ts";
import { canvasControllerScript } from "../apps/api/src/viewer/views/canvas-controller.ts";
import { canvasLiveControllerScript } from "../apps/api/src/viewer/views/canvas-live-controller.ts";
import { renderSceneDocumentAndFrames } from "../apps/api/src/viewer/views/scene.ts";

const NOW = "2026-12-01T10:00:00.000Z";

const frame = (id: string, x = 0, y = 0, html = "<!doctype html><p>ok</p>"): SceneFrame =>
  ({ id, name: id, x, y, w: 1280, h: 800, page: "page-1", mode: "fixed", html }) as unknown as SceneFrame;

const sceneOf = (...frames: SceneFrame[]): Scene =>
  ({ formatVersion: SCENE_FORMAT_VERSION, pages: [{ id: "page-1", name: "Page 1" }], frames }) as unknown as Scene;

type Reservation = NonNullable<GenerationLiveSnapshot["generation"]>["reservations"][number];

const reserve = (id: string, state: Reservation["state"] = "pending", x?: number): Reservation =>
  ({
    id,
    label: `Screen ${id}`,
    state,
    ...(x === undefined ? {} : { placement: { pageId: "page-1", x, y: 0, w: 1280, h: 800 } }),
  }) as Reservation;

const snapshotOf = (input: {
  reservations: Reservation[];
  target?: string | null;
  status?: NonNullable<GenerationLiveSnapshot["generation"]>["status"];
  activity?: NonNullable<GenerationLiveSnapshot["generation"]>["activity"];
  shared?: Scene;
  shareableSeq?: number;
}): GenerationLiveSnapshot =>
  ({
    progressSeq: 3,
    shareableSeq: input.shareableSeq ?? 1,
    generation: {
      sessionId: "session-1",
      artifactId: "artifact-1",
      tabId: "main",
      kind: "canvas",
      title: "Flow",
      status: input.status ?? "active",
      activity: input.activity ?? "working",
      currentIntent: input.target == null ? null : { label: "Next", reservationId: input.target },
      progressSeq: 3,
      shareableSeq: input.shareableSeq ?? 1,
      reservations: input.reservations,
      createdAt: NOW,
      updatedAt: NOW,
      lastActivityAt: NOW,
      closedAt: null,
    },
    shareable: { kind: "canvas", scene: input.shared ?? sceneOf(), frames: [] },
  }) as unknown as GenerationLiveSnapshot;

const boxes = (reservations: Reservation[], frames: SceneFrame[] = []) =>
  reservationBoxesOf({ reservations, frames, pageIds: ["page-1"], pageId: "page-1" });

test("a reserved screen keeps the placement the plan gave it", () => {
  assert.deepEqual(
    boxes([reserve("a", "pending", 0), reserve("b", "pending", 1400)]).map(({ id, x, w, placed }) => [
      id,
      x,
      w,
      placed,
    ]),
    [
      ["a", 0, 1280, true],
      ["b", 1400, 1280, true],
    ],
  );
});

test("screens without a placement line up in plan order and never cover what exists", () => {
  const step = RESERVATION_DEFAULT_SIZE.w + RESERVATION_GAP;
  assert.deepEqual(
    boxes([reserve("a"), reserve("b"), reserve("c")]).map(({ x }) => x),
    [0, step, step * 2],
  );
  const around = boxes([reserve("a"), reserve("b")], [frame("human", 0, 0)]);
  assert.equal(
    around.some((box) => box.x < 1280),
    false,
    "a screen a person placed is never covered",
  );
});

test("delivering or withdrawing one screen leaves the other placeholders where they were", () => {
  const before = boxes([reserve("a"), reserve("b"), reserve("c")]);
  const delivered = boxes([reserve("a", "completed"), reserve("b"), reserve("c")], [frame("a", 0, 0)]);
  const withdrawn = boxes([reserve("a"), reserve("b", "withdrawn"), reserve("c")]);
  assert.deepEqual(delivered, before.slice(1));
  assert.deepEqual(withdrawn, [before[0], before[2]]);
});

test("the cursor aims by identity and disappears with its target instead of jumping", () => {
  const twins = [reserve("a"), reserve("b")].map((entry) => ({ ...entry, label: "Same name" }) as Reservation);
  const aimed = snapshotOf({ reservations: twins, target: "b" });
  assert.deepEqual(
    canvasReservationsOf(aimed, sceneOf(), "page-1").map(({ id, active }) => [id, active]),
    [
      ["a", false],
      ["b", true],
    ],
  );
  const gone = snapshotOf({ reservations: [twins[0]!, { ...twins[1]!, state: "withdrawn" }], target: "b" });
  assert.equal(agentTargetOf(gone), null);
  assert.deepEqual(
    canvasReservationsOf(gone, sceneOf(), "page-1").map(({ id, active }) => [id, active]),
    [["a", false]],
  );
});

test("a finished, stopped or failed session leaves no placeholder and no target", () => {
  for (const status of ["completed", "cancelled", "failed"] as const) {
    const closed = snapshotOf({ reservations: [reserve("a")], target: "a", status });
    assert.deepEqual(canvasReservationsOf(closed, sceneOf(), "page-1"), [], status);
    assert.equal(agentTargetOf(closed), null, status);
  }
});

test("the canvas status says what the Agent does without percentages", () => {
  const label = (input: Parameters<typeof snapshotOf>[0]) =>
    generationPhaseLabel(generationPhaseOf(snapshotOf(input)), "canvas");
  assert.equal(label({ reservations: [reserve("a")], target: "a" }), "Agent is designing Next");
  assert.equal(label({ reservations: [reserve("a")], activity: "idle" }), "Agent is waiting");
  assert.equal(label({ reservations: [], status: "failed" }), "Agent could not finish");
  assert.equal(label({ reservations: [], status: "cancelled" }), "Agent stopped");
});

test("a delivered screen keeps its placeholder until the frame reaches this view", () => {
  const pending = nextArrivals(emptyArrivals(), snapshotOf({ reservations: [reserve("a")] }), sceneOf());
  const delivered = snapshotOf({ reservations: [reserve("a", "completed")] });
  const between = nextArrivals(pending, delivered, sceneOf());
  assert.deepEqual([...between.waiting], ["a"]);
  assert.equal(canvasReservationsOf(delivered, sceneOf(), "page-1", between.waiting).length, 1);
  const here = nextArrivals(between, delivered, sceneOf(frame("a")));
  assert.deepEqual([...here.waiting], []);
  const removed = nextArrivals(here, delivered, sceneOf());
  assert.deepEqual([...removed.waiting], [], "a screen a person deleted does not come back as a placeholder");
});

test("an arriving screen joins the local scene and keeps every local change", () => {
  const saved = sceneOf(frame("human", -2000));
  const local = moveFrame(saved, [], "human", 40, 10);
  const remote = sceneOf(frame("human", -2000), frame("a"), frame("b", 1400));
  const result = agentAbsorptionOf({ saved, local, remote, agentIds: new Set(["a", "b"]) });
  assert.equal(result.kind, "absorb");
  if (result.kind !== "absorb") return;
  assert.deepEqual(
    result.scene.frames.map(({ id, x }) => [id, x]),
    [
      ["human", -1960],
      ["a", 0],
      ["b", 1400],
    ],
  );
  assert.equal(withAddedFrames(result.scene, result.added), result.scene, "adding them again changes nothing");
});

test("a remote scene that is not only Agent screens is never absorbed", () => {
  const saved = sceneOf(frame("human"));
  const agentIds = new Set(["a"]);
  const kindOf = (remote: Scene) => agentAbsorptionOf({ saved, local: saved, remote, agentIds }).kind;
  assert.equal(kindOf(saved), "none");
  assert.equal(kindOf(sceneOf(frame("human", 9), frame("a", 1400))), "mismatch");
  assert.equal(kindOf(sceneOf(frame("human"), frame("stranger", 1400))), "mismatch");
  assert.equal(kindOf(sceneOf(frame("human"), frame("a", 1400, 0, "  "))), "mismatch", "an empty screen waits");
});

test("the plan key changes with the plan and not with the intent", () => {
  const plan = [reserve("a"), reserve("b")];
  const base = planKeyOf(snapshotOf({ reservations: plan }));
  assert.equal(planKeyOf(snapshotOf({ reservations: plan, target: "b" })), base);
  assert.notEqual(planKeyOf(snapshotOf({ reservations: [reserve("a", "completed"), reserve("b")] })), base);
  assert.deepEqual(missingAgentFramesOf(snapshotOf({ reservations: [reserve("a", "completed")] }), sceneOf()), ["a"]);
});

test("following keeps the zoom unless the target would not fit or could not be read", () => {
  const box = { w: 1280, h: 800 };
  const viewport = { w: 1200, h: 800 };
  assert.equal(followScaleOf(box, 0.5, viewport), 0.5);
  assert.equal(followScaleOf(box, 3, viewport) < 1, true);
  assert.equal(followScaleOf(box, 0.02, viewport) > 0.5, true);
});

test("a reader sees the shareable scene until a newer revision is published", () => {
  const published = sceneOf(frame("old"));
  const shared = sceneOf(frame("a"));
  const open = snapshotOf({ reservations: [], shared });
  const closed = snapshotOf({ reservations: [], shared, status: "completed" });
  const idsOf = (scene: Scene) => scene.frames.map(({ id }) => id);
  assert.deepEqual(idsOf(readerSceneOf({ published, snapshot: null, publishedIsNewer: false })), ["old"]);
  assert.deepEqual(idsOf(readerSceneOf({ published, snapshot: open, publishedIsNewer: true })), ["a"]);
  assert.deepEqual(idsOf(readerSceneOf({ published, snapshot: closed, publishedIsNewer: false })), ["a"]);
  assert.deepEqual(idsOf(readerSceneOf({ published, snapshot: closed, publishedIsNewer: true })), ["old"]);
});

test("a reader whose access was removed loses the canvas", () => {
  const reading = { kind: "read", access: "read", published: {} } as unknown as Parameters<typeof nextCanvasOpening>[0];
  const answer = (code: string) => ({ ok: false, code }) as unknown as Parameters<typeof nextCanvasOpening>[1];
  assert.deepEqual(nextCanvasOpening(reading, answer("not_found")), { kind: "missing" });
  assert.equal(nextCanvasOpening(reading, answer("network")), reading);
});

const documentOf = (scene: Scene, seq: number) => ({ scene, seq, headSeq: seq, publishedSeq: 0, revisionId: null });

test("a saved canvas absorbs the Agent screens and then saves from the new sequence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: number[] = [];
  const start = sceneOf(frame("human", -2000));
  const session = new SceneAutosave(
    documentOf(start, 4) as unknown as ConstructorParameters<typeof SceneAutosave>[0],
    async (_scene, expected) => {
      sent.push(expected);
      return {
        ok: true,
        value: { seq: expected + 1, headSeq: expected + 1, publishedSeq: 0, revisionId: null },
      } as never;
    },
    () => {},
    () => {},
  );
  try {
    const moved = moveFrame(start, [], "human", 10, 0);
    session.change(moved);
    await session.flush();
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    assert.equal(session.settledBase, session.savedBase, "a finished save stops blocking the Agent screens");
    const remote = withAddedFrames(moved, [frame("a")]);
    const stale = session.absorb(documentOf(remote, 5) as never, remote);
    assert.equal(stale, false, "an older document is ignored");
    assert.equal(session.absorb(documentOf(remote, 6) as never, remote), true);
    assert.equal(session.state.dirty, false);
    session.change(moveFrame(remote, [], "human", 10, 0));
    await session.flush();
    assert.deepEqual(sent, [4, 6]);
  } finally {
    session.dispose();
  }
});

test("moving a screen keeps scene coordinates when the surface starts left of zero", () => {
  const scene = sceneOf(frame("a", -44, 222), frame("b", 1400, 0));
  const layout = surfaceLayout(scene.frames);
  const placements = layout.placements.map((entry) => ({
    ...entry,
    x: entry.x + layout.origin.x,
    y: entry.y + layout.origin.y,
  }));
  assert.deepEqual(
    moveFrame(scene, placements, "a", 44, -215).frames.map(({ x, y }) => [x, y]),
    [
      [0, 7],
      [1400, 0],
    ],
  );
});

const HOSTILE = `"><img src=x onerror=alert(1)></script><script>alert(2)</script>`;

const renderLive = (reservations: Parameters<typeof renderSceneDocumentAndFrames>[9]) =>
  renderSceneDocumentAndFrames(
    sceneOf() as never,
    undefined,
    undefined,
    [],
    "canvas",
    {},
    undefined,
    undefined,
    null,
    reservations,
  );

test("the public canvas escapes the names of reserved screens and offers no editing", () => {
  const rendered = renderLive({
    reservations: [{ id: "a", label: HOSTILE, x: 0, y: 0, w: 1280, h: 800, placed: true }],
  });
  assert.ok(rendered.live);
  for (const markup of [rendered.html, rendered.live.surface]) {
    assert.equal(markup.includes("<img src=x"), false);
    assert.equal(markup.includes("<script>alert(2)"), false);
  }
  assert.equal(/<button/.test(rendered.live.surface), false);
  assert.equal(rendered.frames, "artboards");
});

test("a canvas that is not live renders without any live code", () => {
  const rendered = renderLive(undefined);
  assert.equal(rendered.live, null);
  assert.equal(rendered.html.includes("artiflow-share-canvas"), false);
  assert.equal(rendered.html.includes("scene-reservation"), false);
});

test("the live scripts parse and check who sends each message", () => {
  const controller = canvasControllerScript(canvasLiveControllerScript());
  assert.doesNotThrow(() => new vm.Script(controller));
  assert.doesNotThrow(() => new vm.Script(SHARE_CANVAS_LIVE_SCRIPT));
  assert.match(controller, /event\.source !== window\.parent/);
  assert.match(SHARE_CANVAS_LIVE_SCRIPT, /event\.source !== canvas\.contentWindow/);
  assert.equal(/[?&]token=/.test(SHARE_CANVAS_LIVE_SCRIPT), false);
});

test("reduced motion stops every canvas presence animation", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const reduced = css.split("@media (prefers-reduced-motion: reduce)").slice(1).join("\n");
  assert.match(reduced, /\.canvas-reservation/);
  assert.match(reduced, /\.canvas-agent-cursor/);
  assert.match(renderLive({ reservations: [] }).html, /prefers-reduced-motion:reduce\)\{\.scene-reservation::before/);
});

const ANNOUNCED_AT = "2026-12-14T10:00:00.000Z";
const canvasAnnouncementOfSnapshot = (
  target: Record<string, unknown>,
  overrides: { artifactId?: string; tabId?: string; kind?: "canvas" | "markdown"; expiresInMs?: number } = {},
) =>
  ({
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: {
      announcementId: "ann_canvas",
      artifactId: overrides.artifactId ?? "artifact-1",
      tabId: overrides.tabId ?? "main",
      kind: overrides.kind ?? "canvas",
      target,
      createdAt: ANNOUNCED_AT,
      expiresAt: new Date(Date.parse(ANNOUNCED_AT) + (overrides.expiresInMs ?? EDIT_ANNOUNCEMENT_TTL_MS)).toISOString(),
    },
  }) as unknown as GenerationLiveSnapshot;

test("a canvas announcement adds a blinking ghost for add-frame, a box for edit-frame and move-frame, and expires at thirty seconds", () => {
  const scene = sceneOf(frame("f1"));
  const now = Date.parse(ANNOUNCED_AT);
  const add = canvasAnnouncementOfSnapshot({
    kind: "add-frame",
    pageId: "page-1",
    placement: { x: 1400, y: 0, w: 390, h: 844 },
  });
  const ghost = canvasReservationsOf(add, scene, "page-1", new Set(), now);
  assert.equal(ghost.length, 1);
  assert.equal(ghost[0]?.announcement, "add-frame");
  assert.equal(ghost[0]?.active, true);
  assert.equal(ghost[0]?.label, "", "the ghost carries no visible prose label");
  assert.equal(ghost[0]?.w, 390);
  assert.equal(announcementPageOf(canvasAnnouncementOf(add, now), scene), "page-1");

  const edit = canvasAnnouncementOfSnapshot({ kind: "edit-frame", frameId: "f1" });
  const edited = canvasReservationsOf(edit, scene, "page-1", new Set(), now);
  assert.equal(edited.length, 1);
  assert.equal(edited[0]?.announcement, "edit-frame");
  assert.equal(edited[0]?.frameId, "f1");
  assert.equal(edited[0]?.x, 0);
  assert.equal(edited[0]?.label, "");
  assert.equal(announcementPageOf(canvasAnnouncementOf(edit, now), scene), "page-1");

  const move = canvasAnnouncementOfSnapshot({ kind: "move-frame", frameId: "f1" });
  assert.equal(canvasReservationsOf(move, scene, "page-1", new Set(), now)[0]?.announcement, "move-frame");

  const expired = canvasReservationsOf(add, scene, "page-1", new Set(), now + EDIT_ANNOUNCEMENT_TTL_MS);
  assert.deepEqual(expired, [], "the announcement disappears at thirty seconds");
  assert.equal(canvasAnnouncementOf(add, now + EDIT_ANNOUNCEMENT_TTL_MS), null);
});

test("a canvas announcement for an unknown frame, another tab or another kind adds no presence", () => {
  const scene = sceneOf(frame("f1"));
  const now = Date.parse(ANNOUNCED_AT);
  const unknown = canvasAnnouncementOfSnapshot({ kind: "edit-frame", frameId: "f-missing" });
  assert.deepEqual(canvasReservationsOf(unknown, scene, "page-1", new Set(), now), []);
  const otherTab = canvasAnnouncementOfSnapshot({ kind: "edit-frame", frameId: "f1" }, { tabId: "main-2" });
  assert.deepEqual(canvasReservationsOf(otherTab, scene, "page-1", new Set(), now), []);
  const markdown = canvasAnnouncementOfSnapshot({ kind: "edit-frame", frameId: "f1" }, { kind: "markdown" });
  assert.equal(canvasAnnouncementOf(markdown, now), null);
  assert.deepEqual(canvasReservationsOf(markdown, scene, "page-1", new Set(), now), []);
  assert.equal(
    planKeyOf(canvasAnnouncementOfSnapshot({ kind: "add-frame" })),
    "  0",
    "no session still yields a stable plan key",
  );
});

test("an explicit canvas announcement takes the active highlight and cursor from the generation intent", () => {
  const scene = sceneOf(frame("f1"));
  const now = Date.parse(ANNOUNCED_AT);
  const base = snapshotOf({ reservations: [reserve("res-1", "pending", 1200)] });
  const both = {
    ...base,
    announcement: {
      announcementId: "ann_1",
      artifactId: "artifact-1",
      tabId: "main",
      kind: "canvas",
      target: { kind: "add-frame", placement: { x: 100, y: 100, w: 200, h: 120 } },
      createdAt: ANNOUNCED_AT,
      expiresAt: new Date(now + EDIT_ANNOUNCEMENT_TTL_MS).toISOString(),
    },
  } as unknown as GenerationLiveSnapshot;
  const reservations = canvasReservationsOf(both, scene, "page-1", new Set(), now);
  const intent = reservations.find((entry) => entry.id === "res-1");
  const ghost = reservations.find((entry) => entry.announcement === "add-frame");
  assert.ok(intent);
  assert.ok(ghost);
  assert.equal(intent.active, false, "the generation intent yields the highlight to the explicit announcement");
  assert.equal(ghost.active, true);
});

test("the canvas renders announcement outlines above frames and lets pointers through", () => {
  const stage = readFileSync(new URL("../apps/dashboard/src/canvas/stage/CanvasStage.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const framesAt = stage.indexOf("frames.map(");
  const announcementAt = stage.indexOf("agent={announcementAgent}");
  assert.ok(framesAt >= 0 && announcementAt > framesAt, "the announcement layer renders after the frames");
  const start = css.indexOf(".canvas-reservation-announcement {");
  assert.ok(start >= 0);
  const block = css.slice(start, css.indexOf("}", start));
  assert.match(block, /pointer-events: none/);
  assert.match(block, /z-index: 3/);
});
