import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { DocV2State } from "@artiflow/domain/doc-v2";
import { documentBlocks } from "@artiflow/domain/document-operations";
import type { McpBackend } from "@artiflow/mcp-server/ports";
import { validateDocV2State } from "@artiflow/domain/doc-v2";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import type { HtmlPdfPrinter } from "../apps/api/src/adapters/print/client.ts";
import { docxXml } from "./helpers/docx-inspect.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const CAPS = {
  maxArtifactBytes: 16_777_216,
  maxChunkBytes: 1_048_576,
  maxCommentBody: 2000,
  maxCommentQuote: 500,
};

const nodeId = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const stateOf = (raw: unknown): DocV2State => {
  const checked = validateDocV2State(raw);
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error.reason);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const V2 = stateOf({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: nodeId(1), level: 1 },
        content: [{ type: "text", text: "Informe MCP Árbol 漢字" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeId(2) },
        content: [
          { type: "text", text: "Ver " },
          {
            type: "text",
            text: "docs",
            marks: [{ type: "link", attrs: { href: "https://example.com/docs?x=1", title: null } }],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { nodeId: nodeId(3) },
        content: [{ type: "text", text: "[!pending] Secreto pendiente" }],
      },
      {
        type: "table",
        attrs: {
          nodeId: nodeId(4),
          columns: [
            { key: "a", label: "Columna A", type: "text", formula: null, alignment: "left" },
            { key: "b", label: "Columna B", type: "text", formula: null, alignment: "right" },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: nodeId(5) },
            content: [
              {
                type: "tableHeader",
                attrs: { nodeId: nodeId(6) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(7) }, content: [{ type: "text", text: "Columna A" }] },
                ],
              },
              {
                type: "tableHeader",
                attrs: { nodeId: nodeId(8) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(9) }, content: [{ type: "text", text: "Columna B" }] },
                ],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: nodeId(10) },
            content: [
              {
                type: "tableCell",
                attrs: { nodeId: nodeId(11) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(12) }, content: [{ type: "text", text: "Fila 1" }] },
                ],
              },
              {
                type: "tableCell",
                attrs: { nodeId: nodeId(13) },
                content: [
                  { type: "paragraph", attrs: { nodeId: nodeId(14) }, content: [{ type: "text", text: "1,50 €" }] },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
});

const V1 = "# Guía\n\nVer [docs](https://example.com/docs?x=1).\n\nSegundo párrafo.\n";

const fakePrinter: HtmlPdfPrinter = {
  print: async () => ({ pdf: new TextEncoder().encode("%PDF-1.4 fake\n"), durationMs: 1 }),
  stats: () => ({ active: 0, queued: 0, closed: false }),
  close: async () => undefined,
};

const connect = async () => {
  const backend = {
    caps: CAPS,
    documentSource: async () => ({
      ok: true,
      value: {
        artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
        title: "Intercambio",
        kind: "markdown",
        seq: 2,
        text: V1,
      },
    }),
  } as unknown as McpBackend;
  const server = createArtifactTools({ backend, printClient: fakePrinter })({
    userId: "user-1",
    scopes: ["artifacts:read", "artifacts:write"],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "e5", version: "0.1.0" });
  await client.connect(clientTransport);
  return { client };
};

const v2Client = async () => {
  const backend = {
    caps: CAPS,
    documentSource: async () => ({
      ok: true,
      value: {
        artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
        title: "Intercambio",
        kind: "markdown",
        seq: 2,
        text: "# Informe MCP",
        formatVersion: 2,
        docV2: V2,
      },
    }),
  } as unknown as McpBackend;
  const server = createArtifactTools({ backend, printClient: fakePrinter })({
    userId: "user-1",
    scopes: ["artifacts:read", "artifacts:write"],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "e5", version: "0.1.0" });
  await client.connect(clientTransport);
  return client;
};

const callOk = async (client: Client, name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = jsonPayloadOf(result);
  assert.ok(payload);
  return payload as Record<string, unknown>;
};

const bytesOf = (payload: Record<string, unknown>): Uint8Array =>
  new Uint8Array(Buffer.from(String(payload.bytesBase64), "base64"));

test("document_export renders a v2 draft in every exchange format and omits pending reservations", async () => {
  const client = await v2Client();
  try {
    const artifactId = "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71";
    const markdown = await callOk(client, "document_export", { artifactId, format: "markdown" });
    const markdownText = new TextDecoder().decode(bytesOf(markdown));
    assert.ok(markdownText.includes("Informe MCP Árbol 漢字"));
    assert.equal(markdownText.includes("Secreto pendiente"), false);

    const text = await callOk(client, "document_export", { artifactId, format: "text" });
    const plain = new TextDecoder().decode(bytesOf(text));
    assert.ok(plain.includes("docs (https://example.com/docs?x=1)"));
    assert.ok(plain.includes("Fila 1 | 1,50 €"));
    assert.equal(plain.includes("Secreto pendiente"), false);

    const html = await callOk(client, "document_export", { artifactId, format: "html" });
    const htmlText = new TextDecoder().decode(bytesOf(html));
    assert.ok(htmlText.includes("<!doctype html>"));
    assert.ok(htmlText.includes("<table"));
    assert.ok(htmlText.includes('href="https://example.com/docs?x=1"'));
    assert.equal(htmlText.includes("Secreto pendiente"), false);
    assert.equal(htmlText.includes(' src="/'), false, "HTML export carries no same-origin asset dependency");

    const docx = await callOk(client, "document_export", { artifactId, format: "docx" });
    const { documentXml, relationshipsXml } = docxXml(bytesOf(docx));
    assert.ok(documentXml.includes("<w:tbl>"));
    assert.ok(documentXml.includes("<w:tblHeader/>"));
    assert.ok(documentXml.includes("Informe MCP Árbol 漢字"));
    assert.ok(relationshipsXml.includes("https://example.com/docs?x=1"));
    assert.equal(documentXml.includes("Secreto pendiente"), false);

    const pdf = await callOk(client, "document_export", { artifactId, format: "pdf" });
    assert.equal(Buffer.from(bytesOf(pdf).subarray(0, 4)).toString("latin1"), "%PDF");

    const selected = await callOk(client, "document_export", {
      artifactId,
      format: "markdown",
      selection: [nodeId(1)],
    });
    const selectedText = new TextDecoder().decode(bytesOf(selected));
    assert.ok(selectedText.includes("Informe MCP Árbol 漢字"));
    assert.equal(selectedText.includes("Ver "), false);
    const refused = await client.callTool({
      name: "document_export",
      arguments: { artifactId, format: "markdown", selection: [nodeId(999)] },
    });
    assert.equal(refused.isError, true);
  } finally {
    await client.close();
  }
});

test("document_export keeps v1 selection and link output working over MCP", async () => {
  const { client } = await connect();
  try {
    const artifactId = "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71";
    const blocks = documentBlocks(V1);
    const selected = await callOk(client, "document_export", {
      artifactId,
      format: "markdown",
      selection: [blocks[2]?.id],
    });
    assert.equal(new TextDecoder().decode(bytesOf(selected)), "Segundo párrafo.\n");
    const docx = await callOk(client, "document_export", { artifactId, format: "docx" });
    const { relationshipsXml } = docxXml(bytesOf(docx));
    assert.ok(relationshipsXml.includes("https://example.com/docs?x=1"));
    const refused = await client.callTool({
      name: "document_export",
      arguments: { artifactId, format: "markdown", selection: ["missing"] },
    });
    assert.equal(refused.isError, true);
  } finally {
    await client.close();
  }
});
