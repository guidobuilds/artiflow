import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState } from "@artiflow/domain/doc";
import { getDocument, isDocDocument } from "../apps/dashboard/src/lib/editor-api.ts";

const docNode = {
  type: "doc",
  attrs: { schemaVersion: 1 },
  content: [
    {
      type: "heading",
      attrs: { nodeId: "n_0123456789abcdef0123456789abcdef", level: 1 },
      content: [{ type: "text", text: "Documento" }],
    },
  ],
};

const withFetch = async <T>(response: { status: number; body: unknown }, run: () => Promise<T>): Promise<T> => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = previous;
  }
};

test("getDocument accepts the Doc wire shape with doc tree and no text field and keeps node ids", async () => {
  const result = await withFetch(
    {
      status: 200,
      body: {
        artifactId: "artifact-doc",
        title: "Propuesta",
        kind: "doc",
        revisionId: "revision-1",
        revisionNumber: 1,
        formatVersion: 2,
        schemaVersion: 1,
        seq: 0,
        publishedSeq: 0,
        doc: docNode,
        protectedNodes: ["n_0123456789abcdef0123456789abcdef"],
      },
    },
    () => getDocument("artifact-doc", "main"),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(isDocDocument(result.value), true);
  if (!isDocDocument(result.value)) return;
  assert.equal(result.value.title, "Propuesta");
  assert.deepEqual(result.value.doc.doc, docNode);
  assert.deepEqual(result.value.protectedNodes, ["n_0123456789abcdef0123456789abcdef"]);
  assert.equal(validateDocState(result.value.doc).ok, true);
  assert.equal("text" in result.value, false);
});

test("getDocument surfaces typed incompatible version failures instead of degrading to text", async () => {
  for (const code of ["version_mismatch", "unsupported_document_version"]) {
    const result = await withFetch({ status: 409, body: { error: code, formatVersion: 3 } }, () =>
      getDocument("artifact-future", "main"),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, code);
  }
});

test("getDocument rejects an invalid Doc document instead of hiding errors behind a legacy text read", async () => {
  const result = await withFetch(
    {
      status: 200,
      body: {
        artifactId: "artifact-doc",
        title: "Broken",
        kind: "doc",
        revisionId: null,
        revisionNumber: 0,
        formatVersion: 2,
        schemaVersion: 1,
        seq: 0,
        publishedSeq: 0,
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [{ type: "unknown" }] },
      },
    },
    () => getDocument("artifact-doc", "main"),
  );
  assert.equal(result.ok, false);
});
