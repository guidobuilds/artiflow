import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SELECTION_LEAVE_ORDER,
  selectionOverflowOf,
  type SelectionOverflowAction,
  type SelectionOverflowInput,
} from "../apps/dashboard/src/canvas/selection-overflow.ts";

const elementActions: readonly SelectionOverflowAction[] = [
  { id: "edit-text", group: 0, width: 32 },
  { id: "insert", group: 0, width: 32 },
  { id: "duplicate", group: 0, width: 32 },
  { id: "select-parent", group: 0, width: 32 },
  { id: "delete", group: 1, width: 32 },
  { id: "properties", group: 2, width: 32 },
];

const elementInput = (patch: Partial<SelectionOverflowInput> = {}): SelectionOverflowInput => ({
  actions: elementActions,
  gap: 4,
  separatorWidth: 10,
  padding: 12,
  moreWidth: 20,
  availableWidth: 244,
  leaveOrder: SELECTION_LEAVE_ORDER.element,
  ...patch,
});

test("the leave order lists match the action inventory", () => {
  assert.deepEqual(SELECTION_LEAVE_ORDER.element, ["select-parent", "duplicate", "insert"]);
  assert.deepEqual(SELECTION_LEAVE_ORDER.artboard, ["download", "copy-link", "move-page"]);
  assert.deepEqual(SELECTION_LEAVE_ORDER.items, ["back", "front"]);
  assert.deepEqual(SELECTION_LEAVE_ORDER.text, [
    "lists",
    "alignment",
    "strike",
    "underline",
    "link",
    "color",
    "italic",
  ]);
});

test("all actions fit at the exact width with no More", () => {
  const result = selectionOverflowOf(elementInput({ availableWidth: 244 }));
  assert.deepEqual(result, {
    shown: ["edit-text", "insert", "duplicate", "select-parent", "delete", "properties"],
    overflow: [],
  });
});

test("one pixel less moves the first leave-order action into overflow", () => {
  const result = selectionOverflowOf(elementInput({ availableWidth: 243 }));
  assert.deepEqual(result.shown, ["edit-text", "insert", "duplicate", "delete", "properties"]);
  assert.deepEqual(result.overflow, ["select-parent"]);
});

test("actions leave one at a time in leave order across element, artboard, items and text", () => {
  assert.deepEqual(selectionOverflowOf(elementInput({ availableWidth: 236 })).overflow, ["select-parent"]);
  assert.deepEqual(selectionOverflowOf(elementInput({ availableWidth: 231 })).overflow, ["duplicate", "select-parent"]);
  assert.deepEqual(selectionOverflowOf(elementInput({ availableWidth: 195 })).overflow, [
    "insert",
    "duplicate",
    "select-parent",
  ]);

  const artboardActions: readonly SelectionOverflowAction[] = [
    { id: "lock", group: 0, width: 30 },
    { id: "move-page", group: 0, width: 30 },
    { id: "copy-link", group: 0, width: 30 },
    { id: "download", group: 0, width: 30 },
    { id: "properties", group: 1, width: 30 },
  ];
  const artboardInput = (availableWidth: number): SelectionOverflowInput => ({
    actions: artboardActions,
    gap: 2,
    separatorWidth: 6,
    padding: 6,
    moreWidth: 20,
    availableWidth,
    leaveOrder: SELECTION_LEAVE_ORDER.artboard,
  });
  assert.equal(selectionOverflowOf(artboardInput(170)).overflow.length, 0);
  assert.deepEqual(selectionOverflowOf(artboardInput(169)).overflow, ["download"]);
  assert.deepEqual(selectionOverflowOf(artboardInput(131)).overflow, ["copy-link", "download"]);
  assert.deepEqual(selectionOverflowOf(artboardInput(127)).overflow, ["move-page", "copy-link", "download"]);

  const itemActions: readonly SelectionOverflowAction[] = [
    { id: "front", group: 0, width: 30 },
    { id: "back", group: 0, width: 30 },
    { id: "delete", group: 1, width: 30 },
    { id: "properties", group: 2, width: 30 },
  ];
  const itemsInput = (availableWidth: number): SelectionOverflowInput => ({
    actions: itemActions,
    gap: 2,
    separatorWidth: 6,
    padding: 6,
    moreWidth: 20,
    availableWidth,
    leaveOrder: SELECTION_LEAVE_ORDER.items,
  });
  assert.equal(selectionOverflowOf(itemsInput(144)).overflow.length, 0);
  assert.deepEqual(selectionOverflowOf(itemsInput(143)).overflow, ["back"]);
  assert.deepEqual(selectionOverflowOf(itemsInput(133)).overflow, ["front", "back"]);

  const textIds = ["style", "bold", "italic", "underline", "strike", "color", "link", "alignment", "lists", "done"];
  const textActions: readonly SelectionOverflowAction[] = textIds.map((id) => ({
    id,
    group: 0,
    width: 10,
  }));
  const textInput = (availableWidth: number): SelectionOverflowInput => ({
    actions: textActions,
    gap: 0,
    separatorWidth: 0,
    padding: 0,
    moreWidth: 5,
    availableWidth,
    leaveOrder: SELECTION_LEAVE_ORDER.text,
  });
  assert.equal(selectionOverflowOf(textInput(100)).overflow.length, 0);
  assert.deepEqual(selectionOverflowOf(textInput(99)).overflow, ["lists"]);
  assert.deepEqual(selectionOverflowOf(textInput(94)).overflow, ["alignment", "lists"]);
});

test("ids outside the leave order never move", () => {
  const result = selectionOverflowOf(elementInput({ availableWidth: 1, leaveOrder: ["select-parent"] }));
  assert.deepEqual(result.shown, ["edit-text", "insert", "duplicate", "delete", "properties"]);
  assert.deepEqual(result.overflow, ["select-parent"]);
  const emptyOrder = selectionOverflowOf(elementInput({ availableWidth: 1, leaveOrder: [] }));
  assert.deepEqual(emptyOrder.shown, ["edit-text", "insert", "duplicate", "select-parent", "delete", "properties"]);
  assert.deepEqual(emptyOrder.overflow, []);
});

test("separators are counted only between non-empty groups", () => {
  const actions: readonly SelectionOverflowAction[] = [
    { id: "a", group: 0, width: 20 },
    { id: "b", group: 0, width: 20 },
    { id: "c", group: 1, width: 20 },
    { id: "d", group: 2, width: 20 },
  ];
  const result = selectionOverflowOf({
    actions,
    gap: 2,
    separatorWidth: 10,
    padding: 4,
    moreWidth: 10,
    availableWidth: 70,
    leaveOrder: ["b", "a", "c"],
  });
  assert.deepEqual(result.shown, ["c", "d"]);
  assert.deepEqual(result.overflow, ["a", "b"]);
});

test("More is never alone and an empty action list stays empty", () => {
  const narrow = selectionOverflowOf({
    actions: [
      { id: "a", group: 0, width: 10 },
      { id: "b", group: 0, width: 10 },
    ],
    gap: 0,
    separatorWidth: 0,
    padding: 0,
    moreWidth: 10,
    availableWidth: 5,
    leaveOrder: ["a", "b"],
  });
  assert.deepEqual(narrow.shown, ["b"]);
  assert.deepEqual(narrow.overflow, ["a"]);
  assert.ok(narrow.shown.length > 0, "More never appears as the only control");
  assert.deepEqual(
    selectionOverflowOf({
      actions: [],
      gap: 0,
      separatorWidth: 0,
      padding: 0,
      moreWidth: 10,
      availableWidth: 0,
      leaveOrder: [],
    }),
    { shown: [], overflow: [] },
  );
});

test("a lone overflowed action that would fit in More's place is shown instead", () => {
  const full = selectionOverflowOf(elementInput({ availableWidth: 244 }));
  assert.deepEqual(full.overflow, []);
  const one = selectionOverflowOf(elementInput({ availableWidth: 243 }));
  assert.equal(one.overflow.length, 1);
  assert.deepEqual(selectionOverflowOf(elementInput({ availableWidth: 244 })).overflow, []);
  const wideMore = selectionOverflowOf({
    actions: [
      { id: "a", group: 0, width: 10 },
      { id: "b", group: 0, width: 10 },
      { id: "fixed", group: 1, width: 10 },
    ],
    gap: 0,
    separatorWidth: 0,
    padding: 0,
    moreWidth: 100,
    availableWidth: 15,
    leaveOrder: ["a", "b"],
  });
  assert.deepEqual(wideMore.overflow, ["a", "b"]);
  assert.deepEqual(wideMore.shown, ["fixed"]);
});
