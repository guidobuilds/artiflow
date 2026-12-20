import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";
import { diffDocV2States, docV2StatesSemanticallyEqual } from "@artiflow/domain/doc-v2-editor";
import { applyDocV2Operations, type DocV2TabOperation } from "@artiflow/domain/doc-v2-operations";

import {
  emptyDocV2Provenance,
  updateDocV2Provenance,
  type DocV2Provenance,
} from "../apps/api/src/domain/documents/doc-v2-provenance.ts";
import { publicGenerationDocumentOf } from "../apps/api/src/routes/public-access.ts";
import type { GenerationReservation } from "../apps/api/src/domain/generation/model.ts";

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
const stateOf = (content: unknown[]): DocV2State => {
  const validated = validateDocV2State({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  if (!validated.ok) throw new Error("invalid fixture");
  return validated.value;
};
const applyAll = (state: DocV2State, operations: readonly DocV2TabOperation[]): DocV2State => {
  const applied = applyDocV2Operations(state, operations, { tabId: "main" });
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

const project = (state: DocV2State, provenance: DocV2Provenance) => {
  const projected = publicGenerationDocumentOf(state, {
    reservations: reservations(),
    shareable: manifest,
    provenance,
  });
  assert.ok(projected !== null && projected.formatVersion === 2);
  if (projected === null || projected.formatVersion !== 2) throw new Error("projection failed");
  return projected;
};

const textsOf = (state: DocV2State): string[] =>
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
  const operations = diffDocV2States(initial, splitState, { tabId: "main" });
  assert.equal(operations.ok, true);
  if (!operations.ok) return;
  assert.equal(
    operations.operations.some((op) => op.op === "split_node"),
    true,
  );
  const provenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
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
  const startDiff = diffDocV2States(initial, startState, { tabId: "main" });
  assert.equal(startDiff.ok, true);
  if (!startDiff.ok) return;
  const startProvenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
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
  const endDiff = diffDocV2States(initial, endState, { tabId: "main" });
  assert.equal(endDiff.ok, true);
  if (!endDiff.ok) return;
  let endProvenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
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
  endProvenance = updateDocV2Provenance({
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
  const diff = diffDocV2States(initial, splitState, { tabId: "main" });
  assert.equal(diff.ok, true);
  if (!diff.ok) return;
  const provenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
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
  const mergeOps: DocV2TabOperation[] = [{ op: "merge_nodes", target: { nodeId: DELIVERED }, direction: "next" }];
  assert.equal(docV2StatesSemanticallyEqual(applyAll(separated, mergeOps), merged), true);
  const mergedProvenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
    state: separated,
    tabId: "main",
    operations: mergeOps,
  });
  const mergedProjected = project(merged, mergedProvenance);
  assert.equal(JSON.stringify(mergedProjected).includes("PRIVADO"), false);
  assert.equal(JSON.stringify(mergedProjected).includes("PUBLICO"), false);

  const undoDiff = diffDocV2States(merged, separated, { tabId: "main" });
  assert.equal(undoDiff.ok, true);
  if (!undoDiff.ok) return;
  assert.equal(
    undoDiff.operations.some((op) => op.op === "split_node"),
    true,
  );
  const undoneProvenance = updateDocV2Provenance({
    provenance: mergedProvenance,
    state: merged,
    tabId: "main",
    operations: undoDiff.operations,
  });
  const undoneProjected = project(separated, undoneProvenance);
  assert.equal(JSON.stringify(undoneProjected).includes("PUBLICO"), true);
  assert.equal(JSON.stringify(undoneProjected).includes("PRIVADO"), false);

  const redoProvenance = updateDocV2Provenance({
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
  const provenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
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
  const splitDiff = diffDocV2States(initial, splitState, { tabId: "main" });
  assert.equal(splitDiff.ok, true);
  if (!splitDiff.ok) return;
  const splitProvenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
    state: initial,
    tabId: "main",
    operations: splitDiff.operations,
  });
  const editOps: DocV2TabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: nodeId(16) },
      start: 0,
      end: 13,
      content: [{ type: "text", text: "CORREGIDA EN VIVO" }],
    },
  ];
  const editedState = applyAll(splitState, editOps);
  const editedProvenance = updateDocV2Provenance({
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
  const startDiff = diffDocV2States(initial, startState, { tabId: "main" });
  assert.equal(startDiff.ok, true);
  if (!startDiff.ok) return;
  const startProvenance = updateDocV2Provenance({
    provenance: emptyDocV2Provenance(),
    state: initial,
    tabId: "main",
    operations: startDiff.operations,
  });

  const typeAbove = (text: string): DocV2TabOperation[] => [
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
  const typedProvenance = updateDocV2Provenance({
    provenance: startProvenance,
    state: startState,
    tabId: "main",
    operations: typedOps,
  });
  assert.deepEqual(textsOf(project(typedState, typedProvenance)), ["Doc", "Primera mitad segunda mitad"]);

  const repeatedOps = typeAbove("Primera mitad segunda mitad");
  const repeatedState = applyAll(startState, repeatedOps);
  const repeatedProvenance = updateDocV2Provenance({
    provenance: startProvenance,
    state: startState,
    tabId: "main",
    operations: repeatedOps,
  });
  assert.deepEqual(textsOf(project(repeatedState, repeatedProvenance)), ["Doc", "Primera mitad segunda mitad"]);

  const clearOps: DocV2TabOperation[] = [
    {
      op: "replace_range",
      target: { nodeId: DELIVERED },
      start: 0,
      end: "NUEVO ARRIBA".length,
      content: [],
    },
  ];
  const clearedState = applyAll(typedState, clearOps);
  const clearedProvenance = updateDocV2Provenance({
    provenance: typedProvenance,
    state: typedState,
    tabId: "main",
    operations: clearOps,
  });
  const retypedOps = typeAbove("REESCRITO ARRIBA");
  const retypedState = applyAll(clearedState, retypedOps);
  const retypedProvenance = updateDocV2Provenance({
    provenance: clearedProvenance,
    state: clearedState,
    tabId: "main",
    operations: retypedOps,
  });
  assert.deepEqual(textsOf(project(retypedState, retypedProvenance)), ["Doc", "Primera mitad segunda mitad"]);
});
