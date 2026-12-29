import assert from "node:assert/strict";
import { test } from "node:test";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";

import { artifactShortcuts } from "../apps/dashboard/src/lib/artifact-shortcuts.ts";

const labels = (kind: "doc" | "canvas" | "html" | "deck", active: boolean) =>
  artifactShortcuts(
    kind,
    artifactControlsOf({
      access: active ? "owner" : "reader",
      artifact: kind,
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
  ).map((entry) => `${entry.label} ${entry.keys}`);

test("document shortcuts start with the reference keys that work, then today's keys", () => {
  const editable = labels("doc", true);
  assert.deepEqual(editable.slice(0, 2), ["Bold ⌘B", "Italic ⌘I"]);
  for (const expected of [
    "Strikethrough ⇧⌘S",
    "Code ⌘E",
    "Link ⌘K",
    "Undo ⌘Z",
    "Redo ⇧⌘Z",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Add comment C",
    "Read full screen F",
    "Focus notifications F8",
    "Close or exit Esc",
  ])
    assert.ok(editable.includes(expected), `document shortcuts list ${expected}`);
  assert.ok(
    editable.indexOf("Read full screen F") < editable.indexOf("Focus notifications F8"),
    "Read full screen comes before Focus notifications",
  );
  assert.ok(
    editable.indexOf("Focus notifications F8") < editable.indexOf("Close or exit Esc"),
    "Focus notifications comes before Close or exit",
  );
  assert.equal(
    editable.filter((entry) => entry.startsWith("Add comment ")).length,
    1,
    "Add comment is listed once, with C",
  );
  const readOnly = labels("doc", false);
  assert.deepEqual(readOnly, [
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Read full screen F",
    "Focus notifications F8",
    "Close or exit Esc",
  ]);
});

test("canvas shortcuts keep the reference order and only working keys", () => {
  const editable = labels("canvas", true);
  assert.deepEqual(editable.slice(0, 3), ["Undo ⌘Z", "Redo ⇧⌘Z", "Select V"]);
  for (const expected of [
    "Move around H",
    "Artboard A",
    "Note N",
    "Pencil P",
    "Text T",
    "Rectangle R",
    "Delete selection Del / ⌫",
    "Duplicate element ⌘D",
    "Move layer up / down ⌥↑ / ⌥↓",
    "Add to selection ⇧ Click",
    "Add comment C",
    "Deselect Esc",
    "Previous / next frame ← / →",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Properties I",
    "Fit to screen 1",
    "Zoom to selection ⇧ 2",
    "Zoom to 100% ⌘ 0",
    "Show shortcuts ?",
  ])
    assert.ok(editable.includes(expected), `canvas shortcuts list ${expected}`);
  assert.equal(
    editable.some((entry) => entry === "Play P"),
    false,
    "P is the pencil tool for an editor",
  );
  assert.equal(
    editable.some((entry) => entry.startsWith("Full screen")),
    false,
    "F appears only inside Play",
  );
  const readOnly = labels("canvas", false);
  assert.deepEqual(readOnly.slice(0, 3), ["Select V", "Move around H", "Properties I"]);
  assert.equal(
    readOnly.some((entry) => entry.startsWith("Add comment")),
    false,
  );
  assert.equal(
    readOnly.some((entry) => entry.startsWith("Undo")),
    false,
    "a reader gets no editing commands",
  );
  assert.ok(readOnly.includes("Fit to screen 1"));
  assert.ok(readOnly.includes("Zoom to selection ⇧ 2"));
  assert.ok(readOnly.includes("Zoom to 100% ⌘ 0"));
  assert.ok(readOnly.includes("Show shortcuts ?"));
  const commenter = artifactShortcuts(
    "canvas",
    artifactControlsOf({
      access: "commenter",
      artifact: "canvas",
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
  ).map((entry) => `${entry.label} ${entry.keys}`);
  assert.ok(commenter.includes("Add comment C"));
  assert.deepEqual(commenter.slice(0, 5), ["Select V", "Move around H", "Properties I", "Add comment C", "Play P"]);
});

test("page shortcuts list reload, comment, zoom, play, full screen and close", () => {
  assert.deepEqual(labels("html", true), [
    "Reload page R",
    "Add comment C",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Play P",
    "Full screen F",
    "Close or exit Esc",
  ]);
  assert.deepEqual(labels("html", false), [
    "Reload page R",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Play P",
    "Full screen F",
    "Close or exit Esc",
  ]);
  const empty = artifactShortcuts(
    "html",
    artifactControlsOf({
      access: "owner",
      artifact: "html",
      entry: "app",
      phase: "empty",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
  ).map((entry) => `${entry.label} ${entry.keys}`);
  assert.equal(
    empty.some((entry) => entry === "Play P"),
    false,
    "a page with nothing to show does not offer Play",
  );
  assert.ok(empty.includes("Full screen F"), "Full screen stays listed for the Play full screen");
});

test("deck shortcuts list only the keys that work for the role and phase", () => {
  const deck = (
    access: "owner" | "editor" | "commenter" | "reader",
    phase: "ready" | "old-version" | "empty" | "loading" | "compare" = "ready",
    controlsPatch: Partial<ReturnType<typeof artifactControlsOf>> = {},
  ) =>
    artifactShortcuts("deck", {
      ...artifactControlsOf({
        access,
        artifact: "deck",
        entry: "app",
        phase,
        playing: false,
        agentWorking: false,
        step: phase === "ready" || phase === "old-version" ? { index: 1, total: 3 } : null,
        fixedWidth: false,
      }),
      ...controlsPatch,
    }).map((entry) => `${entry.label} ${entry.keys}`);
  for (const role of ["owner", "editor", "commenter"] as const)
    assert.deepEqual(deck(role), [
      "Previous slide ←",
      "Next slide →",
      "Add comment C",
      "Zoom out ⌘−",
      "Zoom in ⌘+",
      "Fit to screen 1",
      "Play P",
      "Close or exit Esc",
    ]);
  assert.deepEqual(deck("reader"), [
    "Previous slide ←",
    "Next slide →",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Play P",
    "Close or exit Esc",
  ]);
  assert.deepEqual(deck("owner", "old-version"), [
    "Previous slide ←",
    "Next slide →",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Play P",
    "Close or exit Esc",
  ]);
  assert.deepEqual(deck("owner", "empty"), ["Zoom out ⌘−", "Zoom in ⌘+", "Fit to screen 1", "Close or exit Esc"]);
  assert.deepEqual(deck("owner", "loading"), ["Close or exit Esc"]);
  assert.deepEqual(deck("owner", "compare", { play: { kind: "absent" }, zoom: { kind: "absent" } }), [
    "Close or exit Esc",
  ]);
  for (const role of ["owner", "editor", "commenter", "reader"] as const)
    for (const phase of ["ready", "old-version", "empty", "loading", "compare"] as const)
      assert.equal(
        deck(role, phase).some((entry) => entry.startsWith("Full screen") || entry.endsWith(" F")),
        false,
        `${role}/${phase} offers no F before Play changes`,
      );
});

test("Add comment follows the control table and whether the key works for that role", () => {
  const controls = (access: "owner" | "commenter" | "reader", kind: "html" | "doc") =>
    artifactControlsOf({
      access,
      artifact: kind,
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    });
  const pageCommenter = artifactShortcuts("html", controls("commenter", "html"));
  assert.ok(pageCommenter.some((entry) => entry.label === "Add comment" && entry.keys === "C"));
  const pageReader = artifactShortcuts("html", controls("reader", "html"));
  assert.equal(
    pageReader.some((entry) => entry.label === "Add comment"),
    false,
  );
  const docCommenter = artifactShortcuts("doc", controls("commenter", "doc"));
  assert.ok(
    docCommenter.some((entry) => entry.label === "Add comment" && entry.keys === "C"),
    "a commenter comments the selection in a Doc without typing into it",
  );
  const docReader = artifactShortcuts("doc", controls("reader", "doc"));
  assert.equal(
    docReader.some((entry) => entry.label === "Add comment"),
    false,
    "a reader cannot comment",
  );
  const docOwner = artifactShortcuts("doc", controls("owner", "doc"));
  assert.deepEqual(
    docOwner.filter((entry) => entry.label === "Add comment").map((entry) => entry.keys),
    ["C"],
  );
});
