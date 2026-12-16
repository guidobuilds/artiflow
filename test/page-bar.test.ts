import assert from "node:assert/strict";
import { test } from "node:test";

import { artifactControlsOf, type ArtifactControlsInput } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { pageBarItems } from "../apps/dashboard/src/view/page-bar-items.ts";

const phases = ["ready", "old-version", "empty", "loading"] as const;

const controlsFor = (access: ArtifactAccess, phase: ArtifactControlsInput["phase"]) =>
  artifactControlsOf({
    access,
    artifact: "html",
    entry: "app",
    phase,
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });

const itemsOf = (access: ArtifactAccess, phase: ArtifactControlsInput["phase"], commenting = false) =>
  pageBarItems({
    controls: controlsFor(access, phase),
    commenting,
    onReload: () => {},
    onComment: () => {},
  });

const idsOf = (items: ReturnType<typeof itemsOf>) => items.map((item) => item.id);

const actionOf = (items: ReturnType<typeof itemsOf>, id: string) => items.find((item) => item.id === id);

const controlOf = (items: ReturnType<typeof itemsOf>, id: string) => {
  const item = actionOf(items, id);
  return item?.type === "action" ? item.control : null;
};

test("the bottom bar orders Reload page, separator and Add comment from their controls", () => {
  const items = itemsOf("owner", "ready");
  assert.deepEqual(idsOf(items), ["reload-page", "separator-page", "comment"]);
  assert.deepEqual(controlOf(items, "reload-page"), { kind: "enabled" });
  const reload = actionOf(items, "reload-page");
  if (reload?.type !== "action") return assert.fail("the reload action is present");
  assert.equal(reload.value.label, "Reload page");
  assert.equal(reload.value.icon, "refresh");
  assert.equal(reload.value.shortcut, "R");
  assert.equal(typeof reload.value.onClick, "function");
  assert.deepEqual(controlOf(items, "comment"), { kind: "enabled" });
  const comment = actionOf(items, "comment");
  if (comment?.type !== "action") return assert.fail("the comment action is present");
  assert.equal(comment.value.label, "Add comment");
  assert.equal(comment.value.icon, "chat");
  assert.equal(comment.value.shortcut, "C");
  assert.equal(comment.value.pressed, false);
  assert.equal(typeof comment.value.onClick, "function");
});

test("Add comment reports whether choosing a place is on", () => {
  const on = actionOf(itemsOf("owner", "ready", true), "comment");
  assert.equal(on?.type === "action" ? on.value.pressed : null, true);
  const off = actionOf(itemsOf("owner", "ready", false), "comment");
  assert.equal(off?.type === "action" ? off.value.pressed : null, false);
});

test("owner, editor and commenter keep both tools in the ready and old states", () => {
  for (const access of ["owner", "editor", "commenter"] as const) {
    assert.deepEqual(idsOf(itemsOf(access, "ready")), ["reload-page", "separator-page", "comment"]);
    assert.deepEqual(idsOf(itemsOf(access, "old-version")), ["reload-page", "separator-page", "comment"]);
  }
});

test("the bar follows the state table with the control reasons for grey buttons", () => {
  for (const access of ["owner", "editor", "commenter"] as const) {
    const old = itemsOf(access, "old-version");
    assert.deepEqual(controlOf(old, "reload-page"), { kind: "enabled" });
    assert.deepEqual(controlOf(old, "comment"), {
      kind: "blocked",
      reason: "Go back to the current version to comment",
    });
    for (const phase of ["empty", "loading"] as const) {
      const items = itemsOf(access, phase);
      assert.deepEqual(idsOf(items), ["reload-page", "separator-page", "comment"]);
      assert.deepEqual(controlOf(items, "reload-page"), { kind: "blocked", reason: "Nothing to show yet" });
      assert.deepEqual(controlOf(items, "comment"), {
        kind: "blocked",
        reason: "There’s nothing to comment on yet",
      });
    }
  }
  for (const phase of phases) {
    const items = itemsOf("reader", phase);
    assert.deepEqual(idsOf(items), ["reload-page"], `viewer/${phase} keeps only Reload page`);
    const expected =
      phase === "ready" || phase === "old-version"
        ? { kind: "enabled" }
        : { kind: "blocked", reason: "Nothing to show yet" };
    assert.deepEqual(controlOf(items, "reload-page"), expected);
  }
});
test("in Play the page tools add Full screen between Reload page and Add comment", () => {
  const playControls = (access: ArtifactAccess) =>
    artifactControlsOf({
      access,
      artifact: "html",
      entry: "app",
      phase: "ready",
      playing: true,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    });
  const calls: string[] = [];
  const items = pageBarItems({
    controls: playControls("owner"),
    commenting: false,
    onReload: () => calls.push("reload"),
    onFullToggle: () => calls.push("full"),
    onComment: () => calls.push("comment"),
  });
  assert.deepEqual(idsOf(items), ["reload-page", "separator-page", "full-screen", "separator-full", "comment"]);
  assert.deepEqual(controlOf(items, "full-screen"), { kind: "enabled" });
  const full = actionOf(items, "full-screen");
  if (full?.type !== "action") return assert.fail("the full screen action is present");
  assert.equal(full.value.label, "Full screen");
  assert.equal(full.value.icon, "max");
  assert.equal(full.value.shortcut, "F");
  full.value.onClick();
  assert.deepEqual(calls, ["full"]);
  const leaveItems = pageBarItems({
    controls: playControls("owner"),
    commenting: false,
    full: true,
    onReload: () => {},
    onFullToggle: () => {},
    onComment: () => {},
  });
  const leave = actionOf(leaveItems, "full-screen");
  if (leave?.type !== "action") return assert.fail("the leaving full screen action is present");
  assert.equal(leave.value.label, "Leave full screen");
  assert.equal(leave.value.icon, "min");
  const viewer = pageBarItems({
    controls: playControls("reader"),
    commenting: false,
    onReload: () => {},
    onFullToggle: () => {},
    onComment: () => {},
  });
  assert.deepEqual(idsOf(viewer), ["reload-page", "separator-page", "full-screen"]);
});

test("outside Play the page tools keep no Full screen item", () => {
  const items = itemsOf("owner", "ready");
  assert.equal(actionOf(items, "full-screen"), undefined);
});
