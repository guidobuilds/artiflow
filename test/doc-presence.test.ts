import assert from "node:assert/strict";
import { test } from "node:test";

import type { GenerationLiveSnapshot } from "../apps/dashboard/src/generation-live.ts";
import {
  docMcpSessionPresenceOf,
  docPeoplePresenceOf,
  docPresenceScrollTopOf,
  docPresenceTargetId,
} from "../apps/dashboard/src/document/doc-presence.ts";

const snapshotOf = (
  input: {
    artifactId?: string;
    tabId?: string;
    kind?: "doc" | "canvas";
    status?: "active" | "completed" | "cancelled" | "failed";
    intent?: { label: string; reservationId?: string } | null;
  } = {},
): GenerationLiveSnapshot => {
  const generation = {
    sessionId: "mcp-session-1",
    artifactId: input.artifactId ?? "artifact-1",
    tabId: input.tabId ?? "main",
    kind: input.kind ?? "doc",
    title: "Plan",
    status: input.status ?? "active",
    activity: "working" as const,
    currentIntent: input.intent === undefined ? { label: "Redactando", reservationId: "n_res_a" } : input.intent,
    progressSeq: 1,
    shareableSeq: 0,
    reservations: [
      { id: "n_res_a", label: "Resumen", state: "pending" as const },
      { id: "n_res_b", label: "Riesgos", state: "pending" as const },
    ],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    lastActivityAt: "2026-12-20T10:00:00.000Z",
    closedAt: null,
  };
  return {
    progressSeq: 1,
    shareableSeq: 0,
    generation,
    shareable: { kind: "doc", formatVersion: 2, text: "", blocks: [] },
  };
};

test("people presence is scoped to this artifact and tab, skips agents and hides malformed entries", () => {
  const states = new Map<number, unknown>([
    [
      1,
      {
        user: { id: "user-owner", name: "Owner" },
        doc: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "main", color: "#111111" },
      },
    ],
    [
      2,
      {
        user: { id: "user-editor", name: "  Editor  " },
        doc: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "main", color: "#222222" },
      },
    ],
    [
      3,
      {
        user: { id: "user-other-tab", name: "Other tab" },
        doc: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "chapter", color: "#333333" },
      },
    ],
    [
      4,
      {
        user: { id: "user-other-artifact", name: "Other artifact" },
        doc: { kind: "person", surface: "web", artifactId: "artifact-2", tabId: "main", color: "#444444" },
      },
    ],
    [
      5,
      {
        user: { id: "agent-1", name: "Agent" },
        doc: { kind: "agent", surface: "web", artifactId: "artifact-1", tabId: "main" },
      },
    ],
    [6, { user: { id: "", name: "No id" } }],
    [7, null],
  ]);
  const people = docPeoplePresenceOf(states, {
    artifactId: "artifact-1",
    tabId: "main",
    selfConnectionId: 1,
  });
  assert.deepEqual(
    people.map((person) => [person.userId, person.name, person.self, person.color]),
    [
      ["user-owner", "Owner", true, "#111111"],
      ["user-editor", "Editor", false, "#222222"],
    ],
  );
  const duplicate = docPeoplePresenceOf(
    new Map<number, unknown>([
      [1, { user: { id: "user-owner", name: "Owner" }, doc: { tabId: "main" } }],
      [2, { user: { id: "user-owner", name: "Owner" }, doc: { tabId: "main" } }],
    ]),
    { artifactId: "artifact-1", tabId: "main", selfConnectionId: 2 },
  );
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0]?.self, true, "the self flag survives deduplication");
});

test("MCP session presence only reports the current tab and keeps the agent target separate from private content", () => {
  assert.equal(
    docMcpSessionPresenceOf(snapshotOf(), { artifactId: "artifact-1", tabId: "main" })?.sessionId,
    "mcp-session-1",
  );
  assert.equal(
    docMcpSessionPresenceOf(snapshotOf({ tabId: "chapter" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a session on another tab is not present here",
  );
  assert.equal(
    docMcpSessionPresenceOf(snapshotOf({ artifactId: "artifact-2" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a session on another artifact is not present here",
  );
  assert.equal(
    docMcpSessionPresenceOf(snapshotOf({ kind: "canvas" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a canvas session is not a Markdown session",
  );
  const active = docMcpSessionPresenceOf(snapshotOf(), { artifactId: "artifact-1", tabId: "main" });
  assert.deepEqual(active?.phase, { kind: "writing", reservationId: "n_res_a", label: "Redactando" });
  assert.equal(active?.label, "Agent is writing Redactando");
  assert.equal(active?.targetId, "n_res_a");
  assert.equal(docPresenceTargetId(snapshotOf()), "n_res_a");
  assert.equal(
    docPresenceTargetId(snapshotOf({ intent: { label: "Sin destino" } })),
    null,
    "an intent without a reservation target never highlights or follows a block",
  );
  const closed = docMcpSessionPresenceOf(snapshotOf({ status: "completed" }), {
    artifactId: "artifact-1",
    tabId: "main",
  });
  assert.equal(closed?.label, "Agent finished");
  assert.equal(closed?.targetId, null, "a closed session has no active target");
});

test("follow scroll keeps a visible target still, centers an off-screen one and aligns a tall block without focus", () => {
  const scroller = { top: 100, bottom: 700, height: 600 };
  assert.equal(
    docPresenceScrollTopOf({
      target: { top: 220, bottom: 260, height: 40 },
      scroller,
      scrollTop: 40,
      margin: 96,
    }),
    null,
    "a block already inside the comfortable viewport is not scrolled",
  );
  const centered = docPresenceScrollTopOf({
    target: { top: 760, bottom: 800, height: 40 },
    scroller,
    scrollTop: 40,
    margin: 96,
  });
  assert.equal(centered, 420, "an off-screen block centers inside the scroller");
  const tall = docPresenceScrollTopOf({
    target: { top: 780, bottom: 1240, height: 460 },
    scroller,
    scrollTop: 40,
    margin: 96,
  });
  assert.equal(tall, 624, "a block taller than the comfortable viewport aligns below the top margin");
  assert.equal(
    docPresenceScrollTopOf({
      target: { top: 40, bottom: 60, height: 20 },
      scroller: { top: 0, bottom: 320, height: 320 },
      scrollTop: 0,
      margin: 96,
    }),
    0,
    "the scroll target is clamped to non-negative content offsets",
  );
});
