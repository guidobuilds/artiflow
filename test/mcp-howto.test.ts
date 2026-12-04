import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { REPLY_CONVENTIONS } from "@artiflow/mcp-server/constants";
import { HOWTO_LISTING, HOWTO_TOPICS } from "@artiflow/mcp-server/howto-topics";

const MAX_DESCRIPTION_CHARS = 700;
const MAX_DESCRIPTIONS_CHARS = 12_000;
const MAX_INSTRUCTIONS_CHARS = 600;
const TOPIC_IDS = HOWTO_TOPICS.map((topic) => topic.id);
const LISTED_IDS = HOWTO_LISTING.map((topic) => topic.id);

const noopDatabase = { db: {} } as unknown as Database;
const noopStorage = {} as never;

type Tool = { name: string; description?: string };

const connect = async () => {
  const claims = { userId: "user-1", scopes: ["artifacts:write", "artifacts:read"] };
  const server = createArtifactTools({
    backend: createMcpBackend(noopDatabase, noopStorage),
    publicOrigin: "https://artifacts.example.com",
  })(claims);
  const client = new Client({ name: "mcp-howto-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(clientTransport), client.connect(serverTransport)]);
  return {
    client,
    tools: (await client.listTools()).tools as Tool[],
    callTool: (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }) as Promise<{
        isError?: boolean;
        content: { text?: string }[];
      }>,
  };
};

const payloadOf = (result: { content: { text?: string }[] }): Record<string, unknown> =>
  JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;

test("every tool description stays a short contract and names the rules topic it depends on", async () => {
  const { tools } = await connect();
  const described = tools.map((tool) => ({ name: tool.name, description: tool.description ?? "" }));
  const total = described.reduce((sum, tool) => sum + tool.description.length, 0);
  assert.ok(
    total <= MAX_DESCRIPTIONS_CHARS,
    `the descriptions stay under ${MAX_DESCRIPTIONS_CHARS} characters together, got ${total}`,
  );
  for (const tool of described) {
    assert.ok(tool.description.length > 0, `${tool.name} describes what it does`);
    assert.ok(
      tool.description.length <= MAX_DESCRIPTION_CHARS,
      `${tool.name} stays under ${MAX_DESCRIPTION_CHARS} characters, got ${tool.description.length}`,
    );
    if (tool.name === "howto") continue;
    const named = tool.description.match(/Rules: howto topic "([a-z-]+)"\.$/);
    assert.ok(named, `${tool.name} points at the rules topic it depends on`);
    assert.ok(TOPIC_IDS.includes(String(named[1])), `${tool.name} names a topic that exists, got "${named[1]}"`);
  }
});

test("howto lists every topic, answers a whole body per topic and refuses an unknown one", async () => {
  const { client, tools, callTool } = await connect();
  assert.ok(
    tools.some((tool) => tool.name === "howto"),
    "the server advertises howto next to the tools it documents",
  );
  assert.equal(client.getInstructions()?.includes("howto"), true, "the instructions name howto too");

  const listed = payloadOf(await callTool("howto", {}));
  const topics = listed.topics as { id: string; summary: string }[];
  assert.deepEqual(
    topics.map((topic) => topic.id),
    LISTED_IDS,
    "the list carries every topic in order, then the refusal guide shape",
  );
  for (const topic of topics) {
    assert.ok(topic.summary.length > 0, `${topic.id} summarizes itself in the list`);
    if (!TOPIC_IDS.includes(topic.id)) continue;
    const answer = await callTool("howto", { topic: topic.id });
    assert.equal(answer.isError ?? false, false, `${topic.id} answers without an error`);
    const body = payloadOf(answer);
    assert.equal(body.id, topic.id, "the answer names the topic it answered");
    assert.equal(typeof body.body, "string", `${topic.id} answers a body`);
    assert.ok(String(body.body).length > 0, `${topic.id} answers a nonempty body`);
  }

  const refused = await callTool("howto", { topic: "not-a-topic" });
  assert.equal(refused.isError, true, "an unknown topic is refused");
  const refusalBody = payloadOf(refused);
  assert.equal(refusalBody.error, "unknown_topic", "the refusal names its kind");
  assert.deepEqual(refusalBody.topics, TOPIC_IDS, "the refusal lists the valid ids");
  assert.match(String(refusalBody.hint), /refusal\.<code>/, "the refusal says how to ask for a refusal guide");
  assert.equal(refusalBody.guide, "refusal.unknown_topic", "the refusal carries the guide for its own code");
});

test("the server instructions tell a client where the rules live, short enough to ride along", async () => {
  const { client } = await connect();
  const instructions = client.getInstructions();
  assert.equal(typeof instructions, "string", "the server declares instructions");
  const text = String(instructions);
  assert.ok(
    text.length <= MAX_INSTRUCTIONS_CHARS,
    `the instructions stay under ${MAX_INSTRUCTIONS_CHARS} characters, got ${text.length}`,
  );
  assert.match(text, /howto/, "a client learns which tool holds the rules");
  assert.match(text, /descriptions? (?:is|are) a short contract/i, "a client learns descriptions are contracts");
  for (const kind of ["Page", "Design", "markdown document"]) {
    assert.ok(text.includes(kind), `the instructions name the ${kind} output`);
  }
});

test("the replies topic carries the reply conventions every tool follows", () => {
  const replies = HOWTO_TOPICS.find((topic) => topic.id === "replies");
  assert.ok(replies, "the replies topic exists");
  assert.equal(replies.body, REPLY_CONVENTIONS, "the topic is the single source of the reply conventions");
  for (const field of ["provenance", "recovery", "nextStep", "versionState", "guide"])
    assert.match(replies.body, new RegExp(field), `the replies topic explains ${field}`);
  assert.match(replies.body, /changed nothing/, "the topic says a refused call wrote nothing");
  assert.match(replies.body, /that write wins/, "the topic says a landed edit wins over a forced one");
  assert.match(
    replies.body,
    /before telling the person that something is published/,
    "the topic says when to check versionState",
  );
});
