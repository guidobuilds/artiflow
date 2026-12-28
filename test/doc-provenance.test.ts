import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { diffDocStates, docStatesSemanticallyEqual } from "@artiflow/domain/doc-editor";
import { applyDocOperations, type DocTabOperation } from "@artiflow/domain/doc-operations";

import {
  emptyDocProvenance,
  updateDocProvenance,
  type DocProvenance,
} from "../apps/api/src/application/documents/doc-provenance.ts";
import { publicGenerationDocumentOf } from "../apps/api/src/application/public-links/projection.ts";
import type { GenerationReservation } from "../apps/api/src/application/generation/model.ts";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const HEADING = nodeId(1);
const DELIVERED = nodeId(2);
const NOTE = nodeId(3);

const paragraph = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id },
  content: text.length === 0 ? [] : [{ type: "text", text }],
});
const heading = (id: string, text: string) => ({
  type: "heading",
  attrs: { nodeId: id, level: 1, titleLink: true },
  content: [{ type: "text", text }],
});
const mention = (id: string, label = "María") => ({
  type: "mention",
  attrs: { nodeId: id, label, userId: null },
});
const stateOf = (content: unknown[]): DocState => {
  const validated = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};
const applyAll = (state: DocState, operations: readonly DocTabOperation[]): DocState => {
  const applied = applyDocOperations(state, operations, { tabId: "main" });
  assert.equal(applied.ok, true, applied.ok ? "" : `${applied.error.reason} ${applied.error.pointer}`);
  if (!applied.ok) throw new Error("invalid operations");
  return applied.value.state;
};

const manifest = {
  formatVersion: 2,
  doc: stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "Primera mitad segunda mitad")]).doc,
};
const reservations = (): GenerationReservation[] => [
  { id: DELIVERED, label: "Entregada", state: "completed" },
  { id: NOTE, label: "Nota humana", state: "withdrawn" },
];

const project = (state: DocState, provenance: DocProvenance) => {
  const projected = publicGenerationDocumentOf(state, {
    reservations: reservations(),
    shareable: manifest,
    provenance,
  });
  assert.ok(projected !== null && projected.formatVersion === 2);
  if (projected === null || projected.formatVersion !== 2) throw new Error("projection failed");
  return projected;
};

const textsOf = (state: DocState): string[] =>
  state.doc.content.map((node) => {
    const content = Array.isArray((node as { content?: unknown[] }).content)
      ? (node as { content: unknown[] }).content
      : [];
    return content
      .map((child) => (typeof child === "object" && child !== null && "text" in child ? String(child.text) : ""))
      .join("");
  });

test("splitting a delivered paragraph keeps both halves public and keeps same-text undelivered notes private", () => {
  const initial = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "Primera mitad segunda mitad")]);
  const splitState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "Primera mitad "),
    paragraph(nodeId(10), "segunda mitad"),
    paragraph(NOTE, "segunda mitad"),
  ]);
  const operations = diffDocStates(initial, splitState, { tabId: "main" });
  assert.equal(operations.ok, true);
  if (!operations.ok) return;
  assert.equal(
    operations.operations.some((op) => op.op === "split_node"),
    true,
  );
  const provenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: operations.operations,
  });
  const projected = project(splitState, provenance);
  assert.deepEqual(textsOf(projected), ["Doc", "Primera mitad ", "segunda mitad"]);
  assert.equal(JSON.stringify(projected).match(/segunda mitad/g)?.length, 1);
});

test("Enter at the start keeps the delivered text public, and a new independent trailing block stays private", () => {
  const initial = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "Texto entregado")]);
  const startState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, ""),
    paragraph(nodeId(11), "Texto entregado"),
  ]);
  const startDiff = diffDocStates(initial, startState, { tabId: "main" });
  assert.equal(startDiff.ok, true);
  if (!startDiff.ok) return;
  const startProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: startDiff.operations,
  });
  const startProjected = project(startState, startProvenance);
  assert.ok(textsOf(startProjected).includes("Texto entregado"));

  const endState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "Texto entregado"),
    paragraph(nodeId(12), ""),
  ]);
  const endDiff = diffDocStates(initial, endState, { tabId: "main" });
  assert.equal(endDiff.ok, true);
  if (!endDiff.ok) return;
  let endProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: endDiff.operations,
  });
  const typed = applyAll(endState, [
    {
      op: "replace_range",
      target: { nodeId: nodeId(12) },
      start: 0,
      end: 0,
      content: [{ type: "text", text: "BLOQUE NUEVO" }],
    },
  ]);
  endProvenance = updateDocProvenance({
    provenance: endProvenance,
    state: endState,
    tabId: "main",
    operations: [
      {
        op: "replace_range",
        target: { nodeId: nodeId(12) },
        start: 0,
        end: 0,
        content: [{ type: "text", text: "BLOQUE NUEVO" }],
      },
    ],
  });
  const endProjected = project(typed, endProvenance);
  assert.equal(JSON.stringify(endProjected).includes("BLOQUE NUEVO"), false);
  assert.ok(textsOf(endProjected).includes("Texto entregado"));
});

test("splitting a private reservation never becomes public", () => {
  const initial = stateOf([heading(HEADING, "Doc"), paragraph(NOTE, "NOTA PRIVADA")]);
  const splitState = stateOf([heading(HEADING, "Doc"), paragraph(NOTE, "NOTA "), paragraph(nodeId(13), "PRIVADA")]);
  const diff = diffDocStates(initial, splitState, { tabId: "main" });
  assert.equal(diff.ok, true);
  if (!diff.ok) return;
  const provenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: diff.operations,
  });
  const projected = project(splitState, provenance);
  assert.equal(JSON.stringify(projected).includes("PRIVADA"), false);
  assert.equal(JSON.stringify(projected).includes("NOTA"), false);
});

test("joining public and private blocks hides the mixed result and undo restores each side", () => {
  const separated = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "PUBLICO"),
    paragraph(nodeId(14), "PRIVADO"),
  ]);
  const merged = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "PUBLICOPRIVADO")]);
  const mergeOps: DocTabOperation[] = [{ op: "merge_nodes", target: { nodeId: DELIVERED }, direction: "next" }];
  assert.equal(docStatesSemanticallyEqual(applyAll(separated, mergeOps), merged), true);
  const mergedProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: separated,
    tabId: "main",
    operations: mergeOps,
  });
  const mergedProjected = project(merged, mergedProvenance);
  assert.equal(JSON.stringify(mergedProjected).includes("PRIVADO"), false);
  assert.equal(JSON.stringify(mergedProjected).includes("PUBLICO"), false);

  const undoDiff = diffDocStates(merged, separated, { tabId: "main" });
  assert.equal(undoDiff.ok, true);
  if (!undoDiff.ok) return;
  assert.equal(
    undoDiff.operations.some((op) => op.op === "split_node"),
    true,
  );
  const undoneProvenance = updateDocProvenance({
    provenance: mergedProvenance,
    state: merged,
    tabId: "main",
    operations: undoDiff.operations,
  });
  const undoneProjected = project(separated, undoneProvenance);
  assert.equal(JSON.stringify(undoneProjected).includes("PUBLICO"), true);
  assert.equal(JSON.stringify(undoneProjected).includes("PRIVADO"), false);

  const redoProvenance = updateDocProvenance({
    provenance: undoneProvenance,
    state: separated,
    tabId: "main",
    operations: mergeOps,
  });
  const redoProjected = project(merged, redoProvenance);
  assert.equal(JSON.stringify(redoProjected).includes("PRIVADO"), false);
});

test("joining public with an empty private block keeps the delivered text public", () => {
  const separated = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "PUBLICO"), paragraph(nodeId(15), "")]);
  const merged = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "PUBLICO")]);
  const provenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: separated,
    tabId: "main",
    operations: [{ op: "merge_nodes", target: { nodeId: DELIVERED }, direction: "next" }],
  });
  const projected = project(merged, provenance);
  assert.ok(textsOf(projected).includes("PUBLICO"));
});

test("editing a derived split part after reload keeps its delivered provenance", () => {
  const initial = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "Primera mitad segunda mitad")]);
  const splitState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "Primera mitad "),
    paragraph(nodeId(16), "segunda mitad"),
  ]);
  const splitDiff = diffDocStates(initial, splitState, { tabId: "main" });
  assert.equal(splitDiff.ok, true);
  if (!splitDiff.ok) return;
  const splitProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: splitDiff.operations,
  });
  const editOps: DocTabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: nodeId(16) },
      start: 0,
      end: 13,
      content: [{ type: "text", text: "CORREGIDA EN VIVO" }],
    },
  ];
  const editedState = applyAll(splitState, editOps);
  const editedProvenance = updateDocProvenance({
    provenance: splitProvenance,
    state: splitState,
    tabId: "main",
    operations: editOps,
  });
  const projected = project(editedState, editedProvenance);
  assert.ok(textsOf(projected).includes("CORREGIDA EN VIVO"));
  assert.equal(JSON.stringify(projected).includes("segunda mitad"), false);
});

test("typing into the empty line created by Enter at the start never inherits delivered provenance", () => {
  const initial = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "Primera mitad segunda mitad")]);
  const startState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, ""),
    paragraph(nodeId(17), "Primera mitad segunda mitad"),
  ]);
  const startDiff = diffDocStates(initial, startState, { tabId: "main" });
  assert.equal(startDiff.ok, true);
  if (!startDiff.ok) return;
  const startProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: startDiff.operations,
  });

  const typeAbove = (text: string): DocTabOperation[] => [
    {
      op: "replace_range",
      target: { nodeId: DELIVERED },
      start: 0,
      end: 0,
      content: [{ type: "text", text }],
    },
  ];
  const typedOps = typeAbove("NUEVO ARRIBA");
  const typedState = applyAll(startState, typedOps);
  const typedProvenance = updateDocProvenance({
    provenance: startProvenance,
    state: startState,
    tabId: "main",
    operations: typedOps,
  });
  assert.deepEqual(textsOf(project(typedState, typedProvenance)), ["Doc", "Primera mitad segunda mitad"]);

  const repeatedOps = typeAbove("Primera mitad segunda mitad");
  const repeatedState = applyAll(startState, repeatedOps);
  const repeatedProvenance = updateDocProvenance({
    provenance: startProvenance,
    state: startState,
    tabId: "main",
    operations: repeatedOps,
  });
  assert.deepEqual(textsOf(project(repeatedState, repeatedProvenance)), ["Doc", "Primera mitad segunda mitad"]);

  const clearOps: DocTabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: DELIVERED },
      start: 0,
      end: "NUEVO ARRIBA".length,
      content: [],
    },
  ];
  const clearedState = applyAll(typedState, clearOps);
  const clearedProvenance = updateDocProvenance({
    provenance: typedProvenance,
    state: typedState,
    tabId: "main",
    operations: clearOps,
  });
  const retypedOps = typeAbove("REESCRITO ARRIBA");
  const retypedState = applyAll(clearedState, retypedOps);
  const retypedProvenance = updateDocProvenance({
    provenance: clearedProvenance,
    state: clearedState,
    tabId: "main",
    operations: retypedOps,
  });
  assert.deepEqual(textsOf(project(retypedState, retypedProvenance)), ["Doc", "Primera mitad segunda mitad"]);
});

test("deleting an inline object from a split delivered block keeps new text private through undo and redo", () => {
  const MENTION = nodeId(30);
  const SPLIT = nodeId(18);
  const initial = stateOf([
    heading(HEADING, "Doc"),
    {
      type: "paragraph",
      attrs: { nodeId: DELIVERED },
      content: [{ type: "text", text: "ENTREGADO " }, mention(MENTION)],
    },
  ]);
  const splitState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "ENTREGADO "),
    { type: "paragraph", attrs: { nodeId: SPLIT }, content: [mention(MENTION)] },
  ]);
  const splitDiff = diffDocStates(initial, splitState, { tabId: "main" });
  assert.equal(splitDiff.ok, true, splitDiff.ok ? "" : `${splitDiff.reason} ${splitDiff.detail ?? ""}`);
  if (!splitDiff.ok) return;
  assert.equal(
    splitDiff.operations.some((op) => op.op === "split_node"),
    true,
  );
  const splitProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: splitDiff.operations,
  });

  const deletedState = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "ENTREGADO "), paragraph(SPLIT, "")]);
  const deleteDiff = diffDocStates(splitState, deletedState, { tabId: "main" });
  assert.equal(deleteDiff.ok, true, deleteDiff.ok ? "" : `${deleteDiff.reason} ${deleteDiff.detail ?? ""}`);
  if (!deleteDiff.ok) return;
  assert.equal(
    deleteDiff.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === MENTION),
    true,
  );
  const deletedProvenance = updateDocProvenance({
    provenance: splitProvenance,
    state: splitState,
    tabId: "main",
    operations: deleteDiff.operations,
  });

  const typeOps: DocTabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: SPLIT },
      start: 0,
      end: 0,
      content: [{ type: "text", text: "PRIVADO NUEVO" }],
    },
  ];
  const typedState = applyAll(deletedState, typeOps);
  const typedProvenance = updateDocProvenance({
    provenance: deletedProvenance,
    state: deletedState,
    tabId: "main",
    operations: typeOps,
  });
  const typedProjected = project(typedState, typedProvenance);
  assert.equal(JSON.stringify(typedProjected).includes("PRIVADO NUEVO"), false);
  assert.ok(textsOf(typedProjected).includes("ENTREGADO "));

  const undoOps = diffDocStates(typedState, deletedState, { tabId: "main" });
  assert.equal(undoOps.ok, true, undoOps.ok ? "" : `${undoOps.reason} ${undoOps.detail ?? ""}`);
  if (!undoOps.ok) return;
  const undoneState = applyAll(typedState, undoOps.operations);
  assert.equal(docStatesSemanticallyEqual(undoneState, deletedState), true);
  const undoneProvenance = updateDocProvenance({
    provenance: typedProvenance,
    state: typedState,
    tabId: "main",
    operations: undoOps.operations,
  });
  const undoneProjected = project(undoneState, undoneProvenance);
  assert.equal(JSON.stringify(undoneProjected).includes("PRIVADO NUEVO"), false);
  assert.ok(textsOf(undoneProjected).includes("ENTREGADO "));

  const redoOps = diffDocStates(deletedState, typedState, { tabId: "main" });
  assert.equal(redoOps.ok, true, redoOps.ok ? "" : `${redoOps.reason} ${redoOps.detail ?? ""}`);
  if (!redoOps.ok) return;
  const redoneState = applyAll(deletedState, redoOps.operations);
  assert.equal(docStatesSemanticallyEqual(redoneState, typedState), true);
  const redoneProvenance = updateDocProvenance({
    provenance: undoneProvenance,
    state: deletedState,
    tabId: "main",
    operations: redoOps.operations,
  });
  const redoneProjected = project(redoneState, redoneProvenance);
  assert.equal(JSON.stringify(redoneProjected).includes("PRIVADO NUEVO"), false);
  assert.ok(textsOf(redoneProjected).includes("ENTREGADO "));
});

test("deleting an inline object from a delivered heading preserves its public text", () => {
  const MENTION = nodeId(31);
  const before = stateOf([
    {
      type: "heading",
      attrs: { nodeId: HEADING, level: 1, titleLink: true },
      content: [{ type: "text", text: "TITULO " }, mention(MENTION)],
    },
  ]);
  const after = stateOf([heading(HEADING, "TITULO ")]);
  const diff = diffDocStates(before, after, { tabId: "main" });
  assert.equal(diff.ok, true, diff.ok ? "" : `${diff.reason} ${diff.detail ?? ""}`);
  if (!diff.ok) return;
  assert.equal(
    diff.operations.some((op) => op.op === "delete_node" && "nodeId" in op.node && op.node.nodeId === MENTION),
    true,
  );
  const provenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: before,
    tabId: "main",
    operations: diff.operations,
  });
  const projected = project(after, provenance);
  assert.deepEqual(textsOf(projected), ["TITULO "]);
});

test("moving the only mention out of a split delivered block clears ownership before private typing", () => {
  const MENTION = nodeId(32);
  const SPLIT = nodeId(19);
  const initial = stateOf([
    heading(HEADING, "Doc"),
    {
      type: "paragraph",
      attrs: { nodeId: DELIVERED },
      content: [{ type: "text", text: "ENTREGADO " }, mention(MENTION)],
    },
  ]);
  const splitState = stateOf([
    heading(HEADING, "Doc"),
    paragraph(DELIVERED, "ENTREGADO "),
    { type: "paragraph", attrs: { nodeId: SPLIT }, content: [mention(MENTION)] },
  ]);
  const splitDiff = diffDocStates(initial, splitState, { tabId: "main" });
  assert.equal(splitDiff.ok, true, splitDiff.ok ? "" : `${splitDiff.reason} ${splitDiff.detail ?? ""}`);
  if (!splitDiff.ok) return;
  const splitProvenance = updateDocProvenance({
    provenance: emptyDocProvenance(),
    state: initial,
    tabId: "main",
    operations: splitDiff.operations,
  });
  const moveOps: DocTabOperation[] = [
    {
      op: "move_node",
      node: { nodeId: MENTION },
      destination: { parent: { nodeId: DELIVERED }, index: 1 },
    },
  ];
  const movedState = applyAll(splitState, moveOps);
  const movedProvenance = updateDocProvenance({
    provenance: splitProvenance,
    state: splitState,
    tabId: "main",
    operations: moveOps,
  });
  const typeOps: DocTabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: SPLIT },
      start: 0,
      end: 0,
      content: [{ type: "text", text: "PRIVADO MOVIMIENTO" }],
    },
  ];
  const typedState = applyAll(movedState, typeOps);
  const typedProvenance = updateDocProvenance({
    provenance: movedProvenance,
    state: movedState,
    tabId: "main",
    operations: typeOps,
  });
  const projected = project(typedState, typedProvenance);
  assert.equal(JSON.stringify(projected).includes("PRIVADO MOVIMIENTO"), false);
  assert.ok(textsOf(projected).includes("ENTREGADO "));
});
