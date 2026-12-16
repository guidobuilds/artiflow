import assert from "node:assert/strict";
import { test } from "node:test";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";

import { artifactShortcuts } from "../apps/dashboard/src/artifact-shortcuts.ts";

const labels = (kind: "markdown" | "canvas" | "html" | "deck", active: boolean) =>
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
  const editable = labels("markdown", true);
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
    "Close or exit Esc",
  ])
    assert.ok(editable.includes(expected), `document shortcuts list ${expected}`);
  assert.ok(
    editable.indexOf("Read full screen F") < editable.indexOf("Close or exit Esc"),
    "Read full screen comes before Close or exit",
  );
  assert.equal(
    editable.filter((entry) => entry.startsWith("Add comment ")).length,
    1,
    "Add comment is listed once, with C",
  );
  const readOnly = labels("markdown", false);
  assert.deepEqual(readOnly, [
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Read full screen F",
    "Close or exit Esc",
  ]);
});

test("canvas shortcuts keep the reference order and only working keys", () => {
  const editable = labels("canvas", true);
  assert.deepEqual(editable.slice(0, 3), ["Select V", "Move around H", "Artboard A"]);
  assert.equal(
    editable.some((entry) => entry === "Text T"),
    false,
    "there is no text tool",
  );
  assert.equal(
    editable.some((entry) => entry === "Play P"),
    false,
    "P is the pencil tool",
  );
  for (const expected of [
    "Note N",
    "Pencil P",
    "Undo ⌘Z",
    "Redo ⇧⌘Z",
    "Delete selection Del / ⌫",
    "Duplicate element ⌘D",
    "Deselect Esc",
    "Previous / next frame ← / →",
    "Show shortcuts ?",
  ])
    assert.ok(editable.includes(expected), `canvas shortcuts list ${expected}`);
  const readOnly = labels("canvas", false);
  assert.equal(
    readOnly.some((entry) => entry.startsWith("Select ")),
    false,
  );
  assert.ok(readOnly.includes("Previous / next frame ← / →"));
  assert.ok(readOnly.includes("Zoom to fit ⇧ 1"));
  assert.ok(readOnly.includes("Show shortcuts ?"));
});

test("page shortcuts list reload, comment, zoom, focus and close", () => {
  assert.deepEqual(labels("html", true), [
    "Reload page R",
    "Add comment C",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Full screen F",
    "Close or exit Esc",
  ]);
  assert.deepEqual(labels("html", false), [
    "Reload page R",
    "Zoom out ⌘−",
    "Zoom in ⌘+",
    "Fit to screen 1",
    "Full screen F",
    "Close or exit Esc",
  ]);
});

test("deck shortcuts list the two slide keys and close", () => {
  assert.deepEqual(labels("deck", true), ["Previous slide ←", "Next slide →", "Close or exit Esc"]);
  assert.deepEqual(labels("deck", false), ["Previous slide ←", "Next slide →", "Close or exit Esc"]);
});

test("Add comment follows the control table and whether the key works for that role", () => {
  const controls = (access: "owner" | "commenter" | "reader", kind: "html" | "markdown") =>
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
  const docCommenter = artifactShortcuts("markdown", controls("commenter", "markdown"));
  assert.ok(
    docCommenter.some((entry) => entry.label === "Add comment" && entry.keys === "C"),
    "a commenter comments the selection in a Doc without typing into it",
  );
  const docReader = artifactShortcuts("markdown", controls("reader", "markdown"));
  assert.equal(
    docReader.some((entry) => entry.label === "Add comment"),
    false,
    "a reader cannot comment",
  );
  const docOwner = artifactShortcuts("markdown", controls("owner", "markdown"));
  assert.deepEqual(
    docOwner.filter((entry) => entry.label === "Add comment").map((entry) => entry.keys),
    ["C"],
  );
});
