import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocV2State } from "@artiflow/domain/doc-v2";
import { getDocument, isDocV2Document } from "../apps/dashboard/src/editor-api.ts";

const docNode = {
  type: "doc",
  attrs: { schemaVersion: 1 },
  content: [
    {
      type: "heading",
      attrs: { nodeId: "n_0123456789abcdef0123456789abcdef", level: 1 },
      content: [{ type: "text", text: "Documento v2" }],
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

test("getDocument accepts the v2 wire shape with doc tree and no text field and keeps node ids", async () => {
  const result = await withFetch(
    {
      status: 200,
      body: {
        artifactId: "artifact-v2",
        title: "Propuesta",
        kind: "markdown",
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
    () => getDocument("artifact-v2", "main"),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(isDocV2Document(result.value), true);
  if (!isDocV2Document(result.value)) return;
  assert.equal(result.value.title, "Propuesta");
  assert.deepEqual(result.value.doc.doc, docNode);
  assert.deepEqual(result.value.protectedNodes, ["n_0123456789abcdef0123456789abcdef"]);
  assert.equal(validateDocV2State(result.value.doc).ok, true);
  assert.equal("text" in result.value, false);
});

test("getDocument keeps the legacy v1 text shape unchanged", async () => {
  const result = await withFetch(
    {
      status: 200,
      body: {
        artifactId: "artifact-v1",
        title: "Notas",
        kind: "markdown",
        revisionId: "revision-1",
        revisionNumber: 2,
        text: "# Notas\n",
        seq: 3,
        publishedSeq: 2,
      },
    },
    () => getDocument("artifact-v1", "main"),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(isDocV2Document(result.value), false);
  if (isDocV2Document(result.value)) return;
  assert.equal(result.value.text, "# Notas\n");
  assert.equal(result.value.seq, 3);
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

test("getDocument rejects an invalid v2 document instead of hiding errors behind a legacy text read", async () => {
  const result = await withFetch(
    {
      status: 200,
      body: {
        artifactId: "artifact-v2",
        title: "Broken",
        kind: "markdown",
        revisionId: null,
        revisionNumber: 0,
        formatVersion: 2,
        schemaVersion: 1,
        seq: 0,
        publishedSeq: 0,
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content: [{ type: "unknown" }] },
      },
    },
    () => getDocument("artifact-v2", "main"),
  );
  assert.equal(result.ok, false);
});
