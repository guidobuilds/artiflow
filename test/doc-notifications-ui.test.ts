import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  fetchNotifications,
  markNotificationsRead,
  notificationActorLabel,
  notificationGroupSummary,
  notificationKindLabel,
  type NotificationGroup,
} from "../apps/dashboard/src/lib/notifications-api.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const MENU = "../apps/dashboard/src/components/app/notifications-menu.tsx";
const SHELL = "../apps/dashboard/src/components/app/app-shell.tsx";

const group: NotificationGroup = {
  groupKey: "artifact-1\u0000intervention:mcp-batch",
  artifactId: "artifact-1",
  artifactTitle: "Presupuesto",
  interventionKey: "intervention:mcp-batch",
  kinds: ["mention", "assignment"],
  count: 2,
  unreadCount: 2,
  latestAt: "2026-12-21T05:02:00.000Z",
  readAt: null,
  events: [
    {
      id: "n1",
      kind: "mention",
      actorId: "user-ana",
      actorKind: "agent",
      actorName: "Ana",
      surface: "mcp",
      target: { commentId: "c1" },
      createdAt: "2026-12-21T05:00:00.000Z",
      readAt: null,
    },
    {
      id: "n2",
      kind: "assignment",
      actorId: "user-ana",
      actorKind: "agent",
      actorName: "Ana",
      surface: "mcp",
      target: { commentId: "c1" },
      createdAt: "2026-12-21T05:02:00.000Z",
      readAt: null,
    },
  ],
};

test("notification labels name the actor with its channel and summarize the grouped kinds", () => {
  assert.equal(notificationKindLabel("mention"), "mentioned you");
  assert.equal(notificationKindLabel("assignment"), "assigned you");
  assert.equal(notificationKindLabel("reply"), "replied");
  assert.equal(notificationKindLabel("decision"), "decided a suggestion");
  assert.equal(notificationKindLabel("suggestion"), "proposed a suggestion");
  assert.equal(notificationKindLabel("interruption"), "interrupted a generation");
  assert.equal(notificationKindLabel("invitation"), "shared a document with you");
  assert.equal(notificationActorLabel({ actorName: "Ana", actorKind: "agent", surface: "mcp" }), "Ana (MCP)");
  assert.equal(notificationActorLabel({ actorName: null, actorKind: "agent", surface: "api" }), "An agent (API)");
  assert.equal(notificationActorLabel({ actorName: null, actorKind: "person", surface: "web" }), "Web");
  assert.equal(notificationGroupSummary(group), "Ana (MCP) mentioned you, assigned you");
  const many = {
    ...group,
    events: [
      group.events[0]!,
      { ...group.events[1]!, actorName: "Beto", surface: "web" as const },
      { ...group.events[0]!, id: "n3", actorName: "Caro", surface: "plugin" as const },
    ],
  };
  assert.equal(notificationGroupSummary(many), "Ana (MCP), Beto (Web) +1 mentioned you, assigned you");
});

test("the notifications client lists and marks read against the session routes", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; method: string; body: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    });
    return new Response(JSON.stringify({ unreadCount: 0, groups: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const listed = await fetchNotifications();
    assert.deepEqual(listed, { unreadCount: 0, groups: [] });
    await markNotificationsRead({ ids: ["n1"] });
    await markNotificationsRead({ all: true });
    assert.deepEqual(calls, [
      { url: "/api/notifications", method: "GET", body: null },
      { url: "/api/notifications/read", method: "POST", body: JSON.stringify({ ids: ["n1"] }) },
      { url: "/api/notifications/read", method: "POST", body: JSON.stringify({ all: true }) },
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a failing notifications route surfaces an error instead of an empty inbox", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
  try {
    await assert.rejects(() => fetchNotifications(), /notifications_unavailable_401/);
    await assert.rejects(() => markNotificationsRead({ all: true }), /notifications_read_failed_401/);
  } finally {
    globalThis.fetch = original;
  }
});

test("the app shell mounts the notifications menu with an accessible button and dialog", () => {
  const shell = read(SHELL);
  const menu = read(MENU);
  assert.match(shell, /import \{ NotificationsMenu \} from "@\/components\/app\/notifications-menu\.tsx";/);
  assert.match(shell, /<NotificationsMenu \/>/);
  assert.match(menu, /aria-label="Notifications"/);
  assert.match(menu, /role="dialog"/);
  assert.match(menu, /aria-label="Close notifications"/);
  assert.match(menu, /Mark all as read/);
  assert.match(menu, /Mark as read/);
  assert.match(menu, /data-unread-count=\{unreadCount\}/);
  assert.match(menu, /data-notification-group=\{group\.groupKey\}/);
  assert.match(menu, /data-unread=\{group\.unreadCount > 0 \? "true" : "false"\}/);
  assert.match(menu, /href=\{`\/edit\/\$\{group\.artifactId\}`\}/);
  assert.match(menu, /No notifications yet\./);
  assert.match(menu, /Notifications are unavailable right now\./);
  assert.match(menu, /notificationGroupSummary\(group\)/);
  assert.match(menu, /useDismissLayer\(open, close, DISMISS_LEVEL\.panel\)/);
});
