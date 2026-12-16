import assert from "node:assert/strict";
import { test } from "node:test";

import { pageKeyAction, type PageKeyEvent } from "../apps/dashboard/src/view/page-keys.ts";

const key = (value: string, patch: Partial<PageKeyEvent> = {}): PageKeyEvent => ({
  key: value,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  target: null,
  ...patch,
});

test("the page keys toggle choosing, reload, shortcuts and zoom", () => {
  assert.equal(pageKeyAction(key("c")), "comment");
  assert.equal(pageKeyAction(key("C")), "comment");
  assert.equal(pageKeyAction(key("r")), "reload");
  assert.equal(pageKeyAction(key("R")), "reload");
  assert.equal(pageKeyAction(key("?")), "shortcuts");
  assert.equal(pageKeyAction(key("?", { shiftKey: true })), "shortcuts");
  assert.equal(pageKeyAction(key("1")), "zoom-fit");
  assert.equal(pageKeyAction(key("-", { metaKey: true })), "zoom-out");
  assert.equal(pageKeyAction(key("-", { ctrlKey: true })), "zoom-out");
  assert.equal(pageKeyAction(key("+", { metaKey: true })), "zoom-in");
  assert.equal(pageKeyAction(key("=", { ctrlKey: true })), "zoom-in");
  assert.equal(pageKeyAction(key("x")), "ignore");
  assert.equal(pageKeyAction(key("c", { altKey: true })), "ignore");
  assert.equal(pageKeyAction(key("c", { metaKey: true })), "ignore");
  assert.equal(pageKeyAction(key("-")), "ignore");
  assert.equal(pageKeyAction(key("+", { altKey: true, metaKey: true })), "ignore");
  assert.equal(pageKeyAction(key("c", { defaultPrevented: true })), "ignore");
  assert.equal(pageKeyAction(key("c", { isComposing: true })), "ignore");
});

test("no key acts while writing in a field", () => {
  const input = Object.assign(new EventTarget(), { tagName: "INPUT" });
  const textarea = Object.assign(new EventTarget(), { tagName: "TEXTAREA" });
  const select = Object.assign(new EventTarget(), { tagName: "SELECT" });
  const editable = Object.assign(new EventTarget(), { isContentEditable: true });
  for (const target of [input, textarea, select, editable]) {
    for (const value of ["c", "r", "?", "1"]) {
      assert.equal(pageKeyAction(key(value, { target })), "ignore", `${value} is ignored in a field`);
    }
    assert.equal(pageKeyAction(key("-", { metaKey: true, target })), "ignore");
    assert.equal(pageKeyAction(key("+", { ctrlKey: true, target })), "ignore");
  }
  assert.equal(pageKeyAction(key("c", { target: Object.assign(new EventTarget(), { tagName: "BUTTON" }) })), "comment");
});
