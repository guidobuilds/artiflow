import assert from "node:assert/strict";
import { test } from "node:test";

import type { GenerationLiveSnapshot } from "../apps/dashboard/src/generation-live.ts";
import {
  docV2McpSessionPresenceOf,
  docV2PeoplePresenceOf,
  docV2PresenceScrollTopOf,
  docV2PresenceTargetId,
} from "../apps/dashboard/src/doc-v2/doc-v2-presence.ts";

const snapshotOf = (
  input: {
    artifactId?: string;
    tabId?: string;
    kind?: "markdown" | "canvas";
    status?: "active" | "completed" | "cancelled" | "failed";
    intent?: { label: string; reservationId?: string } | null;
  } = {},
): GenerationLiveSnapshot => {
  const generation = {
    sessionId: "mcp-session-1",
    artifactId: input.artifactId ?? "artifact-1",
    tabId: input.tabId ?? "main",
    kind: input.kind ?? "markdown",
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
    shareable: { kind: "markdown", formatVersion: 2, text: "", blocks: [] },
  };
};

test("people presence is scoped to this artifact and tab, skips agents and hides malformed entries", () => {
  const states = new Map<number, unknown>([
    [
      1,
      {
        user: { id: "user-owner", name: "Owner" },
        docV2: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "main", color: "#111111" },
      },
    ],
    [
      2,
      {
        user: { id: "user-editor", name: "  Editor  " },
        docV2: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "main", color: "#222222" },
      },
    ],
    [
      3,
      {
        user: { id: "user-other-tab", name: "Other tab" },
        docV2: { kind: "person", surface: "web", artifactId: "artifact-1", tabId: "chapter", color: "#333333" },
      },
    ],
    [
      4,
      {
        user: { id: "user-other-artifact", name: "Other artifact" },
        docV2: { kind: "person", surface: "web", artifactId: "artifact-2", tabId: "main", color: "#444444" },
      },
    ],
    [
      5,
      {
        user: { id: "agent-1", name: "Agent" },
        docV2: { kind: "agent", surface: "web", artifactId: "artifact-1", tabId: "main" },
      },
    ],
    [6, { user: { id: "", name: "No id" } }],
    [7, null],
  ]);
  const people = docV2PeoplePresenceOf(states, {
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
  const duplicate = docV2PeoplePresenceOf(
    new Map<number, unknown>([
      [1, { user: { id: "user-owner", name: "Owner" }, docV2: { tabId: "main" } }],
      [2, { user: { id: "user-owner", name: "Owner" }, docV2: { tabId: "main" } }],
    ]),
    { artifactId: "artifact-1", tabId: "main", selfConnectionId: 2 },
  );
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0]?.self, true, "the self flag survives deduplication");
});

test("MCP session presence only reports the current tab and keeps the agent target separate from private content", () => {
  assert.equal(
    docV2McpSessionPresenceOf(snapshotOf(), { artifactId: "artifact-1", tabId: "main" })?.sessionId,
    "mcp-session-1",
  );
  assert.equal(
    docV2McpSessionPresenceOf(snapshotOf({ tabId: "chapter" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a session on another tab is not present here",
  );
  assert.equal(
    docV2McpSessionPresenceOf(snapshotOf({ artifactId: "artifact-2" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a session on another artifact is not present here",
  );
  assert.equal(
    docV2McpSessionPresenceOf(snapshotOf({ kind: "canvas" }), { artifactId: "artifact-1", tabId: "main" }),
    null,
    "a canvas session is not a Markdown session",
  );
  const active = docV2McpSessionPresenceOf(snapshotOf(), { artifactId: "artifact-1", tabId: "main" });
  assert.deepEqual(active?.phase, { kind: "writing", reservationId: "n_res_a", label: "Redactando" });
  assert.equal(active?.label, "Agent is writing Redactando");
  assert.equal(active?.targetId, "n_res_a");
  assert.equal(docV2PresenceTargetId(snapshotOf()), "n_res_a");
  assert.equal(
    docV2PresenceTargetId(snapshotOf({ intent: { label: "Sin destino" } })),
    null,
    "an intent without a reservation target never highlights or follows a block",
  );
  const closed = docV2McpSessionPresenceOf(snapshotOf({ status: "completed" }), {
    artifactId: "artifact-1",
    tabId: "main",
  });
  assert.equal(closed?.label, "Agent finished");
  assert.equal(closed?.targetId, null, "a closed session has no active target");
});

test("follow scroll keeps a visible target still, centers an off-screen one and aligns a tall block without focus", () => {
  const scroller = { top: 100, bottom: 700, height: 600 };
  assert.equal(
    docV2PresenceScrollTopOf({
      target: { top: 220, bottom: 260, height: 40 },
      scroller,
      scrollTop: 40,
      margin: 96,
    }),
    null,
    "a block already inside the comfortable viewport is not scrolled",
  );
  const centered = docV2PresenceScrollTopOf({
    target: { top: 760, bottom: 800, height: 40 },
    scroller,
    scrollTop: 40,
    margin: 96,
  });
  assert.equal(centered, 420, "an off-screen block centers inside the scroller");
  const tall = docV2PresenceScrollTopOf({
    target: { top: 780, bottom: 1240, height: 460 },
    scroller,
    scrollTop: 40,
    margin: 96,
  });
  assert.equal(tall, 624, "a block taller than the comfortable viewport aligns below the top margin");
  assert.equal(
    docV2PresenceScrollTopOf({
      target: { top: 40, bottom: 60, height: 20 },
      scroller: { top: 0, bottom: 320, height: 320 },
      scrollTop: 0,
      margin: 96,
    }),
    0,
    "the scroll target is clamped to non-negative content offsets",
  );
});
