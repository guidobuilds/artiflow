import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State, type DocV2State } from "@artiflow/domain/doc-v2";

import { publicGenerationDocumentOf } from "../apps/api/src/routes/public-access.ts";
import type { BlockRecord } from "../apps/api/src/domain/documents/service.ts";
import type { GenerationReservation } from "../apps/api/src/domain/generation/model.ts";

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;
const HEADING = nodeId(1);
const DELIVERED = nodeId(2);
const NEVER_DELIVERED = nodeId(3);
const HUMAN_ADDED = nodeId(4);

const textNode = (text: string) => ({ type: "text", text });
const paragraph = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { nodeId: id },
  content: text.length === 0 ? [] : [textNode(text)],
});
const heading = (id: string, text: string) => ({
  type: "heading",
  attrs: { nodeId: id, level: 1, titleLink: true },
  content: [textNode(text)],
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
const reservations = (): GenerationReservation[] => [
  { id: DELIVERED, label: "Entregada", state: "completed" },
  { id: NEVER_DELIVERED, label: "Nota humana", state: "withdrawn" },
];
const manifest = {
  formatVersion: 2,
  doc: stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "OLD DELIVERED")]).doc,
};

test("public generation keeps delivered identities, shows human corrections and excludes same-text notes by provenance", () => {
  const draft = stateOf([
    heading(HEADING, "Doc renombrado"),
    paragraph(DELIVERED, "SAME TEXT"),
    paragraph(NEVER_DELIVERED, "SAME TEXT"),
    paragraph(HUMAN_ADDED, "SAME TEXT"),
  ]);
  const projected = publicGenerationDocumentOf(draft, { reservations: reservations(), shareable: manifest });
  assert.ok(projected !== null && projected.formatVersion === 2);
  if (projected === null || projected.formatVersion !== 2) return;
  assert.deepEqual(
    projected.doc.content.map((node) => (node.attrs as { nodeId?: string }).nodeId),
    [HEADING, DELIVERED],
    "only the delivered identities remain public",
  );
  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes("SAME TEXT"), true, "the delivered human correction is public");
  assert.equal(
    (serialized.match(/SAME TEXT/g) ?? []).length,
    1,
    "identical text on an undelivered reservation or a human-added block is excluded",
  );
  assert.equal(serialized.includes("Doc renombrado"), true, "a title edit on the delivered title identity is live");
  assert.equal(serialized.includes("Nota humana"), false);
});

test("public generation reflects deletion of a delivered block without resurrecting its old text", () => {
  const draft = stateOf([heading(HEADING, "Doc")]);
  const projected = publicGenerationDocumentOf(draft, { reservations: reservations(), shareable: manifest });
  assert.ok(projected !== null && projected.formatVersion === 2);
  if (projected === null || projected.formatVersion !== 2) return;
  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes("OLD DELIVERED"), false);
  assert.deepEqual(
    projected.doc.content.map((node) => (node.attrs as { nodeId?: string }).nodeId),
    [HEADING],
  );
});

test("public generation fails closed when the session manifest cannot be validated", () => {
  const draft = stateOf([heading(HEADING, "Doc"), paragraph(DELIVERED, "CORRECTED")]);
  const projected = publicGenerationDocumentOf(draft, {
    reservations: reservations(),
    shareable: {
      formatVersion: 2,
      doc: {
        type: "doc",
        attrs: { schemaVersion: 1 },
        content: [{ type: "paragraph", attrs: { nodeId: "invalid" }, content: [] }],
      },
    },
  });
  assert.equal(projected, null);
});

const block = (
  blockId: string,
  kind: BlockRecord["kind"],
  ordinal: number,
  line: number,
  endLine: number,
): BlockRecord => ({
  artifactId: "artifact",
  tabId: "main",
  blockId,
  kind,
  ordinal,
  line,
  endLine,
  hash: "0".repeat(16),
  seq: 0,
  rev: 1,
  deletedAt: null,
});

test("v1 public generation keeps authored block identities and drops pending or human-added blocks", () => {
  const draftText = ["# Doc", "CORRECCIÓN ENTREGADA", "> [!pending] Etiqueta", "BLOQUE HUMANO", ""].join("\n");
  const blocks = [
    block("b_00000001", "heading", 0, 1, 1),
    block("b_00000002", "paragraph", 1, 2, 2),
    block("b_00000003", "paragraph", 2, 3, 3),
    block("b_00000004", "paragraph", 3, 4, 4),
  ];
  const projected = publicGenerationDocumentOf(
    { formatVersion: 1, text: draftText },
    {
      reservations: [{ id: "b_00000003", label: "Etiqueta", state: "withdrawn" }],
      shareable: {
        formatVersion: 1,
        text: "# Doc\n\nENTREGADO ORIGINAL\n\n> [!pending] Etiqueta\n",
        blocks: [
          {
            blockId: "b_00000001",
            kind: "heading",
            ordinal: 0,
            line: 1,
            endLine: 1,
            hash: "0".repeat(16),
            origin: "shared",
          },
          {
            blockId: "b_00000002",
            kind: "paragraph",
            ordinal: 1,
            line: 3,
            endLine: 3,
            hash: "0".repeat(16),
            origin: "shared",
          },
          {
            blockId: "b_00000003",
            kind: "pending",
            ordinal: 2,
            line: 5,
            endLine: 5,
            hash: "0".repeat(16),
            origin: "shared",
          },
        ],
      },
    },
    blocks,
  );
  assert.deepEqual(projected, {
    formatVersion: 1,
    text: "# Doc\n\nCORRECCIÓN ENTREGADA\n",
  });
});
