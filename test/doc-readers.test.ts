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
import { canonicalDoc, docDigest, validateDocState } from "@artiflow/domain/doc";
import { sha256Bytes, sha256HexOfBytes, sha256HexOfUtf8 } from "@artiflow/domain/sha256";

const HEADING_ID = "n_0123456789abcdef0123456789abcdef";
const PARAGRAPH_ID = "n_fedcba9876543210fedcba9876543210";
const DOC_STATE = {
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { level: 1, nodeId: HEADING_ID },
        content: [{ type: "text", text: "Documento" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: PARAGRAPH_ID },
        content: [{ type: "text", text: "Cuerpo de la frontera." }],
      },
    ],
  },
};
const DOC_BYTES = new TextEncoder().encode(JSON.stringify(DOC_STATE));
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

test("sha256 helpers match node:crypto and keep the Doc digest unchanged", () => {
  const samples = [
    "",
    "abc",
    "Documento\n\nCuerpo de la frontera.",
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
  const validated = validateDocState(DOC_STATE);
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const canonical = canonicalDoc(validated.value);
  assert.equal(docDigest(validated.value), createHash("sha256").update(canonical, "utf8").digest("hex"));
});

test("the Doc browser path imports no node builtin", () => {
  assert.equal(importGraphOf("doc/doc.ts").has("sha256.ts"), true, "doc reaches the shared sha256 helper");
  const sources = [...importGraphOf("doc/doc.ts")];
  assert.equal(sources.includes("doc/doc-readers.ts"), false, "the schema stays below the reader layer");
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

test("version parsing accepts the known storage versions and keeps unknown versions typed", () => {
  for (const value of [1, 2]) {
    assert.equal(isSupportedDocumentFormatVersion(value), true);
    assert.deepEqual(parseDocumentFormatVersion(value), { ok: true, value });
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

test("versioned document reads accept only the structured envelope without mutating input", () => {
  const v1 = { formatVersion: 1, text: "# Hola\n\nCuerpo.\n" };
  assert.equal(readVersionedDocument(v1).ok, false);

  const parsed = JSON.parse(JSON.stringify(DOC_STATE)) as typeof DOC_STATE;
  const snapshot = JSON.stringify(parsed);
  const read = readVersionedDocument(parsed);
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.value.formatVersion, 2);
  if (read.value.formatVersion !== 2) return;
  assert.equal(read.value.kind, "doc");
  assert.equal(read.value.doc.type, "doc");
  assert.equal(JSON.stringify(parsed), snapshot, "the reader never mutates its input");

  const unknown = readVersionedDocument({ formatVersion: 3, text: "legacy" });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.deepEqual([unknown.error.code, unknown.error.formatVersion], ["unsupported_document_version", 3]);

  const mixedV1 = readVersionedDocument({ formatVersion: 1, text: "x", doc: {} });
  assert.equal(mixedV1.ok, false);

  const mixedV2 = readVersionedDocument({ ...parsed, text: "legacy" });
  assert.equal(mixedV2.ok, false);
  if (mixedV2.ok) return;
  assert.equal(mixedV2.error.code, "document_invalid");

  const invalidV2 = readVersionedDocument({ formatVersion: 2, kind: "doc", doc: { type: "paragraph" } });
  assert.equal(invalidV2.ok, false);
  if (invalidV2.ok) return;
  assert.equal(invalidV2.error.code, "doc_invalid");
  assert.ok(invalidV2.error.validation !== undefined, "the located doc validation survives");
});

test("revision byte reads refuse legacy format 1 and parse format 2 envelopes", () => {
  const source = "# Título\n\nLínea con 🎯 y e\u0301.\n";
  const bytes = UTF8.encode(source);
  assert.equal(readRevisionBytes(bytes, 1, { tabId: "main" }).ok, false);
  const bom = readRevisionBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), 2);
  assert.equal(bom.ok, false);
  if (!bom.ok) assert.deepEqual([bom.error.reason, bom.error.pointer], ["bytes_not_canonical", "/bytes"]);

  const unknown = readRevisionBytes(new Uint8Array([0xff]), 3, { tabId: "main" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.error.code, "unsupported_document_version");
    assert.equal(unknown.error.formatVersion, 3);
  }

  const revision = readRevisionBytes(DOC_BYTES, 2, { tabId: "main" });
  assert.equal(revision.ok, true);
  if (revision.ok && revision.value.formatVersion === 2) assert.equal(revision.value.doc.content?.length, 2);

  const badJson = readRevisionBytes(UTF8.encode("{not json"), 2);
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.equal(badJson.error.reason, "invalid_json");

  const wrongEnvelope = readRevisionBytes(UTF8.encode(JSON.stringify({ formatVersion: 2, text: "x" })), 2);
  assert.equal(wrongEnvelope.ok, false);
  if (!wrongEnvelope.ok) assert.equal(wrongEnvelope.error.code, "document_invalid");
});

test("structured reads expose the node index and plain text for drafts and revisions", () => {
  const read = readDocStructured(DOC_STATE, { tabId: "main" });
  assert.equal(read.ok, true);
  if (!read.ok) return;
  const model = read.value;
  assert.equal(model.formatVersion, 2);
  assert.equal(model.schemaVersion, 1);
  assert.equal(model.kind, "doc");
  assert.equal(model.root.plainText.includes("Documento"), true);
  assert.equal(model.nodes.length, 2);
  assert.deepEqual(
    model.nodes.map((node) => [node.nodeId, node.type, node.pointer, node.plainText]),
    [
      [HEADING_ID, "heading", "/doc/content/0", "Documento"],
      [PARAGRAPH_ID, "paragraph", "/doc/content/1", "Cuerpo de la frontera."],
    ],
  );
  const paragraph = model.byNodeId.get(PARAGRAPH_ID);
  assert.equal(paragraph?.parentNodeId, null);
  const validated = validateDocState(DOC_STATE);
  assert.equal(validated.ok, true);
  if (validated.ok) assert.deepEqual(buildStructuredDoc(validated.value), model);

  const revision = readStructuredRevision(DOC_BYTES, 2, { tabId: "main" });
  assert.equal(revision.ok, true);
  if (revision.ok) assert.equal(revision.value.nodes[0]?.nodeId, HEADING_ID);

  const v1 = readDocStructured({ formatVersion: 1, text: "legacy" });
  assert.equal(v1.ok, false);
  if (!v1.ok) assert.equal(v1.error.code, "unsupported_document_version");

  const unknown = readStructuredRevision(DOC_BYTES, 3);
  assert.equal(unknown.ok, false);
  if (!unknown.ok)
    assert.deepEqual([unknown.error.code, unknown.error.formatVersion], ["unsupported_document_version", 3]);
});

test("operation log parsing refuses legacy v1 arrays and unknown grammars", () => {
  const ops = [{ op: "replace_document", text: "x" }];
  const v1 = parseOperationLog(ops, { tabId: "main" });
  assert.equal(v1.ok, false);

  const envelope = { opFormat: "doc", schemaVersion: 1, ops: [{ op: "insert_blocks", markdown: "y" }] };
  const log = parseOperationLog(envelope, { tabId: "main" });
  assert.equal(log.ok, true);
  if (log.ok) {
    assert.equal(log.value.formatVersion, 2);
    assert.equal(operationLogMatchesFormat(2, log.value), true);
    assert.equal(operationLogMatchesFormat(2, log.value), true);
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
