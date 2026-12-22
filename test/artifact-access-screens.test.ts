import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ACCESS_REASONS,
  accessFailureKeepsOpenView,
  accessFailureOf,
  accessScreenOf,
  acceptsHtml,
  currentVersionPath,
  loginReturnHref,
  safeInternalPath,
  type AccessReason,
} from "../packages/domain/src/access/artifact-access.ts";
import { safeInternalPath as dashboardSafeInternalPath } from "../apps/dashboard/src/lib/utils.ts";

const EXPECTED: Record<AccessReason, { icon: string; title: string; text: string; actions: readonly string[] }> = {
  login: {
    icon: "lock",
    title: "Sign in to open this",
    text: "You’ll come straight back here.",
    actions: ["Sign in"],
  },
  denied: {
    icon: "shield",
    title: "You don’t have access",
    text: "You’re signed in as rita@example.test. Ask whoever sent you the link to share it with this account.",
    actions: ["Switch account", "Go to library"],
  },
  missing: {
    icon: "search",
    title: "This artifact doesn’t exist",
    text: "The link may be mistyped, or the artifact was deleted.",
    actions: ["Go to library"],
  },
  version: {
    icon: "history",
    title: "That version doesn’t exist",
    text: "The artifact still exists. That version doesn’t.",
    actions: ["Open the current version", "Go to library"],
  },
  link: {
    icon: "link",
    title: "This link was turned off",
    text: "Ask whoever sent it for a new one. If it’s shared with your account, sign in.",
    actions: ["Sign in"],
  },
  server: {
    icon: "alert",
    title: "Something broke on our side",
    text: "Nothing was lost. Try again in a moment.",
    actions: ["Try again", "Go to library"],
  },
  net: {
    icon: "offline",
    title: "You’re offline",
    text: "This will open by itself when the connection is back.",
    actions: ["Try again"],
  },
  expired: {
    icon: "lock",
    title: "Your session ended",
    text: "Sign in again to pick up where you left off.",
    actions: ["Sign in"],
  },
  removed: {
    icon: "shield",
    title: "You no longer have access",
    text: "The owner changed who can open this.",
    actions: ["Go to library"],
  },
};

test("the nine screens have one definition with typographic apostrophes and the drawn icon paths", () => {
  assert.deepEqual([...ACCESS_REASONS].sort(), Object.keys(EXPECTED).sort());
  for (const reason of ACCESS_REASONS) {
    const screen = accessScreenOf(reason, { email: "rita@example.test" });
    const expected = EXPECTED[reason];
    assert.equal(screen.reason, reason);
    assert.equal(screen.icon, expected.icon, reason);
    assert.ok(screen.iconPath.length > 0, `${reason} carries the SVG path`);
    assert.equal(screen.title, expected.title, reason);
    assert.equal(screen.text, expected.text, reason);
    assert.deepEqual(
      screen.actions.map((action) => action.label),
      expected.actions,
      reason,
    );
    assert.equal(/['"]/.test(screen.title), false, `${reason} title avoids the ASCII apostrophe`);
    assert.equal(/['"]/.test(screen.text), false, `${reason} text avoids the ASCII apostrophe`);
  }
});

test("denied names the signed-in address and version can name a number", () => {
  assert.match(accessScreenOf("denied", { email: "ada@example.test" }).text, /You’re signed in as ada@example\.test\./);
  assert.doesNotMatch(accessScreenOf("denied", { email: "" }).text, /signed in as \./);
  assert.equal(accessScreenOf("version", { versionNumber: 9 }).text, "The artifact still exists. Version 9 doesn’t.");
  assert.equal(
    accessScreenOf("version", { versionNumber: null }).text,
    "The artifact still exists. That version doesn’t.",
  );
});

test("the failure mapping distinguishes closed and open views", () => {
  const closed = (code: string, access?: "allowed" | "denied" | "missing") =>
    accessFailureOf({ code, state: "closed", ...(access === undefined ? {} : { access }) });
  const open = (code: string, access?: "allowed" | "denied" | "missing") =>
    accessFailureOf({ code, state: "open", ...(access === undefined ? {} : { access }) });

  assert.deepEqual(closed("unauthorized"), { kind: "screen", reason: "login" });
  assert.deepEqual(open("unauthorized"), { kind: "screen", reason: "expired" });
  assert.deepEqual(closed("network"), { kind: "screen", reason: "net" });
  assert.deepEqual(open("network"), { kind: "keep" });
  assert.deepEqual(closed("http_502"), { kind: "screen", reason: "server" });
  assert.deepEqual(open("http_502"), { kind: "keep" });
  assert.deepEqual(closed("artifact_unavailable"), { kind: "screen", reason: "server" });
  assert.deepEqual(closed("unreadable_answer"), { kind: "screen", reason: "server" });
  assert.deepEqual(open("unreadable_answer"), { kind: "keep" });
  assert.deepEqual(closed("revision_not_found"), { kind: "screen", reason: "version" });
  assert.deepEqual(open("revision_not_found"), { kind: "screen", reason: "version" });

  for (const code of ["not_found", "forbidden", "http_404", "http_403"]) {
    assert.deepEqual(closed(code), { kind: "ask" }, code);
    assert.deepEqual(open(code), { kind: "ask" }, code);
    assert.deepEqual(closed(code, "denied"), { kind: "screen", reason: "denied" }, code);
    assert.deepEqual(open(code, "denied"), { kind: "screen", reason: "removed" }, code);
    assert.deepEqual(closed(code, "missing"), { kind: "screen", reason: "missing" }, code);
    assert.deepEqual(open(code, "missing"), { kind: "screen", reason: "missing" }, code);
    assert.deepEqual(closed(code, "allowed"), { kind: "screen", reason: "server" }, code);
    assert.deepEqual(open(code, "allowed"), { kind: "keep" }, code);
  }

  assert.equal(accessFailureKeepsOpenView("network"), true);
  assert.equal(accessFailureKeepsOpenView("http_500"), true);
  assert.equal(accessFailureKeepsOpenView("artifact_unavailable"), true);
  assert.equal(accessFailureKeepsOpenView("unauthorized"), false);
  assert.equal(accessFailureKeepsOpenView("not_found"), false);
  assert.equal(accessFailureKeepsOpenView("revision_not_found"), false);
});

test("accept negotiation reads html only when it is requested", () => {
  assert.equal(acceptsHtml(undefined), false);
  assert.equal(acceptsHtml("application/json"), false);
  assert.equal(acceptsHtml("*/*"), false);
  assert.equal(acceptsHtml("text/html"), true);
  assert.equal(acceptsHtml("text/html;q=0.9, application/json"), true);
  assert.equal(acceptsHtml("application/xhtml+xml"), false);
});

test("the login return path keeps the same-address query and hash and never another origin", () => {
  for (const value of ["/", "/library?x=1", "/view/a?revision=b#comments"]) {
    assert.equal(safeInternalPath(value), value);
    assert.equal(dashboardSafeInternalPath(value), value);
  }
  const seats = ["", "//evil.example", "/\\evil", "https://evil.example", " /x", "/x y", "/x\n", "/\tevil.com"];
  for (const value of seats) {
    assert.equal(safeInternalPath(value), null, JSON.stringify(value));
    assert.equal(dashboardSafeInternalPath(value), null, JSON.stringify(value));
    assert.equal(loginReturnHref(value), "/login", JSON.stringify(value));
  }
  assert.equal(loginReturnHref("/view/a?view=focus#thread-1"), "/login?return=%2Fview%2Fa%3Fview%3Dfocus%23thread-1");
});

test("the current version address drops revision and compare and keeps what else the route carries", () => {
  assert.equal(currentVersionPath("/canvas/a?revision=old&compare=current&frame=home"), "/canvas/a?frame=home");
  assert.equal(currentVersionPath("/view/a?revision=old#comments"), "/view/a#comments");
  assert.equal(currentVersionPath("/edit/a?tab=notes&revision=old"), "/edit/a?tab=notes");
  assert.equal(currentVersionPath("/artifact/a/compare?from=one&to=two&frame=home"), "/artifact/a");
});
