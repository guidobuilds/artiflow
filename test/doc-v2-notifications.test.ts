import assert from "node:assert/strict";
import { test } from "node:test";

import {
  commentNotificationInterventionKey,
  dedupeDocV2NotificationDrafts,
  docV2NotificationDedupeKey,
  docV2NotificationIsSelfAuthored,
  generationNotificationInterventionKey,
  groupDocV2Notifications,
  sanitizeDocV2NotificationTarget,
  shareNotificationInterventionKey,
  suggestionNotificationInterventionKey,
  visibleDocV2Notifications,
  type DocV2NotificationDraft,
  type DocV2NotificationRowInput,
} from "@artiflow/domain/doc-v2-notifications";

const row = (overrides: Partial<DocV2NotificationRowInput> & { id: string }): DocV2NotificationRowInput => ({
  artifactId: "artifact-1",
  kind: "mention",
  actorId: "user-ana",
  actorKind: "person",
  surface: "web",
  interventionKey: commentNotificationInterventionKey("c0000000-0000-4000-8000-000000000001"),
  target: { commentId: "c0000000-0000-4000-8000-000000000001" },
  createdAt: "2026-12-21T05:00:00.000Z",
  readAt: null,
  ...overrides,
});

test("notification groups collapse the events of one intervention", () => {
  const commentKey = commentNotificationInterventionKey("c0000000-0000-4000-8000-000000000001");
  const otherKey = commentNotificationInterventionKey("c0000000-0000-4000-8000-000000000002");
  const groups = groupDocV2Notifications([
    row({ id: "n1", interventionKey: commentKey, createdAt: "2026-12-21T05:00:00.000Z", readAt: null }),
    row({
      id: "n2",
      interventionKey: commentKey,
      kind: "assignment",
      createdAt: "2026-12-21T05:02:00.000Z",
      readAt: "2026-12-21T05:03:00.000Z",
    }),
    row({
      id: "n3",
      interventionKey: otherKey,
      artifactId: "artifact-2",
      createdAt: "2026-12-21T04:00:00.000Z",
      readAt: "2026-12-21T04:05:00.000Z",
    }),
  ]);
  assert.equal(groups.length, 2);
  const first = groups[0];
  const second = groups[1];
  if (first === undefined || second === undefined) throw new Error("missing notification groups");
  assert.equal(first.groupKey, `artifact-1\u0000${commentKey}`);
  assert.equal(first.count, 2);
  assert.equal(first.unreadCount, 1);
  assert.equal(first.readAt, null);
  assert.deepEqual(first.kinds, ["mention", "assignment"]);
  assert.equal(first.latestAt, "2026-12-21T05:02:00.000Z");
  assert.deepEqual(
    first.events.map((event) => event.id),
    ["n2", "n1"],
  );
  assert.equal(second.groupKey, `artifact-2\u0000${otherKey}`);
  assert.equal(second.readAt, "2026-12-21T04:05:00.000Z");
  assert.equal(second.unreadCount, 0);
});

test("a fully read intervention reports the latest read receipt", () => {
  const groups = groupDocV2Notifications([
    row({ id: "n1", readAt: "2026-12-21T05:03:00.000Z" }),
    row({ id: "n2", kind: "reply", readAt: "2026-12-21T05:04:00.000Z", createdAt: "2026-12-21T05:01:00.000Z" }),
  ]);
  const first = groups[0];
  if (first === undefined) throw new Error("missing notification group");
  assert.equal(first.readAt, "2026-12-21T05:04:00.000Z");
  assert.equal(first.count, 2);
  assert.equal(first.unreadCount, 0);
});

test("dedupe drops repeated events and web self mentions while keeping agent interventions", () => {
  const base: DocV2NotificationDraft = {
    recipientId: "user-owner",
    artifactId: "artifact-1",
    kind: "mention",
    actorId: "user-owner",
    actorKind: "person",
    surface: "web",
    interventionKey: commentNotificationInterventionKey("c0000000-0000-4000-8000-000000000001"),
    eventKey: "mention:c0000000-0000-4000-8000-000000000001:user-owner",
    target: { commentId: "c0000000-0000-4000-8000-000000000001" },
  };
  const drafts = dedupeDocV2NotificationDrafts([
    base,
    { ...base, eventKey: "mention:c0000000-0000-4000-8000-000000000002:user-owner" },
    { ...base, recipientId: "user-ana", actorId: "user-owner" },
    { ...base, recipientId: "user-ana", eventKey: "mention:c0000000-0000-4000-8000-000000000002:user-ana" },
    {
      ...base,
      kind: "suggestion",
      actorKind: "agent",
      surface: "mcp",
      interventionKey: suggestionNotificationInterventionKey({
        suggestionId: "suggestion-1",
        intervention: "budget-review",
      }),
      eventKey: "suggestion:suggestion-1",
      target: { suggestionId: "suggestion-1" },
    },
    {
      ...base,
      kind: "decision",
      actorId: "user-other",
      actorKind: "agent",
      surface: "mcp",
      eventKey: "decision:suggestion-1:accept",
      target: { suggestionId: "suggestion-1" },
    },
  ]);
  assert.equal(drafts.length, 4);
  assert.deepEqual(
    drafts.map((draft) => [draft.recipientId, draft.kind]),
    [
      ["user-ana", "mention"],
      ["user-ana", "mention"],
      ["user-owner", "suggestion"],
      ["user-owner", "decision"],
    ],
  );
  assert.deepEqual(
    drafts.map((draft) => draft.eventKey),
    [
      "mention:c0000000-0000-4000-8000-000000000001:user-owner",
      "mention:c0000000-0000-4000-8000-000000000002:user-ana",
      "suggestion:suggestion-1",
      "decision:suggestion-1:accept",
    ],
  );
});

test("self authored rules separate personal web actions from agent channel interventions", () => {
  const base = {
    recipientId: "user-owner",
    actorId: "user-owner",
    actorKind: "agent" as const,
    surface: "mcp" as const,
  };
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "mention" }), true);
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "assignment" }), true);
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "reply" }), true);
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "suggestion" }), false);
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "decision" }), false);
  assert.equal(docV2NotificationIsSelfAuthored({ ...base, kind: "interruption" }), false);
  assert.equal(
    docV2NotificationIsSelfAuthored({
      recipientId: "user-owner",
      actorId: "user-owner",
      actorKind: "person",
      surface: "web",
      kind: "suggestion",
    }),
    true,
  );
  assert.equal(
    docV2NotificationIsSelfAuthored({
      recipientId: "user-owner",
      actorId: "user-ana",
      actorKind: "person",
      surface: "web",
      kind: "mention",
    }),
    false,
  );
});

test("targets keep only id fields so no document content can be stored", () => {
  assert.deepEqual(
    sanitizeDocV2NotificationTarget({
      commentId: "c0000000-0000-4000-8000-000000000001",
      tabId: "main",
      nodeId: "n_00000000000000000000000000000001",
    }),
    {
      commentId: "c0000000-0000-4000-8000-000000000001",
      tabId: "main",
      nodeId: "n_00000000000000000000000000000001",
    },
  );
  assert.equal(sanitizeDocV2NotificationTarget({ body: "private draft text" }), null);
  assert.equal(sanitizeDocV2NotificationTarget({ commentId: "" }), null);
  assert.equal(sanitizeDocV2NotificationTarget({ commentId: "id", excerpt: "private" }), null);
  assert.equal(sanitizeDocV2NotificationTarget(null), null);
  assert.equal(sanitizeDocV2NotificationTarget("table cells"), null);
  assert.deepEqual(
    sanitizeDocV2NotificationTarget({
      suggestionId: "sgv_0123456789ab",
      sectionNodeId: "n_0000000000000000000000000000000a",
    }),
    { suggestionId: "sgv_0123456789ab", sectionNodeId: "n_0000000000000000000000000000000a" },
  );
});

test("notifications for artifacts without current access are hidden", () => {
  const rows = [
    row({ id: "n1", artifactId: "artifact-read" }),
    row({ id: "n2", artifactId: "artifact-revoked" }),
    row({ id: "n3", artifactId: "artifact-shared" }),
  ];
  const visible = visibleDocV2Notifications(rows, (artifactId) =>
    ["artifact-read", "artifact-shared"].includes(artifactId),
  );
  assert.deepEqual(
    visible.map((entry) => entry.id),
    ["n1", "n3"],
  );
});

test("intervention keys group by thread, MCP intervention, generation and share", () => {
  assert.equal(commentNotificationInterventionKey("root-1"), "comment:root-1");
  assert.equal(
    suggestionNotificationInterventionKey({ suggestionId: "sgv_0123456789ab", intervention: "budget-review" }),
    "intervention:budget-review",
  );
  assert.equal(
    suggestionNotificationInterventionKey({ suggestionId: "sgv_0123456789ab", intervention: null }),
    "intervention:sgv_0123456789ab",
  );
  assert.equal(generationNotificationInterventionKey("gen-1"), "generation:gen-1");
  assert.equal(
    shareNotificationInterventionKey({ artifactId: "artifact-1", shareId: "share-1" }),
    "share:artifact-1:share-1",
  );
});

test("dedupe keys are deterministic, hex, and vary by recipient and event", () => {
  const base = {
    recipientId: "user-owner",
    kind: "mention" as const,
    interventionKey: "comment:root-1",
    eventKey: "mention:c1:user-owner",
  };
  const key = docV2NotificationDedupeKey(base);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(docV2NotificationDedupeKey(base), key);
  assert.notEqual(docV2NotificationDedupeKey({ ...base, recipientId: "user-ana" }), key);
  assert.notEqual(docV2NotificationDedupeKey({ ...base, eventKey: "mention:c2:user-owner" }), key);
  assert.notEqual(docV2NotificationDedupeKey({ ...base, kind: "assignment" }), key);
});
