import assert from "node:assert/strict";
import test from "node:test";
import { HOWTO_LINK_POLICY, HOWTO_LISTING } from "@artiflow/mcp-server/howto-topics";
import { howtoAnswer } from "../plugins/opencode/src/howto.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const nativeTools = [...toolDefinitions.map((definition) => definition.name), "howto", "viewer_url"];

function answer(topic?: string) {
  return JSON.parse(howtoAnswer(topic, nativeTools).content);
}

test("howto without a topic lists every rule topic and the refusal guide", () => {
  assert.deepEqual(answer(), { topics: HOWTO_LISTING });
  assert.deepEqual(
    answer().topics.map((entry: { id: string }) => entry.id),
    HOWTO_LISTING.map((entry) => entry.id),
  );
});

test("howto answers a known topic with the rules written for this plugin", () => {
  const reply = answer("structured-docs");
  assert.equal(reply.id, "structured-docs");
  assert.match(reply.body, /artiflow_document_read/);
  assert.match(reply.body, /artiflow_document_apply/);
  assert.doesNotMatch(reply.body, /\bdocument_read\b|\bdocument_apply\b/);
});

test("howto says which tools this plugin does not serve", () => {
  const reply = answer("artifacts");
  const note = reply.body.slice(reply.body.indexOf("Tools named above that this plugin does not serve:"));
  assert.match(note, /`artifact_start_upload`/, "the staged upload tools are listed as unavailable");
  assert.match(note, /`asset_upload`/);
  assert.doesNotMatch(note, /`artiflow_write`/, "a served tool is not listed as unavailable");
});

test("howto answers the progressive topic with the plugin link policy and never the MCP one", () => {
  const progressive = answer("progressive").body;
  assert.ok(progressive.includes(HOWTO_LINK_POLICY.plugin), "progressive carries the plugin link policy");
  assert.ok(!progressive.includes(HOWTO_LINK_POLICY.mcp), "progressive drops the MCP link policy");
  assert.match(progressive, /never open an Artiflow link yourself in the plugin/i);
  assert.match(progressive, /never delegates opening/i);
  assert.match(progressive, /artiflow_generation_start/);
  assert.match(progressive, /never send outline: \[\]/);
  assert.match(progressive, /giant final batch/i);
  for (const topic of ["workflow", "structured-docs", "scenes", "artifacts"]) {
    const reply = answer(topic);
    assert.ok(!reply.body.includes(HOWTO_LINK_POLICY.mcp), `${topic} drops the MCP link policy`);
    assert.ok(!reply.body.includes(HOWTO_LINK_POLICY.plugin), `${topic} keeps the policy in progressive only`);
  }
});

test("howto answers a refusal guide for a code this plugin surfaces", () => {
  const reply = answer("refusal.invalid_title");
  assert.equal(reply.id, "refusal.invalid_title");
  assert.match(reply.body, /invalid_title/);
  assert.match(reply.body, /resend the whole corrected call/);
});

test("howto flags the tools a refusal guide names but this plugin does not serve", () => {
  const reply = answer("refusal.chunk_unavailable");
  assert.match(reply.body, /Tools named above that this plugin does not serve:/);
  assert.match(reply.body, /`artifact_put_chunk`|`artifact_start_upload`/);
});

test("howto refuses an unknown topic and returns the valid ids", () => {
  assert.deepEqual(answer("nope"), {
    error: "unknown_topic",
    message: "unknown_topic: nope",
    topics: HOWTO_LISTING.filter((entry) => entry.id !== "refusal.<code>").map((entry) => entry.id),
    hint: "pass refusal.<code> with a code a refusal named, such as the guide a refusal carries",
  });
  assert.deepEqual(answer("refusal.not_a_code"), {
    error: "unknown_topic",
    message: "unknown_topic: refusal.not_a_code",
    topics: HOWTO_LISTING.filter((entry) => entry.id !== "refusal.<code>").map((entry) => entry.id),
    hint: "pass refusal.<code> with a code a refusal named, such as the guide a refusal carries",
  });
});

test("the plugin registers howto beside the artifact tools", async () => {
  const registered: {
    name: string;
    description?: string;
    options?: { namespace?: string };
    input?: unknown;
    execute?: (input: unknown) => Promise<{ content: string }>;
  }[] = [];
  const registration = { dispose: async () => {}, events: { emit: async () => {} } };
  const saved = process.env.ARTIFLOW_URL;
  process.env.ARTIFLOW_URL = "https://artiflow.example";
  try {
    const { default: plugin } = await import("../plugins/opencode/src/index.ts");
    await plugin.setup({
      options: {},
      storage: {
        get: async () => undefined,
        set: async () => {},
        remove: async () => {},
        scan: async () => ({ entries: [] }),
      },
      rpc: { register: async () => registration },
      command: { transform: async () => registration },
      skill: { transform: async () => registration },
      tool: {
        transform: async (callback: (editor: unknown) => void) => {
          callback({ namespace: () => {}, add: (value: never) => registered.push(value) });
          return registration;
        },
      },
      session: { synthetic: async () => ({}) },
    } as never);
  } finally {
    if (saved === undefined) delete process.env.ARTIFLOW_URL;
    else process.env.ARTIFLOW_URL = saved;
  }
  const howto = registered.find((tool) => tool.name === "howto");
  assert.ok(howto, "the plugin registers a howto tool");
  assert.deepEqual(howto.options, { namespace: "artiflow" });
  assert.match(howto.description ?? "", /unknown topic refuses with unknown_topic/);
  const reply = await howto.execute?.({});
  assert.deepEqual(JSON.parse(reply?.content ?? "null"), answer());
});
