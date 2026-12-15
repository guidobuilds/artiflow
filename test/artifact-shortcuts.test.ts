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
  assert.equal(
    editable.some((entry) => entry.startsWith("Link ")),
    false,
    "a key that does nothing is not listed",
  );
  for (const expected of [
    "Strikethrough ⇧⌘S",
    "Code ⌘E",
    "Undo ⌘Z",
    "Redo ⇧⌘Z",
    "Add comment ⌘⌥M",
    "Close or exit Esc",
  ])
    assert.ok(editable.includes(expected), `document shortcuts list ${expected}`);
  const readOnly = labels("markdown", false);
  assert.deepEqual(readOnly, ["Close or exit Esc"]);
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

test("page shortcuts list focus, comment and close", () => {
  assert.deepEqual(labels("html", true), ["Full screen F", "Add comment C", "Close or exit Esc"]);
  assert.deepEqual(labels("html", false), ["Full screen F", "Close or exit Esc"]);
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
  assert.equal(
    docCommenter.some((entry) => entry.label === "Add comment"),
    false,
    "a commenter cannot edit the selection in a Doc",
  );
  const docOwner = artifactShortcuts("markdown", controls("owner", "markdown"));
  assert.ok(docOwner.some((entry) => entry.label === "Add comment" && entry.keys === "⌘⌥M"));
});
