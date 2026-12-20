import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpBackend } from "@artiflow/mcp-server/ports";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { jsonPayloadOf } from "./mcp-reply.ts";

const OWNER = "user-owner";
const ARTIFACT = "7b2e4c1a-3d5f-4a6b-8c9d-0e1f2a3b4c5d";
const REVISION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const ORIGINAL = "# Original\n";
const bytes = new TextEncoder().encode(ORIGINAL);
const sha256 = createHash("sha256").update(bytes).digest("hex");

type Failure = {
  ok: false;
  kind: string;
  reason: string;
  currentRevisionId?: string | null;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

const backendOf = (failure: Failure) =>
  ({
    caps: { maxArtifactBytes: 1024, maxChunkBytes: 512, maxCommentBody: 100, maxCommentQuote: 100 },
    selectReadRevision: async () => ({
      id: REVISION,
      revisionNumber: 1,
      storageKey: "artifacts/rev-1",
      sha256,
      sizeBytes: bytes.length,
      formatVersion: 1,
      deletedAt: null,
      kind: "markdown",
      title: "Synthetic doc",
    }),
    getRevisionBytes: async () => ({ ok: true, value: { bytes, sizeBytes: bytes.length } }),
    putRevisionBytes: async () => ({ ok: true, value: { storageKey: "artifacts/rev-2" } }),
    getCurrentState: async () => ({
      ok: true,
      value: {
        currentRevisionId: REVISION,
        observedSizeBytes: bytes.length,
        deletedAt: null,
        revisionCount: 1,
        kind: "markdown",
      },
    }),
    setRevisionCas: async () => failure,
    writeArtifact: async () => failure,
  }) as unknown as McpBackend;

type ToolResult = { isError?: boolean; content?: { text?: string }[] };

const callTool = async (
  failure: Failure,
  name: "artifact_edit_lines" | "artifact_write",
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const server = createArtifactTools({
    backend: backendOf(failure),
    publicOrigin: "https://artiflow.example",
  })({ userId: OWNER, scopes: ["artifacts:write", "artifacts:read"] });
  const client = new Client({ name: "cas-guard-mcp-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  assert.equal(result.isError, true, "the call is refused");
  return jsonPayloadOf(result);
};

test("artifact_edit_lines reports the structured draft refusal with version details", async () => {
  const payload = await callTool(
    {
      ok: false,
      kind: "validation",
      reason: "version_mismatch",
      currentRevisionId: REVISION,
      expectedFormatVersion: 1,
      actualFormatVersion: 2,
    },
    "artifact_edit_lines",
    {
      artifactId: ARTIFACT,
      expectedRevisionId: REVISION,
      ops: [{ op: "insert", after: 1, text: ["# Changed"] }],
    },
  );
  assert.deepEqual(
    {
      error: payload.error,
      message: payload.message,
      artifactId: payload.artifactId,
      currentRevisionId: payload.currentRevisionId,
      expectedFormatVersion: payload.expectedFormatVersion,
      actualFormatVersion: payload.actualFormatVersion,
    },
    {
      error: "validation",
      message: "version_mismatch",
      artifactId: ARTIFACT,
      currentRevisionId: REVISION,
      expectedFormatVersion: 1,
      actualFormatVersion: 2,
    },
  );
});

test("artifact_edit_lines reports an unknown draft version typed", async () => {
  const payload = await callTool(
    {
      ok: false,
      kind: "validation",
      reason: "unsupported_document_version",
      currentRevisionId: REVISION,
      formatVersion: 3,
    },
    "artifact_edit_lines",
    {
      artifactId: ARTIFACT,
      expectedRevisionId: REVISION,
      ops: [{ op: "insert", after: 1, text: ["Extra"] }],
    },
  );
  assert.deepEqual(
    {
      error: payload.error,
      message: payload.message,
      artifactId: payload.artifactId,
      currentRevisionId: payload.currentRevisionId,
      formatVersion: payload.formatVersion,
    },
    {
      error: "validation",
      message: "unsupported_document_version",
      artifactId: ARTIFACT,
      currentRevisionId: REVISION,
      formatVersion: 3,
    },
  );
});

test("artifact_write reports the structured draft refusal with version details", async () => {
  const payload = await callTool(
    {
      ok: false,
      kind: "validation",
      reason: "version_mismatch",
      currentRevisionId: REVISION,
      expectedFormatVersion: 1,
      actualFormatVersion: 2,
    },
    "artifact_write",
    { artifactId: ARTIFACT, expectedRevisionId: REVISION, text: "# Changed\n" },
  );
  assert.deepEqual(
    {
      error: payload.error,
      message: payload.message,
      currentRevisionId: payload.currentRevisionId,
      expectedFormatVersion: payload.expectedFormatVersion,
      actualFormatVersion: payload.actualFormatVersion,
    },
    {
      error: "validation",
      message: "version_mismatch",
      currentRevisionId: REVISION,
      expectedFormatVersion: 1,
      actualFormatVersion: 2,
    },
  );
});
