import assert from "node:assert/strict";
import { test } from "node:test";

import { getSchema, Node, type AnyConfig } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import type { DocV2State } from "@artiflow/domain/doc-v2";

import {
  docV2EffectivePendingReservations,
  docV2PendingReservationBlocks,
  docV2PendingReservationDecorations,
  docV2ReservationCaretPosition,
  docV2ReservationPlugin,
  docV2SanitizeReservationUndoTarget,
  docV2StateBlockHoldsPlaceholder,
  type DocV2ReservationInfo,
} from "../apps/dashboard/src/doc-v2/doc-v2-reservations.ts";

const nodeIdAttribute = { default: null };
const Doc = Node.create({
  name: "doc",
  topNode: true,
  content: "block+",
  addAttributes: () => ({ schemaVersion: { default: 1 } }),
});
const Text = Node.create({ name: "text", group: "inline" });
const Paragraph = Node.create({
  name: "paragraph",
  group: "block",
  content: "inline*",
  addAttributes: () => ({ nodeId: nodeIdAttribute }),
});
const Heading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  addAttributes: () => ({ nodeId: nodeIdAttribute, level: { default: 1 } }),
});
const schema = getSchema([Doc, Text, Paragraph, Heading] satisfies AnyConfig[]);

const docOf = (blocks: Record<string, unknown>[]): ProseMirrorNode =>
  schema.nodeFromJSON({ type: "doc", attrs: { schemaVersion: 1 }, content: blocks });

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId },
  content: text === "" ? [] : [{ type: "text", text }],
});

const heading = (nodeId: string, text: string, level = 1) => ({
  type: "heading",
  attrs: { nodeId, level },
  content: [{ type: "text", text }],
});

const nodeTextOf = (doc: ProseMirrorNode, nodeId: string): string => {
  let text = "";
  doc.forEach((node) => {
    if (node.attrs.nodeId === nodeId) text = node.textContent;
  });
  return text;
};

const endOfParagraph = (doc: ProseMirrorNode, nodeId: string): number => {
  let position = -1;
  doc.forEach((node, offset) => {
    if (position !== -1 || node.attrs.nodeId !== nodeId) return;
    position = offset + 1 + node.textContent.length;
  });
  assert.notEqual(position, -1);
  return position;
};

test("pending reservations are decorated from metadata only and literal placeholder text stays literal", () => {
  const doc = docOf([
    heading("n_title", "Titulo"),
    paragraph("n_reserved", "[!pending] Reserva humana"),
    paragraph("n_literal", "[!pending] Reserva humana"),
  ]);
  const reservations: DocV2ReservationInfo[] = [{ id: "n_reserved", label: "Reserva humana", state: "pending" }];
  const blocks = docV2PendingReservationBlocks(doc, reservations);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.id, "n_reserved");
  assert.equal(blocks[0]?.label, "Reserva humana");
  const decorations = docV2PendingReservationDecorations(doc, reservations, "n_reserved").find();
  const attrsOf = (entry: unknown): Record<string, string> | undefined =>
    (entry as { type?: { attrs?: Record<string, string> } }).type?.attrs;
  const nodeDecorations = decorations.filter((entry) => attrsOf(entry)?.["data-reservation-id"] !== undefined);
  assert.equal(nodeDecorations.length, 1);
  assert.equal(attrsOf(nodeDecorations[0])?.["data-reservation-id"], "n_reserved");
  assert.equal(attrsOf(nodeDecorations[0])?.["data-reservation-state"], "pending");
  assert.equal(attrsOf(nodeDecorations[0])?.["data-reservation-active"], "true");
  assert.equal(attrsOf(nodeDecorations[0])?.["data-reservation-label"], "Reserva humana");
  const placeholder = decorations.find(
    (entry) => attrsOf(entry)?.class === "docv2-reservation-placeholder" && entry.from === blocks[0]?.placeholderFrom,
  );
  assert.ok(placeholder, "the raw marker text is hidden from the visual and accessible tree");
  const badge = decorations.find((entry) => entry.spec?.key?.startsWith("docv2-reservation-badge-"));
  assert.ok(badge, "an accessible badge widget carries the reservation state");
  assert.equal(
    docV2PendingReservationBlocks(doc, [{ ...reservations[0]!, state: "withdrawn" }]).length,
    0,
    "withdrawn metadata never decorates a node",
  );
  assert.equal(
    docV2PendingReservationDecorations(doc, [{ id: "n_literal", label: "Otro", state: "pending" }]).find().length,
    0,
    "literal marker text without matching metadata is never treated as a reservation",
  );
});

test("typing in a pending reservation replaces the marker and label and keeps literal text untouched", () => {
  const reservations: DocV2ReservationInfo[] = [{ id: "n_reserved", label: "Reserva humana", state: "pending" }];
  const doc = docOf([
    heading("n_title", "Titulo"),
    paragraph("n_reserved", "[!pending] Reserva humana"),
    paragraph("n_literal", "[!pending] Reserva humana"),
  ]);
  const state = EditorState.create({
    schema,
    doc,
    plugins: [docV2ReservationPlugin({ reservations: () => reservations, editable: () => true })],
  });
  const atReservation = endOfParagraph(state.doc, "n_reserved");
  const typed = state.apply(state.tr.insertText("Notas humanas", atReservation));
  assert.equal(nodeTextOf(typed.doc, "n_reserved"), "Notas humanas");
  assert.equal(nodeTextOf(typed.doc, "n_title"), "Titulo");
  assert.equal(nodeTextOf(typed.doc, "n_literal"), "[!pending] Reserva humana");
  const continued = typed.apply(typed.tr.insertText(" y más", typed.selection.from));
  assert.equal(nodeTextOf(continued.doc, "n_reserved"), "Notas humanas y más");
  assert.equal(typed.doc.child(1).attrs.nodeId, "n_reserved");

  const literalPosition = endOfParagraph(state.doc, "n_literal");
  const literalEdited = state.apply(state.tr.insertText(" extra", literalPosition));
  assert.equal(nodeTextOf(literalEdited.doc, "n_literal"), "[!pending] Reserva humana extra");
  assert.equal(nodeTextOf(literalEdited.doc, "n_reserved"), "[!pending] Reserva humana");
});

test("editing a typed heading reservation keeps its type and id while replacing the placeholder", () => {
  const reservations: DocV2ReservationInfo[] = [{ id: "n_heading", label: "Seccion", state: "pending" }];
  const doc = docOf([heading("n_heading", "[!pending] Seccion", 2)]);
  const state = EditorState.create({
    schema,
    doc,
    plugins: [docV2ReservationPlugin({ reservations: () => reservations, editable: () => true })],
  });
  const edited = state.apply(state.tr.insertText("Mi seccion", endOfParagraph(state.doc, "n_heading")));
  const node = edited.doc.child(0);
  assert.equal(node.type.name, "heading");
  assert.equal(node.attrs.level, 2);
  assert.equal(node.attrs.nodeId, "n_heading");
  assert.equal(node.textContent, "Mi seccion");
});

const Blockquote = Node.create({
  name: "blockquote",
  group: "block",
  content: "block+",
  addAttributes: () => ({ nodeId: nodeIdAttribute }),
});
const SourceBlock = Node.create({
  name: "mermaidBlock",
  group: "block",
  atom: true,
  addAttributes: () => ({ nodeId: nodeIdAttribute, source: { default: null } }),
});
const nestedSchema = getSchema([Doc, Text, Paragraph, Heading, Blockquote, SourceBlock] satisfies AnyConfig[]);

const stateOf = (blocks: Record<string, unknown>[]): DocV2State =>
  ({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content: blocks },
  }) as unknown as DocV2State;

test("a badge click maps to a caret inside that reservation textblock and stays null for source blocks", () => {
  const doc = docOf([heading("n_title", "Titulo"), paragraph("n_res", "[!pending] Resumen")]);
  assert.equal(docV2ReservationCaretPosition(doc, "n_res"), endOfParagraph(doc, "n_res"));
  assert.equal(docV2ReservationCaretPosition(doc, "missing"), null);
  const headingDoc = docOf([heading("n_res", "[!pending] Seccion", 2)]);
  assert.equal(docV2ReservationCaretPosition(headingDoc, "n_res"), endOfParagraph(headingDoc, "n_res"));
  const nested = nestedSchema.nodeFromJSON({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "blockquote",
        attrs: { nodeId: "n_quote" },
        content: [paragraph("n_inner", "[!pending] Cita")],
      },
    ],
  });
  const caret = docV2ReservationCaretPosition(nested, "n_quote");
  assert.notEqual(caret, null);
  assert.equal(nested.textBetween(caret! - 1, caret!, undefined, "\uFFFC"), "a");
  const source = nestedSchema.nodeFromJSON({
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [{ type: "mermaidBlock", attrs: { nodeId: "n_source", source: "[!pending] Diagrama" } }],
  });
  assert.equal(docV2ReservationCaretPosition(source, "n_source"), null);
});

test("effective pending reservations only revive a withdrawn placeholder while the generation is active", () => {
  const doc = docOf([
    heading("n_title", "Titulo"),
    paragraph("n_restored", "[!pending] Resumen"),
    paragraph("n_explicit", "[!pending] Resumen"),
    paragraph("n_human", "[!pending] Otro"),
  ]);
  const reservations: DocV2ReservationInfo[] = [
    { id: "n_restored", label: "Resumen", state: "withdrawn" },
    { id: "n_explicit", label: "Resumen", state: "withdrawn", withdrawnExplicitly: true },
    { id: "n_human", label: "Humano", state: "withdrawn" },
    { id: "n_done", label: "Resumen", state: "completed" },
  ];
  assert.deepEqual(docV2EffectivePendingReservations(doc, reservations, true), [
    { id: "n_restored", label: "Resumen", state: "pending" },
  ]);
  assert.deepEqual(docV2EffectivePendingReservations(doc, reservations, false), []);
  assert.deepEqual(
    docV2EffectivePendingReservations(doc, [{ id: "n_restored", label: "Resumen", state: "completed" }], true),
    [],
  );
  assert.deepEqual(
    docV2EffectivePendingReservations(doc, [{ id: "n_human", label: "Humano", state: "pending" }], false),
    [{ id: "n_human", label: "Humano", state: "pending" }],
  );
});

test("undo target sanitization canonicalizes restored placeholders and keeps consumed delivery intact", () => {
  const title = heading("n_title", "Titulo");
  const splitTarget = stateOf([
    title,
    {
      type: "paragraph",
      attrs: { nodeId: "n_res" },
      content: [
        { type: "text", text: "[!pending] Res" },
        { type: "text", text: "umen" },
      ],
    },
  ]);
  const humanCurrent = stateOf([title, paragraph("n_res", "Humano")]);
  const withdrawn: DocV2ReservationInfo[] = [{ id: "n_res", label: "Resumen", state: "withdrawn" }];
  const restored = docV2SanitizeReservationUndoTarget({
    current: humanCurrent,
    target: splitTarget,
    reservations: withdrawn,
    generationActive: true,
  });
  assert.equal(docV2StateBlockHoldsPlaceholder(restored, "n_res", "Resumen"), true);
  assert.deepEqual(restored.doc.content[1], paragraph("n_res", "[!pending] Resumen"));
  const inactive = docV2SanitizeReservationUndoTarget({
    current: humanCurrent,
    target: splitTarget,
    reservations: withdrawn,
    generationActive: false,
    lockedCompletedId: "n_res",
  });
  assert.equal(docV2StateBlockHoldsPlaceholder(inactive, "n_res", "Resumen"), false);
  assert.deepEqual(inactive.doc.content[1], paragraph("n_res", "Humano"));
  const deliveredCurrent = stateOf([title, paragraph("n_res", "Entrega del agente")]);
  const completed: DocV2ReservationInfo[] = [{ id: "n_res", label: "Resumen", state: "completed" }];
  const keptDelivered = docV2SanitizeReservationUndoTarget({
    current: deliveredCurrent,
    target: splitTarget,
    reservations: completed,
    generationActive: true,
  });
  assert.deepEqual(keptDelivered.doc.content[1], paragraph("n_res", "Entrega del agente"));
  const dropped = docV2SanitizeReservationUndoTarget({
    current: stateOf([title]),
    target: splitTarget,
    reservations: completed,
    generationActive: true,
  });
  assert.equal(dropped.doc.content.length, 1);
  const lockedRedo = docV2SanitizeReservationUndoTarget({
    current: deliveredCurrent,
    target: stateOf([title, paragraph("n_res", "Humano")]),
    reservations: completed,
    generationActive: true,
    lockedCompletedId: "n_res",
  });
  assert.deepEqual(lockedRedo.doc.content[1], paragraph("n_res", "Entrega del agente"));
  const unlockedUndo = docV2SanitizeReservationUndoTarget({
    current: humanCurrent,
    target: splitTarget,
    reservations: [{ id: "n_res", label: "Resumen", state: "pending" }],
    generationActive: true,
    lockedCompletedId: "n_res",
  });
  assert.deepEqual(unlockedUndo.doc.content[1], paragraph("n_res", "[!pending] Resumen"));
  const explicitUndo = docV2SanitizeReservationUndoTarget({
    current: humanCurrent,
    target: splitTarget,
    reservations: [{ id: "n_res", label: "Resumen", state: "withdrawn", withdrawnExplicitly: true }],
    generationActive: true,
  });
  assert.deepEqual(explicitUndo.doc.content[1], paragraph("n_res", "Humano"));
  const staleRedo = docV2SanitizeReservationUndoTarget({
    current: deliveredCurrent,
    target: humanCurrent,
    reservations: [{ id: "n_res", label: "Resumen", state: "pending" }],
    generationActive: true,
    lockedCompletedId: "n_res",
  });
  assert.deepEqual(
    staleRedo.doc.content[1],
    paragraph("n_res", "Entrega del agente"),
    "stale metadata still protects the delivered block from an immediate redo",
  );
  const placeholderCurrent = stateOf([title, paragraph("n_res", "[!pending] Resumen")]);
  const legitimateRedo = docV2SanitizeReservationUndoTarget({
    current: placeholderCurrent,
    target: humanCurrent,
    reservations: [{ id: "n_res", label: "Resumen", state: "pending" }],
    generationActive: true,
    lockedCompletedId: "n_res",
  });
  assert.deepEqual(legitimateRedo.doc.content[1], paragraph("n_res", "Humano"));
});
