import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { docStateToEditorJson, editorJsonToDocState, type DocEditorJson } from "@artiflow/domain/doc-editor";
import {
  applyDocConflictDrafts,
  docNodesEqual,
  mergeDocStates,
  resolveDocConflictsKeepBoth,
  stripDocConflictDrafts,
} from "@artiflow/domain/doc-collab";

const id = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const stateOf = (json: DocEditorJson): DocState => {
  const result = editorJsonToDocState(json);
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.error));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const paragraph = (nodeId: string, text: string): DocEditorJson["content"][number] => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const baseState = (): DocState =>
  stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "A: "), paragraph(id(2), "B: ")],
  });

const textOf = (state: DocState): string[] =>
  state.doc.content.map((node) => {
    const content = "content" in node && Array.isArray(node.content) ? node.content : [];
    return content.map((child) => (child.type === "text" ? child.text : "")).join("");
  });

test("merge rebases edits in different blocks without conflicts", () => {
  const base = baseState();
  const local = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "A: local"), paragraph(id(2), "B: ")],
  });
  const remote = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "A: "), paragraph(id(2), "B: remote")],
  });
  const merged = mergeDocStates({ base, local, remote });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  const remotePref = merged.value.remotePreference;
  const localPref = merged.value.localPreference;
  assert.deepEqual(merged.value.conflicts, []);
  assert.deepEqual(textOf(remotePref), ["A: local", "B: remote"]);
  assert.deepEqual(textOf(localPref), ["A: local", "B: remote"]);
  assert.equal(JSON.stringify(docStateToEditorJson(remotePref)).includes("local"), true);
});

test("merge preserves remote order and local insertions while deleting only local deletions", () => {
  const base = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "one"), paragraph(id(2), "two")],
  });
  const local = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "one"), paragraph(id(3), "local added")],
  });
  const remote = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "one"), paragraph(id(2), "two"), paragraph(id(4), "remote added")],
  });
  const merged = mergeDocStates({ base, local, remote });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.deepEqual(merged.value.conflicts, []);
  assert.deepEqual(textOf(merged.value.remotePreference), ["one", "local added", "remote added"]);
});

test("merge reports same-block text conflicts and strips drafts back to the remote sync state", () => {
  const base = stateOf({ type: "doc", attrs: { schemaVersion: 1 }, content: [paragraph(id(1), "Shared: ")] });
  const local = stateOf({ type: "doc", attrs: { schemaVersion: 1 }, content: [paragraph(id(1), "Shared: LOCAL")] });
  const remote = stateOf({ type: "doc", attrs: { schemaVersion: 1 }, content: [paragraph(id(1), "Shared: REMOTE")] });
  const merged = mergeDocStates({ base, local, remote });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.equal(merged.value.conflicts.length, 1);
  const conflict = merged.value.conflicts[0];
  assert.ok(conflict);
  assert.equal(conflict.nodeId, id(1));
  assert.equal(conflict.localText, "Shared: LOCAL");
  assert.equal(conflict.remoteText, "Shared: REMOTE");
  assert.deepEqual(textOf(merged.value.remotePreference), ["Shared: REMOTE"]);
  assert.deepEqual(textOf(merged.value.localPreference), ["Shared: LOCAL"]);

  const editorState = applyDocConflictDrafts({
    state: merged.value.remotePreference,
    conflicts: merged.value.conflicts,
  });
  assert.equal(editorState.ok, true);
  if (!editorState.ok) return;
  assert.deepEqual(textOf(editorState.value), ["Shared: LOCAL"]);

  const editedLocal = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Shared: LOCAL+")],
  });
  const stripped = stripDocConflictDrafts({
    editorState: editedLocal,
    syncState: merged.value.remotePreference,
    conflicts: merged.value.conflicts,
  });
  assert.equal(stripped.ok, true);
  if (!stripped.ok) return;
  assert.deepEqual(textOf(stripped.value.syncState), ["Shared: REMOTE"]);
  assert.equal(stripped.value.conflicts[0]?.localText, "Shared: LOCAL+");
  assert.equal(stripped.value.conflicts[0]?.remoteText, "Shared: REMOTE");

  const resolved = resolveDocConflictsKeepBoth({
    state: merged.value.remotePreference,
    conflicts: stripped.value.conflicts,
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.deepEqual(textOf(resolved.value), ["Shared: REMOTE", "Shared: LOCAL+"]);
  const validated = validateDocState(resolved.value);
  assert.equal(validated.ok, true);
});

test("keep-both places both versions next to the conflict and not at the end", () => {
  const remote = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "REMOTE"), paragraph(id(2), "Tail")],
  });
  const local = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "LOCAL"), paragraph(id(2), "Tail")],
  });
  const base = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "Shared"), paragraph(id(2), "Tail")],
  });
  const merged = mergeDocStates({ base, local, remote });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  const resolved = resolveDocConflictsKeepBoth({
    state: merged.value.remotePreference,
    conflicts: merged.value.conflicts,
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.deepEqual(textOf(resolved.value), ["REMOTE", "LOCAL", "Tail"]);
  const ids = resolved.value.doc.content.map((node) => node.attrs.nodeId);
  assert.equal(new Set(ids).size, ids.length);
});

test("merge agrees with itself when both sides make the same change", () => {
  const base = baseState();
  const same = stateOf({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [paragraph(id(1), "A: same"), paragraph(id(2), "B: ")],
  });
  const merged = mergeDocStates({ base, local: same, remote: same });
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.deepEqual(merged.value.conflicts, []);
  assert.deepEqual(textOf(merged.value.remotePreference), ["A: same", "B: "]);
  assert.equal(docNodesEqual(same.doc.content[0], merged.value.remotePreference.doc.content[0]), true);
});
