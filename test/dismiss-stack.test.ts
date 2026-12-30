import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createDismissStack, DISMISS_LEVEL } from "../apps/dashboard/src/components/ui/dismiss-stack.ts";

const keyEvent = (key: string, isComposing = false) => {
  const seen = { prevented: false, stopped: false };
  return {
    seen,
    event: {
      key,
      isComposing,
      preventDefault: () => {
        seen.prevented = true;
      },
      stopPropagation: () => {
        seen.stopped = true;
      },
    },
  };
};

test("the old-version escape sits under every other layer", () => {
  assert.ok(DISMISS_LEVEL.oldVersion < DISMISS_LEVEL.selection);
  assert.ok(DISMISS_LEVEL.oldVersion < DISMISS_LEVEL.panel);
  assert.ok(DISMISS_LEVEL.oldVersion < DISMISS_LEVEL.commentField);
});

test("escape closes a comment, window, panel, reading, old version and tab list in that order", () => {
  assert.ok(DISMISS_LEVEL.commentField > DISMISS_LEVEL.popover);
  assert.ok(DISMISS_LEVEL.popover > DISMISS_LEVEL.panel);
  assert.ok(DISMISS_LEVEL.panel > DISMISS_LEVEL.play);
  assert.ok(DISMISS_LEVEL.play > DISMISS_LEVEL.oldVersion);
  assert.ok(DISMISS_LEVEL.oldVersion > DISMISS_LEVEL.tabList);
  const stack = createDismissStack();
  const closed: string[] = [];
  for (const [name, level] of [
    ["tabs", DISMISS_LEVEL.tabList],
    ["old", DISMISS_LEVEL.oldVersion],
    ["reading", DISMISS_LEVEL.play],
    ["panel", DISMISS_LEVEL.panel],
    ["window", DISMISS_LEVEL.popover],
    ["comment", DISMISS_LEVEL.commentField],
  ] as const) {
    let release: () => void = () => {};
    const unregister = stack.register(level, () => {
      closed.push(name);
      release();
    });
    release = unregister;
  }
  for (let index = 0; index < 6; index += 1) assert.equal(stack.handleKey(keyEvent("Escape").event), true);
  assert.deepEqual(closed, ["comment", "window", "panel", "reading", "old", "tabs"]);
});

test("the confirmation sits above the dialog and below the comment layers", () => {
  assert.ok(DISMISS_LEVEL.confirmation > DISMISS_LEVEL.dialog);
  assert.ok(DISMISS_LEVEL.confirmation < DISMISS_LEVEL.commentPick);
});

test("escape closes only the highest layer and leaves the rest open", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.selection, () => closed.push("selection"));
  stack.register(DISMISS_LEVEL.popover, () => closed.push("popover"));
  stack.register(DISMISS_LEVEL.panel, () => closed.push("panel"));
  const { event, seen } = keyEvent("Escape");
  assert.equal(stack.handleKey(event), true);
  assert.deepEqual(closed, ["popover"]);
  assert.equal(seen.prevented, true);
  assert.equal(seen.stopped, true);
});

test("a layer opened inside another in the same render still closes first by its level", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.popover, () => closed.push("menu"));
  stack.register(DISMISS_LEVEL.selection, () => closed.push("selection"));
  stack.dismissTop();
  assert.deepEqual(closed, ["menu"]);
});

test("layers of the same level close newest first", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.popover, () => closed.push("first"));
  stack.register(DISMISS_LEVEL.popover, () => closed.push("second"));
  stack.dismissTop();
  assert.deepEqual(closed, ["second"]);
});

test("an unregistered layer is never closed again", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.selection, () => closed.push("selection"));
  const release = stack.register(DISMISS_LEVEL.popover, () => closed.push("popover"));
  release();
  stack.dismissTop();
  assert.deepEqual(closed, ["selection"]);
  assert.equal(stack.size(), 1);
});

test("the link editor closes before an open comment draft on Escape", () => {
  const panel = readFileSync(new URL("../apps/dashboard/src/doc/doc-link-panel.tsx", import.meta.url), "utf8");
  const provider = /<FloatingDismissLevel\.Provider value=\{DISMISS_LEVEL\.(\w+)\}>/.exec(panel);
  assert.ok(provider, "the link editor provides a floating dismiss level");
  const level = provider[1] as keyof typeof DISMISS_LEVEL;
  assert.ok(DISMISS_LEVEL[level] > DISMISS_LEVEL.commentField, `${String(level)} sits above an open comment draft`);
});

test("an inspector field closes after an open popover and before the panel", () => {
  assert.ok(DISMISS_LEVEL.inspectorField > DISMISS_LEVEL.panel);
  assert.ok(DISMISS_LEVEL.inspectorField < DISMISS_LEVEL.popover);
  const stack = createDismissStack();
  const closed: string[] = [];
  for (const [name, level] of [
    ["panel", DISMISS_LEVEL.panel],
    ["field", DISMISS_LEVEL.inspectorField],
    ["popover", DISMISS_LEVEL.popover],
  ] as const) {
    let release: () => void = () => {};
    const unregister = stack.register(level, () => {
      closed.push(name);
      release();
    });
    release = unregister;
  }
  for (let index = 0; index < 3; index += 1) assert.equal(stack.handleKey(keyEvent("Escape").event), true);
  assert.deepEqual(closed, ["popover", "field", "panel"]);
});

test("with nothing open escape passes through untouched", () => {
  const stack = createDismissStack();
  const { event, seen } = keyEvent("Escape");
  assert.equal(stack.handleKey(event), false);
  assert.equal(seen.prevented, false);
  assert.equal(seen.stopped, false);
});

test("other keys and escape during composition are ignored", () => {
  const stack = createDismissStack();
  let closed = 0;
  stack.register(DISMISS_LEVEL.popover, () => {
    closed += 1;
  });
  assert.equal(stack.handleKey(keyEvent("Enter").event), false);
  assert.equal(stack.handleKey(keyEvent("Escape", true).event), false);
  assert.equal(closed, 0);
});

test("an open modal dialog blocks the stack until it closes", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.selection, () => closed.push("selection"));
  const release = stack.block();
  const { event, seen } = keyEvent("Escape");
  assert.equal(stack.handleKey(event), false);
  assert.equal(stack.dismissTop(), false);
  assert.equal(seen.prevented, false, "the dialog keeps its own Escape");
  release();
  release();
  assert.equal(stack.blocked(), false, "releasing twice does not unbalance the count");
  stack.dismissTop();
  assert.deepEqual(closed, ["selection"]);
});

test("a confirmation above a blocked dialog takes the first escape and leaves the second to the dialog", () => {
  const stack = createDismissStack();
  const closed: string[] = [];
  stack.register(DISMISS_LEVEL.popover, () => closed.push("window"));
  const releaseBlock = stack.block();
  const releaseConfirmation = stack.register(DISMISS_LEVEL.confirmation, () => closed.push("confirmation"));
  const first = keyEvent("Escape");
  assert.equal(stack.handleKey(first.event), true);
  assert.deepEqual(closed, ["confirmation"], "only the confirmation closes first");
  assert.equal(first.seen.prevented, true);
  assert.equal(first.seen.stopped, true);
  releaseConfirmation();
  const second = keyEvent("Escape");
  assert.equal(stack.handleKey(second.event), false, "the second escape reaches the dialog");
  assert.equal(second.seen.prevented, false);
  assert.deepEqual(closed, ["confirmation"]);
  releaseBlock();
  const third = keyEvent("Escape");
  assert.equal(stack.handleKey(third.event), true);
  assert.deepEqual(closed, ["confirmation", "window"]);
});
