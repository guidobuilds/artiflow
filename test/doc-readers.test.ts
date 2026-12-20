import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buildStructuredDoc,
  isSupportedDocumentFormatVersion,
  operationLogMatchesFormat,
  parseDocumentFormatVersion,
  parseOperationLog,
  readDocStructured,
  readRevisionBytes,
  readStructuredRevision,
  readVersionedDocument,
} from "@artiflow/domain/doc-readers";
import { canonicalDocV2, docV2Digest, validateDocV2State } from "@artiflow/domain/doc-v2";
import { sha256Bytes, sha256HexOfBytes, sha256HexOfUtf8 } from "@artiflow/domain/sha256";

const HEADING_ID = "n_0123456789abcdef0123456789abcdef";
const PARAGRAPH_ID = "n_fedcba9876543210fedcba9876543210";
const V2_DOC = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { level: 1, nodeId: HEADING_ID },
        content: [{ type: "text", text: "Documento v2" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: PARAGRAPH_ID },
        content: [{ type: "text", text: "Cuerpo de la frontera." }],
      },
    ],
  },
};
const V2_BYTES = new TextEncoder().encode(JSON.stringify(V2_DOC));
const UTF8 = new TextEncoder();

const domainSourceDir = new URL("../packages/domain/src/", import.meta.url);

const importGraphOf = (entry: string): Set<string> => {
  const visited = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(new URL(file, domainSourceDir), "utf8");
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const specifier = match[1] as string;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const resolved = new URL(specifier, new URL(file, domainSourceDir)).pathname;
        const relative = resolved.slice(domainSourceDir.pathname.length);
        pending.push(relative);
      }
    }
  }
  return visited;
};

test("sha256 helpers match node:crypto and keep the doc v2 digest unchanged", () => {
  const samples = [
    "",
    "abc",
    "Documento v2\n\nCuerpo de la frontera.",
    "Árbol 漢字 العربية हिन्दी 🎯",
    "\u0000\u0001\u00ff",
  ];
  for (const sample of samples) {
    const bytes = UTF8.encode(sample);
    const expected = createHash("sha256").update(bytes).digest("hex");
    assert.equal(sha256HexOfUtf8(sample), expected, sample);
    assert.equal(sha256HexOfBytes(bytes), expected, sample);
    assert.deepEqual(Buffer.from(sha256Bytes(bytes)), createHash("sha256").update(bytes).digest());
  }
  const binary = new Uint8Array(1024);
  for (let index = 0; index < binary.length; index += 1) binary[index] = (index * 31 + 7) & 0xff;
  assert.equal(sha256HexOfBytes(binary), createHash("sha256").update(binary).digest("hex"));
  const validated = validateDocV2State(V2_DOC);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const canonical = canonicalDocV2(validated.value);
  assert.equal(docV2Digest(validated.value), createHash("sha256").update(canonical, "utf8").digest("hex"));
});

test("the doc v2 browser path imports no node builtin", () => {
  assert.equal(importGraphOf("doc-v2.ts").has("sha256.ts"), true, "doc-v2 reaches the shared sha256 helper");
  const sources = [...importGraphOf("doc-v2.ts")];
  assert.equal(sources.includes("doc-readers.ts"), false, "the schema stays below the reader layer");
  for (const file of sources) {
    const source = readFileSync(new URL(file, domainSourceDir), "utf8");
    assert.equal(
      /["']node:[^"']+["']/.test(source),
      false,
      `${file} must not import a node builtin from the browser path`,
    );
  }
  const sha256Source = readFileSync(new URL("sha256.ts", domainSourceDir), "utf8");
  assert.match(sha256Source, /@noble\/hashes\/sha2\.js/, "the maintained library supplies sha256");
  assert.doesNotMatch(sha256Source, /node:crypto/, "no runtime-specific crypto module");
});

test("version parsing accepts only 1 and 2 and keeps unknown versions typed", () => {
  for (const value of [1, 2]) {
    assert.equal(isSupportedDocumentFormatVersion(value), true);
    const parsed = parseDocumentFormatVersion(value);
    assert.deepEqual(parsed, { ok: true, value });
  }
  for (const value of [0, 3, 2.5, "1", null, undefined]) {
    const parsed = parseDocumentFormatVersion(value, "main");
    assert.equal(parsed.ok, false);
    if (parsed.ok) continue;
    assert.equal(parsed.error.code, "unsupported_document_version");
    assert.equal(parsed.error.formatVersion, value);
    assert.equal(parsed.error.tabId, "main");
    assert.equal(parsed.error.pointer, "/formatVersion");
  }
});

test("versioned document reads keep v1 text and v2 structure apart without mutating input", () => {
  const v1 = { formatVersion: 1, text: "# Hola\n\nCuerpo.\n" };
  const frozenV1 = Object.freeze({ ...v1 });
  assert.deepEqual(readVersionedDocument(frozenV1), { ok: true, value: { formatVersion: 1, text: v1.text } });
  assert.deepEqual(readVersionedDocument(v1), { ok: true, value: { formatVersion: 1, text: v1.text } });

  const v2 = JSON.parse(JSON.stringify(V2_DOC)) as typeof V2_DOC;
  const snapshot = JSON.stringify(v2);
  const read = readVersionedDocument(v2);
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.value.formatVersion, 2);
  if (read.value.formatVersion !== 2) return;
  assert.equal(read.value.kind, "doc");
  assert.equal(read.value.doc.type, "doc");
  assert.equal(JSON.stringify(v2), snapshot, "the reader never mutates its input");

  const unknown = readVersionedDocument({ formatVersion: 3, text: "legacy" });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.deepEqual([unknown.error.code, unknown.error.formatVersion], ["unsupported_document_version", 3]);

  const mismatch = readVersionedDocument(v1, { formatVersion: 2 });
  assert.equal(mismatch.ok, false);
  if (mismatch.ok) return;
  assert.equal(mismatch.error.code, "unsupported_document_version");
  assert.equal(mismatch.error.reason, "format_version_mismatch");

  const mixedV1 = readVersionedDocument({ formatVersion: 1, text: "x", doc: {} });
  assert.equal(mixedV1.ok, false);
  if (mixedV1.ok) return;
  assert.equal(mixedV1.error.code, "document_invalid");
  assert.equal(mixedV1.error.reason, "invalid_v1_state");

  const mixedV2 = readVersionedDocument({ ...v2, text: "legacy" });
  assert.equal(mixedV2.ok, false);
  if (mixedV2.ok) return;
  assert.equal(mixedV2.error.code, "document_invalid");

  const invalidV2 = readVersionedDocument({ formatVersion: 2, kind: "doc", doc: { type: "paragraph" } });
  assert.equal(invalidV2.ok, false);
  if (invalidV2.ok) return;
  assert.equal(invalidV2.error.code, "doc_invalid");
  assert.ok(invalidV2.error.validation !== undefined, "the located doc validation survives");
});

test("revision byte reads verify v1 UTF-8 integrity and parse v2 envelopes", () => {
  const source = "# Título\n\nLínea con 🎯 y e\u0301.\n";
  const bytes = UTF8.encode(source);
  const v1 = readRevisionBytes(bytes, 1, { tabId: "main" });
  assert.deepEqual(v1, { ok: true, value: { formatVersion: 1, text: source } });
  assert.deepEqual(
    Buffer.from(UTF8.encode((v1 as { ok: true; value: { text: string } }).value.text)),
    Buffer.from(bytes),
  );

  const invalidUtf8 = readRevisionBytes(new Uint8Array([0xff, 0xfe]), 1);
  assert.equal(invalidUtf8.ok, false);
  if (!invalidUtf8.ok) assert.equal(invalidUtf8.error.reason, "not_valid_utf8");

  const bom = readRevisionBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), 1);
  assert.equal(bom.ok, false);
  if (!bom.ok) assert.deepEqual([bom.error.reason, bom.error.pointer], ["bytes_not_canonical", "/bytes"]);

  const unknown = readRevisionBytes(new Uint8Array([0xff]), 3, { tabId: "main" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.error.code, "unsupported_document_version");
    assert.equal(unknown.error.formatVersion, 3);
  }

  const v2 = readRevisionBytes(V2_BYTES, 2, { tabId: "main" });
  assert.equal(v2.ok, true);
  if (v2.ok && v2.value.formatVersion === 2) assert.equal(v2.value.doc.content?.length, 2);

  const badJson = readRevisionBytes(UTF8.encode("{not json"), 2);
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.equal(badJson.error.reason, "invalid_json");

  const wrongEnvelope = readRevisionBytes(UTF8.encode(JSON.stringify({ formatVersion: 2, text: "x" })), 2);
  assert.equal(wrongEnvelope.ok, false);
  if (!wrongEnvelope.ok) assert.equal(wrongEnvelope.error.code, "document_invalid");
});

test("structured reads expose the v2 node index and plain text for drafts and revisions", () => {
  const read = readDocStructured(V2_DOC, { tabId: "main" });
  assert.equal(read.ok, true);
  if (!read.ok) return;
  const model = read.value;
  assert.equal(model.formatVersion, 2);
  assert.equal(model.schemaVersion, 1);
  assert.equal(model.kind, "doc");
  assert.equal(model.root.plainText.includes("Documento v2"), true);
  assert.equal(model.nodes.length, 2);
  assert.deepEqual(
    model.nodes.map((node) => [node.nodeId, node.type, node.pointer, node.plainText]),
    [
      [HEADING_ID, "heading", "/doc/content/0", "Documento v2"],
      [PARAGRAPH_ID, "paragraph", "/doc/content/1", "Cuerpo de la frontera."],
    ],
  );
  const paragraph = model.byNodeId.get(PARAGRAPH_ID);
  assert.equal(paragraph?.parentNodeId, null);
  const validated = validateDocV2State(V2_DOC);
  assert.equal(validated.ok, true);
  if (validated.ok) assert.deepEqual(buildStructuredDoc(validated.value), model);

  const revision = readStructuredRevision(V2_BYTES, 2, { tabId: "main" });
  assert.equal(revision.ok, true);
  if (revision.ok) assert.equal(revision.value.nodes[0]?.nodeId, HEADING_ID);

  const v1 = readDocStructured({ formatVersion: 1, text: "legacy" });
  assert.equal(v1.ok, false);
  if (!v1.ok) assert.equal(v1.error.code, "unsupported_document_version");

  const unknown = readStructuredRevision(V2_BYTES, 3);
  assert.equal(unknown.ok, false);
  if (!unknown.ok)
    assert.deepEqual([unknown.error.code, unknown.error.formatVersion], ["unsupported_document_version", 3]);
});

test("operation log parsing distinguishes v1 arrays from the doc-v2 envelope and refuses unknown grammars", () => {
  const ops = [{ op: "replace_document", text: "x" }];
  const v1 = parseOperationLog(ops, { tabId: "main" });
  assert.deepEqual(v1, { ok: true, value: { formatVersion: 1, ops } });

  const envelope = { opFormat: "doc-v2", schemaVersion: 1, ops: [{ op: "insert_blocks", markdown: "y" }] };
  const v2 = parseOperationLog(envelope, { tabId: "main" });
  assert.equal(v2.ok, true);
  if (v2.ok) {
    assert.equal(v2.value.formatVersion, 2);
    assert.equal(operationLogMatchesFormat(1, v2.value), false);
    assert.equal(operationLogMatchesFormat(2, v2.value), true);
  }

  const unknownFormat = parseOperationLog({ ...envelope, opFormat: "doc-v9" });
  assert.equal(unknownFormat.ok, false);
  if (!unknownFormat.ok) {
    assert.equal(unknownFormat.error.code, "unsupported_document_version");
    assert.equal(unknownFormat.error.reason, "unsupported_operation_format");
    assert.equal(unknownFormat.error.formatVersion, "doc-v9");
  }

  const unknownSchema = parseOperationLog({ ...envelope, schemaVersion: 2 });
  assert.equal(unknownSchema.ok, false);
  if (!unknownSchema.ok) {
    assert.equal(unknownSchema.error.code, "unsupported_document_version");
    assert.equal(unknownSchema.error.reason, "unsupported_operation_schema_version");
    assert.equal(unknownSchema.error.formatVersion, 2);
  }

  for (const malformed of [null, "ops", {}, { ...envelope, ops: "nope" }, { ...envelope, ops: [1] }, [1]]) {
    const parsed = parseOperationLog(malformed);
    assert.equal(parsed.ok, false, JSON.stringify(malformed));
    if (!parsed.ok) assert.equal(parsed.error.code, "document_invalid");
  }
});
