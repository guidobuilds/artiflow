import assert from "node:assert/strict";
import { test } from "node:test";

import { pageKeyAction, type PageKeyEvent, type PageKeyOptions } from "../apps/dashboard/src/view/page-keys.ts";

const key = (value: string, patch: Partial<PageKeyEvent> = {}): PageKeyEvent => ({
  key: value,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  target: null,
  ...patch,
});

const page: PageKeyOptions = { playing: false, canPlay: true };
const playingPage: PageKeyOptions = { playing: true, canPlay: true };

test("the page keys toggle choosing, reload, shortcuts and zoom", () => {
  assert.equal(pageKeyAction(key("c"), page), "comment");
  assert.equal(pageKeyAction(key("C"), page), "comment");
  assert.equal(pageKeyAction(key("r"), page), "reload");
  assert.equal(pageKeyAction(key("R"), page), "reload");
  assert.equal(pageKeyAction(key("?"), page), "shortcuts");
  assert.equal(pageKeyAction(key("?", { shiftKey: true }), page), "shortcuts");
  assert.equal(pageKeyAction(key("1"), page), "zoom-fit");
  assert.equal(pageKeyAction(key("-", { metaKey: true }), page), "zoom-out");
  assert.equal(pageKeyAction(key("-", { ctrlKey: true }), page), "zoom-out");
  assert.equal(pageKeyAction(key("+", { metaKey: true }), page), "zoom-in");
  assert.equal(pageKeyAction(key("=", { ctrlKey: true }), page), "zoom-in");
  assert.equal(pageKeyAction(key("x"), page), "ignore");
  assert.equal(pageKeyAction(key("c", { altKey: true }), page), "ignore");
  assert.equal(pageKeyAction(key("c", { metaKey: true }), page), "ignore");
  assert.equal(pageKeyAction(key("-"), page), "ignore");
  assert.equal(pageKeyAction(key("+", { altKey: true, metaKey: true }), page), "ignore");
  assert.equal(pageKeyAction(key("c", { defaultPrevented: true }), page), "ignore");
  assert.equal(pageKeyAction(key("c", { isComposing: true }), page), "ignore");
  assert.equal(pageKeyAction(key("Escape"), page), "ignore", "the dismiss stack owns Escape");
});

test("p enters Play outside it and f toggles full screen inside it", () => {
  assert.equal(pageKeyAction(key("p"), page), "play");
  assert.equal(pageKeyAction(key("P"), page), "play");
  assert.equal(pageKeyAction(key("p"), playingPage), "ignore", "Play is already on");
  assert.equal(pageKeyAction(key("p"), { playing: false, canPlay: false }), "ignore", "nothing to play yet");
  assert.equal(pageKeyAction(key("p", { metaKey: true }), page), "ignore");
  assert.equal(pageKeyAction(key("p", { altKey: true }), page), "ignore");
  assert.equal(pageKeyAction(key("f"), playingPage), "full");
  assert.equal(pageKeyAction(key("F"), playingPage), "full");
  assert.equal(pageKeyAction(key("f"), page), "ignore", "F only works inside Play");
  assert.equal(pageKeyAction(key("f"), { playing: true, canPlay: false }), "full");
  assert.equal(pageKeyAction(key("f", { ctrlKey: true }), playingPage), "ignore");
  assert.equal(pageKeyAction(key("f", { defaultPrevented: true }), playingPage), "ignore");
  assert.equal(pageKeyAction(key("f", { isComposing: true }), playingPage), "ignore");
});

test("no key acts while writing in a field", () => {
  const input = Object.assign(new EventTarget(), { tagName: "INPUT" });
  const textarea = Object.assign(new EventTarget(), { tagName: "TEXTAREA" });
  const select = Object.assign(new EventTarget(), { tagName: "SELECT" });
  const combobox = Object.assign(new EventTarget(), {
    tagName: "BUTTON",
    closest: (selector: string) => (selector.includes("combobox") ? {} : null),
  });
  const editable = Object.assign(new EventTarget(), { isContentEditable: true });
  for (const target of [input, textarea, select, combobox, editable]) {
    for (const value of ["c", "r", "?", "1", "p", "f"]) {
      assert.equal(pageKeyAction(key(value, { target }), playingPage), "ignore", `${value} is ignored in a field`);
    }
    assert.equal(pageKeyAction(key("-", { metaKey: true, target }), page), "ignore");
    assert.equal(pageKeyAction(key("+", { ctrlKey: true, target }), page), "ignore");
  }
  assert.equal(
    pageKeyAction(key("c", { target: Object.assign(new EventTarget(), { tagName: "BUTTON" }) }), page),
    "comment",
  );
});
