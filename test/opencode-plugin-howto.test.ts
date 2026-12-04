import assert from "node:assert/strict";
import test from "node:test";
import { HOWTO_TOPICS } from "@artiflow/mcp-server/howto-topics";
import { howtoAnswer } from "../plugins/opencode/src/howto.ts";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const nativeTools = [...toolDefinitions.map((definition) => definition.name), "howto", "viewer_url"];

function answer(topic?: string) {
  return JSON.parse(howtoAnswer(topic, nativeTools).content);
}

test("howto without a topic lists every rule topic", () => {
  assert.deepEqual(answer(), { topics: HOWTO_TOPICS.map((entry) => ({ id: entry.id, summary: entry.summary })) });
});

test("howto answers a known topic with the rules written for this plugin", () => {
  const reply = answer("documents");
  assert.equal(reply.id, "documents");
  assert.match(reply.body, /artiflow_get_markdown/);
  assert.match(reply.body, /artiflow_edit_lines/);
  assert.doesNotMatch(reply.body, /\bartifact_get_markdown\b|\bartifact_edit_lines\b/);
});

test("howto says which tools this plugin does not serve", () => {
  const reply = answer("artifacts");
  const unavailable = reply.body.slice(reply.body.indexOf("Unavailable in the Artiflow plugin:"));
  assert.match(unavailable, /`artifact_start_upload`/, "the staged upload tools are listed as unavailable");
  assert.match(unavailable, /`asset_upload`/);
  assert.doesNotMatch(unavailable, /`artiflow_write`/, "a served tool is not listed as unavailable");
  assert.match(unavailable, /Use the Artiflow dashboard/);
});

test("howto refuses an unknown topic and returns the valid ids", () => {
  assert.deepEqual(answer("nope"), {
    error: "unknown_topic",
    message: "unknown_topic: nope",
    topics: HOWTO_TOPICS.map((entry) => entry.id),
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
