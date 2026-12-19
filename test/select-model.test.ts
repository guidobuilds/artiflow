import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ACTION_KEY,
  ALL_KEY,
  EMPTY_TYPEAHEAD,
  allSelectValuesChosen,
  edgeActiveKey,
  filterSelectOptions,
  groupSelectOptions,
  initialActiveKey,
  moveActiveKey,
  multiTriggerSummary,
  navEntriesOf,
  optionLocked,
  resolveActiveKey,
  selectAllValues,
  toggleSelectValue,
  typeaheadAcceptsKey,
  typeaheadIsActive,
  typeaheadSpaceChooses,
  typeaheadStep,
  type SelectOptionData,
} from "../apps/dashboard/src/components/ui/select-model.ts";

const options: SelectOptionData[] = [
  { value: "tomato", label: "Tomato", meta: "#ff0000", group: "Red" },
  { value: "cafe", label: "Café", meta: "Warm", group: "Red" },
  { value: "cucumber", label: "Cucumber", meta: "#00ff00", group: "Green" },
  { value: "cayenne", label: "Cayenne", meta: "Hot", group: "Green" },
  { value: "creme", label: "Crème", group: "Other" },
];

test("filtering ignores case and diacritics across labels and meta and keeps only populated groups", () => {
  assert.deepEqual(
    filterSelectOptions(options, "cafe").map((option) => option.value),
    ["cafe"],
  );
  assert.deepEqual(
    filterSelectOptions(options, "CRÈME").map((option) => option.value),
    ["creme"],
  );
  assert.deepEqual(
    filterSelectOptions(options, "00ff").map((option) => option.value),
    ["cucumber"],
  );
  assert.deepEqual(
    filterSelectOptions(options, "Cu").map((option) => option.value),
    ["cucumber"],
  );
  assert.deepEqual(
    groupSelectOptions(filterSelectOptions(options, "cu")).map((group) => ({
      label: group.label,
      values: group.options.map((option) => option.value),
    })),
    [{ label: "Green", values: ["cucumber"] }],
  );
  assert.deepEqual(
    groupSelectOptions(filterSelectOptions(options, "red")).map((group) => group.label),
    [],
  );
  assert.deepEqual(
    groupSelectOptions(options).map((group) => group.label),
    ["Red", "Green", "Other"],
  );
  assert.deepEqual(
    groupSelectOptions([
      { value: "a", label: "A", group: "G" },
      { value: "b", label: "B", group: "H" },
      { value: "c", label: "C", group: "G" },
    ]).map((group) => group.options.map((option) => option.value)),
    [["a"], ["b"], ["c"]],
  );
});

test("movement skips disabled rows, stays at both ends, and reaches the action and select all rows", () => {
  const entries = navEntriesOf(
    [
      { value: "a", label: "A" },
      { value: "b", label: "B", disabled: true },
      { value: "c", label: "C" },
      { value: "d", label: "D", disabled: true },
    ],
    { selectAll: true, action: true, actionLabel: "Remove" },
  );
  assert.equal(moveActiveKey(entries, "a", 1), "c");
  assert.equal(moveActiveKey(entries, "c", 1), ALL_KEY);
  assert.equal(moveActiveKey(entries, ALL_KEY, 1), ACTION_KEY);
  assert.equal(moveActiveKey(entries, ACTION_KEY, 1), ACTION_KEY);
  assert.equal(moveActiveKey(entries, "a", -1), "a");
  assert.equal(moveActiveKey(entries, "c", -1), "a");
  assert.equal(moveActiveKey(entries, ALL_KEY, -1), "c");
  assert.equal(moveActiveKey(entries, ACTION_KEY, -1), ALL_KEY);
  assert.equal(edgeActiveKey(entries, "first"), "a");
  assert.equal(edgeActiveKey(entries, "last"), ACTION_KEY);
  assert.equal(initialActiveKey(entries, ["c"]), "c");
  assert.equal(initialActiveKey(entries, ["missing"]), "a");
  assert.equal(initialActiveKey(entries, []), "a");
});

test("paging moves by ten enabled rows and clamps at the edges", () => {
  const options = Array.from({ length: 25 }, (_, index) => ({
    value: `v${index}`,
    label: `Value ${index}`,
    ...(index === 10 ? { disabled: true } : {}),
  }));
  const entries = navEntriesOf(options);
  assert.equal(moveActiveKey(entries, "v0", 10), "v11");
  assert.equal(moveActiveKey(entries, "v11", -10), "v0");
  assert.equal(moveActiveKey(entries, "v2", 10), "v13");
  assert.equal(moveActiveKey(entries, "v3", -10), "v0");
  assert.equal(moveActiveKey(entries, "v24", 10), "v24");
});

test("typeahead matches labels, cycles repeated letters, and resets after half a second", () => {
  const entries = navEntriesOf([
    { value: "apple", label: "Apple" },
    { value: "apricot", label: "Apricot" },
    { value: "banana", label: "Banana" },
    { value: "cherry", label: "Cherry" },
  ]);
  const first = typeaheadStep(entries, EMPTY_TYPEAHEAD, "a", 1000, null);
  assert.equal(first.activeKey, "apple");
  assert.equal(typeaheadIsActive(first.state, 1000), true);
  assert.equal(typeaheadIsActive(first.state, 1500), false);
  const second = typeaheadStep(entries, first.state, "a", 1100, "apple");
  assert.equal(second.activeKey, "apricot");
  const third = typeaheadStep(entries, second.state, "a", 1200, "apricot");
  assert.equal(third.activeKey, "apple");
  const reset = typeaheadStep(entries, first.state, "b", 1500, "apple");
  assert.equal(reset.activeKey, "banana");
  assert.equal(reset.state.buffer, "b");
  const combo = typeaheadStep(entries, reset.state, "a", 1550, "banana");
  assert.equal(combo.state.buffer, "ba");
  assert.equal(combo.activeKey, "banana");
  const fresh = typeaheadStep(entries, combo.state, "a", 2100, "banana");
  assert.equal(fresh.activeKey, "apple");
  assert.equal(fresh.state.buffer, "a");
  const noMatch = typeaheadStep(entries, EMPTY_TYPEAHEAD, "z", 2000, "apple");
  assert.equal(noMatch.activeKey, "apple");
  const diacriticEntries = navEntriesOf([{ value: "cafe", label: "Café" }]);
  const c1 = typeaheadStep(diacriticEntries, EMPTY_TYPEAHEAD, "c", 1000, null);
  const c2 = typeaheadStep(diacriticEntries, c1.state, "a", 1050, c1.activeKey);
  const c3 = typeaheadStep(diacriticEntries, c2.state, "f", 1100, c2.activeKey);
  const c4 = typeaheadStep(diacriticEntries, c3.state, "e", 1150, c3.activeKey);
  assert.equal(c4.activeKey, "cafe");
});

test("typeahead accepts punctuation only while the list is open and keeps closed triggers to letters and digits", () => {
  for (const key of ["-", "/", "?", ".", "s", "7", "é"]) assert.equal(typeaheadAcceptsKey(key, true), true, key);
  for (const key of [" ", "\t", "\n", "Enter", "ArrowDown", "Tab", "ab", "\u0007"])
    assert.equal(typeaheadAcceptsKey(key, true), false, key);
  for (const key of ["s", "7", "é"]) assert.equal(typeaheadAcceptsKey(key, false), true, key);
  for (const key of ["-", "/", "?", ".", " ", "Enter", "ArrowDown", "\u0007"])
    assert.equal(typeaheadAcceptsKey(key, false), false, key);
});

test("typeahead keeps the active row while a growing buffer still matches and space joins the buffer", () => {
  const entries = navEntriesOf([
    { value: "view", label: "Can view" },
    { value: "comment", label: "Can comment" },
    { value: "edit", label: "Can edit" },
  ]);
  const c = typeaheadStep(entries, EMPTY_TYPEAHEAD, "c", 1000, null);
  assert.equal(c.activeKey, "view");
  const ca = typeaheadStep(entries, c.state, "a", 1050, "view");
  assert.equal(ca.activeKey, "view", "the growing buffer keeps the active row that still matches");
  const can = typeaheadStep(entries, ca.state, "n", 1100, ca.activeKey);
  assert.equal(can.activeKey, "view");
  assert.equal(typeaheadSpaceChooses(can.state, 1150), false, "space joins an active buffer without a trailing space");
  const space = typeaheadStep(entries, can.state, " ", 1150, can.activeKey);
  assert.equal(space.state.buffer, "can ");
  assert.equal(space.activeKey, "view");
  assert.equal(typeaheadSpaceChooses(space.state, 1200), true, "a second space chooses the active row");
  assert.equal(typeaheadSpaceChooses(space.state, 1700), true, "after the buffer expires space chooses");
  const edit = typeaheadStep(entries, space.state, "e", 1200, space.activeKey);
  assert.equal(edit.activeKey, "edit");
  assert.equal(edit.state.buffer, "can e");
  const moved = typeaheadStep(
    navEntriesOf([
      { value: "banana", label: "Banana" },
      { value: "view", label: "Can view" },
      { value: "comment", label: "Can comment" },
    ]),
    { buffer: "c", at: 1000 },
    "a",
    1050,
    "banana",
  );
  assert.equal(moved.activeKey, "view", "a growing buffer moves when the active row no longer matches");
});

test("repeated-letter cycling tries the longer buffer before cycling single-letter matches", () => {
  const entries = navEntriesOf([
    { value: "aardvark", label: "Aardvark" },
    { value: "apple", label: "Apple" },
    { value: "apricot", label: "Apricot" },
  ]);
  const a = typeaheadStep(entries, EMPTY_TYPEAHEAD, "a", 1000, null);
  assert.equal(a.activeKey, "aardvark");
  const aa = typeaheadStep(entries, a.state, "a", 1050, "apple");
  assert.equal(aa.activeKey, "aardvark");
  assert.equal(aa.state.buffer, "aa");
  const triple = typeaheadStep(entries, aa.state, "a", 1100, "aardvark");
  assert.equal(triple.activeKey, "apple");
  assert.equal(triple.state.buffer, "a");
  const next = typeaheadStep(entries, triple.state, "a", 1150, "apple");
  assert.equal(next.activeKey, "apricot");
  const singleEntries = navEntriesOf([
    { value: "apple", label: "Apple" },
    { value: "apricot", label: "Apricot" },
  ]);
  const one = typeaheadStep(singleEntries, EMPTY_TYPEAHEAD, "a", 1000, null);
  const two = typeaheadStep(singleEntries, one.state, "a", 1050, "apple");
  assert.equal(two.activeKey, "apricot");
  const three = typeaheadStep(singleEntries, two.state, "a", 1100, "apricot");
  assert.equal(three.activeKey, "apple");
});

test("active tracking falls back from a removed or disabled option to the selected one and then the first enabled one", () => {
  const before = navEntriesOf([
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
  ]);
  assert.equal(resolveActiveKey(before, "b", ["c"]), "b");
  const afterRemoval = navEntriesOf([
    { value: "a", label: "A" },
    { value: "c", label: "C" },
  ]);
  assert.equal(resolveActiveKey(afterRemoval, "b", ["c"]), "c");
  assert.equal(resolveActiveKey(afterRemoval, "b", ["missing"]), "a");
  const disabled = navEntriesOf([
    { value: "a", label: "A", disabled: true },
    { value: "b", label: "B" },
  ]);
  assert.equal(resolveActiveKey(disabled, "b", []), "b");
  assert.equal(resolveActiveKey(disabled, "a", ["b"]), "b", "a disabled active row falls back to the selected one");
  assert.equal(resolveActiveKey(disabled, "a", []), "b", "then to the first enabled one");
  assert.equal(resolveActiveKey(disabled, "gone", []), "b");
  assert.equal(resolveActiveKey(navEntriesOf([{ value: "a", label: "A", disabled: true }]), "gone", []), null);
  assert.equal(initialActiveKey(disabled, ["a"]), "b");
  const locked = navEntriesOf([
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ]);
  assert.equal(moveActiveKey(locked, "a", 1), "b", "only option.disabled rows are skipped by navigation");
});

test("multi toggling reports values in option order and enforces the minimum", () => {
  const options = [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
    { value: "d", label: "D", disabled: true },
  ];
  assert.deepEqual(toggleSelectValue(options, ["c", "a"], "b"), ["a", "b", "c"]);
  assert.deepEqual(toggleSelectValue(options, ["c", "a"], "c"), ["a"]);
  assert.equal(toggleSelectValue(options, ["a"], "a", 1), null);
  assert.deepEqual(toggleSelectValue(options, ["a"], "b", 1), ["a", "b"]);
  assert.equal(toggleSelectValue(options, ["a", "b"], "a", 2), null);
  assert.deepEqual(toggleSelectValue(options, ["a", "b"], "a", 1), ["b"]);
  assert.equal(toggleSelectValue(options, ["a"], "d"), null);
  assert.equal(toggleSelectValue(options, ["a"], "missing"), null);
  assert.equal(optionLocked(options[0]!, ["a"], 1), true);
  assert.equal(optionLocked(options[1]!, ["a"], 1), false);
  assert.equal(optionLocked(options[2]!, ["a", "c"], 1), false);
  assert.equal(optionLocked(options[3]!, ["a"], 0), true);
  assert.deepEqual(selectAllValues(options), ["a", "b", "c"]);
  assert.equal(allSelectValuesChosen(options, ["a", "b", "c"]), true);
  assert.equal(allSelectValuesChosen(options, ["a", "b"]), false);
  assert.equal(allSelectValuesChosen([], []), false);
});

test("the multi trigger joins labels in option order, uses allLabel and the muted empty label", () => {
  const options = [
    { value: "a", label: "Reader" },
    { value: "b", label: "Editor" },
    { value: "c", label: "Commenter" },
  ];
  assert.deepEqual(multiTriggerSummary(options, ["c", "a"], { allLabel: "Everyone", emptyLabel: "Nobody" }), {
    text: "Reader, Commenter",
    muted: false,
  });
  assert.deepEqual(multiTriggerSummary(options, ["a", "b", "c"], { allLabel: "Everyone", emptyLabel: "Nobody" }), {
    text: "Everyone",
    muted: false,
  });
  assert.deepEqual(multiTriggerSummary(options, [], { allLabel: "Everyone", emptyLabel: "Nobody" }), {
    text: "Nobody",
    muted: true,
  });
});
