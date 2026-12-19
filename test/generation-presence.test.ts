import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { GenerationLiveSnapshot } from "../apps/dashboard/src/generation-live.ts";
import {
  GenerationLiveConnection,
  IDLE_POLL_MS,
  LIVE_WATCH_MS,
  type LiveConnectionState,
  type SnapshotRead,
  type StreamHandlers,
} from "../apps/dashboard/src/generation-connection.ts";
import {
  activeAnnouncementOf,
  agentTargetOf,
  EDIT_ANNOUNCEMENT_TTL_MS,
  editAnnouncementOf,
  followManual,
  followResume,
  followTarget,
  generationPhaseLabel,
  generationPhaseOf,
  initialFollow,
  planReveal,
  readerBlocksOf,
  revealBlocksOf,
  revealDuration,
  revealTargetsOf,
  shareableOwnsReader,
  followKeep,
  createScrollGuard,
  OWN_SCROLL_MS,
  OWN_SCROLL_TAIL_MS,
  topLevelGroupsOf,
  REVEAL_MAX_MS,
  REVEAL_MIN_MS,
} from "../apps/dashboard/src/generation-presence.ts";

type Overrides = {
  progressSeq?: number;
  shareableSeq?: number;
  status?: NonNullable<GenerationLiveSnapshot["generation"]>["status"];
  activity?: NonNullable<GenerationLiveSnapshot["generation"]>["activity"];
  intent?: NonNullable<GenerationLiveSnapshot["generation"]>["currentIntent"];
  reservations?: NonNullable<GenerationLiveSnapshot["generation"]>["reservations"];
  text?: string;
  blocks?: Extract<NonNullable<GenerationLiveSnapshot["shareable"]>, { kind: "markdown" }>["blocks"];
  sessionId?: string;
};

const SHARED_TEXT = ["# Plan", "", "> [!pending] Resumen", "", "> [!pending] Riesgos"].join("\n");

const snapshotOf = (overrides: Overrides = {}): GenerationLiveSnapshot => {
  const progressSeq = overrides.progressSeq ?? 0;
  const shareableSeq = overrides.shareableSeq ?? 0;
  return {
    progressSeq,
    shareableSeq,
    generation: {
      sessionId: overrides.sessionId ?? "s1",
      artifactId: "a1",
      tabId: "main",
      kind: "markdown",
      title: "Plan",
      status: overrides.status ?? "active",
      activity: overrides.activity ?? "working",
      currentIntent: overrides.intent === undefined ? null : overrides.intent,
      progressSeq,
      shareableSeq,
      reservations: overrides.reservations ?? [
        { id: "b_a", label: "Resumen", state: "pending" },
        { id: "b_b", label: "Riesgos", state: "pending" },
      ],
      createdAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T10:00:00.000Z",
      lastActivityAt: "2026-12-14T10:00:00.000Z",
      closedAt: null,
    },
    shareable: {
      kind: "markdown",
      formatVersion: 1,
      text: overrides.text ?? SHARED_TEXT,
      blocks: overrides.blocks ?? [
        { blockId: "b_h", kind: "heading", ordinal: 0, line: 1, endLine: 1, hash: "h1", origin: "shared" },
        { blockId: "b_a", kind: "pending", ordinal: 1, line: 3, endLine: 3, hash: "pa", origin: "generation" },
        { blockId: "b_b", kind: "pending", ordinal: 2, line: 5, endLine: 5, hash: "pb", origin: "generation" },
      ],
    },
  };
};

test("the agent target follows the reservation id of the current intent, never a title or an index", () => {
  assert.equal(agentTargetOf(null), null);
  assert.equal(agentTargetOf(snapshotOf()), null, "no intent means no cursor");
  assert.equal(agentTargetOf(snapshotOf({ intent: { label: "Resumen" } })), null, "an intent without a target");
  assert.deepEqual(agentTargetOf(snapshotOf({ intent: { label: "Escribiendo", reservationId: "b_b" } })), {
    reservationId: "b_b",
    label: "Escribiendo",
  });
  assert.equal(
    agentTargetOf(snapshotOf({ intent: { label: "Riesgos", reservationId: "b_gone" } })),
    null,
    "an unknown reservation never falls back to a block with the same label",
  );
  assert.equal(
    agentTargetOf(
      snapshotOf({
        intent: { label: "Resumen", reservationId: "b_a" },
        reservations: [
          { id: "b_a", label: "Resumen", state: "withdrawn" },
          { id: "b_b", label: "Riesgos", state: "pending" },
        ],
      }),
    ),
    null,
    "a withdrawn target retires the cursor instead of jumping to the next reservation",
  );
  assert.equal(
    agentTargetOf(snapshotOf({ status: "completed", intent: { label: "Resumen", reservationId: "b_a" } })),
    null,
    "a closed session never keeps a cursor",
  );
});

test("the phase distinguishes preparing, writing, working without a target, waiting and every closed state", () => {
  assert.equal(generationPhaseOf(null).kind, "none");
  assert.equal(generationPhaseOf(snapshotOf()).kind, "preparing");
  assert.deepEqual(generationPhaseOf(snapshotOf({ intent: { label: "Resumen", reservationId: "b_a" } })), {
    kind: "writing",
    reservationId: "b_a",
    label: "Resumen",
  });
  assert.deepEqual(generationPhaseOf(snapshotOf({ intent: { label: "Investigando fuentes" } })), {
    kind: "working",
    label: "Investigando fuentes",
  });
  assert.equal(generationPhaseOf(snapshotOf({ activity: "idle" })).kind, "waiting");
  assert.equal(generationPhaseOf(snapshotOf({ status: "completed" })).kind, "completed");
  assert.equal(generationPhaseOf(snapshotOf({ status: "cancelled" })).kind, "cancelled");
  assert.equal(generationPhaseOf(snapshotOf({ status: "failed" })).kind, "failed");
  for (const snapshot of [snapshotOf(), snapshotOf({ status: "failed" }), snapshotOf({ activity: "idle" })])
    assert.doesNotMatch(generationPhaseLabel(generationPhaseOf(snapshot)), /%|\d/, "no invented percentages");
});

test("the phase wording matches the old pill for every state", () => {
  assert.equal(generationPhaseLabel({ kind: "none" }), "");
  assert.equal(generationPhaseLabel({ kind: "preparing" }), "Agent is preparing…");
  assert.equal(
    generationPhaseLabel({ kind: "writing", reservationId: "r", label: "Introduction" }),
    "Agent is writing Introduction",
  );
  assert.equal(generationPhaseLabel({ kind: "writing", reservationId: "r", label: "" }), "Agent is writing");
  assert.equal(
    generationPhaseLabel({ kind: "writing", reservationId: "r", label: "Introduction" }, "canvas"),
    "Agent is designing Introduction",
  );
  assert.equal(generationPhaseLabel({ kind: "working", label: null }), "Agent is working");
  assert.equal(generationPhaseLabel({ kind: "working", label: "Intro" }), "Agent is working: Intro");
  assert.equal(generationPhaseLabel({ kind: "waiting" }), "Agent is waiting");
  assert.equal(generationPhaseLabel({ kind: "completed" }), "Agent finished");
  assert.equal(generationPhaseLabel({ kind: "cancelled" }), "Agent stopped");
  assert.equal(generationPhaseLabel({ kind: "failed" }), "Agent could not finish");
});

test("follow starts paused, stays put on new targets, and only an explicit resume moves to the target", () => {
  let state = initialFollow();
  assert.equal(state.mode, "paused", "the default view never follows an agent on its own");
  let decision = followTarget(state, "b_a");
  assert.equal(decision.scrollTo, null, "an agent target does not move a default paused view");
  state = decision.state;
  decision = followTarget(state, "b_b");
  assert.equal(decision.scrollTo, null, "a later target does not reactivate following");
  state = decision.state;
  decision = followKeep(state);
  assert.equal(decision.scrollTo, null, "new live content keeps a paused view in place");
  decision = followResume(state);
  assert.equal(decision.state.mode, "following");
  assert.equal(decision.scrollTo, "b_b", "resume jumps to the current target");
  state = decision.state;
  decision = followTarget(state, "b_b");
  assert.equal(decision.scrollTo, null, "the same section does not scroll again");
  state = followManual(decision.state).state;
  assert.equal(state.mode, "paused");
  decision = followTarget(state, "b_c");
  assert.equal(decision.scrollTo, null, "a manual pause survives the next batch");
  state = decision.state;
  decision = followTarget(state, null);
  state = decision.state;
  decision = followTarget(state, "b_c");
  assert.equal(decision.scrollTo, null, "a pause between batches does not reactivate following either");
  state = decision.state;
  decision = followResume(state);
  assert.equal(decision.scrollTo, "b_c", "a later resume returns to the current target");
  assert.equal(
    followResume(followManual(initialFollow()).state).scrollTo,
    null,
    "resume without a target only arms it",
  );
});

test("reveal is quick but perceptible, speeds up when batches pile up and is skipped for late joins and reduced motion", () => {
  assert.equal(revealDuration(0, 0), REVEAL_MIN_MS);
  assert.equal(revealDuration(10_000, 0), REVEAL_MAX_MS);
  assert.ok(revealDuration(200, 2) < revealDuration(200, 0));
  const blocks = [
    { key: "b_a", text: "x".repeat(200), reveal: true },
    { key: "b_h", text: "Plan", reveal: false },
  ];
  assert.deepEqual(planReveal(blocks, { initial: true, reducedMotion: false, queued: 0 }), []);
  assert.deepEqual(planReveal(blocks, { initial: false, reducedMotion: true, queued: 0 }), []);
  const planned = planReveal(blocks, { initial: false, reducedMotion: false, queued: 0 });
  assert.deepEqual(
    planned.map((entry) => entry.key),
    ["b_a"],
  );
  assert.equal(planned[0]?.durationMs, revealDuration(200, 0));
  const burst = planReveal(
    [
      { key: "a", text: "x".repeat(200), reveal: true },
      { key: "b", text: "x".repeat(200), reveal: true },
    ],
    { initial: false, reducedMotion: false, queued: 1 },
  );
  assert.ok(burst.every((entry) => entry.durationMs < revealDuration(200, 0)));
});

test("readers see the shareable blocks with their ids and intents, and only new generation content is revealed", () => {
  const before = readerBlocksOf(snapshotOf().shareable!);
  assert.deepEqual(
    before.map((block) => [block.id, block.kind, block.intent]),
    [
      ["b_h", "heading", null],
      ["b_a", "pending", "Resumen"],
      ["b_b", "pending", "Riesgos"],
    ],
  );
  assert.equal(before[1]?.text, "> [!pending] Resumen");
  const delivered = snapshotOf({
    shareableSeq: 1,
    text: ["# Plan", "", "Resumen entregado.", "", "> [!pending] Riesgos"].join("\n"),
    blocks: [
      { blockId: "b_h", kind: "heading", ordinal: 0, line: 1, endLine: 1, hash: "h1", origin: "shared" },
      { blockId: "b_a", kind: "paragraph", ordinal: 1, line: 3, endLine: 3, hash: "da", origin: "generation" },
      { blockId: "b_b", kind: "pending", ordinal: 2, line: 5, endLine: 5, hash: "pb", origin: "generation" },
    ],
  });
  const after = readerBlocksOf(delivered.shareable!);
  assert.equal(after[1]?.text, "Resumen entregado.");
  assert.deepEqual(
    revealBlocksOf(before, after).map((block) => [block.key, block.reveal]),
    [
      ["b_h", false],
      ["b_a", true],
      ["b_b", false],
    ],
  );
  assert.ok(
    revealBlocksOf(null, after).every((block) => !block.reveal),
    "a late join reveals nothing",
  );
  assert.equal(
    after.some((block) => block.text.includes("privado")),
    false,
  );
});

test("a delivered section keeps its reservation id, splits into list items and is revealed as whole top-level nodes", () => {
  const before = readerBlocksOf(
    snapshotOf({
      text: ["# Plan", "", "> [!pending] Objetivos", "", "> [!pending] Riesgos"].join("\n"),
      blocks: [
        { blockId: "b_h", kind: "heading", ordinal: 0, line: 1, endLine: 1, hash: "h", origin: "shared" },
        { blockId: "b_o", kind: "pending", ordinal: 1, line: 3, endLine: 3, hash: "po", origin: "shared" },
        { blockId: "b_r", kind: "pending", ordinal: 2, line: 5, endLine: 5, hash: "pr", origin: "shared" },
      ],
    }).shareable!,
  );
  const after = readerBlocksOf(
    snapshotOf({
      shareableSeq: 1,
      text: ["# Plan", "", "## Objetivos", "", "- uno", "- dos", "", "Párrafo.", "", "> [!pending] Riesgos"].join("\n"),
      blocks: [
        { blockId: "b_h", kind: "heading", ordinal: 0, line: 1, endLine: 1, hash: "h", origin: "shared" },
        { blockId: "b_o", kind: "heading", ordinal: 1, line: 3, endLine: 3, hash: "ho", origin: "shared" },
        { blockId: "b_l1", kind: "list-item", ordinal: 2, line: 5, endLine: 5, hash: "l1", origin: "generation" },
        { blockId: "b_l2", kind: "list-item", ordinal: 3, line: 6, endLine: 6, hash: "l2", origin: "generation" },
        { blockId: "b_p", kind: "paragraph", ordinal: 4, line: 8, endLine: 8, hash: "p", origin: "generation" },
        { blockId: "b_r", kind: "pending", ordinal: 5, line: 10, endLine: 10, hash: "pr", origin: "shared" },
      ],
    }).shareable!,
  );
  assert.deepEqual(topLevelGroupsOf(after), [0, 1, 2, 2, 3, 4]);
  assert.deepEqual(
    revealBlocksOf(before, after).map((block) => [block.key, block.reveal]),
    [
      ["b_h", false],
      ["b_o", true],
      ["b_l1", true],
      ["b_l2", true],
      ["b_p", true],
      ["b_r", false],
    ],
  );
  const plan = planReveal(revealBlocksOf(before, after), { initial: false, reducedMotion: false, queued: 0 });
  assert.deepEqual(
    revealTargetsOf(after, plan).map((target) => target.group),
    [1, 2, 3],
    "the two list items reveal as the one list node they render as",
  );
  const edited = after.map((block) => (block.id === "b_p" ? { ...block, hash: "p2", text: "Editado." } : block));
  assert.ok(
    revealBlocksOf(after, edited).every((block) => !block.reveal),
    "a later edit of delivered content is never replayed",
  );
});

type FakeStream = { handlers: StreamHandlers; lastEventId: string | null; closed: boolean };

const harness = (reads: SnapshotRead[]) => {
  const states: LiveConnectionState[] = [];
  const streams: FakeStream[] = [];
  const timers: { callback: () => void; ms: number; cleared: boolean }[] = [];
  const connection = new GenerationLiveConnection({
    readSnapshot: async () => reads.shift() ?? { kind: "error" },
    openStream: (lastEventId, handlers) => {
      const stream: FakeStream = { handlers, lastEventId, closed: false };
      streams.push(stream);
      return {
        close: () => {
          stream.closed = true;
        },
      };
    },
    setTimer: (callback, ms) => {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
    onChange: (state) => states.push(state),
  });
  return { connection, states, streams, timers };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("the live connection dedupes, ignores stale events, resyncs after a gap or drop, and stops when the session closes", async () => {
  const { connection, states, streams, timers } = harness([
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 2 }) },
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 6, shareableSeq: 3 }) },
  ]);
  connection.start();
  await flush();
  assert.equal(states.length, 1);
  assert.equal(states[0]?.initial, true, "the first snapshot is a late join, shown directly");
  assert.equal(streams.length, 1);
  assert.equal(streams[0]?.lastEventId, "2");
  const stream = streams[0]!;
  stream.handlers.onMessage(JSON.stringify(snapshotOf({ progressSeq: 2 })));
  stream.handlers.onMessage(JSON.stringify(snapshotOf({ progressSeq: 1 })));
  stream.handlers.onMessage("not json");
  assert.equal(states.length, 1, "duplicates, stale and malformed events change nothing");
  stream.handlers.onMessage(JSON.stringify(snapshotOf({ progressSeq: 3, shareableSeq: 1 })));
  assert.equal(states.length, 2);
  assert.equal(states[1]?.initial, false);
  assert.equal(states[1]?.shareableChanged, true);
  stream.handlers.onMessage(
    JSON.stringify(snapshotOf({ progressSeq: 4, shareableSeq: 1, intent: { label: "Riesgos", reservationId: "b_b" } })),
  );
  assert.equal(states[2]?.shareableChanged, false, "an intent change alone does not rerender content");
  stream.handlers.onError();
  assert.equal(stream.closed, true);
  const retries = () => timers.filter((timer) => timer.ms !== LIVE_WATCH_MS && timer.ms !== IDLE_POLL_MS);
  assert.equal(retries().length, 1, "a drop schedules one reconnect");
  retries()[0]!.callback();
  await flush();
  assert.equal(states.at(-1)?.snapshot?.progressSeq, 6, "the reconnect resyncs from a full snapshot");
  assert.equal(streams.length, 2);
  assert.equal(streams[1]?.lastEventId, "6");
  streams[1]!.handlers.onMessage(JSON.stringify(snapshotOf({ progressSeq: 7, shareableSeq: 4, status: "completed" })));
  assert.equal(states.at(-1)?.snapshot?.generation?.status, "completed");
  assert.equal(streams[1]?.closed, true, "a closed session closes the stream");
  streams[1]!.handlers.onError();
  assert.equal(retries().length, 1, "no reconnect loop after the session closed");
  connection.stop();
});

test("a stream that goes silent behind a proxy is caught by the watch and resynced, never twice", async () => {
  const { connection, states, streams, timers } = harness([
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 2 }) },
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 2 }) },
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 5, shareableSeq: 2 }) },
    { kind: "gone" },
  ]);
  connection.start();
  await flush();
  const watches = () => timers.filter((timer) => timer.ms === LIVE_WATCH_MS);
  const fire = async () => {
    watches().at(-1)!.callback();
    await flush();
  };
  assert.equal(watches().length, 1, "an open stream is watched");
  await fire();
  assert.equal(streams.length, 1, "a snapshot the stream already gave keeps the same stream");
  assert.equal(states.length, 1);
  assert.equal(watches().length, 2, "and the watch goes on");
  await fire();
  assert.equal(streams[0]?.closed, true, "a snapshot ahead of the stream replaces the silent stream");
  assert.equal(states.at(-1)?.snapshot?.progressSeq, 5);
  assert.equal(states.at(-1)?.shareableChanged, true);
  assert.equal(streams.length, 2);
  assert.equal(streams[1]?.lastEventId, "5");
  const scheduled = watches().length;
  await fire();
  assert.equal(states.at(-1)?.gone, true, "a link revoked while the stream was silent clears the view");
  assert.equal(streams[1]?.closed, true);
  assert.equal(watches().length, scheduled, "a gone link is no longer watched");
});

test("no session reports a quiet empty state, a later session starts on probe, and a gone link stops for good", async () => {
  const { connection, states, streams } = harness([
    { kind: "none" },
    { kind: "ok", snapshot: snapshotOf({ progressSeq: 0 }) },
    { kind: "gone" },
  ]);
  connection.start();
  await flush();
  assert.equal(states.length, 1);
  assert.equal(states[0]?.snapshot, null);
  assert.equal(streams.length, 0, "no stream without an active session");
  await connection.probe();
  assert.equal(states.at(-1)?.snapshot?.progressSeq, 0);
  assert.equal(streams.length, 1);
  streams[0]!.handlers.onError();
  await connection.probe();
  assert.equal(states.at(-1)?.gone, true);
  assert.equal(states.at(-1)?.snapshot, null, "nothing from the revoked session lingers");
  await connection.probe();
  assert.equal(streams.length, 1, "a stopped connection never reopens");
});

test("readers keep the shareable after the session closes until a newer revision is published", () => {
  assert.equal(shareableOwnsReader(null, []), false);
  assert.equal(shareableOwnsReader(snapshotOf(), [{ createdAt: "2030-01-01T00:00:00.000Z" }]), true);
  const closed = snapshotOf({ status: "completed" });
  const closedAt = closed.generation!.closedAt ?? closed.generation!.updatedAt;
  const before = new Date(Date.parse(closedAt) - 1000).toISOString();
  const after = new Date(Date.parse(closedAt) + 1000).toISOString();
  assert.equal(shareableOwnsReader(closed, [{ createdAt: before }]), true, "the private draft never replaces it");
  assert.equal(shareableOwnsReader(closed, [{ createdAt: before }, { createdAt: after }]), false);
});

test("a scroll the page made itself never pauses following, while a later scroll by the reader does", () => {
  let now = 0;
  const guard = createScrollGuard(() => now);
  assert.equal(guard.isManual(), true, "with nothing in flight a scroll is the reader's");
  guard.own();
  now = 100;
  assert.equal(guard.isManual(), false, "the smooth follow scroll is ours");
  for (now = 116; now <= OWN_SCROLL_MS + 400; now += 16) {
    assert.equal(guard.isManual(), false, "a long smooth scroll keeps extending its own window frame by frame");
  }
  now += OWN_SCROLL_TAIL_MS + 10;
  assert.equal(guard.isManual(), true, "once our scroll settles, the next scroll pauses");
  guard.own(OWN_SCROLL_TAIL_MS * 2);
  now += 10;
  assert.equal(guard.isManual(), false, "a document change can shift the page without counting as the reader");
});

test("while following, new content above the target brings it back into view, and a paused view stays put", () => {
  const following = followTarget(followResume(initialFollow()).state, "b_x").state;
  assert.equal(following.mode, "following");
  assert.deepEqual(followTarget(following, "b_x").scrollTo, null, "the same target is not a new jump");
  assert.equal(followKeep(following).scrollTo, "b_x", "a shareable change re-checks the comfort zone");
  const paused = followManual(following).state;
  assert.equal(followKeep(paused).scrollTo, null);
  assert.equal(followKeep(followTarget(following, null).state).scrollTo, null, "no target, no scroll");
  assert.equal(followTarget(initialFollow(), "b_x").scrollTo, null, "the default paused view never scrolls");
});

test("the progressive intent and announcement cursor wrappers never intercept pointers", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  for (const selector of [".markdown-editor .af-agent-announcement", ".markdown-editor .af-agent-presence-cursor"]) {
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} is styled`);
    const block = css.slice(start, css.indexOf("}", start));
    assert.match(block, /pointer-events:\s*none/, `${selector} lets pointers through`);
  }
});

test("the old presence pill rules and component are gone in favour of the status window", () => {
  const css = readFileSync(new URL("../apps/dashboard/src/styles/globals.css", import.meta.url), "utf8");
  const presence = readFileSync(
    new URL("../apps/dashboard/src/components/editor/agent-presence.tsx", import.meta.url),
    "utf8",
  );
  const status = readFileSync(new URL("../apps/dashboard/src/artifact-status.ts", import.meta.url), "utf8");
  assert.equal(css.includes(".agent-status-row"), false);
  assert.equal(css.includes(".agent-status {"), false);
  assert.equal(presence.includes("function AgentStatus"), false);
  assert.equal(presence.includes('className="agent-status"'), false);
  assert.match(status, /title: "An agent is working"/);
  assert.match(status, /id: "follow", label: "Follow"/);
});

const ANNOUNCED_AT = "2026-12-14T10:00:00.000Z";
const announcementOf = (overrides: Record<string, unknown> = {}) => ({
  announcementId: "ann_1",
  artifactId: "a1",
  tabId: "main",
  kind: "markdown" as const,
  target: { kind: "replace-block" as const, blockId: "b_a" },
  createdAt: ANNOUNCED_AT,
  expiresAt: new Date(Date.parse(ANNOUNCED_AT) + EDIT_ANNOUNCEMENT_TTL_MS).toISOString(),
  ...overrides,
});

test("an edit announcement is active until its thirty second expiry and is filtered by kind and tab", () => {
  const live = { ...snapshotOf(), announcement: announcementOf() };
  const start = Date.parse(ANNOUNCED_AT);
  assert.equal(activeAnnouncementOf(live, start)?.announcementId, "ann_1");
  assert.equal(activeAnnouncementOf(live, start + EDIT_ANNOUNCEMENT_TTL_MS - 1)?.announcementId, "ann_1");
  assert.equal(activeAnnouncementOf(live, start + EDIT_ANNOUNCEMENT_TTL_MS), null);
  assert.equal(activeAnnouncementOf(live, start + EDIT_ANNOUNCEMENT_TTL_MS + 5_000), null);
  assert.equal(activeAnnouncementOf(null, start), null);
  assert.equal(editAnnouncementOf(live, { kind: "markdown", tabId: "main", nowMs: start })?.announcementId, "ann_1");
  assert.equal(editAnnouncementOf(live, { kind: "canvas", tabId: "main", nowMs: start }), null);
  assert.equal(editAnnouncementOf(live, { kind: "markdown", tabId: "other", nowMs: start }), null);
});

test("an announcement-only snapshot carries no progressive phase, no cursor target and no shareable ownership", () => {
  const only = {
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: announcementOf(),
  } satisfies GenerationLiveSnapshot;
  assert.equal(
    editAnnouncementOf(only, { kind: "markdown", nowMs: Date.parse(ANNOUNCED_AT) })?.announcementId,
    "ann_1",
  );
  assert.equal(agentTargetOf(only), null);
  assert.deepEqual(generationPhaseOf(only), { kind: "none" });
  assert.equal(shareableOwnsReader(only, []), false);
  assert.equal(
    activeAnnouncementOf(snapshotOf(), Date.parse(ANNOUNCED_AT)),
    null,
    "a session without an announcement has none",
  );
});

test("an idle editor polls until an edit announcement appears, streams it, and returns to polling when it clears", async () => {
  const expiresAt = new Date(Date.now() + EDIT_ANNOUNCEMENT_TTL_MS).toISOString();
  const announced = {
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: announcementOf({ expiresAt }),
  } as unknown as GenerationLiveSnapshot;
  const empty = {
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: null,
  } as unknown as GenerationLiveSnapshot;
  const { connection, states, streams, timers } = harness([{ kind: "none" }, { kind: "ok", snapshot: announced }]);
  connection.start();
  await flush();
  assert.equal(states[0]?.snapshot, null);
  const idlePolls = () => timers.filter((timer) => timer.ms === IDLE_POLL_MS && !timer.cleared);
  assert.equal(idlePolls().length, 1, "an idle page polls for a coming announcement");
  idlePolls().at(-1)!.callback();
  await flush();
  assert.equal(states.at(-1)?.snapshot?.announcement?.announcementId, "ann_1");
  assert.equal(streams.length, 1, "an active announcement opens the live stream");
  streams[0]!.handlers.onMessage(JSON.stringify(empty));
  assert.equal(states.at(-1)?.snapshot?.announcement, null);
  assert.equal(streams[0]?.closed, true, "the stream closes once the announcement is gone");
  assert.equal(timers.at(-1)?.ms, IDLE_POLL_MS, "the page goes back to polling for the next announcement");
  assert.equal(timers.at(-1)?.cleared, false);
  connection.stop();
});

test("a 404 after an announcement clears the stale snapshot and returns to polling", async () => {
  const expiresAt = new Date(Date.now() + EDIT_ANNOUNCEMENT_TTL_MS).toISOString();
  const announced = {
    progressSeq: 0,
    shareableSeq: 0,
    generation: null,
    shareable: null,
    announcement: announcementOf({ expiresAt }),
  } as unknown as GenerationLiveSnapshot;
  const { connection, states, streams, timers } = harness([{ kind: "ok", snapshot: announced }, { kind: "none" }]);
  connection.start();
  await flush();
  assert.equal(states.at(-1)?.snapshot?.announcement?.announcementId, "ann_1");
  assert.equal(streams.length, 1);
  streams[0]!.handlers.onError();
  const retries = () =>
    timers.filter((timer) => timer.ms !== LIVE_WATCH_MS && timer.ms !== IDLE_POLL_MS && !timer.cleared);
  assert.equal(retries().length, 1);
  retries()[0]!.callback();
  await flush();
  assert.equal(states.at(-1)?.snapshot, null, "a 404 clears the vanished announcement");
  assert.equal(timers.at(-1)?.ms, IDLE_POLL_MS, "the page goes back to idle polling");
  connection.stop();
});
