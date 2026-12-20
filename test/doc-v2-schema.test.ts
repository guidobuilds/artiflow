import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOC_V2_GUARD_KIND,
  DOC_V2_LIMITS,
  canonicalDocV2,
  canonicalDocV2Bytes,
  canonicalizeDocV2,
  createDocV2SubtreeGuard,
  docV2Digest,
  generateDocV2NodeId,
  generateUniqueDocV2NodeId,
  isDocV2NodeId,
  roundtripDocV2,
  validateDocV2State,
  verifyDocV2SubtreeGuard,
  type DocV2State,
  type DocV2ValidationError,
  type DocV2ValidationOptions,
} from "@artiflow/domain/doc-v2";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const idSequence = (): (() => string) => {
  let current = 0;
  return () => {
    current += 1;
    return nodeIdOf(current);
  };
};

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const okState = (input: unknown, options?: DocV2ValidationOptions): DocV2State => {
  const result = validateDocV2State(input, options);
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const invalid = (input: unknown, options?: DocV2ValidationOptions): DocV2ValidationError => {
  const result = validateDocV2State(input, options);
  assert.equal(result.ok, false, "the document is rejected");
  if (result.ok) throw new Error("unreachable");
  return result.error;
};

const assertInvalidAt = (
  input: unknown,
  reason: string,
  pointer: string,
  options?: DocV2ValidationOptions,
): DocV2ValidationError => {
  const error = invalid(input, options);
  assert.equal(error.code, "doc_invalid");
  assert.equal(error.reason, reason);
  assert.equal(error.pointer, pointer);
  return error;
};

const minimalDoc = (content: unknown[]): Record<string, unknown> => ({
  formatVersion: 2,
  kind: "doc",
  doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
});

const paragraphWith = (next: () => string, text: string): Record<string, unknown> => ({
  type: "paragraph",
  attrs: { nodeId: next() },
  content: [{ type: "text", text }],
});

const headerCell = (next: () => string, text: string): Record<string, unknown> => ({
  type: "tableHeader",
  attrs: { nodeId: next() },
  content: [paragraphWith(next, text)],
});

const bodyCell = (next: () => string, text: string): Record<string, unknown> => ({
  type: "tableCell",
  attrs: { nodeId: next() },
  content: [paragraphWith(next, text)],
});

const sampleDocument = (): { state: Record<string, unknown>; ids: Record<string, string> } => {
  const next = idSequence();
  const ids = {
    heading: next(),
    mathInline: next(),
    internalRef: next(),
    firstParagraph: next(),
    quote: next(),
    bulletList: next(),
    listItem: next(),
    codeBlock: next(),
    mermaid: next(),
    mathBlock: next(),
    image: next(),
    table: next(),
    headerRow: next(),
    bodyRow: next(),
  };
  const table = {
    type: "table",
    attrs: {
      nodeId: ids.table,
      columns: [
        { key: "item", label: "Ítem", type: "text" },
        { key: "price", label: "Precio", type: "number" },
        { key: "qty", label: "Cantidad", type: "number" },
        { key: "total", label: "Total", type: "formula", formula: "  [price] * [qty]  " },
        { key: "share", label: "Participación", type: "formula", formula: "ROUND([total] / SUM([total]), 2)" },
      ],
    },
    content: [
      {
        type: "tableRow",
        attrs: { nodeId: ids.headerRow },
        content: ["Ítem", "Precio", "Cantidad", "Total", "Participación"].map((value) => headerCell(next, value)),
      },
      {
        type: "tableRow",
        attrs: { nodeId: ids.bodyRow },
        content: ["Café", "3.5", "2", "7", "1"].map((value) => bodyCell(next, value)),
      },
      {
        type: "tableRow",
        attrs: { nodeId: next() },
        content: ["Té", "2.25", "4", "9", "1"].map((value) => bodyCell(next, value)),
      },
    ],
  };
  const state = {
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: ids.heading, level: 2 },
          content: [
            { type: "text", text: "Guía " },
            { type: "text", text: "v2", marks: [{ type: "bold" }] },
            { type: "mathInline", attrs: { nodeId: ids.mathInline, source: "x^2 + y^2" } },
            { type: "internalRef", attrs: { nodeId: ids.internalRef, targetNodeId: ids.heading, label: "sección" } },
          ],
        },
        {
          type: "paragraph",
          attrs: { nodeId: ids.firstParagraph },
          content: [
            { type: "text", text: "Ñandú 表 🎯 " },
            {
              type: "text",
              text: "enlace",
              marks: [{ type: "link", attrs: { href: "https://example.com/docs", title: "Docs" } }, { type: "italic" }],
            },
            { type: "text", text: " código", marks: [{ type: "code" }] },
          ],
        },
        {
          type: "blockquote",
          attrs: { nodeId: ids.quote },
          content: [paragraphWith(next, "cita")],
        },
        {
          type: "bulletList",
          attrs: { nodeId: ids.bulletList },
          content: [
            {
              type: "listItem",
              attrs: { nodeId: ids.listItem },
              content: [
                paragraphWith(next, "uno"),
                {
                  type: "orderedList",
                  attrs: { nodeId: next(), start: 3 },
                  content: [
                    {
                      type: "listItem",
                      attrs: { nodeId: next() },
                      content: [paragraphWith(next, "tres")],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { nodeId: ids.codeBlock, language: "ts" },
          content: [{ type: "text", text: "const respuesta = 42;" }],
        },
        { type: "mermaidBlock", attrs: { nodeId: ids.mermaid, source: "flowchart LR\n  A --> B" } },
        { type: "mathBlock", attrs: { nodeId: ids.mathBlock, source: "\\sum_{i=1}^n i" } },
        {
          type: "image",
          attrs: {
            nodeId: ids.image,
            sha256: "a".repeat(64),
            alt: "Diagrama",
            caption: "Figura 1",
            width: 640,
            alignment: "center",
          },
        },
        table,
      ],
    },
  };
  return { state, ids };
};

test("validates the complete scoped model and roundtrips canonical UTF-8 bytes", () => {
  const { state } = sampleDocument();
  const frozen = deepFreeze(clone(state));
  const snapshot = clone(frozen);
  const validated = okState(frozen, { tabId: "main" });
  assert.deepEqual(frozen, snapshot, "validation does not mutate the input");
  assert.equal(validated.formatVersion, 2);
  assert.equal(validated.kind, "doc");
  const table = validated.doc.content.find((node) => node.type === "table");
  assert.ok(table !== undefined && table.type === "table");
  assert.equal(table.attrs.columns[3]?.formula, "[price] * [qty]");
  assert.equal(table.attrs.columns[4]?.formula, "ROUND([total] / SUM([total]), 2)");

  const roundtrip = roundtripDocV2(frozen, { tabId: "main" });
  assert.equal(roundtrip.ok, true, roundtrip.ok ? "" : roundtrip.error.reason);
  if (!roundtrip.ok) throw new Error("unreachable");
  assert.equal(roundtrip.value.canonical, canonicalDocV2(validated));
  assert.match(roundtrip.value.digest, /^[0-9a-f]{64}$/);
  const bytes = canonicalDocV2Bytes(validated);
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(bytes), roundtrip.value.canonical);
  assert.equal(docV2Digest(validated), roundtrip.value.digest);

  const canonical = canonicalizeDocV2(frozen);
  assert.equal(canonical.ok, true);
  if (!canonical.ok) throw new Error("unreachable");
  const reparsed = okState(JSON.parse(canonical.value.canonical));
  assert.equal(canonicalDocV2(reparsed), canonical.value.canonical);
  assert.equal(docV2Digest(reparsed), canonical.value.digest);
});

test("defaults normalize canonically and key order does not affect bytes or digest", () => {
  const next = idSequence();
  const headingId = next();
  const listId = next();
  const listItemId = next();
  const listParagraphId = next();
  const codeId = next();
  const imageId = next();
  const refId = next();
  const tableId = next();
  const headerRowId = next();
  const headerCellId = next();
  const headerParagraphId = next();

  const implicit = {
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      content: [
        { type: "heading", attrs: { nodeId: headingId }, content: [{ type: "text", text: "Título" }] },
        {
          type: "orderedList",
          attrs: { nodeId: listId },
          content: [
            {
              type: "listItem",
              attrs: { nodeId: listItemId },
              content: [
                {
                  type: "paragraph",
                  attrs: { nodeId: listParagraphId },
                  content: [
                    { type: "text", text: "x" },
                    { type: "internalRef", attrs: { nodeId: refId, targetNodeId: headingId } },
                  ],
                },
              ],
            },
          ],
        },
        { type: "codeBlock", attrs: { nodeId: codeId } },
        { type: "image", attrs: { nodeId: imageId, sha256: "b".repeat(64) } },
        {
          type: "table",
          attrs: { nodeId: tableId, columns: [{ key: "only" }] },
          content: [
            {
              type: "tableRow",
              attrs: { nodeId: headerRowId },
              content: [
                {
                  type: "tableHeader",
                  attrs: { nodeId: headerCellId },
                  content: [{ type: "paragraph", attrs: { nodeId: headerParagraphId } }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const explicit = {
    doc: {
      content: [
        { content: [{ text: "Título", type: "text" }], attrs: { nodeId: headingId }, type: "heading" },
        {
          content: [
            {
              content: [
                {
                  content: [
                    { text: "x", type: "text" },
                    {
                      attrs: { targetNodeId: headingId, nodeId: refId, label: "" },
                      type: "internalRef",
                    },
                  ],
                  attrs: { nodeId: listParagraphId },
                  type: "paragraph",
                },
              ],
              attrs: { nodeId: listItemId },
              type: "listItem",
            },
          ],
          attrs: { start: 1, nodeId: listId },
          type: "orderedList",
        },
        { content: [], attrs: { language: null, nodeId: codeId }, type: "codeBlock" },
        {
          attrs: {
            alignment: null,
            width: null,
            caption: null,
            alt: "",
            kind: "asset",
            sha256: "b".repeat(64),
            nodeId: imageId,
          },
          type: "image",
        },
        {
          content: [
            {
              content: [
                {
                  content: [
                    {
                      content: [],
                      attrs: { nodeId: headerParagraphId },
                      type: "paragraph",
                    },
                  ],
                  attrs: { nodeId: headerCellId },
                  type: "tableHeader",
                },
              ],
              attrs: { nodeId: headerRowId },
              type: "tableRow",
            },
          ],
          attrs: {
            columns: [{ formula: null, type: "text", label: "", key: "only" }],
            nodeId: tableId,
          },
          type: "table",
        },
      ],
      attrs: { schemaVersion: 1 },
      type: "doc",
    },
    kind: "doc",
    formatVersion: 2,
  };
  const normalizedImplicit = okState(implicit);
  const normalizedExplicit = okState(explicit);
  assert.deepEqual(normalizedImplicit, normalizedExplicit);
  assert.equal(canonicalDocV2(normalizedImplicit), canonicalDocV2(normalizedExplicit));
  assert.equal(docV2Digest(normalizedImplicit), docV2Digest(normalizedExplicit));
  const heading = normalizedImplicit.doc.content[0];
  assert.ok(heading !== undefined && heading.type === "heading");
  assert.equal(heading.attrs.level, 1);
  const code = normalizedImplicit.doc.content[2];
  assert.ok(code !== undefined && code.type === "codeBlock");
  assert.equal(code.attrs.language, null);
  assert.deepEqual(code.content, []);
  const list = normalizedImplicit.doc.content[1];
  assert.ok(list !== undefined && list.type === "orderedList");
  assert.equal(list.attrs.start, 1);
  const image = normalizedImplicit.doc.content[3];
  assert.ok(image !== undefined && image.type === "image");
  assert.deepEqual(image.attrs, {
    nodeId: imageId,
    kind: "asset",
    sha256: "b".repeat(64),
    alt: "",
    caption: null,
    width: null,
    alignment: null,
  });
  const normalizedRef = (normalizedImplicit.doc.content[1] as { content: { content: { content: unknown[] }[] }[] })
    .content[0]?.content[0]?.content[1];
  assert.deepEqual(normalizedRef, {
    type: "internalRef",
    attrs: { nodeId: refId, targetNodeId: headingId, label: "" },
  });
});

test("refuses unknown versions and malformed envelopes with located errors", () => {
  for (const version of [0, 1, 3, "2", null]) {
    const error = invalid({ ...minimalDoc([]), formatVersion: version }, { tabId: "t2" });
    assert.equal(error.code, "unsupported_document_version");
    assert.equal(error.reason, "unsupported_document_version");
    assert.equal(error.pointer, "/formatVersion");
    assert.equal(error.tabId, "t2");
  }
  assertInvalidAt({ kind: "doc", doc: { type: "doc" } }, "invalid_envelope", "/formatVersion");
  assertInvalidAt({ formatVersion: 2, kind: "text", doc: { type: "doc" } }, "invalid_envelope", "/kind");
  assertInvalidAt({ formatVersion: 2, kind: "doc" }, "invalid_envelope", "/doc");
  assertInvalidAt({ formatVersion: 2, kind: "doc", doc: { type: "doc" }, extra: true }, "unknown_attribute", "/extra");
  assertInvalidAt(
    { formatVersion: 2, kind: "doc", doc: { type: "doc", attrs: { schemaVersion: 2 } } },
    "invalid_attribute",
    "/doc/attrs/schemaVersion",
  );
  assertInvalidAt(
    { formatVersion: 2, kind: "doc", doc: { type: "doc", attrs: { schemaVersion: 1, unknown: 1 } } },
    "unknown_attribute",
    "/doc/attrs/unknown",
  );
  assertInvalidAt({ formatVersion: 2, kind: "doc", doc: { type: "chapter" } }, "invalid_envelope", "/doc/type");
  assertInvalidAt(minimalDoc([{ type: "widget" }]), "invalid_node_type", "/doc/content/0/type");
});

test("rejects invalid attributes, marks and nesting with nodeId and pointer", () => {
  const next = idSequence();
  const headingId = next();
  const errorLevel = assertInvalidAt(
    minimalDoc([
      {
        type: "heading",
        attrs: { nodeId: headingId, level: 7 },
        content: [{ type: "text", text: "x" }],
      },
    ]),
    "invalid_attribute",
    "/doc/content/0/attrs/level",
  );
  assert.equal(errorLevel.nodeId, headingId);
  assert.equal(errorLevel.expected, "integer 1..6");

  const paragraphId = next();
  assertInvalidAt(
    minimalDoc([{ type: "paragraph", attrs: { nodeId: paragraphId, align: "left" }, content: [] }]),
    "unknown_attribute",
    "/doc/content/0/attrs/align",
  );

  const textParagraphId = next();
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: textParagraphId },
        content: [{ type: "text", text: "a", marks: [{ type: "underline" }] }],
      },
    ]),
    "invalid_mark",
    "/doc/content/0/content/0/marks/0/type",
  );
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: next() },
        content: [{ type: "text", text: "a", marks: [{ type: "bold" }, { type: "bold" }] }],
      },
    ]),
    "invalid_mark",
    "/doc/content/0/content/0/marks/1/type",
  );
  const linkParagraphId = next();
  const linkError = assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: linkParagraphId },
        content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }],
      },
    ]),
    "invalid_mark",
    "/doc/content/0/content/0/marks/0/attrs/href",
  );
  assert.equal(linkError.nodeId, undefined);
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: next() },
        content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://ok.test", extra: 1 } }] }],
      },
    ]),
    "invalid_mark",
    "/doc/content/0/content/0/marks/0/attrs/extra",
  );
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: next() },
        content: [{ type: "text", text: "x", marks: [{ type: "bold" }], extra: true }],
      },
    ]),
    "unknown_attribute",
    "/doc/content/0/content/0/extra",
  );

  assertInvalidAt(
    minimalDoc([{ type: "orderedList", attrs: { nodeId: next() }, content: [] }]),
    "invalid_content",
    "/doc/content/0/content",
  );
  const listId = next();
  assertInvalidAt(
    minimalDoc([
      {
        type: "orderedList",
        attrs: { nodeId: listId, start: 0 },
        content: [{ type: "listItem", attrs: { nodeId: next() }, content: [paragraphWith(next, "x")] }],
      },
    ]),
    "invalid_attribute",
    "/doc/content/0/attrs/start",
  );
  assertInvalidAt(
    minimalDoc([{ type: "codeBlock", attrs: { nodeId: next(), language: "bad language" }, content: [] }]),
    "invalid_attribute",
    "/doc/content/0/attrs/language",
  );
  assertInvalidAt(
    minimalDoc([
      {
        type: "image",
        attrs: { nodeId: next(), sha256: "A".repeat(64) },
      },
    ]),
    "invalid_attribute",
    "/doc/content/0/attrs/sha256",
  );
  assertInvalidAt(
    minimalDoc([{ type: "image", attrs: { nodeId: next(), sha256: "c".repeat(64), kind: "url" } }]),
    "invalid_attribute",
    "/doc/content/0/attrs/kind",
  );
  const remoteImageId = next();
  assertInvalidAt(
    minimalDoc([
      { type: "image", attrs: { nodeId: remoteImageId, sha256: "c".repeat(64), src: "https://remote.test/x.png" } },
    ]),
    "unknown_attribute",
    "/doc/content/0/attrs/src",
  );
  assertInvalidAt(
    minimalDoc([{ type: "image", attrs: { nodeId: next(), sha256: "c".repeat(64), width: 0 } }]),
    "invalid_attribute",
    "/doc/content/0/attrs/width",
  );
  assertInvalidAt(
    minimalDoc([{ type: "image", attrs: { nodeId: next(), sha256: "c".repeat(64), alignment: "justify" } }]),
    "invalid_attribute",
    "/doc/content/0/attrs/alignment",
  );
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: next() },
        content: [{ type: "internalRef", attrs: { nodeId: next(), targetNodeId: "b_00000000" } }],
      },
    ]),
    "invalid_node_id",
    "/doc/content/0/content/0/attrs/targetNodeId",
  );
  assertInvalidAt(
    minimalDoc([
      { type: "paragraph", attrs: { nodeId: next() }, content: [{ type: "paragraph", attrs: { nodeId: next() } }] },
    ]),
    "invalid_nesting",
    "/doc/content/0/content/0",
  );
  assertInvalidAt(
    minimalDoc([{ type: "tableRow", attrs: { nodeId: next() }, content: [] }]),
    "invalid_nesting",
    "/doc/content/0",
  );
});

test("rejects malformed and duplicate node ids and generates offline unique ids", () => {
  const duplicate = nodeIdOf(7);
  const first = {
    type: "paragraph",
    attrs: { nodeId: duplicate },
    content: [{ type: "text", text: "a" }],
  };
  const second = paragraphWith(() => duplicate, "b");
  const error = assertInvalidAt(minimalDoc([first, second]), "duplicate_node_id", "/doc/content/1/attrs/nodeId", {
    tabId: "main",
  });
  assert.equal(error.nodeId, duplicate);
  assert.equal(error.tabId, "main");
  assert.equal(error.detail?.firstPointer, "/doc/content/0/attrs/nodeId");

  for (const bad of ["n_ABC", "b_00000000", `n_${"0".repeat(31)}`, `n_${"A".repeat(32)}`, "n_"]) {
    assertInvalidAt(
      minimalDoc([{ type: "paragraph", attrs: { nodeId: bad }, content: [] }]),
      "invalid_node_id",
      "/doc/content/0/attrs/nodeId",
    );
  }

  assert.equal(DOC_V2_LIMITS.maxNodes >= 10_000, true);
  assert.equal(isDocV2NodeId(nodeIdOf(1)), true);
  assert.equal(isDocV2NodeId("b_00000000"), false);
  assert.equal(
    generateDocV2NodeId(() => new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])),
    "n_000102030405060708090a0b0c0d0e0f",
  );
  assert.throws(() => generateDocV2NodeId(() => new Uint8Array(15)), RangeError);
  const generated = new Set<string>();
  for (let index = 0; index < 256; index += 1) {
    const id = generateDocV2NodeId();
    assert.match(id, /^n_[0-9a-f]{32}$/);
    assert.equal(generated.has(id), false);
    generated.add(id);
  }
  const taken = new Set([nodeIdOf(1)]);
  let call = 0;
  const unique = generateUniqueDocV2NodeId(taken, () => {
    call += 1;
    const bytes = new Uint8Array(16);
    bytes[15] = call;
    return bytes;
  });
  assert.equal(unique, nodeIdOf(2));
  assert.equal(call, 2);
});

test("preserves Unicode and rejects lone surrogates and control characters", () => {
  const text = "Ñandú 🎯 表 e\u0301 café";
  const state = okState(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: nodeIdOf(1) },
        content: [{ type: "text", text }],
      },
    ]),
  );
  const paragraph = state.doc.content[0];
  assert.ok(paragraph !== undefined && paragraph.type === "paragraph");
  const first = paragraph.content[0];
  assert.ok(first !== undefined && first.type === "text");
  assert.equal(first.text, text);
  assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(canonicalDocV2Bytes(state)).includes(text), true);

  const lone = minimalDoc([
    { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [{ type: "text", text: "ok \ud800" }] },
  ]);
  const frozen = deepFreeze(lone);
  const snapshot = clone(frozen);
  const error = assertInvalidAt(frozen, "invalid_unicode", "/doc/content/0/content/0/text");
  assert.ok(error.detail !== undefined);
  assert.deepEqual(frozen, snapshot);

  assertInvalidAt(
    minimalDoc([{ type: "paragraph", attrs: { nodeId: nodeIdOf(3) }, content: [{ type: "text", text: "a\u0000b" }] }]),
    "invalid_character",
    "/doc/content/0/content/0/text",
  );
  assertInvalidAt(
    minimalDoc([{ type: "image", attrs: { nodeId: nodeIdOf(4), sha256: "d".repeat(64), alt: "x\udc00" } }]),
    "invalid_unicode",
    "/doc/content/0/attrs/alt",
  );
});

test("enforces nesting, table structure, formula references and scoped limits", () => {
  const nested = (depth: number, paragraphId: string): Record<string, unknown> => {
    let node: Record<string, unknown> = {
      type: "paragraph",
      attrs: { nodeId: paragraphId },
      content: [{ type: "text", text: "fondo" }],
    };
    for (let level = 0; level < depth; level += 1) {
      node = { type: "blockquote", attrs: { nodeId: nodeIdOf(100 + level) }, content: [node] };
    }
    return node;
  };
  okState(minimalDoc([nested(3, nodeIdOf(1))]), { limits: { maxDepth: 5 } });
  const depthError = assertInvalidAt(
    minimalDoc([nested(4, nodeIdOf(1))]),
    "limit_exceeded",
    "/doc/content/0/content/0/content/0/content/0/content/0/content/0",
    { limits: { maxDepth: 5 } },
  );
  assert.equal(depthError.detail?.limit, "maxDepth");
  assert.equal(depthError.detail?.max, 5);

  const next = idSequence();
  const cellParagraph = (): Record<string, unknown> => paragraphWith(next, "celda");
  const header = (): Record<string, unknown> => ({
    type: "tableHeader",
    attrs: { nodeId: next() },
    content: [cellParagraph()],
  });
  const body = (content?: Record<string, unknown>): Record<string, unknown> => ({
    type: "tableCell",
    attrs: { nodeId: next() },
    content: [content ?? cellParagraph()],
  });
  const simpleTable = (columns: unknown[], rows: unknown[]): Record<string, unknown> => ({
    type: "table",
    attrs: { nodeId: next(), columns },
    content: rows,
  });

  const nestedTableError = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: next() },
                content: [
                  simpleTable(
                    [{ key: "inner" }],
                    [
                      {
                        type: "tableRow",
                        attrs: { nodeId: next() },
                        content: [
                          {
                            type: "tableHeader",
                            attrs: { nodeId: next() },
                            content: [cellParagraph()],
                          },
                        ],
                      },
                    ],
                  ),
                ],
              },
            ],
          },
        ],
      ),
    ]),
    "invalid_nesting",
    "/doc/content/0/content/0/content/0/content/0",
  );
  assert.ok(nestedTableError.nodeId !== undefined);

  assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }, { key: "b" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header()],
          },
        ],
      ),
    ]),
    "invalid_content",
    "/doc/content/0/content/0/content",
  );
  assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: next() },
                content: [cellParagraph()],
              },
            ],
          },
        ],
      ),
    ]),
    "invalid_content",
    "/doc/content/0/content/0/content/0/type",
  );
  assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }, { key: "a" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header(), header()],
          },
        ],
      ),
    ]),
    "invalid_attribute",
    "/doc/content/0/attrs/columns/1/key",
  );
  const unknownColumn = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a", type: "formula", formula: "[missing] + 1" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header()],
          },
        ],
      ),
    ]),
    "unknown_column",
    "/doc/content/0/attrs/columns/0/formula",
  );
  assert.ok(unknownColumn.nodeId !== undefined);
  assert.equal(unknownColumn.detail?.column, "missing");

  const cycleError = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [
          { key: "a", type: "formula", formula: "[b] + 1" },
          { key: "b", type: "formula", formula: "[a] + 1" },
        ],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header(), header()],
          },
        ],
      ),
    ]),
    "formula_cycle",
    "/doc/content/0/attrs/columns/1/formula",
  );
  assert.deepEqual(cycleError.detail?.cycle, ["a", "b", "a"]);

  assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a", type: "formula", formula: "[a] + 1" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header()],
          },
        ],
      ),
    ]),
    "formula_cycle",
    "/doc/content/0/attrs/columns/0/formula",
  );
  assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a", type: "number", formula: "1 + 1" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header()],
          },
        ],
      ),
    ]),
    "invalid_formula",
    "/doc/content/0/attrs/columns/0/formula",
  );

  const validFormula = okState(
    minimalDoc([
      simpleTable(
        [
          { key: "price", type: "number" },
          { key: "qty", type: "number" },
          { key: "total", type: "formula", formula: "( [price] * [qty] )" },
          { key: "running", type: "formula", formula: "SUM([total]) + ROUND([total], 2)" },
        ],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header(), header(), header(), header()],
          },
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [body(), body(), body(), body()],
          },
        ],
      ),
    ]),
  );
  const tableNode = validFormula.doc.content[0];
  assert.ok(tableNode !== undefined && tableNode.type === "table");
  assert.equal(tableNode.attrs.columns[2]?.formula, "[price] * [qty]");
  assert.equal(tableNode.attrs.columns[3]?.formula, "SUM([total]) + ROUND([total], 2)");

  const columnLimit = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }, { key: "b" }, { key: "c" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header(), header(), header()],
          },
        ],
      ),
    ]),
    "limit_exceeded",
    "/doc/content/0/attrs/columns",
    { limits: { maxTableColumns: 2 } },
  );
  assert.equal(columnLimit.detail?.limit, "maxTableColumns");

  const rowLimit = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a" }],
        [
          { type: "tableRow", attrs: { nodeId: next() }, content: [header()] },
          { type: "tableRow", attrs: { nodeId: next() }, content: [body()] },
        ],
      ),
    ]),
    "limit_exceeded",
    "/doc/content/0/content",
    { limits: { maxTableRows: 1 } },
  );
  assert.equal(rowLimit.detail?.limit, "maxTableRows");

  const twoImages = minimalDoc([
    { type: "image", attrs: { nodeId: next(), sha256: "e".repeat(64) } },
    { type: "image", attrs: { nodeId: next(), sha256: "f".repeat(64) } },
  ]);
  const imageError = assertInvalidAt(twoImages, "limit_exceeded", "/doc/content/1", { limits: { maxImages: 1 } });
  assert.equal(imageError.detail?.limit, "maxImages");

  const codeError = assertInvalidAt(
    minimalDoc([
      { type: "codeBlock", attrs: { nodeId: next(), language: "sh" }, content: [{ type: "text", text: "123456789" }] },
    ]),
    "limit_exceeded",
    "/doc/content/0/content/0/text",
    { limits: { maxCodeBytes: 8 } },
  );
  assert.equal(codeError.detail?.limit, "maxCodeBytes");

  assertInvalidAt(
    minimalDoc([{ type: "mermaidBlock", attrs: { nodeId: next(), source: "123456789" } }]),
    "limit_exceeded",
    "/doc/content/0/attrs/source",
    { limits: { maxMermaidBytes: 8 } },
  );
  assertInvalidAt(
    minimalDoc([{ type: "mathBlock", attrs: { nodeId: next(), source: "123456789" } }]),
    "limit_exceeded",
    "/doc/content/0/attrs/source",
    { limits: { maxMathBytes: 8 } },
  );
  assertInvalidAt(
    minimalDoc([{ type: "paragraph", attrs: { nodeId: next() }, content: [{ type: "text", text: "123456789" }] }]),
    "limit_exceeded",
    "/doc/content/0/content/0/text",
    { limits: { maxTextBytes: 8 } },
  );
  assertInvalidAt(
    minimalDoc([paragraphWith(next, "a"), paragraphWith(next, "b")]),
    "limit_exceeded",
    "/doc/content/1/content/0",
    { limits: { maxNodes: 4 } },
  );
  assertInvalidAt(
    minimalDoc([
      {
        type: "paragraph",
        attrs: { nodeId: next() },
        content: [{ type: "text", text: "x", marks: [{ type: "bold" }, { type: "italic" }] }],
      },
    ]),
    "limit_exceeded",
    "/doc/content/0/content/0/marks",
    { limits: { maxMarksPerText: 1 } },
  );
  const formulaLengthError = assertInvalidAt(
    minimalDoc([
      simpleTable(
        [{ key: "a", type: "formula", formula: "[a] + 1" }],
        [
          {
            type: "tableRow",
            attrs: { nodeId: next() },
            content: [header()],
          },
        ],
      ),
    ]),
    "invalid_formula",
    "/doc/content/0/attrs/columns/0/formula",
    { limits: { maxFormulaLength: 4 } },
  );
  assert.equal(formulaLengthError.detail?.formulaReason, "too_long");
  assertInvalidAt(minimalDoc([paragraphWith(next, "abcdefghij")]), "limit_exceeded", "", {
    limits: { maxDocumentBytes: 64 },
  });
});

test("rejects invalid content without mutating nested frozen input", () => {
  const next = idSequence();
  const broken = deepFreeze({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: next() },
          content: [{ type: "text", text: "ok" }],
        },
        {
          type: "heading",
          attrs: { nodeId: next(), level: 99 },
          content: [{ type: "text", text: "malo" }],
        },
      ],
    },
  });
  const snapshot = clone(broken);
  const error = assertInvalidAt(broken, "invalid_attribute", "/doc/content/1/attrs/level");
  assert.equal(error.tabId, undefined);
  assert.deepEqual(broken, snapshot);
});

test("produces versioned subtree guards that bind id, attributes and descendant text", () => {
  const { state, ids } = sampleDocument();
  const validated = okState(state);
  const frozen = deepFreeze(clone(validated));
  const guard = createDocV2SubtreeGuard(frozen, ids.firstParagraph as string);
  assert.equal(guard.ok, true);
  if (!guard.ok) throw new Error("unreachable");
  assert.equal(guard.value.kind, DOC_V2_GUARD_KIND);
  assert.equal(guard.value.algorithm, "sha256");
  assert.equal(guard.value.algorithmVersion, 1);
  assert.equal(guard.value.schemaVersion, 1);
  assert.equal(guard.value.nodeId, ids.firstParagraph);
  assert.match(guard.value.digest, /^[0-9a-f]{64}$/);

  const verified = verifyDocV2SubtreeGuard(frozen, guard.value);
  assert.equal(verified.ok, true);

  const quoteGuard = createDocV2SubtreeGuard(frozen, ids.quote as string);
  assert.equal(quoteGuard.ok, true);
  if (!quoteGuard.ok) throw new Error("unreachable");

  const changedSibling = clone(validated);
  const paragraphNode = changedSibling.doc.content[1];
  assert.ok(paragraphNode !== undefined && paragraphNode.type === "paragraph");
  const changedText = paragraphNode.content.find((node) => node.type === "text");
  assert.ok(changedText !== undefined && changedText.type === "text");
  changedText.text = "texto cambiado";
  const changedState = okState(changedSibling);
  const changedGuard = createDocV2SubtreeGuard(changedState, ids.firstParagraph as string);
  assert.equal(changedGuard.ok, true);
  if (!changedGuard.ok) throw new Error("unreachable");
  assert.notEqual(changedGuard.value.digest, guard.value.digest, "descendant text changes the guard");
  const quoteAfterSibling = createDocV2SubtreeGuard(changedState, ids.quote as string);
  assert.equal(quoteAfterSibling.ok, true);
  if (!quoteAfterSibling.ok) throw new Error("unreachable");
  assert.equal(quoteAfterSibling.value.digest, quoteGuard.value.digest, "sibling edits leave the guard untouched");

  const changedAttrs = clone(validated);
  const headingNode = changedAttrs.doc.content[0];
  assert.ok(headingNode !== undefined && headingNode.type === "heading");
  headingNode.attrs.level = 3;
  const attrsGuard = createDocV2SubtreeGuard(okState(changedAttrs), ids.heading as string);
  assert.equal(attrsGuard.ok, true);
  if (!attrsGuard.ok) throw new Error("unreachable");
  const originalHeadingGuard = createDocV2SubtreeGuard(validated, ids.heading as string);
  assert.equal(originalHeadingGuard.ok, true);
  if (!originalHeadingGuard.ok) throw new Error("unreachable");
  assert.notEqual(attrsGuard.value.digest, originalHeadingGuard.value.digest, "attribute changes update the guard");

  const mismatch = verifyDocV2SubtreeGuard(validated, { ...guard.value, digest: "0".repeat(64) });
  assert.equal(mismatch.ok, false);
  if (mismatch.ok) throw new Error("unreachable");
  assert.equal(mismatch.error.reason, "guard_mismatch");
  assert.equal(mismatch.error.nodeId, ids.firstParagraph);

  const unknownAlgorithm = verifyDocV2SubtreeGuard(validated, { ...guard.value, algorithm: "md5" });
  assert.equal(unknownAlgorithm.ok, false);
  if (unknownAlgorithm.ok) throw new Error("unreachable");
  assert.equal(unknownAlgorithm.error.reason, "unknown_guard_algorithm");

  const unknownVersion = verifyDocV2SubtreeGuard(validated, { ...guard.value, algorithmVersion: 2 });
  assert.equal(unknownVersion.ok, false);
  if (unknownVersion.ok) throw new Error("unreachable");
  assert.equal(unknownVersion.error.reason, "unknown_guard_algorithm");

  const missing = createDocV2SubtreeGuard(validated, nodeIdOf(999_999));
  assert.equal(missing.ok, false);
  if (missing.ok) throw new Error("unreachable");
  assert.equal(missing.error.reason, "node_not_found");

  const badId = createDocV2SubtreeGuard(validated, "b_00000000");
  assert.equal(badId.ok, false);
  if (badId.ok) throw new Error("unreachable");
  assert.equal(badId.error.reason, "invalid_node_id");

  const invalidGuard = verifyDocV2SubtreeGuard(validated, { kind: DOC_V2_GUARD_KIND });
  assert.equal(invalidGuard.ok, false);
  if (invalidGuard.ok) throw new Error("unreachable");
  assert.equal(invalidGuard.error.reason, "unknown_guard_algorithm");
  const notObject = verifyDocV2SubtreeGuard(validated, null);
  assert.equal(notObject.ok, false);
  if (notObject.ok) throw new Error("unreachable");
  assert.equal(notObject.error.reason, "invalid_guard");
});
