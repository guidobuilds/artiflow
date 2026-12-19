import assert from "node:assert/strict";
import { test } from "node:test";

import { canvasTopControlsOf } from "../apps/dashboard/src/canvas/canvas-access.ts";
import { canvasPlayBarItems } from "../apps/dashboard/src/canvas/canvas-play-tools.ts";
import { canvasPlayKeyActionOf } from "../apps/dashboard/src/canvas/canvas-tools.ts";
import {
  IDLE_BARS_DELAY_MS,
  idleBarsBlocked,
  idleBarsIdle,
} from "../apps/dashboard/src/components/chrome/use-idle-bars.ts";
import { visibleBarItems } from "../apps/dashboard/src/components/chrome/action-bar-items.ts";
import { createDismissStack, DISMISS_LEVEL } from "../apps/dashboard/src/components/ui/dismiss-stack.ts";

const playFacts = {
  comparing: false,
  oldVersion: false,
  frames: 3,
  looseNodes: 0,
  playable: true,
  anchorable: true,
  playing: true,
  step: { index: 0, total: 3 },
  fixedWidth: false,
};

const ownerPlayControls = (patch: Record<string, unknown> = {}) =>
  canvasTopControlsOf({ ...playFacts, role: "owner", agentWorking: false, ...patch });

const barInput = (patch: Record<string, unknown> = {}) => ({
  controls: ownerPlayControls(),
  width: 1280 as const,
  index: 0,
  total: 3,
  full: false,
  picking: false,
  composing: false,
  onRestart: () => {},
  onStep: () => {},
  onWidth: () => {},
  onFullToggle: () => {},
  onComment: () => {},
  ...patch,
});

const itemById = (items: ReturnType<typeof canvasPlayBarItems>, id: string) => items.find((item) => item.id === id);

test("the play controls flip through the domain while playing", () => {
  const first = ownerPlayControls();
  assert.equal(first.restart.kind, "enabled");
  assert.equal(first.width.kind, "enabled");
  assert.equal(first.fullScreen.kind, "enabled");
  assert.deepEqual(first.previous, { kind: "blocked", reason: "This is the first one" });
  assert.equal(first.next.kind, "enabled");
  assert.equal(first.comment.kind, "enabled");
  assert.deepEqual(first.select, { kind: "absent" });
  assert.deepEqual(first.pan, { kind: "absent" });
  assert.deepEqual(first.interact, { kind: "absent" });
  assert.deepEqual(first.zoom, { kind: "absent" });
  assert.deepEqual(first.export, { kind: "blocked", reason: "Not available for this type yet" });
  const last = ownerPlayControls({ step: { index: 2, total: 3 } });
  assert.equal(last.previous.kind, "enabled");
  assert.deepEqual(last.next, { kind: "blocked", reason: "This is the last one" });
  const fixed = ownerPlayControls({ fixedWidth: true });
  assert.deepEqual(fixed.width, { kind: "blocked", reason: "This screen has a fixed width" });
  const viewer = canvasTopControlsOf({ ...playFacts, role: "reader", agentWorking: false });
  assert.deepEqual(viewer.comment, { kind: "absent" });
  assert.equal(viewer.restart.kind, "enabled");
  const comparing = ownerPlayControls({ comparing: true });
  assert.deepEqual(comparing.play, { kind: "blocked", reason: "Exit comparison first" });
});

test("the play bar lists restart, steps, widths, full screen and comment in that order", () => {
  const items = canvasPlayBarItems(barInput());
  assert.deepEqual(
    items.map((item) => (item.type === "action" ? item.id : item.type === "text" ? item.id : "|")),
    [
      "restart",
      "|",
      "previous",
      "counter",
      "next",
      "|",
      "width-phone",
      "width-desktop",
      "|",
      "full-screen",
      "|",
      "comment",
    ],
  );
  const counter = itemById(items, "counter");
  assert.deepEqual(counter, { type: "text", id: "counter", text: "1 / 3" });
  const restart = itemById(items, "restart");
  assert.equal(restart?.type === "action" && restart.value.label, "Restart from the first screen");
  assert.equal(restart?.type === "action" && restart.value.shortcut, "R");
  const previous = itemById(items, "previous");
  assert.equal(previous?.type === "action" && previous.value.label, "Previous screen");
  assert.equal(previous?.type === "action" && previous.value.shortcut, "←");
  const next = itemById(items, "next");
  assert.equal(next?.type === "action" && next.value.label, "Next screen");
  assert.equal(next?.type === "action" && next.value.shortcut, "→");
  const phone = itemById(items, "width-phone");
  assert.equal(phone?.type === "action" && phone.value.label, "Phone width");
  assert.equal(phone?.type === "action" && phone.value.icon, "phone");
  assert.equal(phone?.type === "action" && phone.value.className, "@max-[681px]:hidden");
  const desktop = itemById(items, "width-desktop");
  assert.equal(desktop?.type === "action" && desktop.value.label, "Desktop width");
  assert.equal(desktop?.type === "action" && desktop.value.icon, "desk");
  const widthSeparator = itemById(items, "separator-width");
  assert.equal(widthSeparator?.type === "separator" && widthSeparator.className, "@max-[681px]:hidden");
  const full = itemById(items, "full-screen");
  assert.equal(full?.type === "action" && full.value.label, "Full screen");
  assert.equal(full?.type === "action" && full.value.shortcut, "F");
  assert.equal(full?.type === "action" && full.value.icon, "max");
  const comment = itemById(items, "comment");
  assert.equal(comment?.type === "action" && comment.value.label, "Add comment");
  assert.equal(comment?.type === "action" && comment.value.shortcut, "C");
  assert.equal(comment?.type === "action" && comment.value.pressed, false);
});

test("the play bar reflects width, full screen, comment and boundary states", () => {
  const phone = canvasPlayBarItems(barInput({ width: 390 }));
  const phoneButton = itemById(phone, "width-phone");
  const desktopButton = itemById(phone, "width-desktop");
  assert.equal(phoneButton?.type === "action" && phoneButton.value.pressed, true);
  assert.equal(desktopButton?.type === "action" && desktopButton.value.pressed, false);
  const desktop = canvasPlayBarItems(barInput({ width: 1280 }));
  const desktopButtonOn = itemById(desktop, "width-desktop");
  assert.equal(desktopButtonOn?.type === "action" && desktopButtonOn.value.pressed, true);
  const fixed = canvasPlayBarItems(barInput({ controls: ownerPlayControls({ fixedWidth: true }), width: 390 }));
  const fixedPhone = itemById(fixed, "width-phone");
  assert.equal(fixedPhone?.type === "action" && fixedPhone.control.kind, "blocked");
  assert.equal(fixedPhone?.type === "action" && fixedPhone.value.pressed, false);
  const full = canvasPlayBarItems(barInput({ full: true }));
  const leave = itemById(full, "full-screen");
  assert.equal(leave?.type === "action" && leave.value.label, "Leave full screen");
  assert.equal(leave?.type === "action" && leave.value.icon, "min");
  const picking = canvasPlayBarItems(barInput({ picking: true }));
  const pickingComment = itemById(picking, "comment");
  assert.equal(pickingComment?.type === "action" && pickingComment.value.pressed, true);
  const composing = canvasPlayBarItems(barInput({ composing: true }));
  const composingComment = itemById(composing, "comment");
  assert.equal(composingComment?.type === "action" && composingComment.value.pressed, true);
  const last = canvasPlayBarItems(
    barInput({ index: 2, controls: ownerPlayControls({ step: { index: 2, total: 3 } }) }),
  );
  assert.deepEqual(itemById(last, "counter"), { type: "text", id: "counter", text: "3 / 3" });
  const lastNext = itemById(last, "next");
  assert.equal(lastNext?.type === "action" && lastNext.control.kind, "blocked");
  const viewer = canvasPlayBarItems(
    barInput({ controls: canvasTopControlsOf({ ...playFacts, role: "reader", agentWorking: false }) }),
  );
  assert.equal(
    visibleBarItems(viewer).some((item) => item.id === "comment"),
    false,
    "a viewer has no Add comment",
  );
});

test("the play bar actions call restart, steps, width, full screen and comment", () => {
  const calls: string[] = [];
  const items = canvasPlayBarItems(
    barInput({
      onRestart: () => calls.push("restart"),
      onStep: (delta: -1 | 1) => calls.push(`step:${delta}`),
      onWidth: (width: 390 | 1280) => calls.push(`width:${width}`),
      onFullToggle: () => calls.push("full"),
      onComment: () => calls.push("comment"),
    }),
  );
  const click = (id: string) => {
    const item = itemById(items, id);
    assert.equal(item?.type, "action", `${id} is an action`);
    if (item?.type === "action") (item.value.onClick as (() => void) | undefined)?.();
  };
  click("restart");
  click("previous");
  click("next");
  click("width-phone");
  click("width-desktop");
  click("full-screen");
  click("comment");
  assert.deepEqual(calls, ["restart", "step:-1", "step:1", "width:390", "width:1280", "full", "comment"]);
  const comment = itemById(items, "comment");
  assert.equal(
    comment?.type === "action" && (comment.value as Record<string, unknown>)["data-scene-comment-toggle"],
    "",
  );
});

const playOptions = { previous: true, next: true, full: true, comment: true };

const press = (key: string, patch: Record<string, unknown> = {}) => ({ key, ...patch });

test("the play keys step with arrows and page keys when the step is enabled", () => {
  assert.deepEqual(canvasPlayKeyActionOf(press("ArrowRight"), playOptions), { kind: "step", delta: 1 });
  assert.deepEqual(canvasPlayKeyActionOf(press("PageDown"), playOptions), { kind: "step", delta: 1 });
  assert.deepEqual(canvasPlayKeyActionOf(press("ArrowLeft"), playOptions), { kind: "step", delta: -1 });
  assert.deepEqual(canvasPlayKeyActionOf(press("PageUp"), playOptions), { kind: "step", delta: -1 });
  assert.equal(
    canvasPlayKeyActionOf(press("ArrowLeft"), { ...playOptions, previous: false }),
    null,
    "the first screen has no previous step",
  );
  assert.equal(
    canvasPlayKeyActionOf(press("ArrowRight"), { ...playOptions, next: false }),
    null,
    "the last screen has no next step",
  );
  assert.equal(canvasPlayKeyActionOf(press("PageUp"), { ...playOptions, previous: false }), null);
});

test("f toggles full screen while playing and c toggles comment", () => {
  assert.deepEqual(canvasPlayKeyActionOf(press("f"), playOptions), { kind: "full" });
  assert.deepEqual(canvasPlayKeyActionOf(press("F"), playOptions), { kind: "full" });
  assert.equal(canvasPlayKeyActionOf(press("f"), { ...playOptions, full: false }), null);
  assert.deepEqual(canvasPlayKeyActionOf(press("c"), playOptions), { kind: "comment" });
  assert.deepEqual(canvasPlayKeyActionOf(press("C"), playOptions), { kind: "comment" });
  assert.equal(canvasPlayKeyActionOf(press("c"), { ...playOptions, comment: false }), null);
});

test("the play keys keep the typing guards of the canvas tool keys", () => {
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { defaultPrevented: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { isComposing: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { repeat: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("f", { repeat: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { metaKey: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { ctrlKey: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { altKey: true }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { shiftKey: true }), playOptions), null);
  const typing = { closest: (selector: string) => (selector.includes("input") ? {} : null) };
  const combobox = { closest: (selector: string) => (selector.includes('role="combobox"') ? {} : null) };
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { target: typing }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("f", { target: typing }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowRight", { target: combobox }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("f", { target: combobox }), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("p"), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("v"), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("r"), playOptions), null);
  assert.equal(canvasPlayKeyActionOf(press("ArrowUp"), playOptions), null);
});

const openBlockers = {
  active: true,
  panel: false,
  menu: false,
  window: false,
  composer: false,
  focusInBars: false,
  selection: false,
};

test("idle blockers keep the play bars awake while something in play is open", () => {
  assert.equal(idleBarsIdle({ lastActivity: 0, now: IDLE_BARS_DELAY_MS, blockers: openBlockers }), true);
  assert.equal(idleBarsIdle({ lastActivity: 0, now: IDLE_BARS_DELAY_MS - 1, blockers: openBlockers }), false);
  for (const blocker of ["panel", "menu", "window", "composer", "focusInBars", "selection"] as const) {
    const state = { ...openBlockers, [blocker]: true };
    assert.equal(idleBarsBlocked(state), true, `${blocker} blocks idle`);
    assert.equal(idleBarsIdle({ lastActivity: 0, now: IDLE_BARS_DELAY_MS * 4, blockers: state }), false);
  }
  assert.equal(idleBarsBlocked({ ...openBlockers, active: false }), true, "not playing never idles");
  assert.equal(
    idleBarsIdle({ lastActivity: 0, now: IDLE_BARS_DELAY_MS * 4, blockers: { ...openBlockers, active: false } }),
    false,
  );
});

test("escape leaves full screen before Play, and comments before both", () => {
  assert.ok(DISMISS_LEVEL.fullScreen > DISMISS_LEVEL.play);
  assert.ok(DISMISS_LEVEL.fullScreen < DISMISS_LEVEL.selection);
  assert.ok(DISMISS_LEVEL.fullScreen < DISMISS_LEVEL.panel);
  assert.ok(DISMISS_LEVEL.fullScreen < DISMISS_LEVEL.dialog);
  const stack = createDismissStack();
  const closed: string[] = [];
  for (const [name, level] of [
    ["play", DISMISS_LEVEL.play],
    ["full", DISMISS_LEVEL.fullScreen],
    ["panel", DISMISS_LEVEL.panel],
    ["pick", DISMISS_LEVEL.commentPick],
  ] as const) {
    let release: () => void = () => {};
    const unregister = stack.register(level, () => {
      closed.push(name);
      release();
    });
    release = unregister;
  }
  const event = () => ({ key: "Escape", preventDefault: () => {}, stopPropagation: () => {} });
  for (let index = 0; index < 4; index += 1) assert.equal(stack.handleKey(event()), true);
  assert.deepEqual(closed, ["pick", "panel", "full", "play"]);
});
