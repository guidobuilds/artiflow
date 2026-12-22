import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import { createDocIndexBlock } from "@artiflow/domain/doc-navigation";
import type { McpBackend } from "@artiflow/mcp-server/ports";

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

const stateOf = (raw: unknown): DocState => {
  const checked = validateDocState(raw);
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error.reason);
  if (!checked.ok) throw new Error("invalid fixture");
  return checked.value;
};

const DOC_STATE = stateOf({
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

const fakePrinter: HtmlPdfPrinter = {
  print: async () => ({ pdf: new TextEncoder().encode("%PDF-1.4 fake\n"), durationMs: 1 }),
  stats: () => ({ active: 0, queued: 0, closed: false }),
  close: async () => undefined,
};

const docClient = async () => {
  const backend = {
    caps: CAPS,
    docExportSource: async () => ({
      ok: true,
      value: {
        artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
        title: "Intercambio",
        kind: "doc",
        seq: 2,
        text: "# Informe MCP",
        formatVersion: 2,
        doc: DOC_STATE,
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

test("document_export renders a Doc draft in every exchange format and omits pending reservations", async () => {
  const client = await docClient();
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

test("document_export scopes a document index and cross-tab references to the returned tabs", async () => {
  const mainHeading = nodeId(70);
  const notesHeading = nodeId(71);
  const notesTarget = nodeId(72);
  const index = createDocIndexBlock({
    nodeId: nodeId(73),
    config: { levels: [1, 2], scope: "document" },
    entries: [
      { nodeId: mainHeading, level: 1, title: "Main heading", tabId: "main" },
      { nodeId: notesHeading, level: 1, title: "Notes heading", tabId: "notes" },
    ],
    mintNodeId: (() => {
      let next = 80;
      return () => nodeId(next++);
    })(),
  });
  const main = stateOf({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: mainHeading, level: 1 },
          content: [{ type: "text", text: "Main heading" }],
        },
        index,
        {
          type: "paragraph",
          attrs: { nodeId: nodeId(74) },
          content: [
            { type: "text", text: "See " },
            { type: "internalRef", attrs: { nodeId: nodeId(75), targetNodeId: notesTarget, label: "See notes" } },
          ],
        },
      ],
    },
  });
  const notes = stateOf({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "heading",
          attrs: { nodeId: notesHeading, level: 1 },
          content: [{ type: "text", text: "Notes heading" }],
        },
        { type: "paragraph", attrs: { nodeId: notesTarget }, content: [{ type: "text", text: "Notes body only." }] },
      ],
    },
  });
  const tabs = [
    { tabId: "main", state: main },
    { tabId: "notes", state: notes },
  ];
  const backend = {
    caps: CAPS,
    docExportSource: async () => ({
      ok: true,
      value: {
        artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
        title: "Scoped export",
        kind: "doc",
        seq: 2,
        text: "",
        formatVersion: 2,
        doc: main,
        tabs,
        allowedTabIds: ["main", "notes"],
      },
    }),
  } as unknown as McpBackend;
  const server = createArtifactTools({ backend, printClient: fakePrinter })({
    userId: "user-1",
    scopes: ["artifacts:read", "artifacts:write"],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "e5-scope", version: "0.1.0" });
  await client.connect(clientTransport);
  try {
    for (const format of ["markdown", "text", "html", "docx"]) {
      const payload = await callOk(client, "document_export", {
        artifactId: "3f6a1c62-6b7e-4a45-9f2b-2d3a1c0e5b71",
        tabId: "main",
        format,
      });
      const body =
        format === "docx" ? docxXml(bytesOf(payload)).documentXml : new TextDecoder().decode(bytesOf(payload));
      assert.ok(body.includes("Notes heading"), `${format} TOC keeps an authorized tab`);
      assert.ok(body.includes("See notes"), `${format} keeps the cross-tab reference label`);
      assert.equal(body.includes("Notes body only."), false, `${format} keeps one tab of body`);
      assert.equal(body.includes(notesHeading), false, `${format} hides the cross-tab TOC target id`);
      assert.equal(body.includes(notesTarget), false, `${format} hides the cross-tab reference target id`);
      assert.equal(body.includes("out-of-scope"), false, `${format} resolves an authorized tab`);
    }
  } finally {
    await client.close();
  }
});
