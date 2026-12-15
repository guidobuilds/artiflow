import assert from "node:assert/strict";
import { test } from "node:test";

import type { ControlState } from "@artiflow/domain/artifact-controls";

import { visibleBarItems, type BarItem } from "../apps/dashboard/src/components/chrome/action-bar-items.ts";

const ENABLED: ControlState = { kind: "enabled" };
const ABSENT: ControlState = { kind: "absent" };
const BLOCKED: ControlState = { kind: "blocked", reason: "One moment" };

const action = (id: string, control: ControlState): BarItem<string> => ({
  type: "action",
  id,
  control,
  value: id,
});
const separator = (id: string): BarItem<string> => ({ type: "separator", id });
const text = (id: string, value: string): BarItem<string> => ({ type: "text", id, text: value });
const ids = (items: readonly BarItem<string>[]) => items.map((item) => item.id);

test("absent actions are dropped and separators left loose go with them", () => {
  const items: readonly BarItem<string>[] = [
    action("gone-first", ABSENT),
    separator("sep-first"),
    action("gone-one", ABSENT),
    action("gone-two", ABSENT),
    separator("sep-second"),
    action("kept", ENABLED),
    separator("sep-between"),
    action("blocked", BLOCKED),
    separator("sep-last"),
  ];
  assert.deepEqual(ids(visibleBarItems(items)), ["kept", "sep-between", "blocked"]);
});

test("a run of separators leaves at most one, never at an edge", () => {
  const items: readonly BarItem<string>[] = [
    action("a", ENABLED),
    separator("s1"),
    separator("s2"),
    separator("s3"),
    action("b", ENABLED),
    separator("tail"),
  ];
  assert.deepEqual(ids(visibleBarItems(items)), ["a", "s3", "b"]);
});

test("leading and trailing separators are dropped even without absent actions", () => {
  const items: readonly BarItem<string>[] = [
    separator("head"),
    action("a", ENABLED),
    separator("middle"),
    action("b", BLOCKED),
    separator("tail"),
  ];
  assert.deepEqual(ids(visibleBarItems(items)), ["a", "middle", "b"]);
});

test("texts and separators stay around present actions", () => {
  const items: readonly BarItem<string>[] = [
    action("a", ENABLED),
    separator("s1"),
    text("count", "3"),
    separator("s2"),
    action("b", BLOCKED),
  ];
  assert.deepEqual(ids(visibleBarItems(items)), ["a", "s1", "count", "s2", "b"]);
});

test("a list with only texts renders nothing", () => {
  assert.deepEqual(visibleBarItems([text("a", "3"), separator("s"), text("b", "100%")]), []);
  assert.deepEqual(visibleBarItems([]), []);
});

test("a list with absent actions and texts still renders nothing", () => {
  const items: readonly BarItem<string>[] = [
    text("count", "3"),
    separator("s"),
    action("gone", ABSENT),
    text("zoom", "100%"),
  ];
  assert.deepEqual(visibleBarItems(items), []);
});
