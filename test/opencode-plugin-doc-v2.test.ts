import assert from "node:assert/strict";
import test from "node:test";

import { Associations } from "@artiflow/plugin-core/associations";
import { ArtifactRefusal, createArtifactApi, type ArtifactApi } from "@artiflow/plugin-core/core";
import { executeArtifactTool } from "@artiflow/plugin-core/tools";
import { HOWTO_TOPICS } from "@artiflow/mcp-server/howto-topics";
import { howtoAnswer } from "../plugins/opencode/src/howto.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const base = "https://artifacts.example";
const token = "access";
const artifactId = "a";

type Sent = { method: string; url: string; body: unknown; authorization: string | null };

function transport(replies: ((sent: Sent) => Response | Promise<Response>)[]) {
  const sent: Sent[] = [];
  const request: typeof fetch = async (url, init) => {
    const entry = {
      method: init?.method ?? "GET",
      url: String(url),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      authorization: new Headers(init?.headers).get("authorization"),
    };
    sent.push(entry);
    const reply = replies[Math.min(sent.length - 1, replies.length - 1)];
    assert.ok(reply, "a reply must exist for every request");
    return reply(entry);
  };
  return { sent, request };
}

const apiOf = (request: typeof fetch) => createArtifactApi({ base, token, request });

const refusalOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ArtifactRefusal, `expected a typed refusal, got ${String(error)}`);
    return error.body;
  }
  assert.fail("expected a refusal");
};

const byName = new Map(toolDefinitions.map((definition) => [definition.name, definition] as const));

test("document_v2_read and document_v2_apply are declared with the shared schemas", () => {
  const read = byName.get("document_v2_read");
  const apply = byName.get("document_v2_apply");
  assert.ok(read && apply);
  assert.deepEqual(read.required, ["artifactId"]);
  assert.deepEqual(Object.keys(read.properties), [
    "artifactId",
    "tabId",
    "mode",
    "section",
    "nodeIds",
    "range",
    "offset",
    "limit",
    "includeGuards",
    "includeAttrs",
  ]);
  assert.deepEqual(apply.required, ["artifactId", "baseSeq", "idempotencyKey", "ops"]);
  assert.deepEqual(Object.keys(apply.properties), [
    "artifactId",
    "tabId",
    "baseSeq",
    "idempotencyKey",
    "ops",
    "generation",
  ]);
  assert.match(read.description, /structured-docs/);
  assert.match(apply.description, /set_attrs/);
  assert.match(apply.description, /doc_v2_write_transport_required/);
});

test("plugin howto answers structured-docs with native tool names and the no-MCP policy", () => {
  const nativeTools = [...toolDefinitions.map((definition) => definition.name), "howto", "viewer_url"];
  const reply = JSON.parse(howtoAnswer("structured-docs", nativeTools).content) as { id: string; body: string };
  assert.equal(reply.id, "structured-docs");
  assert.match(reply.body, /artiflow_document_v2_read/);
  assert.match(reply.body, /artiflow_document_v2_apply/);
  assert.doesNotMatch(reply.body, /\bdocument_v2_read\b|\bdocument_v2_apply\b/);
  assert.match(reply.body, /doc_v2_write_transport_required/);
  assert.ok(HOWTO_TOPICS.some((topic) => topic.id === "structured-docs"));
});

function harness() {
  const stored = new Map<string, unknown>();
  const calls: { operation: string; input: unknown; scope: string | undefined }[] = [];
  const associations = new Associations(
    {
      get: async (key) => stored.get(key),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    async () => {},
  );
  const record = <T>(operation: string, value: unknown, input: unknown, scope: string | undefined): T => {
    calls.push({ operation, input, scope });
    return value as T;
  };
  const auth = {
    api: async <T>(
      operation: (client: ArtifactApi) => Promise<T>,
      _signal?: AbortSignal,
      scope?: string,
    ): Promise<T> => {
      const client = {
        docV2Read: async (input: unknown) => record("docV2Read", { mode: "outline" }, input, scope),
        docV2Apply: async (input: unknown) => record("docV2Apply", { replayed: false }, input, scope),
      };
      return operation(client as unknown as ArtifactApi);
    },
  };
  const context = { sessionID: "s", signal: new AbortController().signal };
  return { associations, calls, auth, context };
}

test("the tools dispatch to the plugin API with read and write scopes", async () => {
  const readHarness = harness();
  assert.deepEqual(
    await executeArtifactTool(
      "document_v2_read",
      { artifactId, mode: "nodes", nodeIds: ["n_x"] },
      readHarness.context,
      readHarness.auth,
      readHarness.associations,
    ),
    { content: JSON.stringify({ mode: "outline" }) },
  );
  assert.deepEqual(readHarness.calls, [
    { operation: "docV2Read", input: { artifactId, mode: "nodes", nodeIds: ["n_x"] }, scope: "artifacts:read" },
  ]);

  const applyHarness = harness();
  const input = {
    artifactId,
    baseSeq: 2,
    idempotencyKey: "key-1",
    ops: [{ op: "set_attrs", node: { nodeId: "n_x" }, attrs: { level: 2 } }],
  };
  assert.deepEqual(
    await executeArtifactTool(
      "document_v2_apply",
      input,
      applyHarness.context,
      applyHarness.auth,
      applyHarness.associations,
    ),
    { content: JSON.stringify({ replayed: false }) },
  );
  assert.deepEqual(applyHarness.calls, [{ operation: "docV2Apply", input, scope: "artifacts:write" }]);
});

test("docV2Read builds the query string and docV2Apply posts the batch body", async () => {
  const readReply = {
    artifactId,
    tabId: "main",
    formatVersion: 2,
    schemaVersion: 1,
    seq: 3,
    digest: "a".repeat(64),
    mode: "nodes",
  };
  const readTransport = transport([() => Response.json(readReply)]);
  assert.deepEqual(
    await apiOf(readTransport.request).docV2Read({
      artifactId,
      tabId: "main",
      mode: "nodes",
      section: "Intro",
      nodeIds: ["n_1", "n_2"],
      range: { start: 1, end: 4 },
      offset: 1,
      limit: 2,
      includeGuards: false,
      includeAttrs: true,
    }),
    readReply,
  );
  assert.equal(
    readTransport.sent[0]?.url,
    `${base}/api/v1/artifacts/a/doc-v2/read?tabId=main&mode=nodes&section=Intro&nodeIds=n_1%2Cn_2&rangeStart=1&rangeEnd=4&offset=1&limit=2&includeGuards=false&includeAttrs=true`,
  );

  const applyReply = {
    artifactId,
    tabId: "main",
    formatVersion: 2,
    schemaVersion: 1,
    baseSeq: 3,
    requestKey: "key-1",
    replayed: false,
    appliedOps: 1,
    tabs: [{ tabId: "main", seq: 4, digest: "b".repeat(64) }],
    affectedTabIds: ["main"],
    documentDigest: "c".repeat(64),
    losses: [],
  };
  const applyTransport = transport([() => Response.json(applyReply)]);
  const body = { baseSeq: 3, idempotencyKey: "key-1", ops: [{ op: "delete_node", node: { nodeId: "n_1" } }] };
  assert.deepEqual(await apiOf(applyTransport.request).docV2Apply({ artifactId, ...body }), applyReply);
  assert.deepEqual(applyTransport.sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/a/doc-v2/apply`,
      body,
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("the plugin client keeps typed refusals from the instance verbatim", async () => {
  const refusal = {
    error: "unavailable",
    message: "doc_v2_write_transport_required",
    artifactId,
    tabId: "main",
    guide: "refusal.doc_v2_write_transport_required",
  };
  const { request } = transport([() => Response.json(refusal, { status: 503 })]);
  assert.deepEqual(
    await refusalOf(
      apiOf(request).docV2Apply({
        artifactId,
        baseSeq: 0,
        idempotencyKey: "key-1",
        ops: [{ op: "set_attrs", node: { nodeId: "n_1" }, attrs: { level: 2 } }],
      }),
    ),
    refusal,
  );
});
