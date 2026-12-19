import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DECK_COMPOSING_REASON,
  DECK_COMMENT_PENDING_REASON,
  DECK_EMPTY_TITLE,
  deckBarItems,
  deckCommentControl,
  deckEmptyText,
  deckSlideControls,
} from "../apps/dashboard/src/deck/deck-bar-items.ts";
import { deckKeyAction, type DeckKeyEvent, type DeckKeyOptions } from "../apps/dashboard/src/deck/deck-keys.ts";

const press = (patch: Partial<DeckKeyEvent> = {}): DeckKeyEvent => ({
  key: "",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  target: null,
  ...patch,
});

const options = (patch: Partial<DeckKeyOptions> = {}): DeckKeyOptions => ({
  previous: true,
  next: true,
  comment: true,
  play: true,
  full: false,
  zoom: true,
  ...patch,
});

const targetClosest = (selectors: string) =>
  ({
    closest: (selector: string) => (selectors.split(",").some((part) => selector.includes(part.trim())) ? {} : null),
  }) as unknown as EventTarget;

test("unmodified arrows, C, P and zoom keys dispatch only when enabled", () => {
  assert.equal(deckKeyAction(press({ key: "ArrowLeft" }), options()), "previous");
  assert.equal(deckKeyAction(press({ key: "ArrowRight" }), options()), "next");
  assert.equal(deckKeyAction(press({ key: "ArrowLeft" }), options({ previous: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "ArrowRight" }), options({ next: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "c" }), options()), "comment");
  assert.equal(deckKeyAction(press({ key: "C" }), options({ comment: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "p" }), options()), "play");
  assert.equal(deckKeyAction(press({ key: "p" }), options({ play: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "f" }), options({ full: true })), "full");
  assert.equal(deckKeyAction(press({ key: "F" }), options({ full: true })), "full");
  assert.equal(deckKeyAction(press({ key: "f" }), options({ full: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "f", ctrlKey: true }), options({ full: true })), "ignore");
  assert.equal(deckKeyAction(press({ key: "f", altKey: true }), options({ full: true })), "ignore");
  assert.equal(deckKeyAction(press({ key: "f", shiftKey: true }), options({ full: true })), "ignore");
  assert.equal(deckKeyAction(press({ key: "1" }), options()), "zoom-fit");
  assert.equal(deckKeyAction(press({ key: "1" }), options({ zoom: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "-", metaKey: true }), options()), "zoom-out");
  assert.equal(deckKeyAction(press({ key: "-", ctrlKey: true }), options()), "zoom-out");
  assert.equal(deckKeyAction(press({ key: "=", ctrlKey: true }), options()), "zoom-in");
  assert.equal(deckKeyAction(press({ key: "+", metaKey: true, shiftKey: true }), options()), "zoom-in");
  assert.equal(deckKeyAction(press({ key: "-", metaKey: true }), options({ zoomOut: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "=", ctrlKey: true }), options({ zoomIn: false })), "ignore");
  assert.equal(deckKeyAction(press({ key: "-", metaKey: true }), options({ zoom: false })), "ignore");
});

test("unrelated modifiers, prevented, composing and unhandled keys stay ignored", () => {
  for (const init of [
    { key: "ArrowRight", shiftKey: true },
    { key: "ArrowRight", altKey: true },
    { key: "ArrowRight", ctrlKey: true },
    { key: "ArrowRight", metaKey: true },
    { key: "c", shiftKey: true },
    { key: "c", altKey: true },
    { key: "p", ctrlKey: true },
    { key: "1", shiftKey: true },
    { key: "1", ctrlKey: true },
    { key: "-", metaKey: true, altKey: true },
    { key: "ArrowRight", defaultPrevented: true },
    { key: "c", isComposing: true },
    { key: "Escape" },
    { key: "?" },
    { key: "f" },
    { key: "v" },
  ])
    assert.equal(deckKeyAction(press(init), options()), "ignore", JSON.stringify(init));
});

test("typing fields, menus and dialogs block every key while toolbars and lists only own arrows", () => {
  for (const field of [
    "input",
    "textarea",
    "select",
    "contenteditable",
    'role="combobox"',
    'role="menu"',
    'role="dialog"',
  ]) {
    const target = targetClosest(field);
    assert.equal(deckKeyAction(press({ key: "ArrowRight", target }), options()), "ignore", `${field} arrow`);
    assert.equal(deckKeyAction(press({ key: "c", target }), options()), "ignore", `${field} C`);
    assert.equal(deckKeyAction(press({ key: "p", target }), options()), "ignore", `${field} P`);
    assert.equal(deckKeyAction(press({ key: "f", target }), options({ full: true })), "ignore", `${field} F`);
    assert.equal(deckKeyAction(press({ key: "1", target }), options()), "ignore", `${field} fit`);
  }
  for (const owner of ['role="toolbar"', 'role="listbox"']) {
    const target = targetClosest(owner);
    assert.equal(deckKeyAction(press({ key: "ArrowRight", target }), options()), "ignore", `${owner} keeps arrows`);
    assert.equal(deckKeyAction(press({ key: "ArrowLeft", target }), options()), "ignore", `${owner} keeps arrows`);
    assert.equal(deckKeyAction(press({ key: "c", target }), options()), "comment");
    assert.equal(deckKeyAction(press({ key: "f", target }), options({ full: true })), "full");
  }
});

test("bar items omit the position without a slide and drop loose separators", () => {
  const enabled = { kind: "enabled" } as const;
  const absent = { kind: "absent" } as const;
  const full = deckBarItems({
    controls: { previous: enabled, next: enabled, fullScreen: absent },
    index: 1,
    total: 3,
    hasSlide: true,
    picking: false,
    comment: enabled,
  });
  assert.deepEqual(
    full.map((item) => (item.type === "action" ? item.id : item.type)),
    ["previous", "text", "next", "separator", "comment"],
  );
  const text = full.find((item) => item.type === "text");
  assert.equal(text?.type === "text" ? text.text : "", "2 / 3");
  const playing = deckBarItems({
    controls: { previous: enabled, next: enabled, fullScreen: enabled },
    index: 0,
    total: 3,
    hasSlide: true,
    picking: false,
    comment: enabled,
  });
  assert.deepEqual(
    playing.map((item) => (item.type === "action" ? item.id : item.type)),
    ["previous", "text", "next", "separator", "full-screen", "separator", "comment"],
  );
  const fullScreen = playing.find((item) => item.type === "action" && item.id === "full-screen");
  assert.equal(fullScreen?.type === "action" ? fullScreen.value.label : "", "Full screen");
  const leaving = deckBarItems({
    controls: { previous: enabled, next: enabled, fullScreen: enabled },
    index: 0,
    total: 3,
    hasSlide: true,
    picking: false,
    comment: enabled,
    full: true,
  });
  const leaveItem = leaving.find((item) => item.type === "action" && item.id === "full-screen");
  assert.equal(leaveItem?.type === "action" ? leaveItem.value.label : "", "Leave full screen");
  const noSlide = deckBarItems({
    controls: { previous: { kind: "absent" }, next: { kind: "absent" }, fullScreen: absent },
    index: -1,
    total: 0,
    hasSlide: false,
    picking: false,
    comment: { kind: "blocked", reason: "There’s nothing to comment on yet" },
  });
  assert.deepEqual(
    noSlide.map((item) => (item.type === "action" ? item.id : item.type)),
    ["comment"],
  );
  const viewer = deckBarItems({
    controls: { previous: { kind: "absent" }, next: { kind: "absent" }, fullScreen: absent },
    index: -1,
    total: 0,
    hasSlide: false,
    picking: false,
    comment: { kind: "absent" },
  });
  assert.deepEqual(viewer, []);
});

test("comment and slide controls keep blocked reasons, pending permission and the draft lock", () => {
  const domain = { kind: "enabled" } as const;
  assert.deepEqual(deckCommentControl(domain, true, false), { kind: "enabled" });
  assert.deepEqual(deckCommentControl(domain, false, true), {
    kind: "blocked",
    reason: DECK_COMMENT_PENDING_REASON,
  });
  assert.deepEqual(deckCommentControl(domain, false, false), { kind: "absent" });
  const old = { kind: "blocked", reason: "Go back to the current version to comment" } as const;
  assert.deepEqual(deckCommentControl(old, false, true), old, "a blocked old version never becomes pending or absent");
  assert.deepEqual(deckCommentControl({ kind: "absent" }, true, false), { kind: "absent" });
  const controls = { previous: domain, next: domain };
  assert.deepEqual(deckSlideControls(controls, false), controls);
  assert.deepEqual(deckSlideControls(controls, true), {
    previous: { kind: "blocked", reason: DECK_COMPOSING_REASON },
    next: { kind: "blocked", reason: DECK_COMPOSING_REASON },
  });
  const first = { previous: { kind: "blocked", reason: "This is the first one" } as const, next: domain };
  assert.deepEqual(deckSlideControls(first, true).previous, first.previous, "its own reason wins over composing");
  assert.deepEqual(deckSlideControls(first, true).next, { kind: "blocked", reason: DECK_COMPOSING_REASON });
});

test("empty texts follow edit permission and share the reference title", () => {
  assert.equal(DECK_EMPTY_TITLE, "Nothing here yet");
  assert.equal(deckEmptyText(true), "Or ask your agent to make it.");
  assert.equal(deckEmptyText(false), "It shows up here as soon as someone adds it.");
});
